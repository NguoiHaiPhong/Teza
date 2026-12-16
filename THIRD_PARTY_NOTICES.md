# Third-Party Notices & Open-Source Licenses

**Teza** is dual-licensed under **MIT OR Apache-2.0** (see [`LICENSE-MIT`](LICENSE-MIT) and [`LICENSE-APACHE`](LICENSE-APACHE)).

This repository incorporates or builds upon open-source libraries and community protocol references whose copyright notices and licenses are acknowledged below. Full exact versions are pinned in [`Cargo.lock`](Cargo.lock) and [`apps/desktop/pnpm-lock.yaml`](apps/desktop/pnpm-lock.yaml).

---

## 1. Community Protocol References (MIT / Apache-2.0)

### `ctdozlite`
- **Source:** <https://github.com/ctdoteam1110/ctdozlite>
- **License:** `MIT OR Apache-2.0`
- **Copyright:** Copyright (c) 2026 ctdoteam1110 / thanhdo1110
- **Usage:** Pure-Rust protocol reference for VoIP HTTP signaling, UDP ZRTP relay framing, and 1-1 H.264/RTP/RTCP video packet layouts in `crates/teza-call` and `crates/teza-video` (see also [`crates/teza-call/NOTICE`](crates/teza-call/NOTICE) and [`crates/teza-video/NOTICE`](crates/teza-video/NOTICE)).

### `zca-js`
- **Source:** <https://github.com/RFS-ADRENO/zca-js>
- **License:** `MIT`
- **Usage:** Open-source wire-format reference for selected messaging, reaction, and group payload contracts independently implemented in Rust within `crates/zalo-core`.

---

## 2. Notable Core Rust & Native Dependencies

| Component | License | Role in Teza |
| :--- | :--- | :--- |
| **Tauri** (`tauri`, `wry`, `tao`, `tauri-plugin-*`) | `Apache-2.0 OR MIT` | Desktop shell, WebView2 integration, IPC, tray, auto-updater |
| **SQLite3MultipleCiphers** (`sqlite3mc-src`) | `MIT AND CC0-1.0 AND Unlicense AND (CC0-1.0 OR Apache-2.0)` | Page-level ChaCha20-Poly1305 encrypted SQLite + FTS5 (`crates/teza-sqlite3mc`) |
| **rusqlite** & **libsqlite3-sys** | `MIT` | Rust SQLite bindings |
| **tokio** / **reqwest** / **rustls** / **tokio-tungstenite** | `MIT OR Apache-2.0` (and `ISC` for `rustls-webpki`) | Async runtime, HTTPS/TLS, WebSocket transport |
| **ring** | `Apache-2.0 AND ISC` | Cryptographic primitives |
| **RustCrypto** (`aes`, `aes-gcm`, `cbc`, `sha2`, `md-5`, `pbkdf2`) | `MIT OR Apache-2.0` | Local vault AES-256-GCM encryption & protocol primitives |
| **minisign-verify** | `MIT` | Ed25519 signature verification for Mini App Store packages |
| **opus-pure** | `BSD-3-Clause` | Pure-Rust RFC 6716 Opus audio codec (`crates/teza-call`) |
| **cpal** | `Apache-2.0` | Cross-platform audio I/O (`crates/teza-call`) |
| **png**, **jpeg-encoder**, **jxl-oxide** | `MIT OR Apache-2.0` | Image encoding/decoding |
| **windows** / **windows-core** / **webview2-com** | `MIT OR Apache-2.0` | Native Windows DPAPI, Win32 clipboard/dialog/OCR, WebView2 |
| **webpki-roots** / **webpki-root-certs** | `CDLA-Permissive-2.0` | Mozilla root CA bundle for TLS |

### MPL-2.0 Transitive Dependencies (Unmodified Upstream Libraries)
The following unmodified upstream crates are used via Tauri/HTML parsing dependencies under the **Mozilla Public License 2.0 (`MPL-2.0`)**:
- `cssparser`, `cssparser-macros`, `selectors`, `dtoa-short`, `option-ext`

Teza does not modify any MPL-2.0 source files; their upstream source remains publicly available on [crates.io](https://crates.io).

---

## 3. Production Frontend Dependencies (`apps/desktop/package.json`)

| Package | License |
| :--- | :--- |
| `react`, `react-dom` | `MIT` |
| `lucide-react` | `ISC` |
| `@tauri-apps/api`, `@tauri-apps/plugin-notification`, `@tauri-apps/plugin-process` | `MIT OR Apache-2.0` |

---

## 4. Trademark & Affiliation Notice

**Teza** is an independent open-source project and is **not** affiliated with, endorsed by, sponsored by, or officially connected to **Zalo / VNG Corporation**, **Google**, **Microsoft**, or any other third-party service mentioned in documentation. All trademarks belong to their respective owners.
