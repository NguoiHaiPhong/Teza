import { useEffect, useRef, useState } from "react";
import { ArrowRightLeft, X } from "lucide-react";
import { useI18n } from "../i18n";
import { profilesIpc, type ProfileRow } from "../infrastructure/ipc/profiles";
import type { NotificationPrefs } from "../types";
import { openInbox } from "./parallel/launcher";
import { showDesktopNotification } from "../utils/notify";

type Props = { openThread: (id: string) => void; prefs: NotificationPrefs; locked?: boolean };

export function ProfileNotices({ openThread, prefs, locked = false }: Props) {
  const { t } = useI18n();
  const [notices, setNotices] = useState<ProfileRow[]>([]);
  const [errorState, setErrorState] = useState<{ scope: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const last = useRef(new Map<string, number>());
  const lastToast = useRef(0);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const destination = useRef<Promise<string | null> | null>(null);
  const [wake, setWake] = useState(0);
  useEffect(() => {
    if (!profilesIpc.available() || locked) return;
    let alive = true;
    const stop = profilesIpc.onWorkspaceThread(() => {
      if (alive) {
        destination.current = null;
        setWake(n => n + 1);
      }
    });
    return () => {
      alive = false;
      void stop.then(fn => fn()).catch(() => undefined);
    };
  }, [locked]);

  useEffect(() => {
    if (locked || !profilesIpc.available()) return;
    let live = true;
    destination.current ??= profilesIpc.destination();
    const pending = destination.current;
    void pending.then((tid) => {
      if (!live || destination.current !== pending) return;
      destination.current = null;
      if (tid) openThread(tid);
    }).catch(() => { destination.current = null; });
    return () => { live = false; };
  }, [openThread, locked, wake]);

  useEffect(() => {
    if (!profilesIpc.available() || !prefs.enabled) return;
    let live = true;
    let timer: number | undefined;
    const refresh = async () => {
      if (lockedRef.current) return;
      try {
        const rows = await profilesIpc.list();
        if (!live || lockedRef.current) return;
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
      if (!live || lockedRef.current || timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; void refresh(); }, 150);
    });
    if (!locked) {
      void subscription.then(refresh).catch(() => undefined);
    }
    return () => {
      live = false;
      window.clearTimeout(timer);
      void subscription.then((off) => off()).catch(() => undefined);
    };
  }, [prefs.enabled, locked, t]);

  if (locked || !prefs.enabled || !notices.length) return null;
  const current = notices[0];
  const scope = `${current.key}:${current.notice}`;
  const error = errorState?.scope === scope ? errorState.message : "";
  const dismiss = () => {
    setNotices((prev) => prev.filter((row) => row.key !== current.key));
    setErrorState(null);
  };
  async function quick() {
    if (busy) return;
    setBusy(true);
    try {
      const destination = await profilesIpc.resolveNotice(current.key, current.notice);
      openInbox({ key: current.key, ...destination });
      setNotices(prev => prev.filter(n => n.key !== current.key || n.notice !== current.notice));
      setErrorState(null);
    } catch {
      setErrorState({ scope, message: t("parallelLocked") });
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
      setErrorState({ scope, message: String(e) });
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
