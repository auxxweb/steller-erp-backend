class AppError extends Error {
  constructor(message, statusCode = 500, errors = null) {
    super(message);
    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    this.isOperational = true;
    this.errors = errors;
    /** Optional structured data for the client (e.g. prebookHolds on availability conflicts). */
    this.details = null;
    Error.captureStackTrace(this, this.constructor);
  }
}

export default AppError;
