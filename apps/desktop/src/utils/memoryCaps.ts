export const MAX_SERVER_MEDIA_STORE_THREADS = 32;
export const MAX_GROUP_MEMBERS_CACHE_THREADS = 100;
export const MAX_TRANSLATION_CACHE_ENTRIES = 2000;
export const TRAY_TRIM_GROUP_MEMBERS_MAX = 40;
export const TRAY_TRIM_TRANSLATION_MAX = 800;

export function setBoundedRecordEntry<V>(
  record: Record<string, V>,
  key: string,
  value: V,
  maxEntries: number,
): Record<string, V> {
  const cap = Math.max(1, Math.floor(maxEntries));
  const next: Record<string, V> = {};
  const keys = Object.keys(record).filter((k) => k !== key);
  const keepCount = Math.max(0, cap - 1);
  const start = Math.max(0, keys.length - keepCount);
  for (let i = start; i < keys.length; i += 1) {
    const k = keys[i];
    next[k] = record[k];
  }
  next[key] = value;
  return next;
}

export function enforceRecordCap<V>(
  record: Record<string, V>,
  maxEntries: number,
  keepKey?: string | null,
): Record<string, V> {
  const cap = Math.max(0, Math.floor(maxEntries));
  const keys = Object.keys(record);
  if (keys.length <= cap) {
    return record;
  }
  if (cap === 0) {
    return {};
  }
  const hasKeep = Boolean(keepKey && Object.prototype.hasOwnProperty.call(record, keepKey));
  const next: Record<string, V> = {};
  const otherKeys = hasKeep ? keys.filter((k) => k !== keepKey) : keys;
  const otherBudget = hasKeep ? Math.max(0, cap - 1) : cap;
  const start = Math.max(0, otherKeys.length - otherBudget);
  for (let i = start; i < otherKeys.length; i += 1) {
    const k = otherKeys[i];
    next[k] = record[k];
  }
  if (hasKeep && keepKey) {
    next[keepKey] = record[keepKey];
  }
  return next;
}

export function setBoundedMapEntry<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxEntries: number,
): void {
  const cap = Math.max(1, Math.floor(maxEntries));
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > cap) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function trimBoundedMap<K, V>(map: Map<K, V>, maxEntries: number): number {
  const cap = Math.max(0, Math.floor(maxEntries));
  let removed = 0;
  while (map.size > cap) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
    removed += 1;
  }
  return removed;
}
