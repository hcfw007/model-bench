export class TimeoutError extends Error {
  override readonly name = 'TimeoutError';
}

export class ProfileLoadError extends Error {
  override readonly name = 'ProfileLoadError';
  readonly userId: string;

  constructor(userId: string, options: ErrorOptions) {
    super(`profile ${userId} could not be loaded`, options);
    this.userId = userId;
  }
}

export function isTimeout(error: unknown): error is TimeoutError {
  return error instanceof TimeoutError;
}
