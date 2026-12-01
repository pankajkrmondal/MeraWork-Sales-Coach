/** Provider (HTTP) failure. retryable = 408, 429 or 5xx, or a network/timeout error. */
export class ProviderError extends Error {
  constructor(message, { status = 0, body = '' } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.body = body;
    this.retryable = status === 0 || status === 408 || status === 429 || status >= 500;
  }
}

/** The model output failed JSON parsing or schema validation, or was cut off. */
export class InvalidOutputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidOutputError';
  }
}

/** The model declined to answer. Never retried on another model. */
export class RefusedError extends Error {
  constructor(message = 'The AI declined this request.') {
    super(message);
    this.name = 'RefusedError';
    this.statusCode = 422;
    this.isOperational = true;
  }
}

/** A spending cap was reached. Shown to users as a friendly message. */
export class BudgetExceededError extends Error {
  constructor(message = 'AI features are paused for today because the spending limit was reached. Please try again tomorrow.') {
    super(message);
    this.name = 'BudgetExceededError';
    this.statusCode = 503;
    this.isOperational = true;
  }
}
