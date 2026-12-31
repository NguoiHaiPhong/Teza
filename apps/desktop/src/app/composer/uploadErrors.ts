

export function isUploadCancelledError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  return raw.toLowerCase().includes("đã hủy tải tệp lên");
}

export function isRestrictedExtensionError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const lower = raw.toLowerCase();
  return (
    lower.includes("không hỗ trợ gửi trực tiếp") ||
    lower.includes("không được hỗ trợ gửi trực tiếp") ||
    lower.includes("định dạng .")
  );
}
