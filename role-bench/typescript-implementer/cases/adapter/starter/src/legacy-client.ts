export interface LegacyRow {
  readonly item_id: string;
  readonly title: string;
  /** Unix time in seconds as a decimal string, for example "1700000000" or "1700000000.25". */
  readonly modified: string;
  /** Comma-separated labels, for example "red, blue". */
  readonly tag_csv: string;
}

export interface LegacyPage {
  readonly rows: readonly LegacyRow[];
  /** Token for the next page. An empty string means there are no more pages. */
  readonly next: string;
}

/**
 * The old callback convention puts the result first and the error second.
 * On failure `error` is set; `page` must then be ignored even if it is not null.
 * The callback may run synchronously before `fetchPage` returns, and a faulty
 * server stack may invoke it more than once: only the first invocation counts.
 */
export type LegacyCallback = (page: LegacyPage | null, error: Error | null) => void;

export interface LegacyClient {
  /** Pass an empty string for the first page, then the previous page's `next`. */
  fetchPage(token: string, done: LegacyCallback): void;
}
