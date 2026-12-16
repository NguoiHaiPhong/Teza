//! Embedded Teza Mini Apps SDK (`teza-sdk.js`), offline theme-aware UI kit (`teza-ui.css`),
//! machine-readable AI Builder spec (`SDK_SPEC_MARKDOWN`), and exportable `SKILL.md`.

/// Frozen `window.Teza` sandbox SDK served at `teza-app://_sdk/teza-sdk.js`.
///
/// Protocol contract (aligned with `MiniAppFrame.tsx`):
/// - Request (iframe -> parent): `{ type: "teza:rpc:req", channelToken, requestId, method, params }`
/// - Response (parent -> iframe): `{ type: "teza:rpc:res", channelToken, requestId, ok, result?, error?: { code, message } }`
/// - Event push (parent -> iframe): `{ type: "teza:event", channelToken, event, payload }`
pub const TEZA_SDK_JS: &str = r#"(function () {
  'use strict';

  var rawToken = typeof window.__TEZA_CHANNEL_TOKEN__ === 'string'
    ? window.__TEZA_CHANNEL_TOKEN__
    : '';
  try {
    delete window.__TEZA_CHANNEL_TOKEN__;
  } catch (_) {
    try {
      window.__TEZA_CHANNEL_TOKEN__ = '';
    } catch (_) {}
  }

  var CHANNEL_TOKEN = rawToken;
  var reqCounter = 0;
  var pending = new Map();
  var listeners = {
    'theme:changed': new Set(),
    'context:threadChanged': new Set(),
    'messages:forwarded': new Set(),
    'groupDb:changed': new Set()
  };

  var appliedThemeVarKeys = new Set();

  function applyThemePayload(theme) {
    if (!theme || typeof theme !== 'object') return;
    var root = document.documentElement;
    if (!root) return;
    var themeName = theme.theme || theme.mode;
    if (typeof themeName === 'string' && themeName) {
      root.setAttribute('data-theme', themeName);
    }
    var colorMode = (theme.mode === 'light' || theme.mode === 'dark')
      ? theme.mode
      : (theme.isDark === false || themeName === 'light' ? 'light' : 'dark');
    root.setAttribute('data-color-mode', colorMode);
    var nextKeys = new Set();
    if (theme.vars && typeof theme.vars === 'object') {
      var keys = Object.keys(theme.vars);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var v = theme.vars[k];
        if (typeof k === 'string' && k.indexOf('--') === 0 && typeof v === 'string') {
          var trimmed = v.trim();
          if (trimmed) {
            root.style.setProperty(k, trimmed);
            nextKeys.add(k);
          } else {
            root.style.removeProperty(k);
          }
        }
      }
    }
    appliedThemeVarKeys.forEach(function (prevKey) {
      if (!nextKeys.has(prevKey)) {
        root.style.removeProperty(prevKey);
      }
    });
    appliedThemeVarKeys = nextKeys;
  }

  function makeRpcError(err) {
    var code = (err && typeof err.code === 'string') ? err.code : 'RPC_ERROR';
    var msg = (err && typeof err.message === 'string')
      ? err.message
      : (typeof err === 'string' ? err : 'Teza Mini App RPC failed');
    var e = new Error(msg);
    e.code = code;
    return e;
  }

  function rpcCall(method, params, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!CHANNEL_TOKEN) {
        reject(makeRpcError({ code: 'NO_CHANNEL_TOKEN', message: 'Missing Teza channel token' }));
        return;
      }
      if (!window.parent || window.parent === window) {
        reject(makeRpcError({ code: 'NO_HOST', message: 'Teza host frame not available' }));
        return;
      }

      reqCounter += 1;
      var requestId = 'tz_' + Date.now().toString(36) + '_' + reqCounter.toString(36);
      var effectiveTimeout = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 30000;

      var timer = setTimeout(function () {
        if (pending.has(requestId)) {
          pending.delete(requestId);
          reject(makeRpcError({ code: 'TIMEOUT', message: 'RPC timeout: ' + method }));
        }
      }, effectiveTimeout);

      pending.set(requestId, { resolve: resolve, reject: reject, timer: timer });

      try {
        window.parent.postMessage(
          {
            type: 'teza:rpc:req',
            channelToken: CHANNEL_TOKEN,
            requestId: requestId,
            method: method,
            params: params === undefined ? {} : params
          },
          '*'
        );
      } catch (postErr) {
        clearTimeout(timer);
        pending.delete(requestId);
        reject(makeRpcError({ code: 'POST_FAILED', message: String(postErr) }));
      }
    });
  }

  function subscribe(eventName, cb) {
    if (typeof cb !== 'function') {
      throw new TypeError('Callback must be a function');
    }
    var bucket = listeners[eventName];
    if (!bucket) {
      bucket = new Set();
      listeners[eventName] = bucket;
    }
    bucket.add(cb);
    return function unsubscribe() {
      bucket.delete(cb);
    };
  }

  function escapeCsvCell(value) {
    if (value === null || value === undefined) return '';
    var text = String(value);
    if (/^[=+\-@\t\r]/.test(text)) {
      text = "'" + text;
    }
    if (/[",\r\n]/.test(text)) {
      return '"' + text.replace(/"/g, '""') + '"';
    }
    return text;
  }

  function buildUtf8BomCsv(headers, rows) {
    var lines = [];
    if (Array.isArray(headers) && headers.length > 0) {
      lines.push(headers.map(escapeCsvCell).join(','));
    }
    if (Array.isArray(rows)) {
      for (var i = 0; i < rows.length; i++) {
        var row = Array.isArray(rows[i]) ? rows[i] : [];
        lines.push(row.map(escapeCsvCell).join(','));
      }
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var data = ev.data;
    if (!data || typeof data !== 'object') return;
    if (data.channelToken !== CHANNEL_TOKEN) return;

    if (data.type === 'teza:rpc:res' && typeof data.requestId === 'string') {
      var entry = pending.get(data.requestId);
      if (!entry) return;
      pending.delete(data.requestId);
      clearTimeout(entry.timer);
      if (data.ok) {
        entry.resolve(data.result);
      } else {
        entry.reject(makeRpcError(data.error));
      }
      return;
    }

    if (data.type === 'teza:event' && typeof data.event === 'string') {
      if (data.event === 'theme:changed') {
        applyThemePayload(data.payload);
      }
      var bucket = listeners[data.event];
      if (!bucket) return;
      bucket.forEach(function (fn) {
        try {
          fn(data.payload);
        } catch (cbErr) {
          if (typeof console !== 'undefined' && console.error) {
            console.error('[Teza SDK listener error]', data.event, cbErr);
          }
        }
      });
    }
  });

  var TezaApi = Object.freeze({
    sdkVersion: '1.0.0',

    theme: Object.freeze({
      get: function () {
        return rpcCall('theme.get', {}).then(function (theme) {
          applyThemePayload(theme);
          return theme;
        });
      },
      onChange: function (cb) {
        return subscribe('theme:changed', cb);
      }
    }),

    context: Object.freeze({
      getActiveThread: function () {
        return rpcCall('context.getActiveThread', {});
      },
      onThreadChange: function (cb) {
        return subscribe('context:threadChanged', cb);
      }
    }),

    local: Object.freeze({
      get: function (key, opts) {
        var payload = {
          key: String(key),
          perThread: Boolean(opts && opts.perThread)
        };
        if (opts && typeof opts.threadId === 'string' && opts.threadId.trim()) {
          payload.threadId = opts.threadId.trim();
        }
        return rpcCall('local.get', payload);
      },
      set: function (key, value, opts) {
        var payload = {
          key: String(key),
          value: value,
          perThread: Boolean(opts && opts.perThread)
        };
        if (opts && typeof opts.threadId === 'string' && opts.threadId.trim()) {
          payload.threadId = opts.threadId.trim();
        }
        return rpcCall('local.set', payload);
      },
      delete: function (key, opts) {
        var payload = {
          key: String(key),
          perThread: Boolean(opts && opts.perThread)
        };
        if (opts && typeof opts.threadId === 'string' && opts.threadId.trim()) {
          payload.threadId = opts.threadId.trim();
        }
        return rpcCall('local.delete', payload);
      },
      list: function (prefix, opts) {
        var payload = {
          prefix: prefix ? String(prefix) : '',
          perThread: Boolean(opts && opts.perThread)
        };
        if (opts && typeof opts.threadId === 'string' && opts.threadId.trim()) {
          payload.threadId = opts.threadId.trim();
        }
        return rpcCall('local.list', payload);
      }
    }),

    composer: Object.freeze({
      insertText: function (text, opts) {
        var mode = (opts && opts.mode === 'replace') ? 'replace' : 'append';
        return rpcCall('composer.insertText', {
          text: String(text == null ? '' : text),
          mode: mode
        });
      }
    }),

    messages: Object.freeze({
      onForwarded: function (cb) {
        return subscribe('messages:forwarded', cb);
      },
      getRecent: function (limit) {
        var n = typeof limit === 'number' && Number.isFinite(limit)
          ? Math.max(1, Math.min(50, Math.floor(limit)))
          : 20;
        return rpcCall('messages.getRecent', { limit: n });
      },
      jumpTo: function (msgId) {
        return rpcCall('messages.jumpTo', {
          msgId: String(msgId == null ? '' : msgId)
        });
      }
    }),

    group: Object.freeze({
      getInfo: function () {
        return rpcCall('group.getInfo', {});
      }
    }),

    groupDb: Object.freeze({
      put: function (collection, recordId, payload, opts) {
        var params = {
          collection: String(collection),
          recordId: String(recordId),
          payload: payload
        };
        if (opts && typeof opts === 'object' && typeof opts.summary === 'string' && opts.summary.trim()) {
          params.summary = opts.summary.trim();
        }
        return rpcCall('groupDb.put', params);
      },
      get: function (collection, recordId) {
        return rpcCall('groupDb.get', {
          collection: String(collection),
          recordId: String(recordId)
        });
      },
      list: function (collection, filter) {
        return rpcCall('groupDb.list', {
          collection: String(collection),
          filter: filter && typeof filter === 'object' ? filter : null
        });
      },
      delete: function (collection, recordId, opts) {
        var params = {
          collection: String(collection),
          recordId: String(recordId)
        };
        if (opts && typeof opts === 'object' && typeof opts.summary === 'string' && opts.summary.trim()) {
          params.summary = opts.summary.trim();
        }
        return rpcCall('groupDb.delete', params);
      },
      onChange: function (cb) {
        return subscribe('groupDb:changed', cb);
      }
    }),

    chat: Object.freeze({
      postSummary: function (text) {
        return rpcCall('chat.postSummary', { text: String(text == null ? '' : text) }, 120000);
      },
      postImage: function (imageDataUrl, opts) {
        var options = opts && typeof opts === 'object' ? opts : {};
        var safeName = typeof options.filename === 'string' && options.filename.trim()
          ? options.filename.trim()
          : 'report.png';
        if (!/\.png$/i.test(safeName)) {
          safeName += '.png';
        }
        return rpcCall(
          'chat.postImage',
          {
            imageDataUrl: typeof imageDataUrl === 'string' ? imageDataUrl : '',
            filename: safeName,
            caption: typeof options.caption === 'string' ? options.caption : ''
          },
          120000
        );
      }
    }),

    net: Object.freeze({
      fetch: function (url, opts) {
        var options = opts && typeof opts === 'object' ? opts : {};
        return rpcCall(
          'net.fetch',
          {
            url: String(url),
            method: options.method ? String(options.method).toUpperCase() : 'GET',
            headers: options.headers && typeof options.headers === 'object' ? options.headers : {},
            body: options.body === undefined || options.body === null ? null : String(options.body),
            timeoutMs: typeof options.timeoutMs === 'number' ? options.timeoutMs : undefined
          },
          60000
        );
      }
    }),

    ui: Object.freeze({
      toast: function (message, tone) {
        return rpcCall('ui.toast', {
          message: String(message == null ? '' : message),
          tone: tone ? String(tone) : 'info'
        });
      },
      exportCsv: function (filename, headers, rows) {
        var safeName = typeof filename === 'string' && filename.trim()
          ? filename.trim()
          : 'export.csv';
        if (!/\.csv$/i.test(safeName)) {
          safeName += '.csv';
        }
        var csvContent = buildUtf8BomCsv(headers, rows);
        return rpcCall(
          'ui.exportCsv',
          {
            filename: safeName,
            headers: Array.isArray(headers) ? headers : [],
            rows: Array.isArray(rows) ? rows : [],
            csvContent: csvContent
          },
          120000
        );
      },
      exportXlsx: function (filename, payload) {
        var safeName = typeof filename === 'string' && filename.trim()
          ? filename.trim()
          : 'export.xlsx';
        if (!/\.xlsx$/i.test(safeName)) {
          safeName += '.xlsx';
        }
        return rpcCall(
          'ui.exportXlsx',
          {
            filename: safeName,
            payload: payload && typeof payload === 'object' ? payload : {}
          },
          120000
        );
      },
      copyImage: function (imageDataUrl) {
        return rpcCall(
          'ui.copyImage',
          {
            imageDataUrl: typeof imageDataUrl === 'string' ? imageDataUrl : ''
          },
          30000
        );
      },
      exportImage: function (filename, imageDataUrl) {
        var safeName = typeof filename === 'string' && filename.trim()
          ? filename.trim()
          : 'export.png';
        if (!/\.png$/i.test(safeName)) {
          safeName += '.png';
        }
        return rpcCall(
          'ui.exportImage',
          {
            filename: safeName,
            imageDataUrl: typeof imageDataUrl === 'string' ? imageDataUrl : ''
          },
          120000
        );
      }
    })
  });

  try {
    Object.defineProperty(window, 'Teza', {
      value: TezaApi,
      writable: false,
      configurable: false,
      enumerable: true
    });
  } catch (_) {
    window.Teza = TezaApi;
  }

  // Pull initial theme automatically so teza-ui.css syncs immediately on first paint.
  if (CHANNEL_TOKEN && window.parent && window.parent !== window) {
    TezaApi.theme.get().catch(function () {});
  }
})();
"#;

/// Crisp offline theme-aware CSS library synced to Teza's light/dark palette variables,
/// served at `teza-app://_sdk/teza-ui.css`.
pub const TEZA_UI_CSS: &str = r#"/* Teza Mini Apps Offline UI Kit (teza-ui.css) */
:root,
[data-theme="triforce"] {
  color-scheme: dark;
  --bg-stage: #0b0a09;
  --bg-panel: #1a1712;
  --bg-panel-solid: #161411;
  --bg-surface: #1d1a15;
  --bg-elevated: #231f19;
  --bg-input: #14110e;
  --bg-hover: rgba(229, 195, 108, 0.08);
  --border-subtle: rgba(207, 161, 58, 0.18);
  --text-primary: #e2dacd;
  --text-secondary: #a89f90;
  --text-muted: #8b8274;
  --accent: #cfa13a;
  --accent-soft: rgba(207, 161, 58, 0.18);
  --text-on-accent: #171208;
  --status-success-text: #4ade80;
  --status-warn-text: #fbbf24;
  --status-info-text: #60a5fa;
  --danger-bg: rgba(220, 38, 38, 0.16);
  --danger-text: #f87171;
  --tz-radius: 10px;
  --tz-radius-sm: 7px;
  --tz-shadow: 0 2px 10px rgba(0, 0, 0, 0.22);
}

[data-theme="night-blue"] {
  color-scheme: dark;
  --bg-stage: #0c131d;
  --bg-panel: #16212e;
  --bg-panel-solid: #141d27;
  --bg-surface: #182331;
  --bg-elevated: #1e2c3e;
  --bg-input: #121b27;
  --bg-hover: rgba(148, 163, 184, 0.1);
  --border-subtle: rgba(148, 163, 184, 0.16);
  --text-primary: #d8e2ee;
  --text-secondary: #98abc0;
  --text-muted: #7b8fa6;
  --accent: #4c82b8;
  --accent-soft: rgba(76, 130, 184, 0.22);
  --text-on-accent: #f1f5f9;
  --status-success-text: #4ade80;
  --status-warn-text: #fbbf24;
  --status-info-text: #60a5fa;
  --danger-bg: rgba(239, 68, 68, 0.16);
  --danger-text: #f87171;
}

[data-theme="dark"] {
  color-scheme: dark;
  --bg-stage: #0d0d0f;
  --bg-panel: #19191d;
  --bg-panel-solid: #17171a;
  --bg-surface: #1b1b20;
  --bg-elevated: #232329;
  --bg-input: #151519;
  --bg-hover: rgba(255, 255, 255, 0.07);
  --border-subtle: rgba(255, 255, 255, 0.11);
  --text-primary: #dddddf;
  --text-secondary: #9c9ca8;
  --text-muted: #7f7f8c;
  --accent: #7c68cf;
  --accent-soft: rgba(124, 104, 207, 0.22);
  --text-on-accent: #f4f4f8;
  --status-success-text: #4ade80;
  --status-warn-text: #fbbf24;
  --status-info-text: #60a5fa;
  --danger-bg: rgba(239, 68, 68, 0.16);
  --danger-text: #f87171;
}

[data-color-mode="light"],
[data-theme="light"] {
  color-scheme: light;
  --bg-stage: #f4f0e8;
  --bg-panel: #f7f4ee;
  --bg-panel-solid: #f3efe7;
  --bg-surface: #ffffff;
  --bg-elevated: #faf7f2;
  --bg-input: #ffffff;
  --bg-hover: rgba(40, 34, 26, 0.06);
  --border-subtle: #d6cfc2;
  --text-primary: #26211b;
  --text-secondary: #5d554a;
  --text-muted: #787064;
  --accent: #2e6da4;
  --accent-soft: rgba(46, 109, 164, 0.14);
  --text-on-accent: #ffffff;
  --status-success-text: #15803d;
  --status-warn-text: #b45309;
  --status-info-text: #1d4ed8;
  --danger-bg: rgba(185, 28, 28, 0.1);
  --danger-text: #b91c1c;
  --tz-shadow: 0 1px 4px rgba(40, 34, 26, 0.08);
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  background: var(--bg-stage);
  color: var(--text-primary);
  font-family: "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
  font-size: 13.5px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}

.tz-app {
  max-width: 960px;
  margin: 0 auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tz-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.tz-title {
  margin: 0;
  font-size: 15.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.tz-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.tz-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--tz-radius);
  padding: 12px;
  box-shadow: var(--tz-shadow);
}

.tz-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.tz-row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.tz-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tz-grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}

.tz-grow {
  flex: 1 1 0;
  min-width: 0;
}

.tz-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tz-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.tz-input,
.tz-select,
.tz-textarea {
  width: 100%;
  background: var(--bg-input);
  color: var(--text-primary);
  border: 1px solid var(--border-subtle);
  border-radius: var(--tz-radius-sm);
  padding: 7px 10px;
  font: inherit;
  outline: none;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}

.tz-textarea {
  min-height: 74px;
  resize: vertical;
}

.tz-input:focus,
.tz-select:focus,
.tz-textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.tz-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 12px;
  border-radius: var(--tz-radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
}

.tz-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--accent);
}

.tz-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.tz-btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--text-on-accent);
}

.tz-btn-primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--accent);
}

.tz-btn-danger {
  background: var(--danger-bg);
  border-color: rgba(239, 68, 68, 0.35);
  color: var(--danger-text);
}

.tz-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--text-secondary);
}

.tz-btn-sm {
  padding: 4px 8px;
  font-size: 11.5px;
}

.tz-tabs {
  display: flex;
  gap: 4px;
  padding: 3px;
  border-radius: var(--tz-radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}

.tz-tab {
  flex: 1 1 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  padding: 6px 10px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.tz-tab.is-active,
.tz-tab[aria-selected="true"] {
  background: var(--accent);
  color: var(--text-on-accent);
}

.tz-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid transparent;
}

.tz-badge-success {
  background: rgba(74, 222, 128, 0.14);
  color: var(--status-success-text);
}

.tz-badge-warn {
  background: rgba(251, 191, 36, 0.15);
  color: var(--status-warn-text);
}

.tz-badge-danger {
  background: var(--danger-bg);
  color: var(--danger-text);
}

.tz-badge-info {
  background: rgba(96, 165, 250, 0.15);
  color: var(--status-info-text);
}

.tz-table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--border-subtle);
  border-radius: var(--tz-radius-sm);
}

.tz-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.tz-table th,
.tz-table td {
  padding: 7px 9px;
  text-align: left;
  border-bottom: 1px solid var(--border-subtle);
  vertical-align: middle;
}

.tz-table th {
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
}

.tz-table tbody tr:last-child td {
  border-bottom: none;
}

.tz-table tbody tr:hover {
  background: var(--bg-hover);
}

.tz-empty {
  text-align: center;
  padding: 22px 14px;
  color: var(--text-muted);
  border: 1px dashed var(--border-subtle);
  border-radius: var(--tz-radius-sm);
  font-size: 12.5px;
}

.tz-stat {
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: var(--tz-radius-sm);
  padding: 8px 10px;
}

.tz-stat-label {
  font-size: 11px;
  color: var(--text-muted);
}

.tz-stat-value {
  font-size: 16px;
  font-weight: 700;
  margin-top: 2px;
  color: var(--text-primary);
}

.tz-divider {
  height: 1px;
  background: var(--border-subtle);
  border: none;
  margin: 4px 0;
}

.tz-muted {
  color: var(--text-muted);
  font-size: 12px;
}

.tz-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.tz-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.tz-checkbox {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  cursor: pointer;
}
"#;

/// Complete machine-readable SDK specification returned by the MCP tool `miniapp_get_sdk_spec`.
pub const SDK_SPEC_MARKDOWN: &str = r#"# Teza Mini Apps SDK v1 Specification

## 1. Package Layout (`.teza-app` ZIP or Draft Directory)
- Root MUST contain `manifest.json` and the declared `entry` HTML file (default `index.html`), plus optional `icon` (e.g. `icon.svg`) and local `app.js` / `style.css` / `assets/*`.
- Limits: **<= 200 files**, **<= 10 MiB total uncompressed**, **<= 2 MiB per draft file**, NO symlinks, NO `..` or absolute paths, NO executables.
- **100% Offline-First**: NEVER load external CDN scripts/styles (`https://cdn...` in `<script>` or `<link>`). Always include:
  `<link rel="stylesheet" href="teza-app://_sdk/teza-ui.css">`

## 2. `manifest.json` Schema (v1)
```json
{
  "schemaVersion": 1,
  "id": "vn.teza.my-miniapp",
  "name": "Tên Mini App",
  "version": "1.0.0",
  "author": "Tên tác giả",
  "description": "Mô tả ngắn gọn công dụng.",
  "scope": "personal",
  "placements": ["side-panel", "full"],
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": ["theme:read", "storage:local", "composer:insert", "ui:toast"],
  "networkAllowlist": []
}
```
- `schemaVersion`: must be `1`.
- `id`: regex `^[a-z0-9][a-z0-9.-]{2,63}$` (lowercase, no `..`, cannot end in `.` or `-`).
- `version`: strict SemVer `MAJOR.MINOR.PATCH`.
- `scope`: `"personal"` | `"group"` | `"both"`.
- `placements`: non-empty subset of `["side-panel", "full"]`.
- `permissions`:
  - **Basic (auto-granted):** `theme:read`, `storage:local`, `composer:insert`, `ui:toast`, `ui:export_csv`, `ui:export_xlsx`.
  - **Sensitive (explicit user/admin consent):** `thread:context`, `group:info`, `group:db`, `messages:selection`, `messages:read_recent`, `chat:post_summary`, `net:fetch`.
- `networkAllowlist`: HTTPS/HTTP origin patterns (e.g. `"https://api.example.com"`). Requires `"net:fetch"`. Internal Tauri/localhost/loopback/private IPs are blocked.

## 3. Sandbox & CSP Security Rules
- Mini Apps run inside `<iframe sandbox="allow-scripts allow-forms">` with opaque `null` origin and strict CSP (`connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`).
- **FORBIDDEN** (will fail `miniapp_validate_draft`):
  - External `<script src="http...">` or `<link href="http...">`
  - `window.__TAURI__`, `window.__TAURI_INTERNALS__`, `window.parent`, `window.top`
  - Raw `fetch(...)`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `eval(...)`, `new Function(...)`
  - Direct `localStorage` / `sessionStorage` / `document.cookie` (use `Teza.local` instead!)
- Always put JS in `app.js` (`<script src="app.js" defer></script>`) and avoid inline `onclick="..."`. Always sanitize/escape user data (`textContent`).

## 4. `window.Teza` JavaScript API (Frozen, Auto-Injected)
- `Teza.theme.get() -> Promise<{ theme, mode, vars? }>`
- `Teza.theme.onChange(cb) -> unsubscribe`
- `Teza.context.getActiveThread() -> Promise<{ threadId, name, isGroup } | null>`
- `Teza.context.onThreadChange(cb) -> unsubscribe`
- `Teza.local.get(key, { perThread?: boolean }) -> Promise<any | null>`
- `Teza.local.set(key, value, { perThread?: boolean }) -> Promise<void>`
- `Teza.local.delete(key, { perThread?: boolean }) -> Promise<void>`
- `Teza.local.list(prefix?, { perThread?: boolean }) -> Promise<Array<{ key, value }>>`
- `Teza.composer.insertText(text, { mode?: "append" | "replace" }) -> Promise<void>`
- `Teza.messages.onForwarded(cb) -> unsubscribe` (`{ msgId, senderName, text, ts }`)
- `Teza.messages.getRecent(limit?) -> Promise<Array<Message>>` (max 50, requires `messages:read_recent`)
- `Teza.messages.jumpTo(msgId) -> Promise<{ jumped: boolean }>` (scroll chat to original message, requires `thread:context`)
- `Teza.group.getInfo() -> Promise<{ groupId, name, myUid, myName, myRole: "owner"|"admin"|"member", members }>`
- `Teza.groupDb.put(collection, recordId, payload, { summary?: string }?) -> Promise<Record>`
- `Teza.groupDb.get(collection, recordId) -> Promise<Record | null>`
- `Teza.groupDb.list(collection, filter?) -> Promise<Array<Record>>`
- `Teza.groupDb.delete(collection, recordId, { summary?: string }?) -> Promise<void>`
- `Teza.groupDb.onChange(cb) -> unsubscribe`
- `Teza.chat.postSummary(text) -> Promise<{ pendingConfirmation: boolean, requestId?: string }>` (always shows user confirmation popup)
- `Teza.chat.postImage(pngDataUrl, { filename?, caption? }?) -> Promise<{ pendingConfirmation: boolean, requestId?: string, sandbox?: boolean }>` (always shows image preview & confirmation popup before sending PNG to chat; requires `chat:post_summary`)
- `Teza.net.fetch(url, { method?, headers?, body?, timeoutMs? }) -> Promise<{ status, headers, body }>` (strictly gated by `networkAllowlist`)
- `Teza.ui.toast(message, tone?: "info"|"success"|"warn"|"error") -> Promise<void>`
- `Teza.ui.exportCsv(filename, headers, rows) -> Promise<void>` (UTF-8 BOM Excel-safe CSV)
- `Teza.ui.exportXlsx(filename, payload) -> Promise<{ saved: boolean, cancelled?: boolean, path?: string, fileName?: string }>` (Native `.xlsx` OpenXML workbook saved via OS Save File dialog; supports `{ template: "manpower_daily", date, dept, dayShiftCode, nightShiftCode, vpNightOt, rows }` and `{ template: "table", sheetName?, headers, rows }`)
- `Teza.ui.copyImage(pngDataUrl) -> Promise<{ copied: boolean, width?: number, height?: number }>` (Copies a validated PNG `data:image/png;base64,...` to the native OS clipboard; requires `ui:export_xlsx` or `ui:export_csv`)
- `Teza.ui.exportImage(filename, pngDataUrl) -> Promise<{ saved: boolean, cancelled?: boolean, path?: string, fileName?: string }>` (Saves a validated PNG via OS Save File dialog; requires `ui:export_xlsx` or `ui:export_csv`)

## 5. Offline UI Kit Classes (`teza-app://_sdk/teza-ui.css`)
Layout: `.tz-app`, `.tz-header`, `.tz-title`, `.tz-subtitle`, `.tz-card`, `.tz-row`, `.tz-row-between`, `.tz-stack`, `.tz-grid-2`, `.tz-grow`, `.tz-divider`, `.tz-empty`.
Controls: `.tz-field`, `.tz-label`, `.tz-input`, `.tz-select`, `.tz-textarea`, `.tz-checkbox`, `.tz-btn`, `.tz-btn-primary`, `.tz-btn-danger`, `.tz-btn-ghost`, `.tz-btn-sm`.
Navigation & Data: `.tz-tabs`, `.tz-tab`, `.tz-tab.is-active`, `.tz-table-wrap`, `.tz-table`, `.tz-badge`, `.tz-badge-success`, `.tz-badge-warn`, `.tz-badge-danger`, `.tz-badge-info`, `.tz-stat`, `.tz-stat-label`, `.tz-stat-value`, `.tz-muted`, `.tz-mono`, `.tz-num`.

## 6. Golden Template A — Personal Mini App (Thread Checklist)
`manifest.json`:
```json
{
  "schemaVersion": 1,
  "id": "vn.teza.sample-notes",
  "name": "Ghi chú hội thoại",
  "version": "1.0.0",
  "author": "Teza Builder",
  "description": "Ghi chú nhanh theo từng hội thoại.",
  "scope": "personal",
  "placements": ["side-panel", "full"],
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": ["theme:read", "storage:local", "thread:context", "composer:insert", "ui:toast"],
  "networkAllowlist": []
}
```
`index.html`:
```html
<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Ghi chú hội thoại</title>
  <link rel="stylesheet" href="teza-app://_sdk/teza-ui.css" />
</head>
<body>
  <main class="tz-app">
    <div class="tz-header">
      <h1 class="tz-title">Ghi chú nhanh</h1>
      <span id="threadBadge" class="tz-badge">Đang tải...</span>
    </div>
    <section class="tz-card tz-stack">
      <textarea id="noteInput" class="tz-textarea" placeholder="Nhập ghi chú cho hội thoại này..."></textarea>
      <div class="tz-row">
        <button id="saveBtn" class="tz-btn tz-btn-primary" type="button">Lưu</button>
        <button id="insertBtn" class="tz-btn" type="button">Chèn vào khung chat</button>
      </div>
    </section>
  </main>
  <script src="app.js" defer></script>
</body>
</html>
```
`app.js`:
```js
(function () {
  'use strict';
  var badge = document.getElementById('threadBadge');
  var input = document.getElementById('noteInput');
  async function load() {
    var t = await Teza.context.getActiveThread();
    badge.textContent = t ? t.name : 'Chung';
    var saved = await Teza.local.get('note', { perThread: true });
    input.value = typeof saved === 'string' ? saved : '';
  }
  document.getElementById('saveBtn').addEventListener('click', async function () {
    await Teza.local.set('note', input.value, { perThread: true });
    await Teza.ui.toast('Đã lưu ghi chú', 'success');
  });
  document.getElementById('insertBtn').addEventListener('click', async function () {
    if (input.value.trim()) await Teza.composer.insertText(input.value.trim(), { mode: 'append' });
  });
  Teza.context.onThreadChange(function () { load(); });
  load();
})();
```

## 7. Golden Template B — Group Mini App (`groupDb` + Admin Approval + CSV)
`manifest.json`:
```json
{
  "schemaVersion": 1,
  "id": "vn.teza.sample-overtime",
  "name": "Đăng ký tăng ca",
  "version": "1.0.0",
  "author": "Teza Builder",
  "description": "Đăng ký và duyệt tăng ca theo nhóm.",
  "scope": "group",
  "placements": ["side-panel", "full"],
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": ["theme:read", "group:info", "group:db", "chat:post_summary", "ui:toast", "ui:export_csv"],
  "networkAllowlist": []
}
```
`app.js` core pattern:
```js
var info = await Teza.group.getInfo();
var isAdmin = info.myRole === 'owner' || info.myRole === 'admin';
await Teza.groupDb.put('entries', date + '_' + info.myUid, {
  date: date, uid: info.myUid, name: info.myName, hours: 2, reason: reason, status: 'pending'
});
var records = await Teza.groupDb.list('entries');
await Teza.ui.exportCsv('tang-ca.csv', ['Ngày', 'Họ tên', 'Giờ', 'Trạng thái'], rows);
await Teza.chat.postSummary('Tổng hợp tăng ca hôm nay: ' + records.length + ' đơn');
```

## 8. Forking & Modifying Existing Built-in or Installed Mini Apps
- Never rebuild an existing Mini App from scratch when the user asks to edit it (e.g. built-in `vn.teza.overtime-register` "Đăng ký tăng ca" or an installed group/personal Mini App).
- Call `miniapp_list_installed` (pass `group_id` when targeting a group Mini App) to inspect available built-in, personal, and group Mini App IDs.
- Call `miniapp_fork_to_draft` with `source_app_id` (and `group_id` if group-bound) to clone all source assets (`manifest.json`, `icon.svg`, `index.html`, `style.css`, `app.js`, etc.) into `<data_dir>/ai_workspace/miniapps/<draft_id>/`.
  - Built-in IDs (`builtin_app_ids`) cannot be overwritten directly: `miniapp_fork_to_draft` automatically rewrites `id` to a valid custom ID (e.g. `vn.custom.overtime-register`) and sets `version: "1.0.0"`.
  - Custom installed/group apps keep their `id` and auto-bump the patch version (e.g. `1.0.0` -> `1.0.1`) so group SHA-256 immutability checks pass cleanly.
- Read/modify files with `miniapp_read_draft_file` & `miniapp_write_draft_file`, validate with `miniapp_validate_draft`, preview with `miniapp_preview_draft`, and install/submit with `miniapp_pack_and_install` or `miniapp_submit_to_group`.
"#;

/// Exportable `teza-miniapp-builder/SKILL.md` for Antigravity IDE / ZeroClaw developers.
pub const SKILL_MD_CONTENT: &str = r#"---
name: teza-miniapp-builder
description: Design, validate, preview, and package offline-first Teza Mini Apps (.teza-app) using the window.Teza SDK and teza-ui.css via Teza's MCP Builder tools.
---

# Teza Mini App Builder Skill

Follow this exact workflow whenever creating or modifying a Teza Mini App:

1. **Read the live SDK contract first**:
   - Call `miniapp_get_sdk_spec` before writing any code so you have the exact `manifest.json` schema, `window.Teza.*` APIs, `teza-ui.css` classes, and Golden Templates.
2. **Fork existing Built-in or Installed Mini Apps before modifying them**:
   - When the user asks to modify or customize an existing Mini App (for example, built-in `vn.teza.overtime-register` "Đăng ký tăng ca" or an installed group/personal Mini App), NEVER rewrite it from scratch unless asked.
   - First call `miniapp_list_installed` (pass `group_id` when working on a group Mini App) to inspect installed & built-in app IDs.
   - Then call `miniapp_fork_to_draft` with `source_app_id` (and `group_id` if group-bound). Teza copies every original file (`manifest.json`, `icon.svg`, `index.html`, `style.css`, `app.js`, etc.) into `<data_dir>/ai_workspace/miniapps/<draft_id>/`, automatically assigning a safe non-builtin `id` for built-in apps (e.g. `vn.custom.overtime-register`) or bumping the SemVer patch version for custom apps.
3. **Work strictly inside the isolated draft workspace**:
   - Inspect existing drafts with `miniapp_list_drafts` / `miniapp_read_draft_file`.
   - Write files (`manifest.json`, `icon.svg`, `index.html`, `app.js`, `style.css`) using `miniapp_write_draft_file`.
4. **Follow strict Teza Sandbox & Offline rules**:
   - Include `<link rel="stylesheet" href="teza-app://_sdk/teza-ui.css">` — NEVER use external CDN `<script>` or `<link>` URLs.
   - Put JavaScript in separate `app.js` files (`<script src="app.js" defer></script>`).
   - NEVER access `window.__TAURI__`, `window.parent`, `window.top`, `localStorage`, `document.cookie`, `eval()`, or raw `fetch()`.
   - Use `Teza.local` for personal persistence, `Teza.groupDb` for group data, `Teza.composer.insertText` for chat templates, `Teza.chat.postSummary` / `Teza.chat.postImage` for confirmed summaries/images, `Teza.ui.exportXlsx` / `Teza.ui.copyImage` / `Teza.ui.exportImage` / `Teza.ui.exportCsv` for exports, and `Teza.net.fetch` ONLY for declared `networkAllowlist` domains.
   - Escape all untrusted text via `textContent` (never inject raw message text into `innerHTML`).
5. **Validate until 0 errors**:
   - Run `miniapp_validate_draft` and fix every reported error (and address warnings).
6. **Preview safely before installing**:
   - Call `miniapp_preview_draft` so the user can test the app inside Teza's Sandbox Preview Side Panel with mock/local state.
7. **Package & Install (1-click human approval)**:
   - Only when the user approves the preview, call `miniapp_pack_and_install` (personal) or `miniapp_submit_to_group` (group). Teza always prompts the user for 1-click approval showing every declared permission and `networkAllowlist` entry.
   - Built-in IDs (e.g. `vn.teza.overtime-register`) cannot be overwritten directly; after submitting a forked custom ID to a group, remind the Group Admin they can remove the original built-in binding if they only want the customized version visible.
"#;

/// Resolve an embedded SDK asset under `/_sdk/<path>`.
pub fn get_sdk_asset(rel_path: &str) -> Option<(&'static str, &'static [u8])> {
    match rel_path.trim_start_matches('/') {
        "teza-sdk.js" => Some(("application/javascript; charset=utf-8", TEZA_SDK_JS.as_bytes())),
        "teza-ui.css" => Some(("text/css; charset=utf-8", TEZA_UI_CSS.as_bytes())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sdk_js_contains_frozen_api_and_exact_postmessage_contract() {
        assert!(TEZA_SDK_JS.contains("Object.freeze("));
        assert!(TEZA_SDK_JS.contains("window.__TEZA_CHANNEL_TOKEN__"));
        assert!(TEZA_SDK_JS.contains("teza:rpc:req"));
        assert!(TEZA_SDK_JS.contains("teza:rpc:res"));
        assert!(TEZA_SDK_JS.contains("teza:event"));
        for ev in [
            "theme:changed",
            "context:threadChanged",
            "messages:forwarded",
            "groupDb:changed",
        ] {
            assert!(TEZA_SDK_JS.contains(ev), "missing event {ev}");
        }
        for method in [
            "theme.get",
            "context.getActiveThread",
            "local.get",
            "local.set",
            "local.delete",
            "local.list",
            "composer.insertText",
            "messages.getRecent",
            "messages.jumpTo",
            "group.getInfo",
            "groupDb.put",
            "groupDb.get",
            "groupDb.list",
            "groupDb.delete",
            "chat.postSummary",
            "chat.postImage",
            "net.fetch",
            "ui.toast",
            "ui.exportCsv",
            "ui.exportXlsx",
            "ui.copyImage",
            "ui.exportImage",
        ] {
            assert!(TEZA_SDK_JS.contains(method), "missing RPC method {method}");
        }
        // UTF-8 BOM and CSV formula-injection neutralization (P1-6)
        assert!(TEZA_SDK_JS.contains("\\uFEFF"));
        assert!(TEZA_SDK_JS.contains("/^[=+\\-@\\t\\r]/"));
    }

    #[test]
    fn ui_css_contains_all_required_component_classes_and_themes() {
        for theme in ["triforce", "night-blue", "dark", "light"] {
            assert!(TEZA_UI_CSS.contains(&format!("[data-theme=\"{theme}\"]")));
        }
        assert!(TEZA_UI_CSS.contains("[data-color-mode=\"light\"]"));
        for token in [
            "--bg-elevated",
            "--bg-input",
            "--bg-hover",
            "--text-muted",
            "--status-success-text",
            "--status-warn-text",
            "--status-info-text",
            "--danger-text",
        ] {
            assert!(TEZA_UI_CSS.contains(token), "missing theme token {token}");
        }
        for cls in [
            ".tz-card",
            ".tz-btn",
            ".tz-btn-primary",
            ".tz-input",
            ".tz-select",
            ".tz-table",
            ".tz-badge",
            ".tz-tabs",
            ".tz-row",
            ".tz-empty",
        ] {
            assert!(TEZA_UI_CSS.contains(cls), "missing CSS class {cls}");
        }
    }

    #[test]
    fn spec_and_skill_md_are_complete_and_sdk_resolver_works() {
        assert!(SDK_SPEC_MARKDOWN.contains("Golden Template A"));
        assert!(SDK_SPEC_MARKDOWN.contains("Golden Template B"));
        assert!(SKILL_MD_CONTENT.starts_with("---\nname: teza-miniapp-builder\n"));

        let (js_mime, js_bytes) = get_sdk_asset("teza-sdk.js").unwrap();
        assert!(js_mime.contains("javascript"));
        assert_eq!(js_bytes, TEZA_SDK_JS.as_bytes());

        let (css_mime, css_bytes) = get_sdk_asset("teza-ui.css").unwrap();
        assert!(css_mime.contains("text/css"));
        assert_eq!(css_bytes, TEZA_UI_CSS.as_bytes());

        assert!(get_sdk_asset("unknown.js").is_none());
    }
}
