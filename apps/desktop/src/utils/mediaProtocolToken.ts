let mediaProtocolToken: string | null = null;
let mediaProtocolTokenPromise: Promise<string | null> | null = null;

export function getCachedMediaProtocolToken(): string | null {
  return mediaProtocolToken;
}

export async function loadMediaProtocolToken(fetchToken: () => Promise<string>): Promise<string | null> {
  if (mediaProtocolToken) return mediaProtocolToken;
  if (mediaProtocolTokenPromise) return mediaProtocolTokenPromise;

  const pending = fetchToken()
    .then((token) => {
      const trimmed = typeof token === "string" ? token.trim() : "";
      if (trimmed) {
        mediaProtocolToken = trimmed;
        return trimmed;
      }
      mediaProtocolTokenPromise = null;
      return null;
    })
    .catch((err) => {
      console.warn(
        "[Teza media] Failed to fetch media protocol token:",
        err instanceof Error ? err.message : String(err),
      );
      mediaProtocolTokenPromise = null;
      return null;
    });

  mediaProtocolTokenPromise = pending;
  return pending;
}
