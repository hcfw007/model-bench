import type { SyncedItem } from './item.ts';
import type { ModernClient, ModernEntry } from './modern-client.ts';

function normalizeLabels(labels: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const label of labels) {
    const trimmed = label.trim();
    if (trimmed.length > 0) unique.add(trimmed);
  }
  return [...unique];
}

function toItem(entry: ModernEntry): SyncedItem | null {
  const name = entry.name.trim();
  if (entry.id.length === 0 || name.length === 0) return null;
  if (!Number.isFinite(entry.updatedAtMs) || entry.updatedAtMs < 0) return null;
  return { id: entry.id, name, updatedAt: entry.updatedAtMs, labels: normalizeLabels(entry.labels) };
}

function keepLatest(latestById: Map<string, SyncedItem>, item: SyncedItem): void {
  const existing = latestById.get(item.id);
  // On equal timestamps the item fetched later wins.
  if (existing === undefined || item.updatedAt >= existing.updatedAt) {
    latestById.set(item.id, item);
  }
}

function compareItems(left: SyncedItem, right: SyncedItem): number {
  if (left.updatedAt !== right.updatedAt) return right.updatedAt - left.updatedAt;
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

/** Reference implementation: the behavior every adapter must match. */
export async function syncFromModern(client: ModernClient): Promise<SyncedItem[]> {
  const latestById = new Map<string, SyncedItem>();
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    const page = await client.listEntries(cursor);
    for (const entry of page.entries) {
      const item = toItem(entry);
      if (item !== null) keepLatest(latestById, item);
    }
    const next = page.nextCursor;
    if (next === null) break;
    if (seenCursors.has(next)) throw new Error(`cursor repeated: ${next}`);
    seenCursors.add(next);
    cursor = next;
  }
  return [...latestById.values()].sort(compareItems);
}
