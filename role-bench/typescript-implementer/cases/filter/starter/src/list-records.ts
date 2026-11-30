import type { RecordItem, RecordSource, UpstreamQuery } from './upstream.ts';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export interface ListRecordsRequest {
  readonly page?: number;
  readonly pageSize?: number;
}

export interface ListRecordsResponse {
  readonly items: readonly RecordItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly hasMore: boolean;
}

function normalizePage(page: number | undefined): number {
  if (page === undefined || !Number.isFinite(page)) return 1;
  return Math.max(1, Math.floor(page));
}

function normalizePageSize(pageSize: number | undefined): number {
  if (pageSize === undefined || !Number.isFinite(pageSize)) return DEFAULT_PAGE_SIZE;
  return Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(pageSize)));
}

export async function listRecords(
  source: RecordSource,
  request: ListRecordsRequest = {},
): Promise<ListRecordsResponse> {
  const query: UpstreamQuery = {
    page: normalizePage(request.page),
    pageSize: normalizePageSize(request.pageSize),
  };
  const result = await source.fetchRecords(query);
  return {
    items: result.items,
    total: result.total,
    page: query.page,
    pageSize: query.pageSize,
    hasMore: query.page * query.pageSize < result.total,
  };
}
