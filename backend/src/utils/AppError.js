/** Operational error with an HTTP status; the error handler shows its message to the client. */
export default class AppError extends Error {
  constructor(message, statusCode = 500, code = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
  }
}
