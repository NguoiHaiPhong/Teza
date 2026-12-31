import { useEffect, useRef, useState } from "react";
import { bridge } from "../../bridge";
import { useI18n } from "../../i18n";
import type {
    ZaloPrivacySettingsDto
} from "../../types";

import type { SettingsModalProps } from "./types";

interface Options {
  authed: Exclude<SettingsModalProps["authed"], undefined>;
  mountedRef: React.RefObject<boolean>;
  open: SettingsModalProps["open"];
  zaloPrivacySubTabActive: boolean;
}

export function useSecuritySettings({
  authed, mountedRef, open, zaloPrivacySubTabActive,
}: Options) {
  const { t } = useI18n();
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pinBusy, setPinBusy] = useState(false);
  const [pinFeedback, setPinFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmResetHiddenPin, setConfirmResetHiddenPin] = useState(false);
  const [resettingHiddenPin, setResettingHiddenPin] = useState(false);

  const [zaloPrivacy, setZaloPrivacy] = useState<ZaloPrivacySettingsDto | null>(null);
  const [zaloPrivacyLoading, setZaloPrivacyLoading] = useState(false);
  const [zaloPrivacyError, setZaloPrivacyError] = useState<string | null>(null);
  const [zaloPrivacySavingKeys, setZaloPrivacySavingKeys] = useState<Record<string, boolean>>({});
  const [zaloPrivacySavedKey, setZaloPrivacySavedKey] = useState<string | null>(null);
  const zaloPrivacyReqSeqRef = useRef(0);
  const zaloPrivacySavedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (zaloPrivacySavedTimerRef.current !== null) {
        window.clearTimeout(zaloPrivacySavedTimerRef.current);
        zaloPrivacySavedTimerRef.current = null;
      }
    };
  }, []);

  const loadZaloPrivacy = () => {
    if (!authed) return;
    const seq = ++zaloPrivacyReqSeqRef.current;
    setZaloPrivacyLoading(true);
    setZaloPrivacyError(null);
    void bridge
      .privacySettingsGet()
      .then((res) => {
        if (!mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacy(res);
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacyError(
          String(err).replace(/^Error:\s*/i, "").trim() || t("zaloPrivacyLoadError"),
        );
      })
      .finally(() => {
        if (!mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacyLoading(false);
      });
  };

  useEffect(() => {
    if (!open || !zaloPrivacySubTabActive || !authed) {
      if (!open) {
        setZaloPrivacyError(null);
        setZaloPrivacySavingKeys({});
        setZaloPrivacySavedKey(null);
      }
      return;
    }
    let cancelled = false;
    let unlistenPrivacy: (() => void) | null = null;
    const seq = ++zaloPrivacyReqSeqRef.current;
    setZaloPrivacyLoading(true);
    setZaloPrivacyError(null);
    void bridge
      .privacySettingsGet()
      .then((res) => {
        if (cancelled || !mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacy(res);
      })
      .catch((err) => {
        if (cancelled || !mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacyError(
          String(err).replace(/^Error:\s*/i, "").trim() || t("zaloPrivacyLoadError"),
        );
      })
      .finally(() => {
        if (cancelled || !mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacyLoading(false);
      });

    void bridge
      .onPrivacySettingsUpdated((updated) => {
        if (cancelled || !mountedRef.current) return;
        setZaloPrivacy(updated);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenPrivacy = fn;
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unlistenPrivacy?.();
    };
  }, [open, zaloPrivacySubTabActive, authed, t]);

  const handleUpdateZaloPrivacy = async (
    key: Exclude<keyof ZaloPrivacySettingsDto, "raw">,
    value: number,
  ) => {
    if (!authed || !zaloPrivacy || zaloPrivacySavingKeys[key]) return;
    const prevKeyVal = zaloPrivacy[key];
    setZaloPrivacyError(null);
    setZaloPrivacy((cur) =>
      cur
        ? {
            ...cur,
            [key]: value,
            raw: { ...cur.raw, [key]: value },
          }
        : cur,
    );
    setZaloPrivacySavingKeys((prev) => ({ ...prev, [key]: true }));
    try {
      const updated = await bridge.privacySettingsUpdate(key, value);
      if (!mountedRef.current) return;
      setZaloPrivacy((cur) => {
        if (!cur) return updated;
        return {
          ...cur,
          [key]: updated[key] ?? value,
          raw: {
            ...updated.raw,
            ...cur.raw,
            [key]: updated.raw?.[key] ?? value,
          },
        };
      });
      setZaloPrivacySavedKey(key);
      if (zaloPrivacySavedTimerRef.current !== null) {
        window.clearTimeout(zaloPrivacySavedTimerRef.current);
      }
      zaloPrivacySavedTimerRef.current = window.setTimeout(() => {
        zaloPrivacySavedTimerRef.current = null;
        if (mountedRef.current) setZaloPrivacySavedKey(null);
      }, 1800);
    } catch (err) {
      if (!mountedRef.current) return;
      setZaloPrivacy((cur) =>
        cur
          ? {
              ...cur,
              [key]: prevKeyVal,
              raw: { ...cur.raw, [key]: prevKeyVal },
            }
          : cur,
      );
      setZaloPrivacyError(
        String(err).replace(/^Error:\s*/i, "").trim() || t("zaloPrivacyLoadError"),
      );
    } finally {
      if (mountedRef.current) {
        setZaloPrivacySavingKeys((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    }
  };

  return {
    setCurrentPin, setNewPin, setConfirmPin, setPinFeedback, pinBusy, newPin, confirmPin,
    setPinBusy, currentPin, pinFeedback, confirmResetHiddenPin, setConfirmResetHiddenPin,
    resettingHiddenPin, setResettingHiddenPin, zaloPrivacySavedKey, zaloPrivacyLoading,
    loadZaloPrivacy, zaloPrivacy, zaloPrivacyError, zaloPrivacySavingKeys,
    handleUpdateZaloPrivacy,
  };
}
