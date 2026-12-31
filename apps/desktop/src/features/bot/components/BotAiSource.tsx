import { useEffect, useState } from "react";
import { RefreshCw, Settings2 } from "lucide-react";
import { botIpc, type BotAiService, type BotConfig } from "../../../infrastructure/ipc/bot";
import type { ProfileRow } from "../../../infrastructure/ipc/profiles";
import { botAiOwner, sameBotService } from "../domain/botHelpers";

export function useBotAiService(config: BotConfig, settingsOpen: boolean) {
  const [snapshot, setSnapshot] = useState<BotAiService | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const profileKey = config.profileKey;
  const sourceKey = botAiOwner(config);
  useEffect(() => {
    let current = true;
    setSnapshot(null);
    if (!profileKey || settingsOpen || !botIpc.available()) return;
    void botIpc
      .aiService()
      .then((result) => {
        if (current) setSnapshot(result);
      })
      .catch(() => {
        if (current) {
          setSnapshot({
            profileKey,
            sourceKey,
            backend: null,
            model: null,
            error: "Không đọc được cấu hình AI.",
          });
        }
      });
    return () => {
      current = false;
    };
  }, [profileKey, sourceKey, settingsOpen, retryTick]);

  const service = snapshot && sameBotService(config, snapshot) ? snapshot : null;
  return { service, retry: () => setRetryTick((n) => n + 1) };
}

const backends: Record<string, string> = {
  antigravity: "Antigravity",
  cloud_api: "Cloud API",
  zeroclaw: "ZeroClaw",
};

type Props = {
  config: BotConfig;
  service: BotAiService | null;
  onRetryService: () => void;
  profiles: ProfileRow[];
  saving: boolean;
  onSaveConfig: (next: BotConfig) => Promise<boolean>;
  onOpenAiSettings: () => void;
};

export function BotAiSource({
  config,
  service,
  onRetryService,
  profiles,
  saving,
  onSaveConfig,
  onOpenAiSettings,
}: Props) {
  if (!config.profileKey) return null;
  const owner = profiles.find((p) => p.key === config.profileKey);
  const source = profiles.find((p) => p.key === botAiOwner(config));
  const primary = profiles.find((p) => p.active && p.key !== config.profileKey);
  const available = profiles.filter((p) => p.key !== config.profileKey && p.signedIn);
  const sourceName = source?.name || source?.label || "Tài khoản không khả dụng";
  const backend = service?.backend ? (backends[service.backend] ?? service.backend) : "";

  const extraErrorHint =
    service?.error && source && !source.active
      ? primary && !config.aiSourceKey
        ? ` Gợi ý: Chọn "Dùng chung AI của ${primary.name || primary.label || primary.key}" ngay phía trên nếu bạn đã cấu hình AI ở tài khoản chính.`
        : service.error.includes("chuyển sang")
          ? ""
          : ` Hãy chuyển sang ${sourceName} để kiểm tra cài đặt.`
      : "";

  return (
    <div className="space-y-2 rounded-xl p-3 text-xs" style={{ background: "var(--bg-sidebar)" }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor="bot-ai-source" className="font-semibold">
          Tài khoản cung cấp AI
        </label>
        <div className="flex items-center gap-2.5">
          {service?.error && (
            <button
              type="button"
              onClick={onRetryService}
              className="inline-flex items-center gap-1 font-medium hover:underline"
              style={{ color: "var(--text-secondary)" }}
            >
              <RefreshCw size={12} /> Kiểm tra lại
            </button>
          )}
          {source?.active && (
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="inline-flex items-center gap-1 font-medium hover:underline"
              style={{ color: "var(--accent)" }}
            >
              <Settings2 size={13} /> Cài đặt Trợ lý AI
            </button>
          )}
        </div>
      </div>
      <select
        id="bot-ai-source"
        data-testid="bot-ai-source"
        value={config.aiSourceKey || ""}
        className="w-full rounded-lg px-3 py-2 outline-none disabled:opacity-55"
        style={{
          background: "var(--bg-input)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-subtle)",
        }}
        disabled={saving || config.enabled || (available.length === 0 && !config.aiSourceKey)}
        onChange={(e) => void onSaveConfig({ ...config, aiSourceKey: e.currentTarget.value })}
      >
        <option value="">AI riêng của {owner?.name || "tài khoản Bot"}</option>
        {config.aiSourceKey && !available.some((p) => p.key === config.aiSourceKey) && (
          <option disabled value={config.aiSourceKey}>
            Nguồn AI không khả dụng
          </option>
        )}
        {available.map((p) => (
          <option key={p.key} value={p.key}>
            Dùng chung AI của {p.name || p.label || p.key}
          </option>
        ))}
      </select>
      <div
        role="status"
        className="leading-relaxed"
        style={{ color: service?.error ? "var(--danger-text)" : "var(--text-secondary)" }}
      >
        {!service ? (
          "Đang đọc cấu hình AI…"
        ) : service.error ? (
          <>
            {service.error}
            {extraErrorHint}
          </>
        ) : (
          <>
            <strong>{sourceName}</strong> · {backend} · {service.model || "Mô hình mặc định"} · Đã cấu hình
          </>
        )}
      </div>
      <p className="leading-relaxed" style={{ color: "var(--text-secondary)" }}>
        {config.enabled
          ? "Tắt Bot trước khi đổi nguồn AI."
          : "Đổi nguồn AI sẽ xóa nháp đang chờ và đặt lại hai lựa chọn mô hình."}
        {config.aiSourceKey &&
          " Yêu cầu AI dùng hạn mức của " +
            sourceName +
            ". Tin nhắn vẫn do " +
            (owner?.name || "tài khoản Bot") +
            " gửi."}
      </p>
    </div>
  );
}
