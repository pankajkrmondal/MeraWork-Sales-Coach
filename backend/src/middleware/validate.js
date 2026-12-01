import AppError from '../utils/AppError.js';

/** Validates req.body (or req.query) with a zod schema and replaces it with the parsed value. */
export function validate(schema, where = 'body') {
  return (req, res, next) => {
    const result = schema.safeParse(req[where]);
    if (!result.success) {
      const err = new AppError('Please check the highlighted fields.', 400);
      err.details = result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
      return next(err);
    }
    if (where === 'body') req.body = result.data;
    else req.validated = result.data;
    return next();
  };
}
