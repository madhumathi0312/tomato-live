export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}

export function errorHandler(err, req, res, next) {
  if (err.name === 'ZodError')
    err = new ApiError(400, 'VALIDATION_ERROR', 'Invalid input', err.issues);
  if (err.type === 'entity.parse.failed')
    err = new ApiError(400, 'INVALID_JSON', 'Body is not valid JSON');
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({
    error: {
      code: err.code || 'INTERNAL_ERROR',
      message: status === 500 ? 'Something went wrong' : err.message,
      details: err.details,
    },
  });
}
