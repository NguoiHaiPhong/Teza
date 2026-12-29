import test from "node:test";
import assert from "node:assert/strict";
import { translateKey } from "../src/i18n/core.ts";
import { vi } from "../src/i18n/vi.ts";
import { searchSettingsEntries } from "../src/utils/settingsSearch.ts";
import {
  isTransferableMediaViewerUrl,
  loadMediaViewerStandalone,
  MEDIA_VIEWER_STANDALONE_STORAGE_KEY,
  prepareItemsForStandaloneViewer,
  saveMediaViewerStandalone,
  type StandaloneStorageLike,
} from "../src/utils/mediaViewerPref.ts";

function createStorage(): StandaloneStorageLike & { data: Record<string, string> } {
  const data: Record<string, string> = {};
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => {
      data[k] = v;
    },
  };
}

test("standalone media viewer preference defaults to true and persists toggle cleanly", () => {
  const store = createStorage();
  assert.equal(loadMediaViewerStandalone(store), true);

  saveMediaViewerStandalone(false, store);
  assert.equal(store.data[MEDIA_VIEWER_STANDALONE_STORAGE_KEY], "0");
  assert.equal(loadMediaViewerStandalone(store), false);

  saveMediaViewerStandalone(true, store);
  assert.equal(store.data[MEDIA_VIEWER_STANDALONE_STORAGE_KEY], "1");
  assert.equal(loadMediaViewerStandalone(store), true);
});

test("prepareItemsForStandaloneViewer transfers media URLs, converts blob images, and falls back on active blob videos", async () => {
  assert.equal(isTransferableMediaViewerUrl("teza-media://localhost/img?u=1"), true);
  assert.equal(isTransferableMediaViewerUrl("https://zdn.vn/a.jpg"), true);
  assert.equal(isTransferableMediaViewerUrl("data:image/png;base64,AA=="), true);
  assert.equal(isTransferableMediaViewerUrl("blob:http://localhost:1420/123"), false);
  assert.equal(isTransferableMediaViewerUrl("javascript:alert(1)"), false);

  const ok = await prepareItemsForStandaloneViewer(
    [
      { url: "blob:http://localhost:1420/vid", title: "v.mp4", kind: "video" },
      { url: "https://zdn.vn/a.jpg", title: "a.jpg", kind: "image" },
      { url: "blob:http://localhost:1420/img", title: "local.png", kind: "image" },
    ],
    2,
    async () => "data:image/png;base64,QUFB",
  );
  assert.ok(ok);
  assert.equal(ok.items.length, 2);
  assert.equal(ok.activeIndex, 1);
  assert.equal(ok.items[1].url, "data:image/png;base64,QUFB");

  const activeBlobVideo = await prepareItemsForStandaloneViewer(
    [{ url: "blob:http://localhost:1420/vid", title: "v.mp4", kind: "video" }],
    0,
  );
  assert.equal(activeBlobVideo, null);
});

test("media viewer i18n keys and settings search entry exist across vi, en, and ko", () => {
  for (const lang of ["vi", "en", "ko"] as const) {
    assert.ok(translateKey(lang, "mediaViewerPinTitle").trim().length > 0);
    assert.ok(translateKey(lang, "mediaViewerUnpinTitle").trim().length > 0);
    assert.ok(translateKey(lang, "appearanceMediaViewerLabel").trim().length > 0);
    assert.ok(translateKey(lang, "appearanceMediaViewerDesc").trim().length > 0);
  }
  const hits = searchSettingsEntries("cua so rieng", (k) => vi[k]);
  assert.equal(hits[0]?.entry.id, "appearance-media-viewer");
  assert.equal(hits[0]?.entry.tab, "appearance");
});

test("standalone viewer keeps the preview flag with the message reference", async () => {
  const result = await prepareItemsForStandaloneViewer([{
    url: "https://example.com/thumb.jpg", title: "preview", kind: "image",
    threadId: "t", msgId: "m", previewOnly: true,
  }], 0);
  assert.equal(result?.items[0].previewOnly, true);
  assert.equal(result?.items[0].msgId, "m");
});
