// Retain estimates only. Never retain a message, its text or a DOM node.
export function createTimelineMeasurements() {
  const recent = new Map<string, Map<string, number>>();
  return {
    open(id: string | null) {
      if (!id) return new Map<string, number>();
      const rows = recent.get(id) ?? new Map<string, number>();
      recent.delete(id);
      recent.set(id, rows);
      if (recent.size > 10) recent.delete(recent.keys().next().value!);
      return rows;
    },
  };
}

export function recordHeight(rows: Map<string, number>, key: string, height: number) {
  rows.delete(key);
  rows.set(key, height);
  if (rows.size > 256) rows.delete(rows.keys().next().value!);
}

// A same-ID edit with the same length can wrap differently.
export function layoutFingerprint(text: string) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash, 31) + text.charCodeAt(i) | 0;
  return hash;
}
