export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export async function collectAll<T>(
  fetchPage: (cursor: string | null) => Promise<Page<T>>,
  maxPages: number,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await fetchPage(cursor);
    items.push(...result.items);
    if (result.nextCursor === null) return items;
    cursor = result.nextCursor;
  }
  throw new Error(`pagination exceeded ${maxPages} pages`);
}
