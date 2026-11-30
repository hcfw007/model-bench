export interface Job {
  readonly id: string;
  readonly payload: string;
}

export type JobStatus = 'retrying' | 'succeeded' | 'dead';

export interface JobRecord {
  readonly id: string;
  readonly status: JobStatus;
  readonly attempts: number;
  readonly lastError: string | null;
}

export interface JobStore {
  /** Overwrites the record for the job id. The last saved record is the job's final state. */
  save(record: JobRecord): Promise<void>;
}
