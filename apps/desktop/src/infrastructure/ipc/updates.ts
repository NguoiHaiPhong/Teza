import { listen, type EventCallback } from "@tauri-apps/api/event";

interface UpdateProgress {
  event: string;
  total?: number | null;
  chunk?: number;
}

export function onUpdateProgress(handler: EventCallback<UpdateProgress>) {
  return listen<UpdateProgress>("core://update-progress", handler);
}
