import { useEffect, useRef, useState } from "react";
import { ArrowRightLeft, Check, ChevronRight, LayoutGrid, Trash2, UserPlus, UsersRound, X } from "lucide-react";
import { profilesIpc, type ProfileRow } from "../infrastructure/ipc/profiles";
import { loadNotifyPrefs } from "../utils/notifyPrefs";
import { openInbox } from "./parallel/launcher";
import { ThreadAvatar as BaseThreadAvatar } from "./ThreadAvatar";
import { useI18n } from "../i18n";

type Action = { kind: "add" } | { kind: "switch" | "forget"; row: ProfileRow };

export function ProfileSwitcher({ login = false, onQuick }: { login?: boolean; onQuick?: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button" data-testid="profiles-open" aria-haspopup="dialog"
        className={login
          ? "hover-menu inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium"
          : "hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left font-medium"}
        style={{ color: "var(--text-primary)" }}
        onClick={() => setOpen(true)}
      >
        <UsersRound className="h-4 w-4 shrink-0" />
        {t("profilesTitle")}
        {!login && <ChevronRight className="ml-auto h-4 w-4" />}
      </button>
      {open && <ProfileDialog onQuick={login ? undefined : onQuick} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ProfileDialog({ onClose, onQuick }: { onClose: () => void; onQuick?: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const liveRef = useRef(true);
  const [rows, setRows] = useState<ProfileRow[]>([]);
  const [choice, choose] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = rows.find((row) => row.active);
  const name = (row: ProfileRow) => row.name || t(row.home ? "profilesMain" : "profilesByQr");
  useEffect(() => {
    liveRef.current = true;
    const dialog = ref.current!;
    dialog.showModal();
    void profilesIpc.list().then((v) => { if (liveRef.current) setRows(v); })
      .catch((e) => { if (liveRef.current) setError(String(e)); });
    return () => { liveRef.current = false; dialog.close(); };
  }, []);
  async function background(enabled: boolean) {
    if (!profilesIpc.available()) { setError(t("profilesDemo")); return; }
    setBusy(true);
    setError("");
    try {
      await profilesIpc.background(enabled);
      const next = await profilesIpc.list();
      if (liveRef.current) setRows(next);
    } catch (e) {
      if (liveRef.current) setError(String(e));
    } finally {
      if (liveRef.current) setBusy(false);
    }
  }
  async function confirm() {
    if (!choice || busy) return;
    setError("");
    if (!profilesIpc.available()) { setError(t("profilesDemo")); return; }
    setBusy(true);
    try {
      if (choice.kind === "forget") {
        await profilesIpc.forget(choice.row.key);
        const next = await profilesIpc.list();
        if (!liveRef.current) return;
        setRows(next);
        choose(null);
        setBusy(false);
      } else {
        const prefs = loadNotifyPrefs();
        await profilesIpc.activate(choice.kind === "add" ? null : choice.row.key, {
          direct: prefs.enabled && prefs.notifyDirect,
          group: prefs.enabled && prefs.notifyGroup,
        });
      }
    } catch (e) {
      if (liveRef.current) {
        setError(String(e));
        setBusy(false);
      }
    }
  }
  return (
    <dialog ref={ref} data-profile-dialog aria-label={t("profilesTitle")}
      className="m-auto max-h-[86vh] w-[min(390px,92vw)] overflow-y-auto rounded-2xl p-5 text-sm shadow-2xl backdrop:bg-black/50"
      style={{ color: "var(--text-primary)", background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (busy) return;
        if (choice) {
          choose(null);
          setError("");
          return;
        }
        onClose();
      }}>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold">{t("profilesTitle")}</h2>
        <button type="button" className="hover-menu rounded-lg p-2" aria-label={t("close")} disabled={busy} onClick={onClose}><X size={17}/></button>
      </div>
      {choice ? (
        <div className="space-y-4">
          <h3 className="break-words font-medium">{choice.kind === "add" ? t("profilesNew") : name(choice.row)}</h3>
          <p style={{ color: "var(--text-secondary)" }}>{t(choice.kind === "forget" ? "profilesKeep" : active?.background ? "profilesReopenBg" : "profilesReopen")}</p>
          <div className="flex justify-end gap-2">
            <button type="button" disabled={busy} className="hover-menu rounded-lg px-3 py-2" onClick={() => { choose(null); setError(""); }}>{t("cancel")}</button>
            <button type="button" data-testid="profiles-confirm" disabled={busy} onClick={() => void confirm()}
              className="rounded-lg px-3 py-2 font-medium disabled:opacity-60"
              style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}>
              {t(choice.kind === "forget" ? "profilesForget" : busy ? "profilesPending" : choice.kind === "add" ? "profilesByQr" : "profilesSwitch")}
            </button>
          </div>
        </div>
      ) : (
        <>
          {rows.map((row) => (
            <div key={row.key} className="flex items-center gap-1">
              <button type="button" disabled={row.active || busy} data-testid={"profiles-slot-" + row.key}
                className="hover-menu flex min-w-0 flex-1 items-center gap-3 rounded-xl p-3 text-left"
                onClick={() => choose({ kind: "switch", row })}>
                <BaseThreadAvatar
                  avatar={row.avatar}
                  title={name(row)}
                  kind="direct"
                  size="sm"
                  tezaStatus={null}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium">{name(row)}</span>
                    {row.label && (
                      <span
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}
                      >
                        {row.label}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                    {row.active && t("profilesCurrent")}{row.active && " · "}{t(!row.signedIn ? "profilesOffline" : row.active || !row.background ? "profilesSaved" : row.connected ? "profilesConnected" : "profilesConnecting")}
                  </span>
                </span>
                {row.active ? <Check size={16} color="var(--accent)" /> : <ArrowRightLeft size={16} />}
              </button>
              {onQuick && row.signedIn && (row.active || row.background) && (
                <button type="button" disabled={busy} className="hover-menu rounded-lg p-2 text-xs font-medium"
                  style={{ color: "var(--accent)" }} onClick={() => { onClose(); onQuick(); openInbox({ key: row.key }); }}>
                  {t("parallelQuick")}
                </button>
              )}
              {!row.active && !row.signedIn && !row.home && (
                <button type="button" disabled={busy} className="hover-menu rounded-lg p-2 disabled:opacity-50" title={t("profilesForget")}
                  aria-label={t("profilesForget") + " " + name(row)} onClick={() => choose({ kind: "forget", row })}><Trash2 size={16}/></button>
              )}
            </div>
          ))}
          {active?.signedIn && (
            <label className="my-2 flex cursor-pointer items-start gap-3 rounded-xl p-3" style={{ background: "var(--bg-sidebar)" }}>
              <input type="checkbox" data-testid="profiles-background" className="mt-1" style={{ accentColor: "var(--accent)" }}
                checked={active.background} disabled={busy} onChange={(e) => void background(e.currentTarget.checked)} />
              <span className="flex flex-col gap-1">
                <span className="font-medium">{t("profilesBg")}</span>
                <span className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>{t("profilesBgHint")}</span>
              </span>
            </label>
          )}
          <div className="mt-2 space-y-1">
            {onQuick && (
              <button
                type="button"
                disabled={busy}
                data-testid="profiles-open-dashboard"
                className="hover-menu flex w-full items-center gap-3 rounded-xl p-3 font-medium"
                style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)" }}
                onClick={() => {
                  onClose();
                  onQuick();
                  openInbox({ manage: true });
                }}
              >
                <LayoutGrid size={17} style={{ color: "var(--accent)" }} />
                <span>{t("parallelOpenDashboard")}</span>
                <ChevronRight size={15} className="ml-auto opacity-70" />
              </button>
            )}
            <button type="button" disabled={busy} data-testid="profiles-add" className="hover-menu flex w-full items-center gap-3 rounded-xl p-3 font-medium"
              style={{ color: "var(--accent)" }} onClick={() => choose({ kind: "add" })}>
              <UserPlus size={18} />{t("profilesNew")}
            </button>
          </div>
        </>
      )}
      {error && <p role="alert" className="mt-3 text-xs" style={{ color: "var(--danger-text)" }}>{error}</p>}
    </dialog>
  );
}
