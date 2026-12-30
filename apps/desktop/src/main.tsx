/// <reference types="vite/client" />
import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { I18nProvider } from "./i18n";
import { bridge } from "./bridge";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { installFrontendErrorCapture } from "./utils/errorLog";
import { parsePopoutWindowParams } from "./utils/popoutWindow";
import { applyWindowTheme } from "./utils/theme";
import { installUiZoom } from "./utils/uiZoom";
import "./styles.css";

installFrontendErrorCapture((entry) => {
  void bridge.recordFrontendError(entry);
});

const MainAppShell = lazy(async () => {
  const [{ default: App }, { EmojiStyleProvider }] = await Promise.all([
    import("./App"),
    import("./utils/emojiStyleContext"),
  ]);
  return {
    default: function LazyMainAppShell(props: {
      popoutThreadId: string | null;
      popoutTitleHint: string;
    }) {
      return (
        <EmojiStyleProvider>
          <App
            popoutThreadId={props.popoutThreadId}
            popoutTitleHint={props.popoutTitleHint}
          />
        </EmojiStyleProvider>
      );
    },
  };
});

const NotifyToastWindow = lazy(() =>
  import("./components/NotifyToastWindow").then((m) => ({ default: m.NotifyToastWindow })),
);
const CaptureOverlayWindow = lazy(() =>
  import("./components/CaptureOverlayWindow").then((m) => ({
    default: m.CaptureOverlayWindow,
  })),
);
const PinnedCaptureWindow = lazy(() =>
  import("./components/PinnedCaptureWindow").then((m) => ({
    default: m.PinnedCaptureWindow,
  })),
);
const MediaViewerWindow = lazy(() =>
  import("./components/MediaViewerWindow").then((m) => ({
    default: m.MediaViewerWindow,
  })),
);

const search = typeof window !== "undefined" ? window.location.search : "";
const view = new URLSearchParams(search).get("view");
const isAuxiliaryView =
  view === "notify" || view === "capture" || view === "pin" || view === "media";
const popoutParams = isAuxiliaryView ? null : parsePopoutWindowParams(search);
const AppearanceLab = import.meta.env.DEV && view === "appearance-lab"
  ? lazy(() => import("./components/AppearanceLab"))
  : null;

if (view === "notify" && typeof document !== "undefined") {
  document.documentElement.classList.add("teza-notify-view");
}
applyWindowTheme();
if (!isAuxiliaryView || view === "media") installUiZoom();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <I18nProvider>
      <Suspense fallback={null}>
        {AppearanceLab ? (
          <AppearanceLab />
        ) : view === "notify" ? (
          <NotifyToastWindow />
        ) : view === "capture" ? (
          <CaptureOverlayWindow />
        ) : view === "pin" ? (
          <PinnedCaptureWindow />
        ) : view === "media" ? (
          <AppErrorBoundary>
            <MediaViewerWindow />
          </AppErrorBoundary>
        ) : (
          <AppErrorBoundary>
            <MainAppShell
              popoutThreadId={popoutParams?.threadId ?? null}
              popoutTitleHint={popoutParams?.titleHint ?? ""}
            />
          </AppErrorBoundary>
        )}
      </Suspense>
    </I18nProvider>
  </React.StrictMode>,
);
