import type { Route } from "./parallel.ts";

export function insideChat(
  position: { x: number; y: number } | undefined,
  rect: { left: number; top: number; right: number; bottom: number } | undefined,
  pixelRatio: number,
) {
  // Tauri reports physical pixels. DOM rectangles use CSS pixels.
  if (!position || !rect || !(pixelRatio > 0)) return false;
  const x = position.x / pixelRatio, y = position.y / pixelRatio;
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

type Progress = { total: number; done: number; failed: boolean };

// One queue for each conversation, owned by the unlocked session.
export class InboxTransfers {
  private pasted = new Map<string, File>();
  image(path: string) { return this.pasted.get(path); }
  paste(id: string, file: File) {
    if (this.busy(id)) return;
    const path = URL.createObjectURL(file);
    this.pasted.set(path, file);
    this.stage(id, [path]);
  }
  private release(path: string) {
    if (this.pasted.delete(path)) URL.revokeObjectURL(path);
  }
  private attachments = new Map<string, readonly string[]>();
  files(id: string) { return this.attachments.get(id); }
  stage(id: string, paths: string[]) {
    if (this.busy(id)) return;
    const next = [...new Set([...(this.files(id) ?? []), ...paths.filter(Boolean)])];
    if (!next.length) return;
    this.attachments.set(id, next);
    this.update(id);
  }
  remove(id: string, path: string) {
    if (this.busy(id)) return;
    if (!this.files(id)?.includes(path)) return;
    this.release(path);
    const rest = this.files(id)?.filter(x => x !== path);
    if (rest?.length) this.attachments.set(id, rest);
    else this.attachments.delete(id);
    this.update(id);
  }
  private busy(id: string) {
    const job = this.get(id);
    return job && !job.failed;
  }
  private jobs = new Map<string, Progress>();
  private listeners = new Set<() => void>();
  private version = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  get(id: string) { return this.jobs.get(id); }
  clear(id: string) {
    if (this.jobs.get(id)?.failed) this.update(id);
  }
  private update(id: string, progress?: Progress) {
    if (progress) this.jobs.set(id, progress);
    else this.jobs.delete(id);
    this.listeners.forEach(fn => fn());
  }
  cancelAll() {
    this.version++;
    this.jobs.clear();
    this.attachments.clear();
    for (const path of this.pasted.keys()) this.release(path);
    this.listeners.forEach(fn => fn());
  }
  async send(id: string, route: Route, paths: string[],
    submit: (route: Route, path: string) => Promise<unknown>) {
    const pending = this.jobs.get(id);
    if (!paths.length || (pending && !pending.failed)) return;
    const version = this.version;
    const destination = { ...route };
    const total = paths.length;
    let done = 0;
    for (const path of paths) {
      if (version !== this.version) return;
      this.update(id, { total, done, failed: false });
      try {
        await submit(destination, path);
        if (version !== this.version) return;
        this.release(path);
        const rest = this.files(id)?.filter(x => x !== path);
        if (rest?.length) this.attachments.set(id, rest);
        else this.attachments.delete(id);
        done++;
      } catch {
        if (version === this.version) this.update(id, { total, done, failed: true });
        return;
      }
    }
    if (version === this.version) this.update(id);
  }
}

// Budget the maximum UTF-16 payload of cached data URLs, independently of
// decoded browser images. Count both thumbnails and full-size previews.
export class InboxImageCache {
  private entries = new Map<string, string>();
  private bytes = 0;
  private budget: number;
  constructor(budget = 32 * 1024 * 1024) { this.budget = budget; }

  clear() {
    this.entries.clear();
    this.bytes = 0;
  }
  has(key: string) { return this.entries.has(key); }
  get(key: string) { return this.entries.get(key); }
  private remove(key: string) {
    this.bytes -= (this.entries.get(key)?.length ?? 0) * 2;
    this.entries.delete(key);
  }
  set(key: string, value: string) {
    this.remove(key);
    const size = value.length * 2;
    if (size > this.budget) return;
    while (this.entries.size >= 240 || this.bytes + size > this.budget) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
    this.entries.set(key, value);
    this.bytes += size;
  }
}
