import type { SyncedItem } from './item.ts';
import type { LegacyClient } from './legacy-client.ts';

export function syncFromLegacy(client: LegacyClient): Promise<SyncedItem[]> {
  return new Promise<SyncedItem[]>((resolve, reject) => {
    client.fetchPage('', (page, error) => {
      if (error) {
        reject(error);
        return;
      }
      const rows = page?.rows ?? [];
      resolve(rows.map((row) => ({
        id: row.item_id,
        name: row.title,
        updatedAt: Number(row.modified),
        labels: row.tag_csv.split(','),
      })));
    });
  });
}
