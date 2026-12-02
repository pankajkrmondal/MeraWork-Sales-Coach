/**
 * Bulk AI job rules (Road-Map doc 09, section 8), copied from the ATS migration script:
 *  - check the provider balance first and refuse below the floor kept for the ATS
 *  - run with low concurrency
 *  - stop after N errors in a row
 * Caching by input hash and same-tier-only fallback are handled by the gateway.
 */
import config from '../config/index.js';
import { getRemainingCreditUsd } from '../ai/openrouter.js';

export async function assertBalanceAboveFloor() {
  const left = await getRemainingCreditUsd();
  const floor = config.ai.atsBalanceFloorUsd;
  if (left <= floor) {
    throw new Error(`OpenRouter credit $${left.toFixed(2)} is at or below the $${floor} floor kept for the ATS. Not starting.`);
  }
  return left;
}

/**
 * Runs `worker(item)` over items with a small pool. Returns { results, failures }.
 * Throws (after letting running items finish) once `maxErrorsInARow` consecutive items fail.
 */
export async function runPool(items, worker, { concurrency = 3, maxErrorsInARow = 10, onDone } = {}) {
  const results = [];
  const failures = [];
  let next = 0;
  let errorsInARow = 0;
  let stopped = null;

  async function lane() {
    while (!stopped && next < items.length) {
      const index = next;
      next += 1;
      try {
        const value = await worker(items[index], index);
        results[index] = value;
        errorsInARow = 0;
        onDone?.({ index, item: items[index], value });
      } catch (err) {
        failures.push({ index, item: items[index], error: err.message });
        errorsInARow += 1;
        onDone?.({ index, item: items[index], error: err });
        if (errorsInARow >= maxErrorsInARow) stopped = err;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, lane));
  if (stopped) throw new Error(`Stopped after ${maxErrorsInARow} errors in a row. Last: ${stopped.message}`);
  return { results, failures };
}
