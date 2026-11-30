/** Normalized item produced by every adapter. */
export interface SyncedItem {
  readonly id: string;
  readonly name: string;
  /** Epoch milliseconds. */
  readonly updatedAt: number;
  readonly labels: readonly string[];
}
