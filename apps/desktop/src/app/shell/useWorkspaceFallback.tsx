import { RefreshCw } from "lucide-react";

export function useWorkspaceFallback() {
  const webAppStageFallback = (
    <div
      className="relative z-10 flex min-w-0 flex-1 items-center justify-center"
      style={{ background: "var(--bg-stage)", color: "var(--text-secondary)" }}
    >
      <RefreshCw className="h-5 w-5 animate-spin opacity-60" />
    </div>
  );

  return {
    webAppStageFallback,
  };
}

export type WorkspaceFallbackModel = ReturnType<typeof useWorkspaceFallback>;
