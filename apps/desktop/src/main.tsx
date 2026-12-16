import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { CaptureOverlayWindow } from "./components/CaptureOverlayWindow";
import { NotifyToastWindow } from "./components/NotifyToastWindow";
import { PinnedCaptureWindow } from "./components/PinnedCaptureWindow";
import { I18nProvider } from "./i18n";
import { EmojiStyleProvider } from "./utils/emojiStyleContext";
import { parsePopoutWindowParams } from "./utils/popoutWindow";
import "./styles.css";

const search = typeof window !== "undefined" ? window.location.search : "";
const view = new URLSearchParams(search).get("view");
const isAuxiliaryView = view === "notify" || view === "capture" || view === "pin";
const popoutParams = isAuxiliaryView ? null : parsePopoutWindowParams(search);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <I18nProvider>
      <EmojiStyleProvider>
        {view === "notify" ? (
          <NotifyToastWindow />
        ) : view === "capture" ? (
          <CaptureOverlayWindow />
        ) : view === "pin" ? (
          <PinnedCaptureWindow />
        ) : (
          <App
            popoutThreadId={popoutParams?.threadId ?? null}
            popoutTitleHint={popoutParams?.titleHint ?? ""}
          />
        )}
      </EmojiStyleProvider>
    </I18nProvider>
  </React.StrictMode>,
);
