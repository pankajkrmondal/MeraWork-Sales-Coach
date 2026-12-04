/**
 * Learner roleplay (doc 08 section 2, doc 09 phase 5). Runs after
 * authenticate + requireActive, so pending sign-ups cannot use it.
 */
import catchAsync from '../utils/catchAsync.js';
import logger from '../config/logger.js';
import * as roleplay from '../services/roleplay/roleplay.service.js';

export const hub = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await roleplay.roleplayHub(req.user, req.params.programId)) });
});

export const createPersona = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await roleplay.createPracticePersona(req.user, req.params.programId, req.body)) });
});

export const startSession = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await roleplay.startSession(req.user, req.body)) });
});

export const getSession = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await roleplay.getSession(req.user, req.params.sessionId)) });
});

export const finishSession = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await roleplay.finishSession(req.user, req.params.sessionId)) });
});

/** Scorecard of a call; starts scoring a finished, unscored call of one's own. */
export const getEvaluation = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await roleplay.getEvaluation(req.user, req.params.sessionId)) });
});

export const rescore = catchAsync(async (req, res) => {
  res.status(202).json({ success: true, ...(await roleplay.rescore(req.user, req.params.sessionId)) });
});

/**
 * Streams the buyer's reply as server-sent events:
 *   delta { text }            pieces of the reply (the state line is never sent)
 *   done  { turn, session }   after both messages are saved
 *   error { message }         on failure (nothing saved, nothing counted)
 */
export const sendTurn = async (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const abort = new AbortController();
  res.on('close', () => abort.abort());

  try {
    const result = await roleplay.sendTurn({
      user: req.user,
      sessionId: req.params.sessionId,
      text: req.body.text,
      signal: abort.signal,
      onDelta: (text) => send('delta', { text }),
    });
    send('done', result);
  } catch (err) {
    if (!abort.signal.aborted) {
      const known = err.isOperational || err.statusCode;
      if (!known) logger.error('Roleplay turn failed', { error: err.message, stack: err.stack });
      send('error', { message: known ? err.message : 'The buyer could not reply just now. Please send your message again.' });
    }
  } finally {
    res.end();
  }
};
