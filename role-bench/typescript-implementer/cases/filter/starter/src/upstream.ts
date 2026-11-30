export type RecordStatus = 'open' | 'closed' | 'archived';

export interface RecordItem {
  readonly id: string;
  readonly title: string;
  readonly status: RecordStatus;
  readonly tags: readonly string[];
}

/**
 * Query accepted by the upstream record source.
 * A filter key that is present is applied, even when its value is empty,
 * so callers must omit keys they do not want to filter on.
 */
export interface UpstreamQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: RecordStatus;
  readonly tags?: readonly string[];
  readonly keyword?: string;
}

export interface UpstreamPage {
  readonly items: readonly RecordItem[];
  readonly total: number;
}

export interface RecordSource {
  fetchRecords(query: UpstreamQuery): Promise<UpstreamPage>;
}
