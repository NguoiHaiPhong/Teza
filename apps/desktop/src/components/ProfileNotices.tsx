import { useEffect, useRef, useState } from "react";
import { ArrowRightLeft, X } from "lucide-react";
import { useI18n } from "../i18n";
import { profilesIpc, type ProfileRow } from "../infrastructure/ipc/profiles";
import type { NotificationPrefs } from "../types";
import { openInbox } from "./parallel/launcher";
import { showDesktopNotification } from "../utils/notify";

type Props = { openThread: (id: string) => void; prefs: NotificationPrefs };

export function ProfileNotices({ openThread, prefs }: Props) {
  const { t } = useI18n();
  const [notices, setNotices] = useState<ProfileRow[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const last = useRef(new Map<string, number>());
  const lastToast = useRef(0);
  const destination = useRef<Promise<string | null> | null>(null);

  useEffect(() => {
    if (!profilesIpc.available()) return;
    let live = true;
    destination.current ??= profilesIpc.destination();
    const pending = destination.current;
    void pending.then((tid) => {
      if (!live || destination.current !== pending) return;
      destination.current = null;
      if (tid) openThread(tid);
    }).catch(() => { destination.current = null; });
    return () => { live = false; };
  }, [openThread]);

  useEffect(() => {
    if (!profilesIpc.available() || !prefs.enabled) return;
    let live = true;
    let timer: number | undefined;
    const refresh = async () => {
      try {
        const rows = await profilesIpc.list();
        if (!live) return;
        for (const row of rows) {
          if (row.active || !row.background || !row.signedIn || row.notice <= (last.current.get(row.key) ?? 0)) continue;
          last.current.set(row.key, row.notice);
          setNotices((prev) => [row, ...prev.filter((n) => n.key !== row.key)]);
          if (!document.hasFocus() && Date.now() - lastToast.current > 4000) {
            lastToast.current = Date.now();
            void showDesktopNotification("Teza", t("profilesNewMessage"));
          }
        }
      } catch { /* Locked or signing out. */ }
    };
    const subscription = profilesIpc.onMessage(() => {
      if (!live || timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; void refresh(); }, 150);
    });
    void subscription.then(refresh).catch(() => undefined);
    return () => {
      live = false;
      window.clearTimeout(timer);
      void subscription.then((off) => off()).catch(() => undefined);
    };
  }, [prefs.enabled, t]);

  if (!prefs.enabled || !notices.length) return null;
  const current = notices[0];
  const dismiss = () => {
    setNotices((prev) => prev.filter((row) => row.key !== current.key));
    setError("");
  };
  async function quick() {
    if (busy) return;
    setBusy(true);
    try {
      const destination = await profilesIpc.resolveNotice(current.key, current.notice);
      openInbox({ key: current.key, ...destination });
      setNotices(prev => prev.filter(n => n.key !== current.key || n.notice !== current.notice));
      setError("");
    } catch {
      setError(t("parallelLocked"));
    } finally {
      setBusy(false);
    }
  }
  async function activate() {
    if (busy) return;
    setBusy(true);
    try {
      await profilesIpc.activate(current.key, {
        direct: prefs.enabled && prefs.notifyDirect,
        group: prefs.enabled && prefs.notifyGroup,
      }, current.notice);
    } catch (e) {
      setBusy(false);
      setError(String(e));
    }
  }
  return (
    <aside aria-live="polite" className="flex shrink-0 items-center gap-3 px-4 py-2 text-sm"
      style={{ color: "var(--text-primary)", background: "var(--bg-sidebar)", borderBottom: "1px solid var(--border-subtle)" }}>
      <ArrowRightLeft size={16} />
      <span className="min-w-0 flex-1 truncate">{error || t("profilesNewMessage")} · <b>{current.name || t("profilesTitle")}</b></span>
      <button type="button" disabled={busy} className="shrink-0 font-medium" style={{ color: "var(--accent)" }}
        onClick={() => void quick()}>{t("parallelQuick")}</button>
      <button type="button" disabled={busy} className="shrink-0 font-medium" style={{ color: "var(--accent)" }}
        title={t("profilesReopenBg")} onClick={() => void activate()}>{t(busy ? "profilesPending" : "profilesSwitch")}</button>
      <button type="button" disabled={busy} aria-label={t("close")} onClick={dismiss}><X size={16}/></button>
    </aside>
  );
}
