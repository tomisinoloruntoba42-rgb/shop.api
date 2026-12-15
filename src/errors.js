// Throw this for expected problems (bad input, out of stock...). The message is shown to the client.
class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = { AppError };
