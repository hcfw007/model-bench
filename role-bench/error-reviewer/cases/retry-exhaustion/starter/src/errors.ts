/** The only error type the runner may retry. */
export class TransientError extends Error {
  override readonly name = 'TransientError';
}

/** Rejection value of runJob once a job is given up. */
export class JobFailedError extends Error {
  override readonly name = 'JobFailedError';
  readonly jobId: string;

  constructor(jobId: string, options: ErrorOptions) {
    super(`job ${jobId} failed`, options);
    this.jobId = jobId;
  }
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
