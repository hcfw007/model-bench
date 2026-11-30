export interface ModernEntry {
  readonly id: string;
  readonly name: string;
  /** Epoch milliseconds. */
  readonly updatedAtMs: number;
  readonly labels: readonly string[];
}

export interface ModernPage {
  readonly entries: readonly ModernEntry[];
  /** `null` means there are no more pages. */
  readonly nextCursor: string | null;
}

export interface ModernClient {
  /** Pass `null` for the first page, then the previous page's `nextCursor`. */
  listEntries(cursor: string | null): Promise<ModernPage>;
}
