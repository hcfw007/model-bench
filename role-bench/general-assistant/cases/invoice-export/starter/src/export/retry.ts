export async function withRetry<T>(
  operation: () => Promise<T>,
  attempts: number,
  isRetryable: (error: unknown) => boolean,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error: unknown) {
      lastError = error;
      if (!isRetryable(error)) break;
    }
  }
  throw lastError;
}
