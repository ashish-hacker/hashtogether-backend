export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }

}

export function isInvalidAuthError(error) {
  return [
    'auth/id-token-expired', 'auth/id-token-revoked', 'auth/argument-error',
    'auth/invalid-id-token', 'auth/user-disabled', 'auth/user-not-found',
  ].includes(error.code);
}
