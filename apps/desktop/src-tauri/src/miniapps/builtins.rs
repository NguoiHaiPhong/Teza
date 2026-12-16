//! Embedded built-in Teza Mini Apps (100% offline, using `teza-app://_sdk/teza-ui.css` and `window.Teza`).
//!
//! 1. `vn.teza.thread-notes` (Personal): Ghi chú & Việc cần làm theo hội thoại
//! 2. `vn.teza.quick-quote` (Personal): Mẫu trả lời nhanh & Tính báo giá
//! 3. `vn.teza.bill-split` (Personal): Chia tiền nhóm & Tính nhanh
//! 4. `vn.teza.overtime-register` (Group): Đăng ký tăng ca
//! 5. `vn.teza.bulletin-board` (Both): Bảng tin Ghim không giới hạn (Ghim cá nhân riêng tư + Bảng tin nhóm)

use std::collections::BTreeMap;

use anyhow::{anyhow, Result};

use crate::miniapps::manifest::{validate_relative_asset_path, MiniAppManifest};
use crate::miniapps::package::{build_teza_app_zip_bytes, parse_teza_app_zip_bytes, PackedMiniApp};

pub const BUILTIN_ID_THREAD_NOTES: &str = "vn.teza.thread-notes";
pub const BUILTIN_ID_QUICK_QUOTE: &str = "vn.teza.quick-quote";
pub const BUILTIN_ID_BILL_SPLIT: &str = "vn.teza.bill-split";
pub const BUILTIN_ID_OVERTIME_REGISTER: &str = "vn.teza.overtime-register";
pub const BUILTIN_ID_BULLETIN_BOARD: &str = "vn.teza.bulletin-board";

/// Static descriptor for an embedded built-in Mini App.
#[derive(Debug, Clone, Copy)]
pub struct BuiltinMiniApp {
    pub id: &'static str,
    pub manifest_json: &'static str,
    pub files: &'static [(&'static str, &'static str)],
}

impl BuiltinMiniApp {
    pub fn manifest(&self) -> Result<MiniAppManifest> {
        MiniAppManifest::parse_and_validate(self.manifest_json)
    }

    pub fn asset_bytes(&self, rel_path: &str) -> Option<&'static [u8]> {
        let norm = validate_relative_asset_path(rel_path).ok()?;
        if norm == "manifest.json" {
            return Some(self.manifest_json.as_bytes());
        }
        self.files
            .iter()
            .find(|(name, _)| *name == norm)
            .map(|(_, content)| content.as_bytes())
    }

    pub fn to_file_map(self) -> BTreeMap<String, Vec<u8>> {
        let mut map = BTreeMap::new();
        map.insert("manifest.json".to_string(), self.manifest_json.as_bytes().to_vec());
        for &(name, content) in self.files {
            map.insert(name.to_string(), content.as_bytes().to_vec());
        }
        map
    }
}

pub static BUILTIN_MINIAPPS: &[BuiltinMiniApp] = &[
    BuiltinMiniApp {
        id: BUILTIN_ID_THREAD_NOTES,
        manifest_json: THREAD_NOTES_MANIFEST,
        files: &[
            ("icon.svg", THREAD_NOTES_ICON),
            ("index.html", THREAD_NOTES_HTML),
            ("app.js", THREAD_NOTES_JS),
        ],
    },
    BuiltinMiniApp {
        id: BUILTIN_ID_QUICK_QUOTE,
        manifest_json: QUICK_QUOTE_MANIFEST,
        files: &[
            ("icon.svg", QUICK_QUOTE_ICON),
            ("index.html", QUICK_QUOTE_HTML),
            ("app.js", QUICK_QUOTE_JS),
        ],
    },
    BuiltinMiniApp {
        id: BUILTIN_ID_BILL_SPLIT,
        manifest_json: BILL_SPLIT_MANIFEST,
        files: &[
            ("icon.svg", BILL_SPLIT_ICON),
            ("index.html", BILL_SPLIT_HTML),
            ("app.js", BILL_SPLIT_JS),
        ],
    },
    BuiltinMiniApp {
        id: BUILTIN_ID_OVERTIME_REGISTER,
        manifest_json: OVERTIME_MANIFEST,
        files: &[
            ("icon.svg", OVERTIME_ICON),
            ("index.html", OVERTIME_HTML),
            ("style.css", OVERTIME_CSS),
            ("app.js", OVERTIME_JS),
        ],
    },
    BuiltinMiniApp {
        id: BUILTIN_ID_BULLETIN_BOARD,
        manifest_json: BULLETIN_BOARD_MANIFEST,
        files: &[
            ("icon.svg", BULLETIN_BOARD_ICON),
            ("index.html", BULLETIN_BOARD_HTML),
            ("style.css", BULLETIN_BOARD_CSS),
            ("app.js", BULLETIN_BOARD_JS),
        ],
    },
];

pub fn list_builtin_miniapps() -> Vec<MiniAppManifest> {
    BUILTIN_MINIAPPS
        .iter()
        .filter_map(|app| app.manifest().ok())
        .collect()
}

pub fn get_builtin_miniapp(app_id: &str) -> Option<&'static BuiltinMiniApp> {
    BUILTIN_MINIAPPS.iter().find(|app| app.id == app_id)
}

pub fn get_builtin_asset(app_id: &str, rel_path: &str) -> Option<&'static [u8]> {
    get_builtin_miniapp(app_id)?.asset_bytes(rel_path)
}

/// Packs a built-in Mini App into a deterministic `.teza-app` archive + verified `PackedMiniApp`.
pub fn pack_builtin_miniapp(app_id: &str) -> Result<(PackedMiniApp, Vec<u8>)> {
    let builtin =
        get_builtin_miniapp(app_id).ok_or_else(|| anyhow!("Không tìm thấy built-in Mini App '{app_id}'"))?;
    let files = builtin.to_file_map();
    let archive_bytes = build_teza_app_zip_bytes(&files)?;
    let packed = parse_teza_app_zip_bytes(&archive_bytes)?;
    Ok((packed, archive_bytes))
}

// ============================================================================
// 1. vn.teza.thread-notes — Ghi chú & Việc cần làm theo hội thoại
// ============================================================================

const THREAD_NOTES_MANIFEST: &str = r#"{
  "schemaVersion": 1,
  "id": "vn.teza.thread-notes",
  "name": "Ghi chú & Việc cần làm",
  "version": "1.0.1",
  "author": "Teza Official",
  "description": "Ghi chú nhanh và quản lý đầu việc gắn theo từng hội thoại, hỗ trợ tạo việc trực tiếp từ tin nhắn chuyển sang.",
  "scope": "personal",
  "placements": ["side-panel", "full"],
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": [
    "theme:read",
    "storage:local",
    "thread:context",
    "messages:selection",
    "composer:insert",
    "ui:toast"
  ],
  "networkAllowlist": []
}"#;

const THREAD_NOTES_ICON: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="16" fill="#2563EB"/>
  <rect x="14" y="12" width="36" height="40" rx="6" fill="#FFFFFF" fill-opacity="0.16" stroke="#FFFFFF" stroke-width="2.5"/>
  <path d="M22 25l4 4 8-8" stroke="#FDE047" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <line x1="38" y1="25" x2="44" y2="25" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round"/>
  <line x1="22" y1="36" x2="44" y2="36" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round"/>
  <line x1="22" y1="44" x2="36" y2="44" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round"/>
</svg>"##;

const THREAD_NOTES_HTML: &str = r#"<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Ghi chú &amp; Việc cần làm</title>
  <link rel="stylesheet" href="teza-app://_sdk/teza-ui.css" />
</head>
<body>
  <main class="tz-app">
    <div class="tz-header">
      <div>
        <h1 class="tz-title">Ghi chú &amp; Việc cần làm</h1>
        <p id="threadLabel" class="tz-subtitle">Đang đồng bộ hội thoại...</p>
      </div>
      <span id="openCountBadge" class="tz-badge">0 việc mở</span>
    </div>

    <div class="tz-tabs" role="tablist">
      <button id="scopeThreadTab" class="tz-tab is-active" type="button" aria-selected="true">Hội thoại này</button>
      <button id="scopeGlobalTab" class="tz-tab" type="button" aria-selected="false">Ghi chú chung</button>
    </div>

    <section class="tz-card tz-stack">
      <div class="tz-field">
        <label class="tz-label" for="taskInput">Thêm đầu việc mới</label>
        <input id="taskInput" class="tz-input" type="text" maxlength="240" placeholder="Ví dụ: Gửi hợp đồng trước 16:00..." />
      </div>
      <div class="tz-row">
        <div class="tz-field tz-grow">
          <label class="tz-label" for="dueInput">Hạn hoàn thành</label>
          <input id="dueInput" class="tz-input" type="date" />
        </div>
        <div class="tz-field tz-grow">
          <label class="tz-label" for="prioritySelect">Ưu tiên</label>
          <select id="prioritySelect" class="tz-select">
            <option value="normal">Trung bình</option>
            <option value="high">Cao</option>
            <option value="low">Thấp</option>
          </select>
        </div>
      </div>
      <div class="tz-row">
        <button id="addTaskBtn" class="tz-btn tz-btn-primary tz-grow" type="button">+ Thêm việc</button>
        <button id="insertTasksBtn" class="tz-btn" type="button">Chèn vào chat</button>
      </div>
    </section>

    <section class="tz-card tz-stack">
      <div class="tz-row-between">
        <span class="tz-label">Danh sách công việc</span>
        <div class="tz-row">
          <button id="filterAll" class="tz-btn tz-btn-sm tz-btn-primary" type="button">Tất cả</button>
          <button id="filterOpen" class="tz-btn tz-btn-sm" type="button">Đang làm</button>
          <button id="filterDone" class="tz-btn tz-btn-sm" type="button">Đã xong</button>
        </div>
      </div>
      <div id="taskList" class="tz-stack"></div>
    </section>

    <section class="tz-card tz-stack">
      <div class="tz-row-between">
        <label class="tz-label" for="memoInput">Ghi chú tự do</label>
        <span id="memoStatus" class="tz-muted">Chưa lưu</span>
      </div>
      <textarea id="memoInput" class="tz-textarea" placeholder="Ghi nhanh thông tin khách hàng, mã đơn, lưu ý cuộc trao đổi..."></textarea>
      <div class="tz-row">
        <button id="saveMemoBtn" class="tz-btn tz-btn-primary" type="button">Lưu ghi chú</button>
        <button id="insertMemoBtn" class="tz-btn" type="button">Chèn ghi chú vào chat</button>
      </div>
    </section>
  </main>
  <script src="app.js" defer></script>
</body>
</html>
"#;

const THREAD_NOTES_JS: &str = r#"(function () {
  'use strict';

  var state = {
    perThread: true,
    filter: 'all',
    activeThread: null,
    tasks: [],
    memo: '',
    scopeSeq: 0,
    booted: false,
    loadingPromise: null,
    pendingForwards: []
  };
  var drainingForwards = false;
  var memoSaveTimer = null;
  var memoDirty = false;
  var pendingFlushPromise = Promise.resolve();

  var el = {
    threadLabel: document.getElementById('threadLabel'),
    openCountBadge: document.getElementById('openCountBadge'),
    scopeThreadTab: document.getElementById('scopeThreadTab'),
    scopeGlobalTab: document.getElementById('scopeGlobalTab'),
    taskInput: document.getElementById('taskInput'),
    dueInput: document.getElementById('dueInput'),
    prioritySelect: document.getElementById('prioritySelect'),
    addTaskBtn: document.getElementById('addTaskBtn'),
    insertTasksBtn: document.getElementById('insertTasksBtn'),
    filterAll: document.getElementById('filterAll'),
    filterOpen: document.getElementById('filterOpen'),
    filterDone: document.getElementById('filterDone'),
    taskList: document.getElementById('taskList'),
    memoInput: document.getElementById('memoInput'),
    memoStatus: document.getElementById('memoStatus'),
    saveMemoBtn: document.getElementById('saveMemoBtn'),
    insertMemoBtn: document.getElementById('insertMemoBtn')
  };

  function makeId() {
    return 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function storageOpts(overrideThreadId) {
    if (!state.perThread) return { perThread: false };
    var tid = overrideThreadId !== undefined
      ? String(overrideThreadId || '').trim()
      : activeThreadIdOf(state.activeThread);
    return tid ? { perThread: true, threadId: tid } : { perThread: true };
  }

  function activeThreadIdOf(th) {
    return th && th.threadId ? String(th.threadId).trim() : '';
  }

  function activeThreadNameOf(th) {
    if (!th) return '';
    return String(th.name || th.title || th.threadId || '').trim();
  }

  function isThreadScopeBlocked() {
    return state.perThread && !activeThreadIdOf(state.activeThread);
  }

  function clearPendingMemoSave() {
    if (memoSaveTimer !== null) {
      clearTimeout(memoSaveTimer);
      memoSaveTimer = null;
    }
  }

  async function saveTasks() {
    if (!state.booted) {
      return false;
    }
    if (isThreadScopeBlocked()) {
      await Teza.ui.toast('Hãy chọn một hội thoại hoặc chuyển sang tab Ghi chú chung', 'warn');
      return false;
    }
    await Teza.local.set('tasks', state.tasks, storageOpts());
    return true;
  }

  async function saveMemo(showToast) {
    clearPendingMemoSave();
    if (!state.booted) {
      return false;
    }
    if (isThreadScopeBlocked()) {
      if (showToast) {
        await Teza.ui.toast('Hãy chọn một hội thoại hoặc chuyển sang tab Ghi chú chung', 'warn');
      }
      return false;
    }
    var targetPerThread = state.perThread;
    var targetThreadId = activeThreadIdOf(state.activeThread);
    var textToSave = el.memoInput.value;
    var saveOpts = targetPerThread
      ? (targetThreadId ? { perThread: true, threadId: targetThreadId } : { perThread: true })
      : { perThread: false };
    try {
      await Teza.local.set('memo', textToSave, saveOpts);
    } catch (err) {
      if (state.perThread === targetPerThread && activeThreadIdOf(state.activeThread) === targetThreadId) {
        memoDirty = true;
        el.memoStatus.textContent = 'Lỗi lưu ghi chú';
      }
      try {
        await Teza.ui.toast(
          'Không lưu được ghi chú: ' + (err && err.message ? err.message : String(err)),
          'error'
        );
      } catch (_) {}
      return false;
    }
    if (state.perThread === targetPerThread && activeThreadIdOf(state.activeThread) === targetThreadId) {
      state.memo = textToSave;
      memoDirty = el.memoInput.value !== textToSave;
      el.memoStatus.textContent = memoDirty ? 'Chưa lưu...' : 'Đã lưu';
    }
    if (showToast) {
      await Teza.ui.toast('Đã lưu ghi chú', 'success');
    }
    return true;
  }

  function updateHeader() {
    var threadName = activeThreadNameOf(state.activeThread);
    if (!state.perThread) {
      el.threadLabel.textContent = 'Phạm vi: Ghi chú chung mọi hội thoại';
    } else if (threadName) {
      el.threadLabel.textContent = 'Hội thoại: ' + threadName;
    } else {
      el.threadLabel.textContent = 'Chưa chọn hội thoại (chọn bên trái hoặc dùng Ghi chú chung)';
    }
    var openCount = state.tasks.filter(function (t) { return !t.done; }).length;
    el.openCountBadge.textContent = openCount + ' việc mở';
  }

  function priorityBadge(priority) {
    var span = document.createElement('span');
    span.className = 'tz-badge ' + (
      priority === 'high' ? 'tz-badge-danger' :
      priority === 'low' ? 'tz-badge-info' : 'tz-badge-warn'
    );
    span.textContent = priority === 'high' ? 'Cao' : priority === 'low' ? 'Thấp' : 'TB';
    return span;
  }

  function renderFilterButtons() {
    var map = [
      ['all', el.filterAll],
      ['open', el.filterOpen],
      ['done', el.filterDone]
    ];
    for (var i = 0; i < map.length; i++) {
      var active = state.filter === map[i][0];
      map[i][1].className = active ? 'tz-btn tz-btn-sm tz-btn-primary' : 'tz-btn tz-btn-sm';
    }
  }

  function renderTasks() {
    updateHeader();
    renderFilterButtons();
    el.taskList.textContent = '';

    var visible = state.tasks.filter(function (item) {
      if (state.filter === 'open') return !item.done;
      if (state.filter === 'done') return item.done;
      return true;
    });

    if (visible.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'tz-empty';
      empty.textContent = 'Chưa có đầu việc nào. Nhập ở trên hoặc chuột phải vào tin nhắn -> "Gửi vào Mini App...".';
      el.taskList.appendChild(empty);
      return;
    }

    visible.forEach(function (task) {
      var row = document.createElement('div');
      row.className = 'tz-card';
      row.style.padding = '9px 10px';

      var top = document.createElement('div');
      top.className = 'tz-row';
      top.style.alignItems = 'flex-start';

      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'tz-checkbox';
      cb.checked = Boolean(task.done);
      cb.addEventListener('change', async function () {
        if (!state.booted) {
          cb.checked = Boolean(task.done);
          return;
        }
        var seqAtStart = state.scopeSeq;
        var prevTasks = state.tasks.map(function (x) { return Object.assign({}, x); });
        var prevDone = Boolean(task.done);
        task.done = cb.checked;
        var saved = false;
        try {
          saved = await saveTasks();
        } catch (err) {
          saved = false;
          try {
            await Teza.ui.toast(
              'Không lưu được trạng thái đầu việc: ' + (err && err.message ? err.message : String(err)),
              'error'
            );
          } catch (_) {}
        }
        if (!saved && seqAtStart === state.scopeSeq) {
          state.tasks = prevTasks;
          task.done = prevDone;
          el.memoStatus.textContent = 'Lỗi lưu đầu việc';
        }
        if (seqAtStart === state.scopeSeq) {
          renderTasks();
        }
      });

      var body = document.createElement('div');
      body.className = 'tz-grow';

      var title = document.createElement('div');
      title.textContent = task.title;
      title.style.fontWeight = '600';
      if (task.done) {
        title.style.textDecoration = 'line-through';
        title.style.opacity = '0.6';
      }
      body.appendChild(title);

      var meta = document.createElement('div');
      meta.className = 'tz-row';
      meta.style.marginTop = '4px';
      meta.appendChild(priorityBadge(task.priority || 'normal'));
      if (task.dueDate) {
        var due = document.createElement('span');
        due.className = 'tz-muted';
        due.textContent = 'Hạn: ' + task.dueDate;
        meta.appendChild(due);
      }
      if (task.sourceSender) {
        var src = document.createElement('span');
        src.className = 'tz-muted';
        src.textContent = 'Từ: ' + task.sourceSender;
        meta.appendChild(src);
      }
      body.appendChild(meta);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'tz-btn tz-btn-sm tz-btn-danger';
      delBtn.textContent = 'Xóa';
      delBtn.addEventListener('click', async function () {
        if (!state.booted) return;
        var seqAtStart = state.scopeSeq;
        var prevTasks = state.tasks.slice();
        state.tasks = state.tasks.filter(function (x) { return x.id !== task.id; });
        var saved = false;
        try {
          saved = await saveTasks();
        } catch (err) {
          saved = false;
          try {
            await Teza.ui.toast(
              'Không xóa được đầu việc: ' + (err && err.message ? err.message : String(err)),
              'error'
            );
          } catch (_) {}
        }
        if (!saved && seqAtStart === state.scopeSeq) {
          state.tasks = prevTasks;
          el.memoStatus.textContent = 'Lỗi lưu đầu việc';
        }
        if (seqAtStart === state.scopeSeq) {
          renderTasks();
        }
      });

      top.appendChild(cb);
      top.appendChild(body);
      top.appendChild(delBtn);
      row.appendChild(top);
      el.taskList.appendChild(row);
    });
  }

  async function addTask(titleText, dueDate, priority, sourceSender) {
    var clean = String(titleText || '').trim();
    if (!clean) {
      await Teza.ui.toast('Vui lòng nhập nội dung đầu việc', 'warn');
      return false;
    }
    if (!state.booted && state.loadingPromise) {
      try {
        await state.loadingPromise;
      } catch (_) {}
    }
    if (!state.booted) {
      return false;
    }
    if (isThreadScopeBlocked()) {
      await Teza.ui.toast('Hãy chọn một hội thoại hoặc chuyển sang tab Ghi chú chung', 'warn');
      return false;
    }
    var seqAtStart = state.scopeSeq;
    var newTask = {
      id: makeId(),
      title: clean.slice(0, 300),
      dueDate: dueDate || '',
      priority: priority || 'normal',
      done: false,
      sourceSender: sourceSender || '',
      createdAt: Date.now()
    };
    state.tasks.unshift(newTask);
    var saved = false;
    try {
      saved = await saveTasks();
    } catch (err) {
      saved = false;
      try {
        await Teza.ui.toast(
          'Không lưu được đầu việc: ' + (err && err.message ? err.message : String(err)),
          'error'
        );
      } catch (_) {}
    }
    if (!saved) {
      if (seqAtStart === state.scopeSeq) {
        state.tasks = state.tasks.filter(function (x) { return x.id !== newTask.id; });
        el.memoStatus.textContent = 'Lỗi lưu đầu việc';
      }
      return false;
    }
    if (seqAtStart === state.scopeSeq) {
      renderTasks();
    }
    return true;
  }

  function extractForwardedTaskText(msg) {
    if (!msg || typeof msg !== 'object') return '';
    var text = String(msg.text || '').trim();
    if (text) return text;
    var rawAtt = String(msg.attachmentName || msg.attachment_name || '').trim();
    var mType = String(msg.msgType || msg.msg_type || '').trim().toLowerCase();
    if (rawAtt.indexOf('sticker:') === 0 || mType.indexOf('sticker') !== -1) {
      return '[Nhãn dán]';
    }
    var cleanAtt = rawAtt && rawAtt.indexOf('teza-') !== 0 ? rawAtt : '';
    if (mType.indexOf('photo') !== -1 || mType.indexOf('image') !== -1) {
      return cleanAtt ? '[Hình ảnh] ' + cleanAtt : '[Hình ảnh]';
    }
    if (mType.indexOf('video') !== -1) {
      return cleanAtt ? '[Video] ' + cleanAtt : '[Video]';
    }
    if (mType.indexOf('voice') !== -1 || mType.indexOf('audio') !== -1) {
      return '[Tin nhắn thoại]';
    }
    if (mType.indexOf('gif') !== -1) {
      return '[GIF]';
    }
    if (mType.indexOf('file') !== -1 || cleanAtt) {
      return cleanAtt ? '[Tệp] ' + cleanAtt : '[Tệp đính kèm]';
    }
    if (mType.indexOf('link') !== -1) {
      return '[Liên kết]';
    }
    if (mType.indexOf('card') !== -1 || mType.indexOf('contact') !== -1) {
      return '[Danh thiếp]';
    }
    if (mType.indexOf('location') !== -1) {
      return '[Vị trí]';
    }
    return '';
  }

  async function drainPendingForwards(expectedSeq) {
    if (drainingForwards) return;
    drainingForwards = true;
    try {
      while (state.pendingForwards.length > 0) {
        if (!state.booted || expectedSeq !== state.scopeSeq) break;
        var msg = state.pendingForwards.shift();
        var taskText = extractForwardedTaskText(msg);
        if (!taskText) continue;
        var sender = (msg && (msg.senderName || msg.sender_name)) || 'Tin nhắn';
        var ok = await addTask(taskText, '', 'high', sender);
        if (ok) {
          await Teza.ui.toast('Đã tạo đầu việc từ tin nhắn của ' + sender, 'success');
        }
      }
    } finally {
      drainingForwards = false;
    }
  }

  async function loadCurrentScope(preloadedThread) {
    clearPendingMemoSave();
    memoDirty = false;
    var mySeq = ++state.scopeSeq;
    state.booted = false;
    state.tasks = [];
    state.memo = '';
    el.memoInput.value = '';
    el.memoInput.disabled = true;
    var hasPreloaded = arguments.length > 0;
    if (hasPreloaded) {
      state.activeThread = preloadedThread || null;
    } else {
      try {
        state.activeThread = await Teza.context.getActiveThread();
      } catch (_) {
        state.activeThread = null;
      }
      if (mySeq !== state.scopeSeq) return;
    }
    if (isThreadScopeBlocked()) {
      state.tasks = [];
      state.memo = '';
      el.memoInput.value = '';
      el.memoInput.disabled = true;
      el.memoStatus.textContent = 'Chưa chọn hội thoại';
      state.booted = true;
      if (mySeq === state.scopeSeq) state.loadingPromise = null;
      renderTasks();
      return;
    }
    try {
      await pendingFlushPromise;
    } catch (_) {}
    if (mySeq !== state.scopeSeq) return;
    var opts = storageOpts();
    try {
      var storedTasks = await Teza.local.get('tasks', opts);
      if (mySeq !== state.scopeSeq) return;
      var storedMemo = await Teza.local.get('memo', opts);
      if (mySeq !== state.scopeSeq) return;
      state.tasks = Array.isArray(storedTasks) ? storedTasks : [];
      state.memo = typeof storedMemo === 'string' ? storedMemo : '';
    } catch (_) {
      if (mySeq !== state.scopeSeq) return;
      state.tasks = [];
      state.memo = '';
      el.memoInput.value = '';
      el.memoStatus.textContent = 'Lỗi tải dữ liệu';
      if (mySeq === state.scopeSeq) state.loadingPromise = null;
      renderTasks();
      return;
    }
    el.memoInput.disabled = false;
    el.memoInput.value = state.memo;
    el.memoStatus.textContent = 'Đã đồng bộ';
    state.booted = true;
    if (mySeq === state.scopeSeq) state.loadingPromise = null;
    renderTasks();
    await drainPendingForwards(mySeq);
  }

  el.scopeThreadTab.addEventListener('click', async function () {
    if (state.perThread) return;
    if (state.booted && memoDirty && !isThreadScopeBlocked()) {
      await saveMemo(false);
    }
    state.perThread = true;
    el.scopeThreadTab.classList.add('is-active');
    el.scopeThreadTab.setAttribute('aria-selected', 'true');
    el.scopeGlobalTab.classList.remove('is-active');
    el.scopeGlobalTab.setAttribute('aria-selected', 'false');
    state.loadingPromise = loadCurrentScope();
  });

  el.scopeGlobalTab.addEventListener('click', async function () {
    if (!state.perThread) return;
    if (state.booted && memoDirty && !isThreadScopeBlocked()) {
      await saveMemo(false);
    }
    state.perThread = false;
    el.scopeGlobalTab.classList.add('is-active');
    el.scopeGlobalTab.setAttribute('aria-selected', 'true');
    el.scopeThreadTab.classList.remove('is-active');
    el.scopeThreadTab.setAttribute('aria-selected', 'false');
    state.loadingPromise = loadCurrentScope();
  });

  el.addTaskBtn.addEventListener('click', async function () {
    var ok = await addTask(el.taskInput.value, el.dueInput.value, el.prioritySelect.value, '');
    if (ok) {
      el.taskInput.value = '';
      el.dueInput.value = '';
    }
  });

  el.taskInput.addEventListener('keydown', function (ev) {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Enter') {
      ev.preventDefault();
      el.addTaskBtn.click();
    }
  });

  el.filterAll.addEventListener('click', function () { state.filter = 'all'; renderTasks(); });
  el.filterOpen.addEventListener('click', function () { state.filter = 'open'; renderTasks(); });
  el.filterDone.addEventListener('click', function () { state.filter = 'done'; renderTasks(); });

  el.memoInput.addEventListener('input', function () {
    if (!state.booted) return;
    memoDirty = true;
    el.memoStatus.textContent = 'Đang lưu...';
    clearPendingMemoSave();
    if (!isThreadScopeBlocked()) {
      memoSaveTimer = setTimeout(function () {
        memoSaveTimer = null;
        if (memoDirty && state.booted) {
          saveMemo(false).catch(function () {
            el.memoStatus.textContent = 'Lỗi lưu ghi chú';
          });
        }
      }, 500);
    }
  });
  el.memoInput.addEventListener('blur', function () {
    if (state.booted && memoDirty && !isThreadScopeBlocked()) {
      saveMemo(false).catch(function () {
        el.memoStatus.textContent = 'Lỗi lưu ghi chú';
      });
    }
  });
  el.saveMemoBtn.addEventListener('click', function () {
    saveMemo(true).catch(function () {
      el.memoStatus.textContent = 'Lỗi lưu ghi chú';
    });
  });

  el.insertMemoBtn.addEventListener('click', async function () {
    var txt = el.memoInput.value.trim();
    if (!txt) {
      await Teza.ui.toast('Ghi chú đang trống', 'warn');
      return;
    }
    await Teza.composer.insertText(txt, { mode: 'append' });
    await Teza.ui.toast('Đã chèn ghi chú vào khung soạn thảo', 'success');
  });

  el.insertTasksBtn.addEventListener('click', async function () {
    var openTasks = state.tasks.filter(function (t) { return !t.done; });
    if (openTasks.length === 0) {
      await Teza.ui.toast('Không có việc đang mở để chèn', 'warn');
      return;
    }
    var lines = ['Danh sách việc cần làm:'];
    openTasks.forEach(function (t, idx) {
      var suffix = t.dueDate ? ' (Hạn: ' + t.dueDate + ')' : '';
      lines.push((idx + 1) + '. [ ] ' + t.title + suffix);
    });
    await Teza.composer.insertText(lines.join('\n'), { mode: 'append' });
    await Teza.ui.toast('Đã chèn ' + openTasks.length + ' việc vào khung chat', 'success');
  });

  Teza.context.onThreadChange(function (thread) {
    var prevThreadId = activeThreadIdOf(state.activeThread);
    var nextThreadId = activeThreadIdOf(thread);
    if (state.perThread) {
      clearPendingMemoSave();
      if (state.booted && memoDirty && prevThreadId && prevThreadId !== nextThreadId) {
        var pendingText = el.memoInput.value;
        var flushThreadId = prevThreadId;
        memoDirty = false;
        pendingFlushPromise = pendingFlushPromise.then(function () {
          return Teza.local
            .set('memo', pendingText, { perThread: true, threadId: flushThreadId })
            .catch(function () {});
        });
      }
      if (prevThreadId && prevThreadId !== nextThreadId) {
        state.pendingForwards = [];
      }
      state.activeThread = thread || null;
      state.tasks = [];
      state.memo = '';
      state.booted = false;
      state.scopeSeq += 1;
      renderTasks();
      state.loadingPromise = loadCurrentScope(state.activeThread);
    } else {
      state.activeThread = thread || null;
    }
  });

  Teza.messages.onForwarded(async function (msg) {
    var taskText = extractForwardedTaskText(msg);
    if (!taskText) return;
    if (!state.booted) {
      state.pendingForwards.push(msg);
      return;
    }
    var sender = (msg && (msg.senderName || msg.sender_name)) || 'Tin nhắn';
    var ok = await addTask(taskText, '', 'high', sender);
    if (ok) {
      await Teza.ui.toast('Đã tạo đầu việc từ tin nhắn của ' + sender, 'success');
    }
  });

  state.loadingPromise = loadCurrentScope();
})();
"#;

// ============================================================================
// 2. vn.teza.quick-quote — Mẫu trả lời nhanh & Tính báo giá
// ============================================================================

const QUICK_QUOTE_MANIFEST: &str = r#"{
  "schemaVersion": 1,
  "id": "vn.teza.quick-quote",
  "name": "Mẫu trả lời nhanh & Báo giá",
  "version": "1.0.0",
  "author": "Teza Official",
  "description": "Lưu mẫu tin nhắn trả lời nhanh và tính bảng báo giá có chiết khấu, VAT để chèn 1 chạm vào khung chat.",
  "scope": "personal",
  "placements": ["side-panel", "full"],
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": [
    "theme:read",
    "storage:local",
    "composer:insert",
    "ui:toast"
  ],
  "networkAllowlist": []
}"#;

const QUICK_QUOTE_ICON: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="16" fill="#0D9488"/>
  <path d="M16 18h32a4 4 0 0 1 4 4v20a4 4 0 0 1-4 4H26l-10 8V22a4 4 0 0 1 4-4z" fill="#FFFFFF" fill-opacity="0.18" stroke="#FFFFFF" stroke-width="2.5"/>
  <path d="M24 29h16M24 37h10" stroke="#FDE047" stroke-width="3" stroke-linecap="round"/>
</svg>"##;

const QUICK_QUOTE_HTML: &str = r#"<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Mẫu trả lời nhanh &amp; Báo giá</title>
  <link rel="stylesheet" href="teza-app://_sdk/teza-ui.css" />
</head>
<body>
  <main class="tz-app">
    <div class="tz-header">
      <div>
        <h1 class="tz-title">Mẫu nhanh &amp; Báo giá</h1>
        <p class="tz-subtitle">1 chạm chèn vào ô soạn thảo Teza</p>
      </div>
    </div>

    <div class="tz-tabs" role="tablist">
      <button id="tabTemplates" class="tz-tab is-active" type="button" aria-selected="true">Mẫu trả lời</button>
      <button id="tabQuote" class="tz-tab" type="button" aria-selected="false">Tính báo giá</button>
    </div>

    <section id="panelTemplates" class="tz-stack">
      <div class="tz-card tz-stack">
        <input id="searchTemplate" class="tz-input" type="search" placeholder="Tìm mẫu theo tên hoặc nội dung..." />
        <div id="templateList" class="tz-stack"></div>
      </div>

      <div class="tz-card tz-stack">
        <span class="tz-label">Thêm mẫu mới</span>
        <input id="newTplTitle" class="tz-input" type="text" maxlength="80" placeholder="Tên mẫu (ví dụ: Thông tin chuyển khoản)" />
        <textarea id="newTplBody" class="tz-textarea" placeholder="Nội dung mẫu trả lời..."></textarea>
        <button id="addTplBtn" class="tz-btn tz-btn-primary" type="button">+ Lưu mẫu</button>
      </div>
    </section>

    <section id="panelQuote" class="tz-stack" hidden>
      <div class="tz-card tz-stack">
        <div class="tz-field">
          <label class="tz-label" for="quoteTitle">Tiêu đề báo giá</label>
          <input id="quoteTitle" class="tz-input" type="text" value="BÁO GIÁ DỊCH VỤ / SẢN PHẨM" />
        </div>
        <div id="quoteItems" class="tz-stack"></div>
        <button id="addQuoteItemBtn" class="tz-btn" type="button">+ Thêm hạng mục</button>
      </div>

      <div class="tz-card tz-stack">
        <div class="tz-grid-2">
          <div class="tz-field">
            <label class="tz-label" for="discountPct">Chiết khấu (%)</label>
            <input id="discountPct" class="tz-input tz-num" type="number" min="0" max="100" step="0.5" value="0" />
          </div>
          <div class="tz-field">
            <label class="tz-label" for="vatPct">Thuế VAT (%)</label>
            <select id="vatPct" class="tz-select">
              <option value="0">0% (Không VAT)</option>
              <option value="8" selected>8%</option>
              <option value="10">10%</option>
            </select>
          </div>
        </div>
        <div class="tz-field">
          <label class="tz-label" for="quoteNote">Ghi chú / Hiệu lực</label>
          <input id="quoteNote" class="tz-input" type="text" value="Báo giá có hiệu lực trong 07 ngày." />
        </div>
        <hr class="tz-divider" />
        <div class="tz-row-between"><span class="tz-muted">Tạm tính</span><strong id="subtotalText" class="tz-num">0 đ</strong></div>
        <div class="tz-row-between"><span class="tz-muted">Chiết khấu</span><strong id="discountText" class="tz-num">0 đ</strong></div>
        <div class="tz-row-between"><span class="tz-muted">Thuế VAT</span><strong id="vatText" class="tz-num">0 đ</strong></div>
        <div class="tz-row-between"><span class="tz-label">TỔNG CỘNG</span><strong id="grandTotalText" class="tz-num" style="font-size:16px;color:var(--accent)">0 đ</strong></div>
        <div class="tz-row">
          <button id="insertQuoteBtn" class="tz-btn tz-btn-primary tz-grow" type="button">Chèn báo giá vào chat</button>
          <button id="resetQuoteBtn" class="tz-btn" type="button">Làm mới</button>
        </div>
      </div>
    </section>
  </main>
  <script src="app.js" defer></script>
</body>
</html>
"#;

const QUICK_QUOTE_JS: &str = r#"(function () {
  'use strict';

  var DEFAULT_TEMPLATES = [
    {
      id: 'tpl_greet',
      title: 'Chào khách & tiếp nhận',
      body: 'Dạ em chào anh/chị ạ. Em đã nhận được thông tin, em xin kiểm tra và phản hồi chi tiết trong ít phút ạ!'
    },
    {
      id: 'tpl_confirm',
      title: 'Xác nhận đơn hàng',
      body: 'Em xin xác nhận đã lên đơn thành công cho anh/chị. Dự kiến giao hàng trong ngày làm việc tiếp theo ạ.'
    },
    {
      id: 'tpl_bank',
      title: 'Thông tin chuyển khoản',
      body: 'Thông tin thanh toán:\n- Ngân hàng: Vietcombank\n- Số tài khoản: 0123456789\n- Chủ tài khoản: CONG TY ABC\n- Nội dung: Thanh toan don hang'
    },
    {
      id: 'tpl_meeting',
      title: 'Hẹn lịch trao đổi',
      body: 'Anh/chị cho em xin khung giờ thuận tiện hôm nay hoặc sáng mai để bên em gọi trao đổi nhanh 10 phút nhé!'
    }
  ];

  var state = {
    templates: DEFAULT_TEMPLATES.slice(),
    items: [
      { id: 'i1', name: 'Gói triển khai tiêu chuẩn', qty: 1, price: 2500000 }
    ]
  };

  var vndFmt = new Intl.NumberFormat('vi-VN');
  function fmtMoney(n) {
    return vndFmt.format(Math.round(Number(n) || 0)) + ' đ';
  }

  var el = {
    tabTemplates: document.getElementById('tabTemplates'),
    tabQuote: document.getElementById('tabQuote'),
    panelTemplates: document.getElementById('panelTemplates'),
    panelQuote: document.getElementById('panelQuote'),
    searchTemplate: document.getElementById('searchTemplate'),
    templateList: document.getElementById('templateList'),
    newTplTitle: document.getElementById('newTplTitle'),
    newTplBody: document.getElementById('newTplBody'),
    addTplBtn: document.getElementById('addTplBtn'),
    quoteTitle: document.getElementById('quoteTitle'),
    quoteItems: document.getElementById('quoteItems'),
    addQuoteItemBtn: document.getElementById('addQuoteItemBtn'),
    discountPct: document.getElementById('discountPct'),
    vatPct: document.getElementById('vatPct'),
    quoteNote: document.getElementById('quoteNote'),
    subtotalText: document.getElementById('subtotalText'),
    discountText: document.getElementById('discountText'),
    vatText: document.getElementById('vatText'),
    grandTotalText: document.getElementById('grandTotalText'),
    insertQuoteBtn: document.getElementById('insertQuoteBtn'),
    resetQuoteBtn: document.getElementById('resetQuoteBtn')
  };

  function switchTab(tab) {
    var isTpl = tab === 'templates';
    el.tabTemplates.classList.toggle('is-active', isTpl);
    el.tabTemplates.setAttribute('aria-selected', String(isTpl));
    el.tabQuote.classList.toggle('is-active', !isTpl);
    el.tabQuote.setAttribute('aria-selected', String(!isTpl));
    el.panelTemplates.hidden = !isTpl;
    el.panelQuote.hidden = isTpl;
  }

  async function persistTemplates() {
    await Teza.local.set('quick_templates', state.templates, { perThread: false });
  }

  function renderTemplates() {
    var q = (el.searchTemplate.value || '').trim().toLowerCase();
    el.templateList.textContent = '';
    var filtered = state.templates.filter(function (tpl) {
      if (!q) return true;
      return (tpl.title + ' ' + tpl.body).toLowerCase().indexOf(q) !== -1;
    });

    if (filtered.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'tz-empty';
      empty.textContent = 'Không tìm thấy mẫu phù hợp.';
      el.templateList.appendChild(empty);
      return;
    }

    filtered.forEach(function (tpl) {
      var card = document.createElement('div');
      card.className = 'tz-stat tz-stack';

      var head = document.createElement('div');
      head.className = 'tz-row-between';

      var title = document.createElement('strong');
      title.textContent = tpl.title;
      head.appendChild(title);

      var actions = document.createElement('div');
      actions.className = 'tz-row';

      var insertBtn = document.createElement('button');
      insertBtn.type = 'button';
      insertBtn.className = 'tz-btn tz-btn-sm tz-btn-primary';
      insertBtn.textContent = 'Chèn';
      insertBtn.addEventListener('click', async function () {
        await Teza.composer.insertText(tpl.body, { mode: 'append' });
        await Teza.ui.toast('Đã chèn mẫu "' + tpl.title + '"', 'success');
      });

      var replaceBtn = document.createElement('button');
      replaceBtn.type = 'button';
      replaceBtn.className = 'tz-btn tz-btn-sm';
      replaceBtn.textContent = 'Thay ô nhập';
      replaceBtn.addEventListener('click', async function () {
        await Teza.composer.insertText(tpl.body, { mode: 'replace' });
        await Teza.ui.toast('Đã thay nội dung khung chat', 'success');
      });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'tz-btn tz-btn-sm tz-btn-danger';
      delBtn.textContent = 'Xóa';
      delBtn.addEventListener('click', async function () {
        state.templates = state.templates.filter(function (x) { return x.id !== tpl.id; });
        await persistTemplates();
        renderTemplates();
      });

      actions.appendChild(insertBtn);
      actions.appendChild(replaceBtn);
      actions.appendChild(delBtn);
      head.appendChild(actions);

      var preview = document.createElement('div');
      preview.className = 'tz-muted';
      preview.style.whiteSpace = 'pre-wrap';
      preview.textContent = tpl.body;

      card.appendChild(head);
      card.appendChild(preview);
      el.templateList.appendChild(card);
    });
  }

  function calcQuote() {
    var subtotal = 0;
    state.items.forEach(function (item) {
      subtotal += (Number(item.qty) || 0) * (Number(item.price) || 0);
    });
    var discPct = Math.max(0, Math.min(100, Number(el.discountPct.value) || 0));
    var discount = subtotal * (discPct / 100);
    var afterDiscount = Math.max(0, subtotal - discount);
    var vatPct = Math.max(0, Number(el.vatPct.value) || 0);
    var vat = afterDiscount * (vatPct / 100);
    var total = afterDiscount + vat;

    el.subtotalText.textContent = fmtMoney(subtotal);
    el.discountText.textContent = '-' + fmtMoney(discount);
    el.vatText.textContent = fmtMoney(vat);
    el.grandTotalText.textContent = fmtMoney(total);

    return { subtotal: subtotal, discPct: discPct, discount: discount, vatPct: vatPct, vat: vat, total: total };
  }

  function renderQuoteItems() {
    el.quoteItems.textContent = '';
    state.items.forEach(function (item, idx) {
      var box = document.createElement('div');
      box.className = 'tz-stat tz-stack';

      var row1 = document.createElement('div');
      row1.className = 'tz-row';
      var nameIn = document.createElement('input');
      nameIn.className = 'tz-input tz-grow';
      nameIn.type = 'text';
      nameIn.placeholder = 'Tên hàng hóa / dịch vụ';
      nameIn.value = item.name;
      nameIn.addEventListener('input', function () {
        item.name = nameIn.value;
      });

      var rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'tz-btn tz-btn-sm tz-btn-danger';
      rmBtn.textContent = '×';
      rmBtn.disabled = state.items.length <= 1;
      rmBtn.addEventListener('click', function () {
        state.items.splice(idx, 1);
        renderQuoteItems();
      });

      row1.appendChild(nameIn);
      row1.appendChild(rmBtn);

      var row2 = document.createElement('div');
      row2.className = 'tz-grid-2';

      var qtyIn = document.createElement('input');
      qtyIn.className = 'tz-input tz-num';
      qtyIn.type = 'number';
      qtyIn.min = '0';
      qtyIn.step = '1';
      qtyIn.placeholder = 'Số lượng';
      qtyIn.value = String(item.qty);
      qtyIn.addEventListener('input', function () {
        item.qty = Number(qtyIn.value) || 0;
        calcQuote();
      });

      var priceIn = document.createElement('input');
      priceIn.className = 'tz-input tz-num';
      priceIn.type = 'number';
      priceIn.min = '0';
      priceIn.step = '10000';
      priceIn.placeholder = 'Đơn giá (VNĐ)';
      priceIn.value = String(item.price);
      priceIn.addEventListener('input', function () {
        item.price = Number(priceIn.value) || 0;
        calcQuote();
      });

      row2.appendChild(qtyIn);
      row2.appendChild(priceIn);

      box.appendChild(row1);
      box.appendChild(row2);
      el.quoteItems.appendChild(box);
    });
    calcQuote();
  }

  el.tabTemplates.addEventListener('click', function () { switchTab('templates'); });
  el.tabQuote.addEventListener('click', function () { switchTab('quote'); });
  el.searchTemplate.addEventListener('input', renderTemplates);

  el.addTplBtn.addEventListener('click', async function () {
    var title = el.newTplTitle.value.trim();
    var body = el.newTplBody.value.trim();
    if (!title || !body) {
      await Teza.ui.toast('Vui lòng nhập đủ tên mẫu và nội dung', 'warn');
      return;
    }
    state.templates.unshift({
      id: 'tpl_' + Date.now().toString(36),
      title: title,
      body: body
    });
    await persistTemplates();
    el.newTplTitle.value = '';
    el.newTplBody.value = '';
    renderTemplates();
    await Teza.ui.toast('Đã lưu mẫu trả lời mới', 'success');
  });

  el.addQuoteItemBtn.addEventListener('click', function () {
    state.items.push({ id: 'i_' + Date.now().toString(36), name: '', qty: 1, price: 0 });
    renderQuoteItems();
  });
  el.discountPct.addEventListener('input', calcQuote);
  el.vatPct.addEventListener('change', calcQuote);

  el.resetQuoteBtn.addEventListener('click', function () {
    state.items = [{ id: 'i1', name: 'Hạng mục 1', qty: 1, price: 0 }];
    el.discountPct.value = '0';
    renderQuoteItems();
  });

  el.insertQuoteBtn.addEventListener('click', async function () {
    var calc = calcQuote();
    var lines = [(el.quoteTitle.value.trim() || 'BÁO GIÁ')];
    lines.push('------------------------');
    state.items.forEach(function (item, idx) {
      var name = (item.name || '').trim() || ('Hạng mục ' + (idx + 1));
      var lineTotal = (Number(item.qty) || 0) * (Number(item.price) || 0);
      lines.push((idx + 1) + '. ' + name + ' | SL: ' + item.qty + ' x ' + fmtMoney(item.price) + ' = ' + fmtMoney(lineTotal));
    });
    lines.push('------------------------');
    lines.push('Tạm tính: ' + fmtMoney(calc.subtotal));
    if (calc.discount > 0) {
      lines.push('Chiết khấu (' + calc.discPct + '%): -' + fmtMoney(calc.discount));
    }
    if (calc.vatPct > 0) {
      lines.push('Thuế VAT (' + calc.vatPct + '%): ' + fmtMoney(calc.vat));
    }
    lines.push('TỔNG THANH TOÁN: ' + fmtMoney(calc.total));
    var note = el.quoteNote.value.trim();
    if (note) {
      lines.push('Ghi chú: ' + note);
    }

    await Teza.composer.insertText(lines.join('\n'), { mode: 'append' });
    await Teza.ui.toast('Đã chèn bảng báo giá vào ô soạn thảo', 'success');
  });

  async function init() {
    try {
      var saved = await Teza.local.get('quick_templates', { perThread: false });
      if (Array.isArray(saved) && saved.length > 0) {
        state.templates = saved;
      }
    } catch (_) {}
    renderTemplates();
    renderQuoteItems();
  }

  init();
})();
"#;

// ============================================================================
// 3. vn.teza.bill-split — Chia tiền nhóm & Tính nhanh
// ============================================================================

const BILL_SPLIT_MANIFEST: &str = r#"{
  "schemaVersion": 1,
  "id": "vn.teza.bill-split",
  "name": "Chia tiền nhóm & Tính nhanh",
  "version": "1.0.0",
  "author": "Teza Official",
  "description": "Chia tiền ăn trưa, cà phê, đặt đồ theo kiểu chia đều hoặc chia theo tỷ trọng/món riêng và chèn bảng kê gọn vào khung chat.",
  "scope": "personal",
  "placements": ["side-panel", "full"],
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": [
    "theme:read",
    "storage:local",
    "thread:context",
    "composer:insert",
    "ui:toast"
  ],
  "networkAllowlist": []
}"#;

const BILL_SPLIT_ICON: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="16" fill="#D97706"/>
  <circle cx="32" cy="32" r="19" fill="#FFFFFF" fill-opacity="0.18" stroke="#FFFFFF" stroke-width="2.5"/>
  <path d="M32 20v24M38 25c0-2.5-2.7-4-6-4s-6 1.5-6 4 2.5 3.6 6 4.5 6 2 6 4.7-2.7 4.3-6 4.3-6-1.6-6-4.3" stroke="#FEF08A" stroke-width="2.8" stroke-linecap="round"/>
</svg>"##;

const BILL_SPLIT_HTML: &str = r#"<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Chia tiền nhóm &amp; Tính nhanh</title>
  <link rel="stylesheet" href="teza-app://_sdk/teza-ui.css" />
</head>
<body>
  <main class="tz-app">
    <div class="tz-header">
      <div>
        <h1 class="tz-title">Chia tiền nhóm</h1>
        <p class="tz-subtitle">Chia đều hoặc chia theo phần/món riêng</p>
      </div>
      <span id="summaryBadge" class="tz-badge">0 đ</span>
    </div>

    <div class="tz-tabs" role="tablist">
      <button id="modeEqualTab" class="tz-tab is-active" type="button" aria-selected="true">Chia đều</button>
      <button id="modeWeightedTab" class="tz-tab" type="button" aria-selected="false">Chia theo phần / món</button>
    </div>

    <section class="tz-card tz-stack">
      <div class="tz-field">
        <label class="tz-label" for="billTitle">Tên khoản chi</label>
        <input id="billTitle" class="tz-input" type="text" value="Cơm trưa nhóm" />
      </div>
      <div class="tz-grid-2">
        <div id="equalTotalField" class="tz-field">
          <label class="tz-label" for="totalAmount">Tổng hóa đơn (VNĐ)</label>
          <input id="totalAmount" class="tz-input tz-num" type="number" min="0" step="1000" value="300000" />
        </div>
        <div class="tz-field">
          <label class="tz-label" for="sharedExtra">Phí ship / phụ thu (+ hoặc -)</label>
          <input id="sharedExtra" class="tz-input tz-num" type="number" step="1000" value="0" />
        </div>
      </div>
      <div class="tz-field">
        <label class="tz-label" for="roundStep">Làm tròn</label>
        <select id="roundStep" class="tz-select">
          <option value="1000" selected>Làm tròn 1.000 đ</option>
          <option value="5000">Làm tròn 5.000 đ</option>
          <option value="1">Chính xác từng đồng</option>
        </select>
      </div>
    </section>

    <section class="tz-card tz-stack">
      <div class="tz-row-between">
        <span class="tz-label">Thành viên tham gia</span>
        <button id="addMemberBtn" class="tz-btn tz-btn-sm" type="button">+ Thêm người</button>
      </div>
      <div id="memberList" class="tz-stack"></div>
    </section>

    <section class="tz-card tz-stack">
      <div class="tz-field">
        <label class="tz-label" for="bankInfo">Thông tin nhận chuyển khoản (tự lưu)</label>
        <input id="bankInfo" class="tz-input" type="text" placeholder="Ví dụ: MB Bank 0987654321 - Nguyen Van A" />
      </div>
      <div class="tz-row">
        <button id="insertBillBtn" class="tz-btn tz-btn-primary tz-grow" type="button">Chèn bảng chia tiền vào chat</button>
        <button id="saveBankBtn" class="tz-btn" type="button">Lưu STK</button>
      </div>
    </section>
  </main>
  <script src="app.js" defer></script>
</body>
</html>
"#;

const BILL_SPLIT_JS: &str = r#"(function () {
  'use strict';

  var vnd = new Intl.NumberFormat('vi-VN');
  function fmt(n) {
    return vnd.format(Math.round(Number(n) || 0)) + ' đ';
  }

  var state = {
    mode: 'equal',
    members: [
      { id: 'm1', name: 'An', share: 1, itemAmount: 55000, paid: false },
      { id: 'm2', name: 'Bình', share: 1, itemAmount: 65000, paid: false },
      { id: 'm3', name: 'Chi', share: 1, itemAmount: 50000, paid: false }
    ]
  };

  var el = {
    summaryBadge: document.getElementById('summaryBadge'),
    modeEqualTab: document.getElementById('modeEqualTab'),
    modeWeightedTab: document.getElementById('modeWeightedTab'),
    billTitle: document.getElementById('billTitle'),
    equalTotalField: document.getElementById('equalTotalField'),
    totalAmount: document.getElementById('totalAmount'),
    sharedExtra: document.getElementById('sharedExtra'),
    roundStep: document.getElementById('roundStep'),
    addMemberBtn: document.getElementById('addMemberBtn'),
    memberList: document.getElementById('memberList'),
    bankInfo: document.getElementById('bankInfo'),
    insertBillBtn: document.getElementById('insertBillBtn'),
    saveBankBtn: document.getElementById('saveBankBtn')
  };

  function roundBy(value, step) {
    if (step <= 1) return Math.round(value);
    return Math.round(value / step) * step;
  }

  function computeShares() {
    var extra = Number(el.sharedExtra.value) || 0;
    var step = Math.max(1, Number(el.roundStep.value) || 1);
    var results = [];
    var grandTotal = 0;

    if (state.mode === 'equal') {
      var baseTotal = Math.max(0, Number(el.totalAmount.value) || 0);
      grandTotal = Math.max(0, baseTotal + extra);
      var totalWeight = state.members.reduce(function (acc, m) {
        return acc + Math.max(0, Number(m.share) || 0);
      }, 0);
      state.members.forEach(function (m) {
        var w = Math.max(0, Number(m.share) || 0);
        var raw = totalWeight > 0 ? (grandTotal * (w / totalWeight)) : 0;
        results.push({ member: m, amount: roundBy(raw, step) });
      });
    } else {
      var baseSum = state.members.reduce(function (acc, m) {
        return acc + Math.max(0, Number(m.itemAmount) || 0);
      }, 0);
      grandTotal = Math.max(0, baseSum + extra);
      var count = state.members.length;
      state.members.forEach(function (m) {
        var base = Math.max(0, Number(m.itemAmount) || 0);
        var extraPart = baseSum > 0
          ? extra * (base / baseSum)
          : (count > 0 ? extra / count : 0);
        results.push({ member: m, amount: Math.max(0, roundBy(base + extraPart, step)) });
      });
    }

    el.summaryBadge.textContent = fmt(grandTotal);
    return { grandTotal: grandTotal, results: results };
  }

  function renderMembers() {
    var computed = computeShares();
    el.memberList.textContent = '';

    computed.results.forEach(function (entry, idx) {
      var m = entry.member;
      var box = document.createElement('div');
      box.className = 'tz-stat';

      var row = document.createElement('div');
      row.className = 'tz-row';

      var paidCb = document.createElement('input');
      paidCb.type = 'checkbox';
      paidCb.className = 'tz-checkbox';
      paidCb.title = 'Đã chuyển khoản';
      paidCb.checked = Boolean(m.paid);
      paidCb.addEventListener('change', function () {
        m.paid = paidCb.checked;
        renderMembers();
      });

      var nameIn = document.createElement('input');
      nameIn.className = 'tz-input tz-grow';
      nameIn.type = 'text';
      nameIn.placeholder = 'Tên thành viên';
      nameIn.value = m.name;
      nameIn.addEventListener('input', function () {
        m.name = nameIn.value;
      });

      var valIn = document.createElement('input');
      valIn.className = 'tz-input tz-num';
      valIn.style.width = state.mode === 'equal' ? '68px' : '105px';
      valIn.type = 'number';
      valIn.min = '0';
      if (state.mode === 'equal') {
        valIn.step = '0.5';
        valIn.title = 'Hệ số chia (mặc định 1)';
        valIn.value = String(m.share);
        valIn.addEventListener('input', function () {
          m.share = Number(valIn.value) || 0;
          updateAmountsOnly();
        });
      } else {
        valIn.step = '1000';
        valIn.title = 'Tiền món riêng (VNĐ)';
        valIn.value = String(m.itemAmount);
        valIn.addEventListener('input', function () {
          m.itemAmount = Number(valIn.value) || 0;
          updateAmountsOnly();
        });
      }

      var amtBadge = document.createElement('span');
      amtBadge.className = m.paid ? 'tz-badge tz-badge-success tz-num' : 'tz-badge tz-num';
      amtBadge.dataset.memberId = m.id;
      amtBadge.textContent = fmt(entry.amount);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'tz-btn tz-btn-sm tz-btn-danger';
      delBtn.textContent = '×';
      delBtn.disabled = state.members.length <= 1;
      delBtn.addEventListener('click', function () {
        state.members.splice(idx, 1);
        renderMembers();
      });

      row.appendChild(paidCb);
      row.appendChild(nameIn);
      row.appendChild(valIn);
      row.appendChild(amtBadge);
      row.appendChild(delBtn);
      box.appendChild(row);
      el.memberList.appendChild(box);
    });
  }

  function updateAmountsOnly() {
    var computed = computeShares();
    computed.results.forEach(function (entry) {
      var badge = el.memberList.querySelector('[data-member-id="' + entry.member.id + '"]');
      if (badge) {
        badge.textContent = fmt(entry.amount);
      }
    });
  }

  function setMode(mode) {
    state.mode = mode;
    var isEq = mode === 'equal';
    el.modeEqualTab.classList.toggle('is-active', isEq);
    el.modeEqualTab.setAttribute('aria-selected', String(isEq));
    el.modeWeightedTab.classList.toggle('is-active', !isEq);
    el.modeWeightedTab.setAttribute('aria-selected', String(!isEq));
    el.equalTotalField.hidden = !isEq;
    renderMembers();
  }

  el.modeEqualTab.addEventListener('click', function () { setMode('equal'); });
  el.modeWeightedTab.addEventListener('click', function () { setMode('weighted'); });
  el.totalAmount.addEventListener('input', updateAmountsOnly);
  el.sharedExtra.addEventListener('input', updateAmountsOnly);
  el.roundStep.addEventListener('change', updateAmountsOnly);

  el.addMemberBtn.addEventListener('click', function () {
    state.members.push({
      id: 'm_' + Date.now().toString(36),
      name: 'Người ' + (state.members.length + 1),
      share: 1,
      itemAmount: 0,
      paid: false
    });
    renderMembers();
  });

  el.saveBankBtn.addEventListener('click', async function () {
    await Teza.local.set('bank_info', el.bankInfo.value.trim(), { perThread: false });
    await Teza.ui.toast('Đã lưu thông tin chuyển khoản', 'success');
  });

  el.insertBillBtn.addEventListener('click', async function () {
    var computed = computeShares();
    var title = el.billTitle.value.trim() || 'CHIA TIỀN NHÓM';
    var lines = ['BẢNG CHIA TIỀN: ' + title];
    lines.push('Tổng cộng: ' + fmt(computed.grandTotal));
    lines.push('------------------------');
    computed.results.forEach(function (entry, idx) {
      var name = (entry.member.name || '').trim() || ('Thành viên ' + (idx + 1));
      var status = entry.member.paid ? ' [Đã CK]' : '';
      lines.push((idx + 1) + '. ' + name + ': ' + fmt(entry.amount) + status);
    });
    var bank = el.bankInfo.value.trim();
    if (bank) {
      lines.push('------------------------');
      lines.push('STK nhận: ' + bank);
    }
    await Teza.composer.insertText(lines.join('\n'), { mode: 'append' });
    await Teza.ui.toast('Đã chèn bảng chia tiền vào khung chat', 'success');
  });

  async function init() {
    try {
      var savedBank = await Teza.local.get('bank_info', { perThread: false });
      if (typeof savedBank === 'string') {
        el.bankInfo.value = savedBank;
      }
    } catch (_) {}
    renderMembers();
  }

  init();
})();
"#;

// ============================================================================
// 4. vn.teza.overtime-register — Manpower Control Daily & Tăng ca (Group Mini App)
// ============================================================================

const OVERTIME_MANIFEST: &str = r#"{
  "schemaVersion": 1,
  "id": "vn.teza.overtime-register",
  "name": "Đăng ký tăng ca (Manpower Daily)",
  "version": "2.3.0",
  "author": "Teza Official",
  "description": "Lưu sẵn Manpower chuẩn (N Working) & lý do OT gợi ý; điền xong bấm 1 nút Cập nhật để gửi duy nhất 1 tin đồng bộ nhóm, xuất Excel (.xlsx), copy hoặc xuất ảnh PNG và gửi trực tiếp vào nhóm.",
  "scope": "group",
  "placements": ["side-panel", "full"],
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": [
    "theme:read",
    "storage:local",
    "group:info",
    "group:db",
    "composer:insert",
    "chat:post_summary",
    "ui:toast",
    "ui:export_csv"
  ],
  "networkAllowlist": []
}"#;

const OVERTIME_ICON: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="16" fill="#1D6F42"/>
  <rect x="13" y="15" width="38" height="34" rx="5" fill="#FFFFFF" fill-opacity="0.16" stroke="#FFFFFF" stroke-width="2.4"/>
  <path d="M13 24h38M25 24v25M39 24v25M13 33h38M13 41h38" stroke="#FFFFFF" stroke-width="2" stroke-opacity="0.88"/>
  <circle cx="46" cy="46" r="10" fill="#FDE047"/>
  <path d="M46 41v5l3.5 2" stroke="#14532D" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>"##;

const OVERTIME_CSS: &str = r#"/* Manpower Control Daily — Excel-faithful offline sheet styling */
.mp-app {
  max-width: 1080px;
}

.mp-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mp-date-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.mp-date-input {
  width: auto;
  min-width: 142px;
  padding: 5px 8px;
}

.mp-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.mp-meta-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--tz-radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}

.mp-meta-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 78px;
}

.mp-meta-input {
  width: 84px;
  padding: 5px 8px;
  font-size: 12.5px;
  text-align: center;
}

.mp-sheet-surface {
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--tz-radius);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mp-sheet-wrap {
  width: 100%;
  overflow-x: auto;
}

.mp-top-table {
  border-collapse: collapse;
  font-family: Tahoma, "Segoe UI", system-ui, sans-serif;
  font-size: 12.5px;
  min-width: 310px;
}

.mp-top-table th,
.mp-top-table td {
  border: 1px solid var(--text-muted);
  padding: 4px 10px;
  text-align: center;
  vertical-align: middle;
  min-width: 74px;
}

.mp-top-table .mp-top-empty {
  border: none;
  background: transparent;
}

.mp-top-table .mp-top-label-left {
  text-align: left;
  font-weight: 600;
}

.mp-top-table .mp-top-dept {
  font-weight: 700;
}

.mp-excel-table {
  width: 100%;
  min-width: 620px;
  border-collapse: collapse;
  font-family: Tahoma, "Segoe UI", system-ui, sans-serif;
  font-size: 12.5px;
  border: 2px solid var(--text-muted);
}

.mp-excel-table th,
.mp-excel-table td {
  border: 1px solid var(--border-subtle);
  padding: 4px 6px;
  vertical-align: middle;
}

.mp-excel-table thead th {
  background: rgba(148, 163, 184, 0.16);
  color: var(--text-primary);
  font-weight: 700;
  text-align: center;
}

[data-theme="light"] .mp-excel-table thead th {
  background: #f2f2f2;
  border-color: #a6a6a6;
}

[data-theme="light"] .mp-excel-table {
  border-color: #a6a6a6;
}

[data-theme="light"] .mp-excel-table td {
  border-color: #a6a6a6;
}

.mp-col-sec {
  width: 82px;
  text-align: center;
  font-weight: 600;
}

.mp-col-pos {
  width: 118px;
  text-align: left;
  white-space: nowrap;
}

.mp-col-num {
  width: 74px;
  text-align: center;
}

.mp-col-remark {
  min-width: 220px;
  text-align: left;
}

.mp-sec-first {
  border-top: 1px solid var(--text-muted);
  border-bottom: none !important;
}

.mp-sec-mid {
  border-top: none !important;
  border-bottom: none !important;
}

.mp-sec-sub {
  border-top: none !important;
}

.mp-row-subtotal td.mp-sub-cell {
  background: rgba(96, 165, 250, 0.18);
  font-weight: 700;
}

[data-theme="light"] .mp-row-subtotal td.mp-sub-cell {
  background: #dce6f1;
}

.mp-row-gray td.mp-gray-cell {
  background: rgba(148, 163, 184, 0.15);
  font-weight: 600;
}

[data-theme="light"] .mp-row-gray td.mp-gray-cell {
  background: #f2f2f2;
}

.mp-row-sum td {
  border-bottom: 2px solid var(--text-muted);
  font-weight: 700;
}

.mp-row-sum td.mp-gray-cell {
  background: rgba(148, 163, 184, 0.2);
}

[data-theme="light"] .mp-row-sum td.mp-gray-cell {
  background: #f2f2f2;
}

.mp-row-ratio td {
  border: none !important;
  padding-top: 6px;
  font-weight: 700;
  text-align: center;
}

.mp-cell-input {
  width: 100%;
  min-width: 56px;
  padding: 4px 5px;
  text-align: center;
  font-family: Tahoma, "Segoe UI", system-ui, sans-serif;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  background: var(--bg-input);
  color: var(--text-primary);
  border: 1px solid transparent;
  border-radius: 4px;
  outline: none;
}

.mp-cell-input:hover {
  border-color: var(--border-subtle);
}

.mp-cell-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.mp-shift-input {
  width: 52px;
  padding: 2px 4px;
  font-weight: 700;
  text-align: center;
}

.mp-remark-input {
  width: 100%;
  min-height: 26px;
  padding: 4px 6px;
  font-family: Tahoma, "Segoe UI", system-ui, sans-serif;
  font-size: 12px;
  line-height: 1.35;
  resize: vertical;
  background: var(--bg-input);
  color: var(--text-primary);
  border: 1px solid transparent;
  border-radius: 4px;
  outline: none;
  display: block;
}

.mp-remark-input:hover {
  border-color: var(--border-subtle);
}

.mp-remark-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.mp-bal-neg {
  color: #dc2626;
  font-weight: 700;
}

[data-color-mode="dark"] .mp-bal-neg {
  color: #f87171;
}

.mp-bal-ok {
  color: var(--text-primary);
  font-weight: 600;
}

.mp-editor-hint {
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-muted);
  line-height: 1.25;
}

.mp-legend {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 2px 2px;
  font-family: Tahoma, "Segoe UI", system-ui, sans-serif;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary);
}

.mp-preview-strip {
  padding: 8px 10px;
  border-radius: var(--tz-radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
}

.mp-activity-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--tz-radius-sm);
  background: var(--bg-elevated);
}

.mp-activity-meta {
  font-size: 11.5px;
  color: var(--text-muted);
}

.mp-activity-remark {
  margin-top: 3px;
  font-size: 12px;
  white-space: pre-wrap;
  color: var(--text-secondary);
}

.mp-save-status {
  font-size: 11.5px;
  color: var(--text-muted);
}

.mp-baseline-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--tz-radius-sm);
  background: var(--bg-elevated);
  border: 1px dashed var(--border-subtle);
  font-size: 12px;
}

.mp-nw-inherited {
  background: var(--accent-soft);
  color: var(--text-primary);
}

.mp-reason-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--tz-radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}

.mp-reason-bar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.mp-reason-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mp-reason-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 11.5px;
  line-height: 1.25;
  cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease;
}

.mp-reason-chip:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.mp-quick-mp-box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--tz-radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
}

.mp-check-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
}

.mp-setup-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.mp-setup-table th,
.mp-setup-table td {
  border: 1px solid var(--border-subtle);
  padding: 5px 8px;
  vertical-align: middle;
}

.mp-setup-table thead th {
  background: var(--bg-elevated);
  font-weight: 700;
  text-align: center;
}

.mp-preset-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--tz-radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  font-size: 12.5px;
}

.mp-preset-meta {
  font-size: 11px;
  color: var(--text-muted);
}

.mp-commit-bar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--tz-radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.mp-commit-bar.is-dirty {
  background: var(--accent-soft);
  border-color: var(--accent);
}

.mp-commit-info {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
  font-size: 12px;
  font-weight: 600;
}

.mp-commit-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--text-muted);
}

.mp-commit-bar.is-dirty .mp-commit-dot {
  background: var(--accent);
}

.mp-row-dirty td {
  background: rgba(245, 158, 11, 0.1);
}

.mp-row-dirty td:first-child {
  box-shadow: inset 3px 0 0 var(--accent);
}
"#;

const OVERTIME_HTML: &str = r#"<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Manpower Control Daily</title>
  <link rel="stylesheet" href="teza-app://_sdk/teza-ui.css" />
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <main class="tz-app mp-app">
    <header class="tz-header">
      <div>
        <h1 class="tz-title">Manpower Control Daily</h1>
        <p id="groupHeaderMeta" class="tz-subtitle">Đang tải thông tin nhóm...</p>
      </div>
      <div class="tz-row">
        <span id="saveStatus" class="mp-save-status">Đã đồng bộ</span>
        <span class="tz-badge tz-badge-success">Cả nhóm cùng điền</span>
      </div>
    </header>

    <section class="tz-card mp-toolbar">
      <div class="mp-date-group">
        <label class="tz-label" for="sheetDate">Ngày:</label>
        <input id="sheetDate" class="tz-input mp-date-input" type="date" />
        <button id="todayBtn" class="tz-btn tz-btn-sm" type="button">Hôm nay</button>
        <span id="dateDisplayBadge" class="tz-badge tz-badge-info">--</span>
      </div>
      <div class="mp-actions">
        <button id="exportXlsxBtn" class="tz-btn tz-btn-sm" type="button">Xuất Excel (.xlsx)</button>
        <button id="copyImageBtn" class="tz-btn tz-btn-sm" type="button">Copy ảnh</button>
        <button id="exportImageBtn" class="tz-btn tz-btn-sm" type="button">Xuất ảnh</button>
        <button id="postImageBtn" class="tz-btn tz-btn-primary tz-btn-sm" type="button">Gửi ảnh vào nhóm</button>
        <button id="postSummaryBtn" class="tz-btn tz-btn-sm" type="button">Gửi tóm tắt</button>
      </div>
    </section>

    <section id="commitBar" class="mp-commit-bar" aria-live="polite">
      <div class="mp-commit-info">
        <span class="mp-commit-dot" aria-hidden="true"></span>
        <span id="commitBarText">Đã đồng bộ với nhóm. Sửa xong các ô rồi bấm "Cập nhật lên nhóm" để gửi 1 tin duy nhất.</span>
      </div>
      <div class="tz-row">
        <button id="discardDraftBtn" class="tz-btn tz-btn-sm" type="button" hidden>Hủy nháp</button>
        <button id="commitUpdateBtn" class="tz-btn tz-btn-primary tz-btn-sm" type="button" disabled>Cập nhật lên nhóm</button>
      </div>
    </section>

    <nav class="tz-tabs" role="tablist" aria-label="Chế độ nhập liệu">
      <button id="tabSheetBtn" class="tz-tab is-active" type="button" role="tab" aria-selected="true">Bảng tổng hợp (Form Excel)</button>
      <button id="tabQuickBtn" class="tz-tab" type="button" role="tab" aria-selected="false">Điền nhanh OT</button>
      <button id="tabSetupBtn" class="tz-tab" type="button" role="tab" aria-selected="false">Manpower chuẩn &amp; Lý do</button>
    </nav>

    <section id="panelSheet" class="mp-sheet-surface">
      <div class="mp-meta-strip">
        <div class="mp-meta-field">
          <label class="tz-label" for="metaDept">Bộ phận</label>
          <input id="metaDept" class="tz-input mp-meta-input" type="text" maxlength="24" value="WH" />
        </div>
        <div class="mp-meta-field">
          <label class="tz-label" for="metaDayShift">Ca Ngày</label>
          <input id="metaDayShift" class="tz-input mp-meta-input" type="text" maxlength="12" value="B" />
        </div>
        <div class="mp-meta-field">
          <label class="tz-label" for="metaNightShift">Ca Đêm</label>
          <input id="metaNightShift" class="tz-input mp-meta-input" type="text" maxlength="12" value="A" />
        </div>
        <div class="mp-meta-field">
          <label class="tz-label" for="metaVpNightOt">VP Night OT</label>
          <input id="metaVpNightOt" class="tz-input mp-meta-input tz-num" type="number" min="0" step="1" value="0" />
        </div>
        <div class="tz-grow"></div>
        <button id="saveBaselineFromSheetBtn" class="tz-btn tz-btn-sm" type="button">Lưu làm Manpower chuẩn</button>
        <button id="refreshBtn" class="tz-btn tz-btn-sm" type="button">Làm mới</button>
      </div>

      <div id="baselineStatusBanner" class="mp-baseline-banner">
        <span id="baselineStatusText">Manpower chuẩn (N Working) sẽ tự động điền sẵn cho mỗi ngày mới.</span>
        <button id="openSetupFromBannerBtn" class="tz-btn tz-btn-sm" type="button">Thiết lập Manpower</button>
      </div>

      <div id="sheetReasonBar" class="mp-reason-bar" hidden>
        <div class="mp-reason-bar-head">
          <span id="sheetReasonTarget">Gợi ý lý do OT nhanh (bấm để điền vào dòng đang chọn):</span>
          <button id="closeSheetReasonBarBtn" class="tz-btn tz-btn-sm" type="button">Ẩn</button>
        </div>
        <div id="sheetReasonChips" class="mp-reason-chips"></div>
      </div>

      <div class="mp-sheet-wrap">
        <table class="mp-top-table" aria-label="Bảng tóm tắt đầu trang">
          <tbody>
            <tr>
              <td class="mp-top-empty"></td>
              <td class="mp-top-empty"></td>
              <td id="topDateCell" colspan="2">--</td>
            </tr>
            <tr>
              <td class="mp-top-empty"></td>
              <td class="mp-top-empty"></td>
              <td class="mp-top-label-left">Day</td>
              <td class="mp-top-label-left">Night</td>
            </tr>
            <tr>
              <td id="topDeptCell" class="mp-top-dept" rowspan="2">WH</td>
              <td>Sản xuất</td>
              <td id="topProdDayCell" class="tz-num">0</td>
              <td id="topProdNightCell" class="tz-num">0</td>
            </tr>
            <tr>
              <td>VP</td>
              <td id="topVpDayCell" class="tz-num">0</td>
              <td id="topVpNightCell" class="tz-num">0</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="mp-sheet-wrap">
        <table class="mp-excel-table" aria-label="Manpower Control Daily">
          <thead>
            <tr>
              <th id="hdrDeptCell" rowspan="2" colspan="2">WH</th>
              <th id="hdrWeekdayCell" colspan="4">--</th>
            </tr>
            <tr>
              <th class="mp-col-num">N Working</th>
              <th class="mp-col-num">OT</th>
              <th class="mp-col-num">Bal</th>
              <th class="mp-col-remark">Remark (Lý do OT)</th>
            </tr>
          </thead>
          <tbody id="excelTableBody"></tbody>
        </table>
      </div>

      <div class="mp-legend">
        <div>Annual leave : Permission leave</div>
        <div>Bal : Lack of manpower compared to TO</div>
        <div>Results : Actual number of employees absent</div>
        <div>Unexpected : Not Permission leave</div>
      </div>
    </section>

    <section id="panelQuick" class="tz-stack" hidden>
      <div class="tz-card tz-stack">
        <div class="tz-row-between">
          <span class="tz-title">Đăng ký tăng ca hằng ngày (OT &amp; Lý do)</span>
          <span id="quickDateTag" class="tz-badge">--</span>
        </div>

        <div class="tz-grid-2">
          <div class="tz-field">
            <label class="tz-label" for="quickDate">Ngày</label>
            <input id="quickDate" class="tz-input" type="date" />
          </div>
          <div class="tz-field">
            <label class="tz-label" for="quickSection">Khối / Ca</label>
            <select id="quickSection" class="tz-select">
              <option value="Direct">Direct (VP / Quản lý trực tiếp)</option>
              <option value="Day">Day (Ca Ngày)</option>
              <option value="Night">Night (Ca Đêm)</option>
            </select>
          </div>
        </div>

        <div class="tz-grid-2">
          <div class="tz-field">
            <label class="tz-label" for="quickPosition">Vị trí</label>
            <select id="quickPosition" class="tz-select"></select>
          </div>
          <div class="tz-field">
            <label class="tz-label" for="quickMode">Chế độ cập nhật OT</label>
            <select id="quickMode" class="tz-select">
              <option value="add">Cộng dồn OT (+ thêm người OT &amp; nối lý do)</option>
              <option value="overwrite">Ghi đè OT (đặt lại tổng OT của dòng)</option>
            </select>
          </div>
        </div>

        <div id="quickCurrentPreview" class="mp-preview-strip">
          <span>Hiện tại: Manpower (N Working) = 0 • OT = 0 • Bal = 0</span>
        </div>

        <div class="mp-quick-mp-box">
          <span id="quickBaselineHint">Manpower chuẩn dòng này: 0 người (tự giữ nguyên khi lưu OT)</span>
          <label class="mp-check-label">
            <input id="quickAdjustNwToggle" type="checkbox" />
            <span>Điều chỉnh N Working hôm nay</span>
          </label>
        </div>

        <div class="tz-grid-2">
          <div class="tz-field">
            <label class="tz-label" for="quickOt">Số lượng OT</label>
            <input id="quickOt" class="tz-input tz-num" type="number" min="0" step="1" value="1" />
          </div>
          <div id="quickNwFieldWrap" class="tz-field" hidden>
            <label class="tz-label" for="quickNWorking">N Working hôm nay (thay đổi riêng ngày này)</label>
            <input id="quickNWorking" class="tz-input tz-num" type="number" min="0" step="1" value="0" />
          </div>
        </div>

        <div class="tz-field">
          <label class="tz-label" for="quickRemark">Lý do OT / Remark (tự động lưu vào gợi ý cho lần sau)</label>
          <textarea id="quickRemark" class="tz-textarea" maxlength="1000" placeholder="Gõ lý do hoặc bấm nhanh gợi ý bên dưới..."></textarea>
        </div>

        <div class="mp-reason-bar">
          <div class="mp-reason-bar-head">
            <span>Gợi ý lý do OT đã lưu (bấm để điền nhanh):</span>
            <span id="quickReasonCount" class="mp-preset-meta">0 mẫu</span>
          </div>
          <div id="quickReasonChips" class="mp-reason-chips"></div>
        </div>

        <div class="tz-row">
          <button id="quickStageBtn" class="tz-btn" type="button">Thêm vào nháp</button>
          <button id="quickSaveBtn" class="tz-btn tz-btn-primary tz-grow" type="button">Cập nhật lên nhóm ngay</button>
          <button id="quickResetBtn" class="tz-btn" type="button">Xóa ô nhập</button>
        </div>
      </div>

      <div class="tz-card tz-stack">
        <div class="tz-row-between">
          <span class="tz-label">Các dòng đã có dữ liệu trong ngày</span>
          <span id="activityCountBadge" class="tz-badge">0 dòng</span>
        </div>
        <div id="activityList" class="tz-stack"></div>
        <div id="activityEmpty" class="tz-empty">Chưa có ai nhập dữ liệu cho ngày này. Hãy nhập OT &amp; lý do ở trên hoặc điền trực tiếp trên Bảng tổng hợp.</div>
      </div>
    </section>

    <section id="panelSetup" class="tz-stack" hidden>
      <div class="tz-card tz-stack">
        <div class="tz-row-between">
          <div>
            <div class="tz-title">Manpower chuẩn (N Working mặc định hằng ngày)</div>
            <div id="baselineMetaInfo" class="mp-preset-meta">Thiết lập một lần cho cả nhóm. Mọi ngày mới sẽ tự điền sẵn cột N Working theo bảng này.</div>
          </div>
          <span id="setupTotalBadge" class="tz-badge tz-badge-info">Tổng: 0</span>
        </div>

        <div class="mp-meta-strip">
          <div class="mp-meta-field">
            <label class="tz-label" for="setupDept">Bộ phận</label>
            <input id="setupDept" class="tz-input mp-meta-input" type="text" maxlength="24" value="WH" />
          </div>
          <div class="mp-meta-field">
            <label class="tz-label" for="setupDayShift">Ca Ngày mặc định</label>
            <input id="setupDayShift" class="tz-input mp-meta-input" type="text" maxlength="12" value="B" />
          </div>
          <div class="mp-meta-field">
            <label class="tz-label" for="setupNightShift">Ca Đêm mặc định</label>
            <input id="setupNightShift" class="tz-input mp-meta-input" type="text" maxlength="12" value="A" />
          </div>
          <div class="tz-grow"></div>
          <button id="copyCurrentDayToSetupBtn" class="tz-btn tz-btn-sm" type="button">Lấy từ ngày đang xem</button>
        </div>

        <div class="mp-sheet-wrap">
          <table class="mp-setup-table" aria-label="Bảng thiết lập Manpower chuẩn">
            <thead>
              <tr>
                <th>Khối / Ca</th>
                <th>Vị trí</th>
                <th class="mp-col-num">Manpower (N Working)</th>
              </tr>
            </thead>
            <tbody id="setupBaselineBody"></tbody>
          </table>
        </div>

        <div class="tz-row">
          <button id="saveBaselineBtn" class="tz-btn tz-btn-primary tz-grow" type="button">Lưu Manpower chuẩn cho nhóm</button>
          <button id="applyBaselineToDateBtn" class="tz-btn" type="button">Áp dụng cho ngày đang xem</button>
        </div>
      </div>

      <div class="tz-card tz-stack">
        <div class="tz-row-between">
          <div>
            <div class="tz-title">Danh sách lý do OT gợi ý sẵn</div>
            <div class="mp-preset-meta">Mỗi lý do mới khi nhập OT cũng sẽ tự động được thêm vào đây cho cả nhóm dùng lại.</div>
          </div>
          <span id="presetCountBadge" class="tz-badge">0 mẫu</span>
        </div>

        <div class="tz-row">
          <input id="newReasonInput" class="tz-input tz-grow" type="text" maxlength="160" placeholder="Thêm lý do OT mẫu (ví dụ: Receive MAT LG, Kiểm kê kho...)" />
          <button id="addReasonBtn" class="tz-btn tz-btn-primary" type="button">Thêm mẫu</button>
        </div>

        <div id="presetList" class="tz-stack"></div>
      </div>
    </section>
  </main>
  <script src="app.js" defer></script>
</body>
</html>
"#;

const OVERTIME_JS: &str = r#"(function () {
  'use strict';

  var COLLECTION = 'manpower_daily';
  var BASELINE_RECORD_ID = 'baseline_manpower';
  var REASON_PRESETS_RECORD_ID = 'reason_presets';
  var MAX_REASON_PRESETS = 40;
  var MAX_BATCH_PAYLOAD_CHARS = 16000;
  var LOCAL_STORAGE_OPTS = { perThread: true };
  var MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  var DEFAULT_REASON_PRESETS = [
    'Receive MAT LG',
    'Prepare return MAT',
    'Hỗ trợ xuất/nhập hàng gấp',
    'Kiểm kê kho',
    'Đóng gói đơn hàng gấp',
    'Hỗ trợ chuyền sản xuất'
  ];

  var ROW_DEFS = [
    { key: 'direct_fse', section: 'Direct', position: 'FSE', excelRow: 9, isFirst: true },
    { key: 'direct_tl', section: 'Direct', position: 'Team Leader', excelRow: 10 },
    { key: 'direct_pl', section: 'Direct', position: 'Part Leader', excelRow: 11 },
    { key: 'direct_staff', section: 'Direct', position: 'Staff', excelRow: 12 },

    { key: 'day_sl', section: 'Day', position: 'Section Leader', excelRow: 14, isFirst: true },
    { key: 'day_shl', section: 'Day', position: 'Shift Leader', excelRow: 15, shiftField: 'dayShiftCode' },
    { key: 'day_driver', section: 'Day', position: 'Driver', excelRow: 16 },
    { key: 'day_line_op', section: 'Day', position: 'Line OP', excelRow: 17 },
    { key: 'day_support_op', section: 'Day', position: 'Support OP', excelRow: 18 },
    { key: 'day_os', section: 'Day', position: 'OS', excelRow: 19 },

    { key: 'night_sl', section: 'Night', position: 'Section Leader', excelRow: 21, isFirst: true },
    { key: 'night_shl', section: 'Night', position: 'Shift Leader', excelRow: 22, shiftField: 'nightShiftCode' },
    { key: 'night_driver', section: 'Night', position: 'Driver', excelRow: 23 },
    { key: 'night_line_op', section: 'Night', position: 'Line OP', excelRow: 24 },
    { key: 'night_support_op', section: 'Night', position: 'Support OP', excelRow: 25 },
    { key: 'night_os', section: 'Night', position: 'OS', excelRow: 26 }
  ];

  var VALID_ROW_KEYS = {};
  for (var vIdx = 0; vIdx < ROW_DEFS.length; vIdx += 1) {
    VALID_ROW_KEYS[ROW_DEFS[vIdx].key] = true;
  }

  var SECTIONS = ['Direct', 'Day', 'Night'];

  function todayIso() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function parseIsoDateParts(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
    if (!m) return null;
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var da = Number(m[3]);
    var dt = new Date(Date.UTC(y, mo - 1, da));
    if (
      dt.getUTCFullYear() !== y ||
      dt.getUTCMonth() !== mo - 1 ||
      dt.getUTCDate() !== da
    ) {
      return null;
    }
    return { year: y, month: mo, day: da, weekdayIdx: dt.getUTCDay() };
  }

  function formatExcelDate(iso) {
    var p = parseIsoDateParts(iso);
    if (!p) return iso || '--';
    return p.day + '-' + MONTHS_SHORT[p.month - 1];
  }

  function formatExcelWeekday(iso) {
    var p = parseIsoDateParts(iso);
    if (!p) return '--';
    return WEEKDAYS_SHORT[p.weekdayIdx];
  }

  function formatTimeShort(ts) {
    if (!ts || !Number.isFinite(Number(ts))) return '';
    var d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return '';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function toNonNegInt(val) {
    var n = Number(val);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.round(n);
  }

  function createEmptyWorkingMap() {
    var map = {};
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      map[ROW_DEFS[i].key] = 0;
    }
    return map;
  }

  function defaultBaseline() {
    return {
      hasSaved: false,
      dept: 'WH',
      dayShiftCode: 'B',
      nightShiftCode: 'A',
      workingByRow: createEmptyWorkingMap(),
      updatedBy: '',
      updatedAt: 0
    };
  }

  function defaultReasonPresetObjects() {
    var out = [];
    for (var i = 0; i < DEFAULT_REASON_PRESETS.length; i += 1) {
      out.push({ text: DEFAULT_REASON_PRESETS[i], count: 1, lastUsedAt: 0 });
    }
    return out;
  }

  function normalizeReasonPresets(rawItems) {
    if (!Array.isArray(rawItems)) return defaultReasonPresetObjects();
    var seen = {};
    var out = [];
    for (var i = 0; i < rawItems.length; i += 1) {
      var item = rawItems[i];
      var txt = '';
      var count = 1;
      var lastUsedAt = 0;
      if (typeof item === 'string') {
        txt = item.trim().slice(0, 160);
      } else if (item && typeof item === 'object') {
        txt = String(item.text || '').trim().slice(0, 160);
        count = Math.max(1, toNonNegInt(item.count || 1));
        lastUsedAt = Number(item.lastUsedAt || 0) || 0;
      }
      if (!txt) continue;
      var key = txt.toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      out.push({ text: txt, count: count, lastUsedAt: lastUsedAt });
      if (out.length >= MAX_REASON_PRESETS) break;
    }
    out.sort(function (a, b) {
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      if (b.count !== a.count) return b.count - a.count;
      return a.text.localeCompare(b.text);
    });
    return out;
  }

  function mergeReasonLinesIntoList(baseList, lines, timestamp) {
    var list = Array.isArray(baseList) ? baseList.slice() : defaultReasonPresetObjects();
    var changed = false;
    var ts = Number(timestamp || Date.now()) || Date.now();
    for (var i = 0; i < lines.length; i += 1) {
      var clean = String(lines[i] || '').trim().slice(0, 160);
      if (clean.length < 2) continue;
      var lower = clean.toLowerCase();
      var foundIdx = -1;
      for (var j = 0; j < list.length; j += 1) {
        if (list[j].text.toLowerCase() === lower) {
          foundIdx = j;
          break;
        }
      }
      if (foundIdx >= 0) {
        list[foundIdx] = {
          text: list[foundIdx].text,
          count: (list[foundIdx].count || 1) + 1,
          lastUsedAt: Math.max(list[foundIdx].lastUsedAt || 0, ts)
        };
        changed = true;
      } else {
        list.unshift({ text: clean, count: 1, lastUsedAt: ts });
        changed = true;
      }
    }
    return { list: normalizeReasonPresets(list), changed: changed };
  }

  function extractCleanReasonLines(rawText) {
    var lines = String(rawText || '').split(/\r?\n/);
    var out = [];
    var seen = {};
    for (var i = 0; i < lines.length; i += 1) {
      var clean = lines[i].trim().slice(0, 160);
      if (clean.length < 2) continue;
      var lower = clean.toLowerCase();
      if (seen[lower]) continue;
      seen[lower] = true;
      out.push(clean);
    }
    return out;
  }

  function emptyRowState(baselineNw) {
    var nw = toNonNegInt(baselineNw || 0);
    return {
      nWorking: nw,
      ot: 0,
      remark: '',
      updatedBy: '',
      updatedAt: 0,
      contributors: [],
      fromBaseline: nw > 0
    };
  }

  function cloneRow(r) {
    if (!r) return emptyRowState(0);
    return {
      nWorking: toNonNegInt(r.nWorking),
      ot: toNonNegInt(r.ot),
      remark: typeof r.remark === 'string' ? r.remark : '',
      updatedBy: typeof r.updatedBy === 'string' ? r.updatedBy : '',
      updatedAt: Number(r.updatedAt || 0) || 0,
      contributors: Array.isArray(r.contributors) ? r.contributors.slice(-30) : [],
      fromBaseline: Boolean(r.fromBaseline)
    };
  }

  function cloneRows(rowsMap) {
    var out = {};
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var rk = ROW_DEFS[i].key;
      out[rk] = cloneRow(rowsMap && rowsMap[rk]);
    }
    return out;
  }

  function cloneMeta(meta) {
    return {
      dept: (meta && typeof meta.dept === 'string' && meta.dept.trim()) ? meta.dept.trim() : 'WH',
      dayShiftCode: (meta && typeof meta.dayShiftCode === 'string') ? meta.dayShiftCode : 'B',
      nightShiftCode: (meta && typeof meta.nightShiftCode === 'string') ? meta.nightShiftCode : 'A',
      vpNightOt: toNonNegInt(meta ? meta.vpNightOt : 0)
    };
  }

  function createRowsFromBaseline(baseline) {
    var map = {};
    var working = (baseline && baseline.workingByRow) || {};
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var rk = ROW_DEFS[i].key;
      map[rk] = emptyRowState(working[rk] || 0);
    }
    return map;
  }

  function defaultMetaFromBaseline(baseline) {
    return {
      dept: (baseline && baseline.dept) ? baseline.dept : 'WH',
      dayShiftCode: (baseline && typeof baseline.dayShiftCode === 'string') ? baseline.dayShiftCode : 'B',
      nightShiftCode: (baseline && typeof baseline.nightShiftCode === 'string') ? baseline.nightShiftCode : 'A',
      vpNightOt: 0
    };
  }

  function extractRecord(rec) {
    if (!rec || typeof rec !== 'object') return null;
    var id = typeof rec.recordId === 'string'
      ? rec.recordId
      : (typeof rec._id === 'string' ? rec._id : '');
    var payload = (rec.payload && typeof rec.payload === 'object') ? rec.payload : rec;
    return {
      recordId: id,
      payload: payload,
      updatedByName: rec.updatedByName || payload.updatedBy || '',
      updatedAtMs: Number(rec.updatedAtMs || payload.updatedAt || rec._updatedAt || 0) || 0
    };
  }

  function metaRecordId(dateIso) {
    return 'meta_' + dateIso;
  }

  function batchRecordId(dateIso, partIdx) {
    var compactDate = String(dateIso || '').replace(/[^0-9]/g, '') || 'day';
    var ts = Date.now().toString(36);
    var rnd = Math.random().toString(36).slice(2, 6);
    var suffix = partIdx > 0 ? ('_' + partIdx) : '';
    return 'b_' + compactDate + '_' + ts + '_' + rnd + suffix;
  }

  function draftStorageKey(dateIso) {
    return 'draft_' + String(dateIso || '').replace(/[^0-9-]/g, '');
  }

  function sumWorkingMap(workingByRow) {
    var total = 0;
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      total += toNonNegInt((workingByRow && workingByRow[ROW_DEFS[i].key]) || 0);
    }
    return total;
  }

  function appendReasonToText(existing, reason) {
    var clean = String(reason || '').trim();
    if (!clean) return String(existing || '');
    var cur = String(existing || '').trim();
    if (!cur) return clean;
    var lines = cur.split(/\r?\n/).map(function (l) { return l.trim().toLowerCase(); });
    if (lines.indexOf(clean.toLowerCase()) >= 0) {
      return cur;
    }
    return cur + '\n' + clean;
  }

  var state = {
    activeTab: 'sheet',
    date: todayIso(),
    groupInfo: {
      groupId: '',
      name: 'Nhóm hiện tại',
      myUid: 'me',
      myName: 'Thành viên',
      myRole: 'member'
    },
    baseline: defaultBaseline(),
    reasonPresets: defaultReasonPresetObjects(),
    hasSavedReasonPresets: false,
    meta: defaultMetaFromBaseline(null),
    rows: createRowsFromBaseline(null),
    syncedMeta: defaultMetaFromBaseline(null),
    syncedRows: createRowsFromBaseline(null),
    dirtyMeta: false,
    dirtyRows: {},
    pendingReasons: [],
    draftHydratedDates: {},
    localDraftTimer: null,
    lastSyncTime: 0,
    committing: false,
    pendingReloadAfterCommit: false,
    focusedSheetRowKey: null,
    loadSeq: 0,
    switchSeq: 0,
    quickSaving: false
  };

  var el = {
    groupHeaderMeta: document.getElementById('groupHeaderMeta'),
    saveStatus: document.getElementById('saveStatus'),
    sheetDate: document.getElementById('sheetDate'),
    todayBtn: document.getElementById('todayBtn'),
    dateDisplayBadge: document.getElementById('dateDisplayBadge'),
    exportXlsxBtn: document.getElementById('exportXlsxBtn'),
    copyImageBtn: document.getElementById('copyImageBtn'),
    exportImageBtn: document.getElementById('exportImageBtn'),
    postImageBtn: document.getElementById('postImageBtn'),
    postSummaryBtn: document.getElementById('postSummaryBtn'),
    commitBar: document.getElementById('commitBar'),
    commitBarText: document.getElementById('commitBarText'),
    discardDraftBtn: document.getElementById('discardDraftBtn'),
    commitUpdateBtn: document.getElementById('commitUpdateBtn'),
    tabSheetBtn: document.getElementById('tabSheetBtn'),
    tabQuickBtn: document.getElementById('tabQuickBtn'),
    tabSetupBtn: document.getElementById('tabSetupBtn'),
    panelSheet: document.getElementById('panelSheet'),
    panelQuick: document.getElementById('panelQuick'),
    panelSetup: document.getElementById('panelSetup'),
    metaDept: document.getElementById('metaDept'),
    metaDayShift: document.getElementById('metaDayShift'),
    metaNightShift: document.getElementById('metaNightShift'),
    metaVpNightOt: document.getElementById('metaVpNightOt'),
    saveBaselineFromSheetBtn: document.getElementById('saveBaselineFromSheetBtn'),
    refreshBtn: document.getElementById('refreshBtn'),
    baselineStatusBanner: document.getElementById('baselineStatusBanner'),
    baselineStatusText: document.getElementById('baselineStatusText'),
    openSetupFromBannerBtn: document.getElementById('openSetupFromBannerBtn'),
    sheetReasonBar: document.getElementById('sheetReasonBar'),
    sheetReasonTarget: document.getElementById('sheetReasonTarget'),
    sheetReasonChips: document.getElementById('sheetReasonChips'),
    closeSheetReasonBarBtn: document.getElementById('closeSheetReasonBarBtn'),
    topDateCell: document.getElementById('topDateCell'),
    topDeptCell: document.getElementById('topDeptCell'),
    topProdDayCell: document.getElementById('topProdDayCell'),
    topProdNightCell: document.getElementById('topProdNightCell'),
    topVpDayCell: document.getElementById('topVpDayCell'),
    topVpNightCell: document.getElementById('topVpNightCell'),
    hdrDeptCell: document.getElementById('hdrDeptCell'),
    hdrWeekdayCell: document.getElementById('hdrWeekdayCell'),
    excelTableBody: document.getElementById('excelTableBody'),
    quickDate: document.getElementById('quickDate'),
    quickDateTag: document.getElementById('quickDateTag'),
    quickSection: document.getElementById('quickSection'),
    quickPosition: document.getElementById('quickPosition'),
    quickMode: document.getElementById('quickMode'),
    quickCurrentPreview: document.getElementById('quickCurrentPreview'),
    quickBaselineHint: document.getElementById('quickBaselineHint'),
    quickAdjustNwToggle: document.getElementById('quickAdjustNwToggle'),
    quickNwFieldWrap: document.getElementById('quickNwFieldWrap'),
    quickNWorking: document.getElementById('quickNWorking'),
    quickOt: document.getElementById('quickOt'),
    quickRemark: document.getElementById('quickRemark'),
    quickReasonCount: document.getElementById('quickReasonCount'),
    quickReasonChips: document.getElementById('quickReasonChips'),
    quickStageBtn: document.getElementById('quickStageBtn'),
    quickSaveBtn: document.getElementById('quickSaveBtn'),
    quickResetBtn: document.getElementById('quickResetBtn'),
    activityCountBadge: document.getElementById('activityCountBadge'),
    activityList: document.getElementById('activityList'),
    activityEmpty: document.getElementById('activityEmpty'),
    baselineMetaInfo: document.getElementById('baselineMetaInfo'),
    setupTotalBadge: document.getElementById('setupTotalBadge'),
    setupDept: document.getElementById('setupDept'),
    setupDayShift: document.getElementById('setupDayShift'),
    setupNightShift: document.getElementById('setupNightShift'),
    copyCurrentDayToSetupBtn: document.getElementById('copyCurrentDayToSetupBtn'),
    setupBaselineBody: document.getElementById('setupBaselineBody'),
    saveBaselineBtn: document.getElementById('saveBaselineBtn'),
    applyBaselineToDateBtn: document.getElementById('applyBaselineToDateBtn'),
    presetCountBadge: document.getElementById('presetCountBadge'),
    newReasonInput: document.getElementById('newReasonInput'),
    addReasonBtn: document.getElementById('addReasonBtn'),
    presetList: document.getElementById('presetList')
  };

  var rowUi = {};
  var setupInputs = {};
  var setupSubCells = {};
  var setupSumCell = null;
  var summaryUi = {
    sub: {},
    total: {},
    sum: {},
    ratioCell: null,
    dayShiftInput: null,
    nightShiftInput: null
  };

  function setSaveStatus(text) {
    el.saveStatus.textContent = text;
  }

  function getDirtyRowKeys() {
    var keys = Object.keys(state.dirtyRows);
    var out = [];
    for (var i = 0; i < keys.length; i += 1) {
      if (state.dirtyRows[keys[i]] && VALID_ROW_KEYS[keys[i]]) {
        out.push(keys[i]);
      }
    }
    return out;
  }

  function hasPendingChanges() {
    return Boolean(state.dirtyMeta || getDirtyRowKeys().length > 0);
  }

  function updateCommitBar() {
    var dirtyRows = getDirtyRowKeys();
    var dirtyRowCount = dirtyRows.length;
    var totalChanges = dirtyRowCount + (state.dirtyMeta ? 1 : 0);

    if (state.committing) {
      el.commitBar.className = 'mp-commit-bar is-dirty';
      el.commitBarText.textContent = 'Đang gửi cập nhật lên nhóm (1 tin nhắn gộp)...';
      el.commitUpdateBtn.disabled = true;
      el.commitUpdateBtn.textContent = 'Đang cập nhật...';
      el.discardDraftBtn.hidden = true;
      setSaveStatus('Đang cập nhật lên nhóm...');
      return;
    }

    if (totalChanges > 0) {
      el.commitBar.className = 'mp-commit-bar is-dirty';
      if (dirtyRowCount > 0 && state.dirtyMeta) {
        el.commitBarText.textContent =
          'Có ' + dirtyRowCount + ' dòng & thông tin ca đang sửa nháp (chưa gửi lên nhóm) — điền xong bấm "Cập nhật lên nhóm" để gửi 1 tin duy nhất.';
      } else if (dirtyRowCount > 0) {
        el.commitBarText.textContent =
          'Có ' + dirtyRowCount + ' dòng đang sửa nháp (chưa gửi lên nhóm) — điền xong bấm "Cập nhật lên nhóm" để gửi 1 tin duy nhất.';
      } else {
        el.commitBarText.textContent =
          'Thông tin bộ phận / ca đã thay đổi (chưa gửi lên nhóm) — bấm "Cập nhật lên nhóm" để đồng bộ.';
      }
      el.commitUpdateBtn.disabled = false;
      el.commitUpdateBtn.textContent = 'Cập nhật lên nhóm (' + totalChanges + ')';
      el.discardDraftBtn.hidden = false;
      el.discardDraftBtn.disabled = false;
      setSaveStatus('Chưa gửi (' + totalChanges + ' thay đổi)');
      return;
    }

    el.commitBar.className = 'mp-commit-bar';
    el.commitBarText.textContent =
      'Đã đồng bộ với nhóm. Sửa xong các ô rồi bấm "Cập nhật lên nhóm" để gửi 1 tin duy nhất.';
    el.commitUpdateBtn.disabled = true;
    el.commitUpdateBtn.textContent = 'Cập nhật lên nhóm';
    el.discardDraftBtn.hidden = true;
    setSaveStatus(state.lastSyncTime ? ('Đã đồng bộ lúc ' + formatTimeShort(state.lastSyncTime)) : 'Đã đồng bộ');
  }

  function updateRowVisualState(rowKey) {
    var ui = rowUi[rowKey];
    if (!ui) return;
    var r = state.rows[rowKey] || emptyRowState(0);
    var isDirty = Boolean(state.dirtyRows[rowKey]);
    ui.tr.className = isDirty ? 'mp-row-dirty' : '';
    if (isDirty) {
      ui.editorHint.textContent = 'Nháp chưa gửi lên nhóm';
      ui.editorHint.hidden = false;
    } else if (r.updatedBy) {
      var tStr = formatTimeShort(r.updatedAt);
      ui.editorHint.textContent = 'Cập nhật: ' + r.updatedBy + (tStr ? ' • ' + tStr : '');
      ui.editorHint.hidden = false;
    } else if (r.fromBaseline) {
      ui.editorHint.textContent = 'N Working từ Manpower chuẩn';
      ui.editorHint.hidden = false;
    } else {
      ui.editorHint.textContent = '';
      ui.editorHint.hidden = true;
    }
  }

  async function readLocalDraft(dateIso) {
    if (!window.Teza || !Teza.local || typeof Teza.local.get !== 'function') return null;
    try {
      var saved = await Teza.local.get(draftStorageKey(dateIso), LOCAL_STORAGE_OPTS);
      if (saved && typeof saved === 'object' && saved.date === dateIso) {
        return saved;
      }
    } catch (_) {}
    return null;
  }

  async function saveLocalDraftNow(targetDate) {
    var dateIso = targetDate || state.date;
    if (state.localDraftTimer) {
      clearTimeout(state.localDraftTimer);
      state.localDraftTimer = null;
    }
    if (!window.Teza || !Teza.local || typeof Teza.local.set !== 'function') return;
    if (!hasPendingChanges()) {
      await deleteLocalDraft(dateIso);
      return;
    }
    var dirtyKeys = getDirtyRowKeys();
    var draftRows = {};
    for (var i = 0; i < dirtyKeys.length; i += 1) {
      var rk = dirtyKeys[i];
      draftRows[rk] = cloneRow(state.rows[rk]);
    }
    var payload = {
      v: 2,
      date: dateIso,
      savedAt: Date.now(),
      dirtyMeta: Boolean(state.dirtyMeta),
      meta: state.dirtyMeta ? cloneMeta(state.meta) : null,
      dirtyRows: draftRows,
      pendingReasons: state.pendingReasons.slice(0, MAX_REASON_PRESETS)
    };
    try {
      await Teza.local.set(draftStorageKey(dateIso), payload, LOCAL_STORAGE_OPTS);
    } catch (_) {}
  }

  async function deleteLocalDraft(dateIso) {
    if (!window.Teza || !Teza.local || typeof Teza.local.delete !== 'function') return;
    try {
      await Teza.local.delete(draftStorageKey(dateIso), LOCAL_STORAGE_OPTS);
    } catch (_) {}
  }

  function scheduleSaveLocalDraft() {
    if (state.localDraftTimer) clearTimeout(state.localDraftTimer);
    var targetDate = state.date;
    state.localDraftTimer = setTimeout(function () {
      state.localDraftTimer = null;
      if (targetDate === state.date) {
        void saveLocalDraftNow(targetDate);
      }
    }, 250);
  }

  function markMetaDirty() {
    state.dirtyMeta = true;
    updateCommitBar();
    scheduleSaveLocalDraft();
  }

  function markRowDirty(rowKey) {
    if (!VALID_ROW_KEYS[rowKey]) return;
    state.dirtyRows[rowKey] = true;
    updateRowVisualState(rowKey);
    updateCommitBar();
    renderActivityList();
    scheduleSaveLocalDraft();
  }

  function rememberReasonsLocally(rawText) {
    var lines = extractCleanReasonLines(rawText);
    if (lines.length === 0) return false;
    var merged = mergeReasonLinesIntoList(state.reasonPresets, lines, Date.now());
    for (var i = 0; i < lines.length; i += 1) {
      var lower = lines[i].toLowerCase();
      var exists = state.pendingReasons.some(function (r) {
        return r.toLowerCase() === lower;
      });
      if (!exists && state.pendingReasons.length < MAX_REASON_PRESETS) {
        state.pendingReasons.push(lines[i]);
      }
    }
    if (merged.changed) {
      state.reasonPresets = merged.list;
      renderPresetList();
      renderQuickReasonChips();
      renderSheetReasonBar();
    }
    return merged.changed;
  }

  function autoResizeTextarea(ta) {
    if (!ta) return;
    var lines = String(ta.value || '').split('\n').length;
    ta.rows = Math.max(1, Math.min(8, lines));
  }

  function applyBalStyle(cell, bal) {
    cell.textContent = String(bal);
    cell.className = 'mp-col-num tz-num ' + (bal < 0 ? 'mp-bal-neg' : 'mp-bal-ok');
  }

  function computeAllTotals() {
    var perSection = {
      Direct: { nw: 0, ot: 0, bal: 0 },
      Day: { nw: 0, ot: 0, bal: 0 },
      Night: { nw: 0, ot: 0, bal: 0 }
    };
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var def = ROW_DEFS[i];
      var r = state.rows[def.key] || emptyRowState(0);
      var nw = toNonNegInt(r.nWorking);
      var ot = toNonNegInt(r.ot);
      var bal = ot - nw;
      perSection[def.section].nw += nw;
      perSection[def.section].ot += ot;
      perSection[def.section].bal += bal;
    }
    var totalNw = perSection.Direct.nw + perSection.Day.nw + perSection.Night.nw;
    var totalOt = perSection.Direct.ot + perSection.Day.ot + perSection.Night.ot;
    var totalBal = perSection.Direct.bal + perSection.Day.bal + perSection.Night.bal;
    var ratio = totalNw > 0 ? Math.round((totalOt / totalNw) * 100) : 0;
    return {
      Direct: perSection.Direct,
      Day: perSection.Day,
      Night: perSection.Night,
      totalNw: totalNw,
      totalOt: totalOt,
      totalBal: totalBal,
      ratioPct: ratio
    };
  }

  function filterReasonPresets(queryText) {
    var q = String(queryText || '').trim().toLowerCase();
    var lastLine = q.split(/\r?\n/).pop() || '';
    var list = state.reasonPresets || [];
    if (!lastLine) return list.slice(0, 14);
    var matched = list.filter(function (item) {
      return item.text.toLowerCase().indexOf(lastLine) >= 0;
    });
    return (matched.length > 0 ? matched : list).slice(0, 14);
  }

  function renderQuickReasonChips() {
    el.quickReasonChips.textContent = '';
    var allCount = (state.reasonPresets || []).length;
    el.quickReasonCount.textContent = allCount + ' mẫu';
    var items = filterReasonPresets(el.quickRemark.value);
    if (items.length === 0) {
      var empty = document.createElement('span');
      empty.className = 'mp-preset-meta';
      empty.textContent = 'Chưa có lý do mẫu. Khi bạn nhập lý do mới và cập nhật lên nhóm, hệ thống sẽ tự lưu để gợi ý lần sau.';
      el.quickReasonChips.appendChild(empty);
      return;
    }
    for (var i = 0; i < items.length; i += 1) {
      (function (preset) {
        var chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'mp-reason-chip';
        chip.textContent = preset.text;
        chip.title = 'Bấm để điền lý do này';
        chip.addEventListener('click', function () {
          el.quickRemark.value = appendReasonToText(el.quickRemark.value, preset.text);
          el.quickRemark.focus();
          renderQuickReasonChips();
        });
        el.quickReasonChips.appendChild(chip);
      })(items[i]);
    }
  }

  function renderSheetReasonBar() {
    var key = state.focusedSheetRowKey;
    if (!key || !rowUi[key]) {
      el.sheetReasonBar.hidden = true;
      return;
    }
    var def = ROW_DEFS.find(function (d) { return d.key === key; });
    el.sheetReasonTarget.textContent =
      'Gợi ý lý do OT cho ' + (def ? (def.section + ' — ' + def.position) : key) + ' (bấm để chèn vào nháp):';
    el.sheetReasonChips.textContent = '';
    var items = filterReasonPresets(rowUi[key].remTa.value);
    if (items.length === 0) {
      el.sheetReasonBar.hidden = true;
      return;
    }
    for (var i = 0; i < items.length; i += 1) {
      (function (preset) {
        var chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'mp-reason-chip';
        chip.textContent = preset.text;
        chip.addEventListener('mousedown', function (ev) {
          ev.preventDefault();
        });
        chip.addEventListener('click', function () {
          var ui = rowUi[key];
          if (!ui) return;
          ui.remTa.value = appendReasonToText(ui.remTa.value, preset.text);
          var cur = state.rows[key] || emptyRowState(state.baseline.workingByRow[key] || 0);
          cur.nWorking = toNonNegInt(ui.nwInp.value);
          cur.ot = toNonNegInt(ui.otInp.value);
          cur.remark = ui.remTa.value;
          cur.fromBaseline = false;
          cur.updatedBy = state.groupInfo.myName || state.groupInfo.myUid;
          cur.updatedAt = Date.now();
          state.rows[key] = cur;
          autoResizeTextarea(ui.remTa);
          applyBalStyle(ui.balTd, cur.ot - cur.nWorking);
          updateComputedCells();
          updateQuickPreview();
          rememberReasonsLocally(preset.text);
          markRowDirty(key);
          ui.remTa.focus();
        });
        el.sheetReasonChips.appendChild(chip);
      })(items[i]);
    }
    el.sheetReasonBar.hidden = false;
  }

  function renderBaselineBanner() {
    var totalMp = sumWorkingMap(state.baseline.workingByRow);
    if (state.baseline.hasSaved || totalMp > 0) {
      var who = state.baseline.updatedBy ? (' • Cập nhật bởi ' + state.baseline.updatedBy) : '';
      el.baselineStatusText.textContent =
        'Manpower chuẩn đã lưu: ' + totalMp + ' người (tự điền sẵn N Working mỗi ngày mới' + who + '). Điền xong OT & Lý do rồi bấm "Cập nhật lên nhóm".';
      el.openSetupFromBannerBtn.textContent = 'Sửa Manpower chuẩn';
    } else {
      el.baselineStatusText.textContent =
        'Chưa thiết lập Manpower chuẩn (N Working). Hãy thiết lập 1 lần để các ngày sau tự điền sẵn N Working.';
      el.openSetupFromBannerBtn.textContent = 'Thiết lập Manpower';
    }
  }

  function buildExcelTableSkeleton() {
    el.excelTableBody.textContent = '';

    for (var sIdx = 0; sIdx < SECTIONS.length; sIdx += 1) {
      var secName = SECTIONS[sIdx];
      var secRows = ROW_DEFS.filter(function (d) { return d.section === secName; });

      for (var rIdx = 0; rIdx < secRows.length; rIdx += 1) {
        (function (def) {
          var tr = document.createElement('tr');

          var tdSec = document.createElement('td');
          tdSec.className = 'mp-col-sec ' + (def.isFirst ? 'mp-sec-first' : 'mp-sec-mid');
          if (def.isFirst) {
            tdSec.textContent = def.section;
          } else if (def.shiftField) {
            var shiftInp = document.createElement('input');
            shiftInp.type = 'text';
            shiftInp.maxLength = 12;
            shiftInp.className = 'mp-cell-input mp-shift-input';
            shiftInp.setAttribute('aria-label', def.section + ' shift code');
            shiftInp.addEventListener('input', function () {
              state.meta[def.shiftField] = shiftInp.value;
              if (def.shiftField === 'dayShiftCode') {
                el.metaDayShift.value = shiftInp.value;
              } else {
                el.metaNightShift.value = shiftInp.value;
              }
              markMetaDirty();
            });
            tdSec.appendChild(shiftInp);
            if (def.shiftField === 'dayShiftCode') {
              summaryUi.dayShiftInput = shiftInp;
            } else {
              summaryUi.nightShiftInput = shiftInp;
            }
          }

          var tdPos = document.createElement('td');
          tdPos.className = 'mp-col-pos';
          tdPos.textContent = def.position;

          var tdNw = document.createElement('td');
          tdNw.className = 'mp-col-num';
          var nwInp = document.createElement('input');
          nwInp.type = 'number';
          nwInp.min = '0';
          nwInp.step = '1';
          nwInp.value = '0';
          nwInp.className = 'mp-cell-input';
          nwInp.setAttribute('aria-label', def.section + ' ' + def.position + ' N Working');
          tdNw.appendChild(nwInp);

          var tdOt = document.createElement('td');
          tdOt.className = 'mp-col-num';
          var otInp = document.createElement('input');
          otInp.type = 'number';
          otInp.min = '0';
          otInp.step = '1';
          otInp.value = '0';
          otInp.className = 'mp-cell-input';
          otInp.setAttribute('aria-label', def.section + ' ' + def.position + ' OT');
          tdOt.appendChild(otInp);

          var tdBal = document.createElement('td');
          tdBal.className = 'mp-col-num tz-num mp-bal-ok';
          tdBal.textContent = '0';

          var tdRem = document.createElement('td');
          tdRem.className = 'mp-col-remark';
          var remTa = document.createElement('textarea');
          remTa.rows = 1;
          remTa.maxLength = 1000;
          remTa.className = 'mp-remark-input';
          remTa.placeholder = 'Nhập hoặc bấm gợi ý lý do OT...';
          remTa.setAttribute('aria-label', def.section + ' ' + def.position + ' Remark');
          var editorHint = document.createElement('div');
          editorHint.className = 'mp-editor-hint';
          editorHint.hidden = true;
          tdRem.appendChild(remTa);
          tdRem.appendChild(editorHint);

          function onLocalRowEdit() {
            var cur = state.rows[def.key] || emptyRowState(state.baseline.workingByRow[def.key] || 0);
            cur.nWorking = toNonNegInt(nwInp.value);
            cur.ot = toNonNegInt(otInp.value);
            cur.remark = remTa.value;
            cur.fromBaseline = false;
            cur.updatedBy = state.groupInfo.myName || state.groupInfo.myUid;
            cur.updatedAt = Date.now();
            state.rows[def.key] = cur;
            nwInp.className = 'mp-cell-input';
            nwInp.title = '';
            autoResizeTextarea(remTa);
            applyBalStyle(tdBal, cur.ot - cur.nWorking);
            updateComputedCells();
            updateQuickPreview();
            markRowDirty(def.key);
            if (state.focusedSheetRowKey === def.key) {
              renderSheetReasonBar();
            }
          }

          nwInp.addEventListener('input', onLocalRowEdit);
          otInp.addEventListener('input', onLocalRowEdit);
          remTa.addEventListener('input', onLocalRowEdit);
          remTa.addEventListener('focus', function () {
            state.focusedSheetRowKey = def.key;
            renderSheetReasonBar();
          });
          nwInp.addEventListener('blur', function () {
            nwInp.value = String(toNonNegInt(nwInp.value));
          });
          otInp.addEventListener('blur', function () {
            otInp.value = String(toNonNegInt(otInp.value));
          });
          remTa.addEventListener('blur', function () {
            if (remTa.value && remTa.value.trim()) {
              rememberReasonsLocally(remTa.value);
              if (state.dirtyRows[def.key]) {
                scheduleSaveLocalDraft();
              }
            }
          });

          tr.appendChild(tdSec);
          tr.appendChild(tdPos);
          tr.appendChild(tdNw);
          tr.appendChild(tdOt);
          tr.appendChild(tdBal);
          tr.appendChild(tdRem);
          el.excelTableBody.appendChild(tr);

          rowUi[def.key] = {
            tr: tr,
            nwInp: nwInp,
            otInp: otInp,
            balTd: tdBal,
            remTa: remTa,
            editorHint: editorHint
          };
        })(secRows[rIdx]);
      }

      // SUB Total row (soft blue #DCE6F1)
      var trSub = document.createElement('tr');
      trSub.className = 'mp-row-subtotal';
      var tdSubSec = document.createElement('td');
      tdSubSec.className = 'mp-col-sec mp-sec-sub';
      var tdSubLbl = document.createElement('td');
      tdSubLbl.className = 'mp-col-pos mp-sub-cell';
      tdSubLbl.textContent = 'SUB Total';
      var tdSubNw = document.createElement('td');
      tdSubNw.className = 'mp-col-num tz-num mp-sub-cell';
      var tdSubOt = document.createElement('td');
      tdSubOt.className = 'mp-col-num tz-num mp-sub-cell';
      var tdSubBal = document.createElement('td');
      tdSubBal.className = 'mp-col-num tz-num mp-sub-cell';
      var tdSubRem = document.createElement('td');
      tdSubRem.className = 'mp-col-remark';

      trSub.appendChild(tdSubSec);
      trSub.appendChild(tdSubLbl);
      trSub.appendChild(tdSubNw);
      trSub.appendChild(tdSubOt);
      trSub.appendChild(tdSubBal);
      trSub.appendChild(tdSubRem);
      el.excelTableBody.appendChild(trSub);

      summaryUi.sub[secName] = { nw: tdSubNw, ot: tdSubOt, bal: tdSubBal };
    }

    var totalDefs = [
      { key: 'Direct', label: 'Direct', isFirst: true, isGray: false },
      { key: 'Day', label: 'Day', isFirst: false, isGray: true },
      { key: 'Night', label: 'Night', isFirst: false, isGray: false }
    ];
    for (var tIdx = 0; tIdx < totalDefs.length; tIdx += 1) {
      var td = totalDefs[tIdx];
      var trT = document.createElement('tr');
      if (td.isGray) trT.className = 'mp-row-gray';
      var cellCls = td.isGray ? ' mp-gray-cell' : '';

      var cSec = document.createElement('td');
      cSec.className = 'mp-col-sec ' + (td.isFirst ? 'mp-sec-first' : 'mp-sec-mid');
      if (td.isFirst) cSec.textContent = 'TOTAL';

      var cLbl = document.createElement('td');
      cLbl.className = 'mp-col-pos' + cellCls;
      cLbl.textContent = td.label;

      var cNw = document.createElement('td');
      cNw.className = 'mp-col-num tz-num' + cellCls;
      var cOt = document.createElement('td');
      cOt.className = 'mp-col-num tz-num' + cellCls;
      var cBal = document.createElement('td');
      cBal.className = 'mp-col-num tz-num' + cellCls;
      var cRem = document.createElement('td');
      cRem.className = 'mp-col-remark';

      trT.appendChild(cSec);
      trT.appendChild(cLbl);
      trT.appendChild(cNw);
      trT.appendChild(cOt);
      trT.appendChild(cBal);
      trT.appendChild(cRem);
      el.excelTableBody.appendChild(trT);

      summaryUi.total[td.key] = { nw: cNw, ot: cOt, bal: cBal, isGray: td.isGray };
    }

    var trSum = document.createElement('tr');
    trSum.className = 'mp-row-sum';
    var sumSec = document.createElement('td');
    sumSec.className = 'mp-col-sec mp-sec-sub';
    var sumLbl = document.createElement('td');
    sumLbl.className = 'mp-col-pos mp-gray-cell';
    sumLbl.textContent = 'SUM';
    var sumNw = document.createElement('td');
    sumNw.className = 'mp-col-num tz-num mp-gray-cell';
    var sumOt = document.createElement('td');
    sumOt.className = 'mp-col-num tz-num mp-gray-cell';
    var sumBal = document.createElement('td');
    sumBal.className = 'mp-col-num tz-num mp-gray-cell';
    var sumRem = document.createElement('td');
    sumRem.className = 'mp-col-remark';
    trSum.appendChild(sumSec);
    trSum.appendChild(sumLbl);
    trSum.appendChild(sumNw);
    trSum.appendChild(sumOt);
    trSum.appendChild(sumBal);
    trSum.appendChild(sumRem);
    el.excelTableBody.appendChild(trSum);
    summaryUi.sum = { nw: sumNw, ot: sumOt, bal: sumBal };

    var trRatio = document.createElement('tr');
    trRatio.className = 'mp-row-ratio';
    for (var col = 0; col < 6; col += 1) {
      var rCell = document.createElement('td');
      if (col === 3) {
        rCell.textContent = '0%';
        summaryUi.ratioCell = rCell;
      }
      trRatio.appendChild(rCell);
    }
    el.excelTableBody.appendChild(trRatio);
  }

  function buildSetupBaselineSkeleton() {
    el.setupBaselineBody.textContent = '';
    for (var sIdx = 0; sIdx < SECTIONS.length; sIdx += 1) {
      var secName = SECTIONS[sIdx];
      var secRows = ROW_DEFS.filter(function (d) { return d.section === secName; });
      for (var rIdx = 0; rIdx < secRows.length; rIdx += 1) {
        (function (def) {
          var tr = document.createElement('tr');
          var tdSec = document.createElement('td');
          tdSec.className = 'mp-col-sec';
          tdSec.textContent = def.isFirst ? def.section : '';
          var tdPos = document.createElement('td');
          tdPos.className = 'mp-col-pos';
          tdPos.textContent = def.position;
          var tdVal = document.createElement('td');
          tdVal.className = 'mp-col-num';
          var inp = document.createElement('input');
          inp.type = 'number';
          inp.min = '0';
          inp.step = '1';
          inp.value = '0';
          inp.className = 'mp-cell-input';
          inp.setAttribute('aria-label', 'Manpower chuẩn ' + def.section + ' ' + def.position);
          inp.addEventListener('input', updateSetupTotals);
          inp.addEventListener('blur', function () {
            inp.value = String(toNonNegInt(inp.value));
            updateSetupTotals();
          });
          tdVal.appendChild(inp);
          tr.appendChild(tdSec);
          tr.appendChild(tdPos);
          tr.appendChild(tdVal);
          el.setupBaselineBody.appendChild(tr);
          setupInputs[def.key] = inp;
        })(secRows[rIdx]);
      }
      var trSub = document.createElement('tr');
      trSub.className = 'mp-row-subtotal';
      var tdS1 = document.createElement('td');
      var tdS2 = document.createElement('td');
      tdS2.className = 'mp-sub-cell';
      tdS2.textContent = 'Tổng ' + secName;
      var tdS3 = document.createElement('td');
      tdS3.className = 'mp-col-num tz-num mp-sub-cell';
      tdS3.textContent = '0';
      trSub.appendChild(tdS1);
      trSub.appendChild(tdS2);
      trSub.appendChild(tdS3);
      el.setupBaselineBody.appendChild(trSub);
      setupSubCells[secName] = tdS3;
    }
    var trSum = document.createElement('tr');
    trSum.className = 'mp-row-sum';
    var tdT1 = document.createElement('td');
    var tdT2 = document.createElement('td');
    tdT2.className = 'mp-gray-cell';
    tdT2.textContent = 'TỔNG MANPOWER CHUẨN';
    var tdT3 = document.createElement('td');
    tdT3.className = 'mp-col-num tz-num mp-gray-cell';
    tdT3.textContent = '0';
    trSum.appendChild(tdT1);
    trSum.appendChild(tdT2);
    trSum.appendChild(tdT3);
    el.setupBaselineBody.appendChild(trSum);
    setupSumCell = tdT3;
  }

  function updateSetupTotals() {
    var bySec = { Direct: 0, Day: 0, Night: 0 };
    var sum = 0;
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var def = ROW_DEFS[i];
      var val = toNonNegInt(setupInputs[def.key] ? setupInputs[def.key].value : 0);
      bySec[def.section] += val;
      sum += val;
    }
    for (var s = 0; s < SECTIONS.length; s += 1) {
      var sec = SECTIONS[s];
      if (setupSubCells[sec]) setupSubCells[sec].textContent = String(bySec[sec]);
    }
    if (setupSumCell) setupSumCell.textContent = String(sum);
    el.setupTotalBadge.textContent = 'Tổng: ' + sum;
  }

  function syncSetupInputsFromBaseline() {
    var active = document.activeElement;
    if (active !== el.setupDept) el.setupDept.value = state.baseline.dept || 'WH';
    if (active !== el.setupDayShift) el.setupDayShift.value = state.baseline.dayShiftCode || 'B';
    if (active !== el.setupNightShift) el.setupNightShift.value = state.baseline.nightShiftCode || 'A';
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var rk = ROW_DEFS[i].key;
      var inp = setupInputs[rk];
      if (inp && active !== inp) {
        inp.value = String(toNonNegInt((state.baseline.workingByRow && state.baseline.workingByRow[rk]) || 0));
      }
    }
    if (state.baseline.hasSaved && state.baseline.updatedBy) {
      var tStr = formatTimeShort(state.baseline.updatedAt);
      el.baselineMetaInfo.textContent =
        'Đã lưu Manpower chuẩn cho nhóm (cập nhật bởi ' + state.baseline.updatedBy + (tStr ? ' lúc ' + tStr : '') + ').';
    } else {
      el.baselineMetaInfo.textContent =
        'Thiết lập một lần cho cả nhóm. Mọi ngày mới sẽ tự điền sẵn cột N Working theo bảng này.';
    }
    updateSetupTotals();
  }

  function renderPresetList() {
    el.presetList.textContent = '';
    var list = state.reasonPresets || [];
    el.presetCountBadge.textContent = list.length + ' mẫu';
    if (list.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'tz-empty';
      empty.textContent = 'Chưa có lý do mẫu nào. Hãy thêm ở ô bên trên.';
      el.presetList.appendChild(empty);
      return;
    }
    for (var i = 0; i < list.length; i += 1) {
      (function (preset, idx) {
        var row = document.createElement('div');
        row.className = 'mp-preset-item';

        var left = document.createElement('div');
        left.className = 'tz-grow';
        var txt = document.createElement('div');
        txt.style.fontWeight = '600';
        txt.textContent = preset.text;
        var meta = document.createElement('div');
        meta.className = 'mp-preset-meta';
        meta.textContent = preset.count > 1 ? ('Đã dùng ' + preset.count + ' lần') : 'Lý do gợi ý sẵn';
        left.appendChild(txt);
        left.appendChild(meta);

        var delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'tz-btn tz-btn-sm';
        delBtn.textContent = 'Xóa';
        delBtn.addEventListener('click', async function () {
          var next = state.reasonPresets.slice();
          next.splice(idx, 1);
          state.reasonPresets = next;
          state.hasSavedReasonPresets = true;
          renderPresetList();
          renderQuickReasonChips();
          renderSheetReasonBar();
          await commitReasonPresets();
        });

        row.appendChild(left);
        row.appendChild(delBtn);
        el.presetList.appendChild(row);
      })(list[i], i);
    }
  }

  function applySubtotalBalCell(cell, bal, extraClass) {
    cell.textContent = String(bal);
    cell.className = 'mp-col-num tz-num ' + extraClass + ' ' + (bal < 0 ? 'mp-bal-neg' : 'mp-bal-ok');
  }

  function updateComputedCells() {
    var dept = (state.meta.dept || '').trim() || 'WH';
    var dateText = formatExcelDate(state.date);
    var weekdayText = formatExcelWeekday(state.date);
    var totals = computeAllTotals();

    el.dateDisplayBadge.textContent = dateText + ' • ' + weekdayText;
    el.quickDateTag.textContent = dateText + ' (' + weekdayText + ')';
    el.topDateCell.textContent = dateText;
    el.topDeptCell.textContent = dept;
    el.hdrDeptCell.textContent = dept;
    el.hdrWeekdayCell.textContent = weekdayText;

    el.topProdDayCell.textContent = totals.Day.ot === 0 ? '-' : String(totals.Day.ot);
    el.topProdNightCell.textContent = totals.Night.ot === 0 ? '-' : String(totals.Night.ot);
    el.topVpDayCell.textContent = totals.Direct.ot === 0 ? '-' : String(totals.Direct.ot);
    var vpNight = toNonNegInt(state.meta.vpNightOt);
    el.topVpNightCell.textContent = vpNight === 0 ? '-' : String(vpNight);

    for (var i = 0; i < SECTIONS.length; i += 1) {
      var sec = SECTIONS[i];
      var sub = summaryUi.sub[sec];
      if (sub) {
        sub.nw.textContent = String(totals[sec].nw);
        sub.ot.textContent = String(totals[sec].ot);
        applySubtotalBalCell(sub.bal, totals[sec].bal, 'mp-sub-cell');
      }
      var tot = summaryUi.total[sec];
      if (tot) {
        tot.nw.textContent = String(totals[sec].nw);
        tot.ot.textContent = String(totals[sec].ot);
        applySubtotalBalCell(tot.bal, totals[sec].bal, tot.isGray ? 'mp-gray-cell' : '');
      }
    }

    if (summaryUi.sum.nw) {
      summaryUi.sum.nw.textContent = String(totals.totalNw);
      summaryUi.sum.ot.textContent = String(totals.totalOt);
      applySubtotalBalCell(summaryUi.sum.bal, totals.totalBal, 'mp-gray-cell');
    }
    if (summaryUi.ratioCell) {
      summaryUi.ratioCell.textContent = totals.ratioPct + '%';
    }
  }

  function syncInputsFromState() {
    var active = document.activeElement;
    if (active !== el.metaDept) el.metaDept.value = state.meta.dept;
    if (active !== el.metaDayShift) el.metaDayShift.value = state.meta.dayShiftCode;
    if (active !== el.metaNightShift) el.metaNightShift.value = state.meta.nightShiftCode;
    if (active !== el.metaVpNightOt) el.metaVpNightOt.value = String(toNonNegInt(state.meta.vpNightOt));
    if (summaryUi.dayShiftInput && active !== summaryUi.dayShiftInput) {
      summaryUi.dayShiftInput.value = state.meta.dayShiftCode;
    }
    if (summaryUi.nightShiftInput && active !== summaryUi.nightShiftInput) {
      summaryUi.nightShiftInput.value = state.meta.nightShiftCode;
    }

    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var def = ROW_DEFS[i];
      var ui = rowUi[def.key];
      var r = state.rows[def.key] || emptyRowState(0);
      if (!ui) continue;
      if (active !== ui.nwInp) {
        ui.nwInp.value = String(toNonNegInt(r.nWorking));
        ui.nwInp.className = 'mp-cell-input' + (r.fromBaseline ? ' mp-nw-inherited' : '');
        ui.nwInp.title = r.fromBaseline ? 'Tự điền từ Manpower chuẩn của nhóm' : '';
      }
      if (active !== ui.otInp) ui.otInp.value = String(toNonNegInt(r.ot));
      if (active !== ui.remTa) {
        ui.remTa.value = r.remark || '';
        autoResizeTextarea(ui.remTa);
      }
      applyBalStyle(ui.balTd, toNonNegInt(r.ot) - toNonNegInt(r.nWorking));
      updateRowVisualState(def.key);
    }

    renderBaselineBanner();
    updateComputedCells();
    updateCommitBar();
    updateQuickPreview();
    renderActivityList();
    syncSetupInputsFromBaseline();
    renderPresetList();
    renderQuickReasonChips();
    renderSheetReasonBar();
  }

  function renderHeader() {
    var g = state.groupInfo;
    el.groupHeaderMeta.textContent = (g.name || 'Nhóm') + ' • ' + (g.myName || g.myUid);
  }

  function populateQuickPositions() {
    var sec = el.quickSection.value;
    var prev = el.quickPosition.value;
    el.quickPosition.textContent = '';
    var defs = ROW_DEFS.filter(function (d) { return d.section === sec; });
    for (var i = 0; i < defs.length; i += 1) {
      var opt = document.createElement('option');
      opt.value = defs[i].key;
      opt.textContent = defs[i].position;
      el.quickPosition.appendChild(opt);
    }
    if (defs.some(function (d) { return d.key === prev; })) {
      el.quickPosition.value = prev;
    }
    updateQuickPreview();
  }

  function updateQuickPreview() {
    var key = el.quickPosition.value;
    var r = state.rows[key] || emptyRowState(0);
    var nw = toNonNegInt(r.nWorking);
    var ot = toNonNegInt(r.ot);
    var bal = ot - nw;
    var baseNw = toNonNegInt((state.baseline.workingByRow && state.baseline.workingByRow[key]) || 0);

    el.quickCurrentPreview.textContent = '';
    var leftSpan = document.createElement('span');
    leftSpan.textContent = 'Hiện tại: Manpower (N Working) = ' + nw + ' • OT = ' + ot + ' • Bal = ';
    var balSpan = document.createElement('span');
    balSpan.textContent = String(bal);
    balSpan.className = bal < 0 ? 'mp-bal-neg' : 'mp-bal-ok';
    leftSpan.appendChild(balSpan);
    el.quickCurrentPreview.appendChild(leftSpan);

    if (state.dirtyRows[key]) {
      var draftSpan = document.createElement('span');
      draftSpan.className = 'tz-badge';
      draftSpan.textContent = 'Đang có nháp chưa gửi';
      el.quickCurrentPreview.appendChild(draftSpan);
    } else if (r.updatedBy) {
      var rightSpan = document.createElement('span');
      rightSpan.className = 'tz-muted';
      var t = formatTimeShort(r.updatedAt);
      rightSpan.textContent = 'Sửa gần nhất: ' + r.updatedBy + (t ? ' (' + t + ')' : '');
      el.quickCurrentPreview.appendChild(rightSpan);
    }

    if (nw !== baseNw && baseNw > 0) {
      el.quickBaselineHint.textContent =
        'N Working hôm nay: ' + nw + ' người (Manpower chuẩn: ' + baseNw + ' người — tự giữ nguyên khi lưu OT)';
    } else {
      el.quickBaselineHint.textContent =
        'Manpower chuẩn dòng này: ' + nw + ' người (tự giữ nguyên khi lưu OT)';
    }
    if (!el.quickAdjustNwToggle.checked) {
      el.quickNWorking.value = String(nw);
    }
  }

  function renderActivityList() {
    el.activityList.textContent = '';
    var activeRows = [];
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var def = ROW_DEFS[i];
      var r = state.rows[def.key] || emptyRowState(0);
      var isDirty = Boolean(state.dirtyRows[def.key]);
      if (isDirty || toNonNegInt(r.ot) > 0 || (r.remark && r.remark.trim()) || (!r.fromBaseline && toNonNegInt(r.nWorking) > 0)) {
        activeRows.push({ def: def, row: r, isDirty: isDirty });
      }
    }
    activeRows.sort(function (a, b) {
      if (a.isDirty !== b.isDirty) return a.isDirty ? -1 : 1;
      return (b.row.updatedAt || 0) - (a.row.updatedAt || 0);
    });

    el.activityCountBadge.textContent = activeRows.length + ' dòng';
    el.activityEmpty.hidden = activeRows.length > 0;

    for (var j = 0; j < activeRows.length; j += 1) {
      (function (item) {
        var box = document.createElement('div');
        box.className = 'mp-activity-item';

        var left = document.createElement('div');
        left.className = 'tz-grow';

        var title = document.createElement('div');
        title.style.fontWeight = '700';
        title.textContent =
          item.def.section + ' — ' + item.def.position + (item.isDirty ? ' (Nháp chưa gửi)' : '');

        var meta = document.createElement('div');
        meta.className = 'mp-activity-meta';
        var bal = toNonNegInt(item.row.ot) - toNonNegInt(item.row.nWorking);
        var who = item.row.updatedBy ? (' • ' + item.row.updatedBy) : '';
        var when = item.row.updatedAt ? (' lúc ' + formatTimeShort(item.row.updatedAt)) : '';
        meta.textContent =
          'Manpower: ' + toNonNegInt(item.row.nWorking) +
          ' | OT: ' + toNonNegInt(item.row.ot) +
          ' | Bal: ' + bal + who + when;

        left.appendChild(title);
        left.appendChild(meta);

        if (item.row.remark && item.row.remark.trim()) {
          var rem = document.createElement('div');
          rem.className = 'mp-activity-remark';
          rem.textContent = item.row.remark;
          left.appendChild(rem);
        }

        var fillBtn = document.createElement('button');
        fillBtn.type = 'button';
        fillBtn.className = 'tz-btn tz-btn-sm';
        fillBtn.textContent = 'Chọn dòng';
        fillBtn.addEventListener('click', function () {
          el.quickSection.value = item.def.section;
          populateQuickPositions();
          el.quickPosition.value = item.def.key;
          el.quickNWorking.value = String(toNonNegInt(item.row.nWorking));
          if (el.quickMode.value === 'overwrite') {
            el.quickOt.value = String(toNonNegInt(item.row.ot));
            el.quickRemark.value = item.row.remark || '';
          }
          updateQuickPreview();
          renderQuickReasonChips();
        });

        box.appendChild(left);
        box.appendChild(fillBtn);
        el.activityList.appendChild(box);
      })(activeRows[j]);
    }
  }

  function buildMetaSnapshot(now, myName) {
    return {
      dept: (state.meta.dept || '').trim() || 'WH',
      dayShiftCode: (state.meta.dayShiftCode || '').trim(),
      nightShiftCode: (state.meta.nightShiftCode || '').trim(),
      vpNightOt: toNonNegInt(state.meta.vpNightOt),
      updatedBy: myName,
      updatedAt: now
    };
  }

  function buildRowSnapshot(rowKey, now, myName) {
    var r = state.rows[rowKey] || emptyRowState(0);
    var rowTs = Math.max(now, Number(r.updatedAt || 0) || 0);
    return {
      nWorking: toNonNegInt(r.nWorking),
      ot: toNonNegInt(r.ot),
      remark: String(r.remark || '').slice(0, 1500),
      updatedBy: myName,
      updatedAt: rowTs,
      contributors: Array.isArray(r.contributors) ? r.contributors.slice(-30) : []
    };
  }

  function collectBatchReasons(dirtyRowKeys) {
    var out = [];
    var seen = {};
    function pushLine(line) {
      var clean = String(line || '').trim().slice(0, 160);
      if (clean.length < 2) return;
      var lower = clean.toLowerCase();
      if (seen[lower]) return;
      seen[lower] = true;
      if (out.length < 20) out.push(clean);
    }
    for (var i = 0; i < state.pendingReasons.length; i += 1) {
      pushLine(state.pendingReasons[i]);
    }
    for (var j = 0; j < dirtyRowKeys.length; j += 1) {
      var r = state.rows[dirtyRowKeys[j]];
      if (r && r.remark) {
        var lines = extractCleanReasonLines(r.remark);
        for (var k = 0; k < lines.length; k += 1) {
          pushLine(lines[k]);
        }
      }
    }
    return out;
  }

  function buildBatchSummary(targetDate, includeMeta, dirtyRowKeys, rowsMap) {
    var dateStr = formatExcelDate(targetDate);
    var totals = computeAllTotals();
    if (dirtyRowKeys.length === 1 && !includeMeta) {
      var rk = dirtyRowKeys[0];
      var row = rowsMap[rk];
      var def = ROW_DEFS.find(function (d) { return d.key === rk; });
      var label = def ? (def.section + ' - ' + def.position) : rk;
      var shortRem = row && row.remark
        ? (' — ' + row.remark.replace(/\s+/g, ' ').trim().slice(0, 80))
        : '';
      return 'OT ' + dateStr + ' • ' + label + ': OT=' + row.ot + ' / MP=' + row.nWorking + shortRem;
    }
    if (dirtyRowKeys.length > 0) {
      return (
        'Cập nhật OT ' + dateStr + ' • ' + dirtyRowKeys.length + ' dòng ' +
        '(Day OT=' + totals.Day.ot + ', Night OT=' + totals.Night.ot +
        ' | Tổng OT=' + totals.totalOt + ' / MP=' + totals.totalNw + ')'
      );
    }
    var dept = (state.meta.dept || '').trim() || 'WH';
    return 'Cập nhật thông tin Manpower ' + dateStr + ' (' + dept + ')';
  }

  function buildBatchChunks(targetDate, includeMeta, metaSnap, dirtyRowKeys, rowsMap, reasons, now, myName) {
    var fullPayload = {
      kind: 'batch',
      v: 2,
      date: targetDate,
      rows: rowsMap,
      updatedBy: myName,
      updatedAt: now
    };
    if (includeMeta && metaSnap) fullPayload.meta = metaSnap;
    if (reasons.length > 0) fullPayload.reasons = reasons;

    if (JSON.stringify(fullPayload).length <= MAX_BATCH_PAYLOAD_CHARS || dirtyRowKeys.length <= 1) {
      return [{ payload: fullPayload, keys: dirtyRowKeys.slice(), hasMeta: includeMeta }];
    }

    var chunks = [];
    var curRows = {};
    var curKeys = [];
    for (var i = 0; i < dirtyRowKeys.length; i += 1) {
      var rk = dirtyRowKeys[i];
      curRows[rk] = rowsMap[rk];
      curKeys.push(rk);
      var probe = {
        kind: 'batch',
        v: 2,
        date: targetDate,
        rows: curRows,
        updatedBy: myName,
        updatedAt: now
      };
      if (chunks.length === 0 && includeMeta && metaSnap) probe.meta = metaSnap;
      if (chunks.length === 0 && reasons.length > 0) probe.reasons = reasons;
      if (JSON.stringify(probe).length > MAX_BATCH_PAYLOAD_CHARS && curKeys.length > 1) {
        delete curRows[rk];
        curKeys.pop();
        var finalized = {
          kind: 'batch',
          v: 2,
          date: targetDate,
          rows: curRows,
          updatedBy: myName,
          updatedAt: now
        };
        if (chunks.length === 0 && includeMeta && metaSnap) finalized.meta = metaSnap;
        if (chunks.length === 0 && reasons.length > 0) finalized.reasons = reasons;
        chunks.push({ payload: finalized, keys: curKeys, hasMeta: chunks.length === 0 && includeMeta });
        curRows = {};
        curRows[rk] = rowsMap[rk];
        curKeys = [rk];
      }
    }
    if (curKeys.length > 0 || (chunks.length === 0 && includeMeta)) {
      var tail = {
        kind: 'batch',
        v: 2,
        date: targetDate,
        rows: curRows,
        updatedBy: myName,
        updatedAt: now
      };
      if (chunks.length === 0 && includeMeta && metaSnap) tail.meta = metaSnap;
      if (chunks.length === 0 && reasons.length > 0) tail.reasons = reasons;
      chunks.push({ payload: tail, keys: curKeys, hasMeta: chunks.length === 0 && includeMeta });
    }
    return chunks;
  }

  async function commitPendingUpdates(customSuccessToast) {
    if (state.committing) return false;
    if (!hasPendingChanges()) return true;

    var targetDate = state.date;
    var includeMeta = Boolean(state.dirtyMeta);
    var dirtyRowKeys = getDirtyRowKeys();
    var now = Date.now();
    var myName = state.groupInfo.myName || state.groupInfo.myUid;

    var metaSnap = includeMeta ? buildMetaSnapshot(now, myName) : null;
    var rowsMap = {};
    for (var i = 0; i < dirtyRowKeys.length; i += 1) {
      var rk = dirtyRowKeys[i];
      var snap = buildRowSnapshot(rk, now, myName);
      rowsMap[rk] = snap;
      if (state.rows[rk]) {
        state.rows[rk].updatedBy = snap.updatedBy;
        state.rows[rk].updatedAt = snap.updatedAt;
      }
    }
    var batchReasons = collectBatchReasons(dirtyRowKeys);
    if (batchReasons.length > 0) {
      var merged = mergeReasonLinesIntoList(state.reasonPresets, batchReasons, now);
      if (merged.changed) {
        state.reasonPresets = merged.list;
      }
    }

    var chunks = buildBatchChunks(
      targetDate,
      includeMeta,
      metaSnap,
      dirtyRowKeys,
      rowsMap,
      batchReasons,
      now,
      myName
    );
    var baseSummary = buildBatchSummary(targetDate, includeMeta, dirtyRowKeys, rowsMap);

    state.committing = true;
    updateCommitBar();
    var allOk = true;
    try {
      for (var c = 0; c < chunks.length; c += 1) {
        var chunk = chunks[c];
        var chunkSummary = chunks.length > 1
          ? (baseSummary + ' [' + (c + 1) + '/' + chunks.length + ']')
          : baseSummary;
        await Teza.groupDb.put(COLLECTION, batchRecordId(targetDate, c), chunk.payload, {
          summary: chunkSummary
        });
        if (chunk.hasMeta && targetDate === state.date) {
          state.dirtyMeta = false;
          state.syncedMeta = cloneMeta(state.meta);
        }
        for (var k = 0; k < chunk.keys.length; k += 1) {
          var committedKey = chunk.keys[k];
          if (targetDate === state.date) {
            delete state.dirtyRows[committedKey];
            state.syncedRows[committedKey] = cloneRow(state.rows[committedKey]);
          }
        }
      }
      if (targetDate === state.date) {
        state.pendingReasons = [];
      }
      if (state.localDraftTimer) {
        clearTimeout(state.localDraftTimer);
        state.localDraftTimer = null;
      }
      await deleteLocalDraft(targetDate);
      state.lastSyncTime = Date.now();
    } catch (err) {
      allOk = false;
      setSaveStatus('Lỗi gửi lên nhóm');
      await Teza.ui.toast(
        'Chưa cập nhật được lên nhóm: ' + (err && err.message ? err.message : String(err)),
        'error'
      );
      await saveLocalDraftNow(targetDate);
    } finally {
      state.committing = false;
      syncInputsFromState();
      if (state.pendingReloadAfterCommit) {
        state.pendingReloadAfterCommit = false;
        void loadDateData(state.date);
      }
    }

    if (allOk) {
      var msg = customSuccessToast || (
        chunks.length > 1
          ? ('Đã cập nhật lên nhóm ngày ' + formatExcelDate(targetDate) + ' (' + chunks.length + ' gói dữ liệu)')
          : ('Đã cập nhật lên nhóm ngày ' + formatExcelDate(targetDate) + ' (1 tin nhắn gộp)')
      );
      await Teza.ui.toast(msg, 'success');
    }
    return allOk;
  }

  async function commitBaselinePayload(workingByRow, dept, dayShiftCode, nightShiftCode) {
    var payload = {
      kind: 'baseline',
      dept: (dept || '').trim() || 'WH',
      dayShiftCode: typeof dayShiftCode === 'string' ? dayShiftCode.trim() : 'B',
      nightShiftCode: typeof nightShiftCode === 'string' ? nightShiftCode.trim() : 'A',
      workingByRow: workingByRow,
      updatedBy: state.groupInfo.myName || state.groupInfo.myUid,
      updatedAt: Date.now()
    };
    var totalMp = sumWorkingMap(workingByRow);
    setSaveStatus('Đang lưu Manpower chuẩn...');
    await Teza.groupDb.put(COLLECTION, BASELINE_RECORD_ID, payload, {
      summary: 'Cập nhật Manpower chuẩn (' + payload.dept + '): Tổng ' + totalMp + ' người'
    });
    state.baseline = {
      hasSaved: true,
      dept: payload.dept,
      dayShiftCode: payload.dayShiftCode,
      nightShiftCode: payload.nightShiftCode,
      workingByRow: workingByRow,
      updatedBy: payload.updatedBy,
      updatedAt: payload.updatedAt
    };
    // Update untouched non-dirty rows of the currently viewed date immediately
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var rk = ROW_DEFS[i].key;
      if (state.dirtyRows[rk]) continue;
      var cur = state.rows[rk];
      if (!cur || (cur.fromBaseline && toNonNegInt(cur.ot) === 0 && !cur.remark)) {
        state.rows[rk] = emptyRowState(workingByRow[rk] || 0);
        state.syncedRows[rk] = cloneRow(state.rows[rk]);
      }
    }
    state.lastSyncTime = Date.now();
    syncInputsFromState();
  }

  async function commitReasonPresets() {
    var payload = {
      kind: 'reason_presets',
      items: state.reasonPresets.slice(0, MAX_REASON_PRESETS),
      updatedBy: state.groupInfo.myName || state.groupInfo.myUid,
      updatedAt: Date.now()
    };
    try {
      await Teza.groupDb.put(COLLECTION, REASON_PRESETS_RECORD_ID, payload, {
        summary: 'Cập nhật danh sách lý do OT gợi ý (' + payload.items.length + ' mẫu)'
      });
    } catch (_) {}
  }

  async function rememberReasonsFromText(rawText) {
    var lines = extractCleanReasonLines(rawText);
    if (lines.length === 0) return;
    var merged = mergeReasonLinesIntoList(state.reasonPresets, lines, Date.now());
    if (!merged.changed) return;
    state.reasonPresets = merged.list;
    state.hasSavedReasonPresets = true;
    renderPresetList();
    renderQuickReasonChips();
    renderSheetReasonBar();
    await commitReasonPresets();
  }

  function isBaselineUnchanged(working, dept, dayShift, nightShift) {
    if (!state.baseline.hasSaved) return false;
    if ((dept || '').trim() !== (state.baseline.dept || 'WH').trim()) return false;
    if (String(dayShift || '').trim() !== String(state.baseline.dayShiftCode || '').trim()) return false;
    if (String(nightShift || '').trim() !== String(state.baseline.nightShiftCode || '').trim()) return false;
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var rk = ROW_DEFS[i].key;
      if (toNonNegInt(working[rk]) !== toNonNegInt(state.baseline.workingByRow[rk])) {
        return false;
      }
    }
    return true;
  }

  async function switchDate(nextDate) {
    if (!nextDate) return;
    var seq = ++state.switchSeq;
    var prevDate = state.date;
    if (nextDate !== prevDate) {
      var hadDraft = hasPendingChanges();
      if (hadDraft) {
        await saveLocalDraftNow(prevDate);
      } else {
        await deleteLocalDraft(prevDate);
      }
      if (seq !== state.switchSeq) return;
      state.dirtyMeta = false;
      state.dirtyRows = {};
      state.pendingReasons = [];
      delete state.draftHydratedDates[nextDate];
      if (hadDraft) {
        await Teza.ui.toast(
          'Đã giữ tạm nháp ngày ' + formatExcelDate(prevDate) + ' trên máy (chưa gửi lên nhóm)',
          'info'
        );
      }
    }
    if (seq !== state.switchSeq) return;
    await loadDateData(nextDate);
  }

  async function loadDateData(dateIso) {
    var seq = ++state.loadSeq;
    var isSameDate = (dateIso === state.date);
    state.date = dateIso;
    el.sheetDate.value = dateIso;
    el.quickDate.value = dateIso;

    var nextBaseline = defaultBaseline();
    var bestBaselineTs = -1;
    var nextReasons = defaultReasonPresetObjects();
    var foundSavedReasons = false;
    var reasonPresetsUpdatedAt = 0;
    var batchReasonEntries = [];
    var bestMeta = null;
    var bestMetaTs = -1;
    var dayRowRecords = {};

    function considerRow(rKey, rawRow, fallbackBy, fallbackTs) {
      if (!rKey || !VALID_ROW_KEYS[rKey] || !rawRow || typeof rawRow !== 'object') return;
      var ts = Number(rawRow.updatedAt || fallbackTs || 0) || 0;
      var existing = dayRowRecords[rKey];
      if (existing && existing.updatedAt > ts) return;
      dayRowRecords[rKey] = {
        nWorking: toNonNegInt(rawRow.nWorking),
        ot: toNonNegInt(rawRow.ot),
        remark: typeof rawRow.remark === 'string' ? rawRow.remark : '',
        updatedBy: rawRow.updatedBy || fallbackBy || '',
        updatedAt: ts,
        contributors: Array.isArray(rawRow.contributors) ? rawRow.contributors : [],
        fromBaseline: false
      };
    }

    function considerMeta(rawMeta, fallbackTs) {
      if (!rawMeta || typeof rawMeta !== 'object') return;
      var ts = Number(rawMeta.updatedAt || fallbackTs || 0) || 0;
      if (bestMeta && bestMetaTs > ts) return;
      bestMetaTs = ts;
      bestMeta = {
        dept: typeof rawMeta.dept === 'string' && rawMeta.dept.trim() ? rawMeta.dept.trim() : 'WH',
        dayShiftCode: typeof rawMeta.dayShiftCode === 'string' ? rawMeta.dayShiftCode : 'B',
        nightShiftCode: typeof rawMeta.nightShiftCode === 'string' ? rawMeta.nightShiftCode : 'A',
        vpNightOt: toNonNegInt(rawMeta.vpNightOt)
      };
    }

    try {
      var records = await Teza.groupDb.list(COLLECTION);
      if (seq !== state.loadSeq || dateIso !== state.date) {
        return;
      }
      if (Array.isArray(records)) {
        var metaId = metaRecordId(dateIso);
        var rowPrefix = 'row_' + dateIso + '_';
        for (var i = 0; i < records.length; i += 1) {
          var rec = extractRecord(records[i]);
          if (!rec) continue;
          var p = rec.payload || {};
          var recTs = Number(p.updatedAt || rec.updatedAtMs || 0) || 0;

          if (rec.recordId === BASELINE_RECORD_ID || p.kind === 'baseline') {
            if (recTs >= bestBaselineTs) {
              bestBaselineTs = recTs;
              var workingMap = createEmptyWorkingMap();
              var rawMap = (p.workingByRow && typeof p.workingByRow === 'object') ? p.workingByRow : {};
              for (var k = 0; k < ROW_DEFS.length; k += 1) {
                var key = ROW_DEFS[k].key;
                workingMap[key] = toNonNegInt(rawMap[key] || 0);
              }
              nextBaseline = {
                hasSaved: true,
                dept: typeof p.dept === 'string' && p.dept.trim() ? p.dept.trim() : 'WH',
                dayShiftCode: typeof p.dayShiftCode === 'string' ? p.dayShiftCode : 'B',
                nightShiftCode: typeof p.nightShiftCode === 'string' ? p.nightShiftCode : 'A',
                workingByRow: workingMap,
                updatedBy: p.updatedBy || rec.updatedByName || '',
                updatedAt: recTs
              };
            }
          } else if (rec.recordId === REASON_PRESETS_RECORD_ID || p.kind === 'reason_presets') {
            if (recTs >= reasonPresetsUpdatedAt) {
              nextReasons = normalizeReasonPresets(p.items);
              foundSavedReasons = true;
              reasonPresetsUpdatedAt = recTs;
            }
          } else if (p.kind === 'batch') {
            if (Array.isArray(p.reasons) && p.reasons.length > 0) {
              batchReasonEntries.push({ ts: recTs, reasons: p.reasons });
            }
            if (p.date === dateIso) {
              if (p.meta && typeof p.meta === 'object') {
                considerMeta(p.meta, recTs);
              }
              if (p.rows && typeof p.rows === 'object') {
                var rKeys = Object.keys(p.rows);
                for (var b = 0; b < rKeys.length; b += 1) {
                  considerRow(rKeys[b], p.rows[rKeys[b]], p.updatedBy || rec.updatedByName, recTs);
                }
              }
            }
          } else if (rec.recordId === metaId || (p.kind === 'meta' && p.date === dateIso)) {
            considerMeta(p, recTs);
          } else if (rec.recordId.indexOf(rowPrefix) === 0 || (p.kind === 'row' && p.date === dateIso)) {
            var rKey = typeof p.rowKey === 'string' && p.rowKey
              ? p.rowKey
              : rec.recordId.slice(rowPrefix.length);
            considerRow(rKey, p, rec.updatedByName, recTs);
          }
        }
      }
    } catch (_) {
      if (seq !== state.loadSeq || dateIso !== state.date) {
        return;
      }
    }

    if (seq !== state.loadSeq || dateIso !== state.date) {
      return;
    }

    batchReasonEntries.sort(function (a, b) { return a.ts - b.ts; });
    for (var br = 0; br < batchReasonEntries.length; br += 1) {
      var entry = batchReasonEntries[br];
      if (entry.ts > reasonPresetsUpdatedAt) {
        var mergedBatchReasons = mergeReasonLinesIntoList(nextReasons, entry.reasons, entry.ts);
        nextReasons = mergedBatchReasons.list;
      }
    }

    if (state.pendingReasons.length > 0) {
      nextReasons = mergeReasonLinesIntoList(nextReasons, state.pendingReasons, Date.now()).list;
    }

    state.baseline = nextBaseline;
    state.reasonPresets = nextReasons;
    state.hasSavedReasonPresets = foundSavedReasons;

    var nextMeta = bestMeta || defaultMetaFromBaseline(nextBaseline);
    var nextRows = createRowsFromBaseline(nextBaseline);
    for (var j = 0; j < ROW_DEFS.length; j += 1) {
      var rk = ROW_DEFS[j].key;
      if (Object.prototype.hasOwnProperty.call(dayRowRecords, rk)) {
        nextRows[rk] = dayRowRecords[rk];
      }
    }

    state.syncedMeta = cloneMeta(nextMeta);
    state.syncedRows = cloneRows(nextRows);

    if (!(isSameDate && state.dirtyMeta)) {
      state.meta = cloneMeta(nextMeta);
    }
    for (var m = 0; m < ROW_DEFS.length; m += 1) {
      var rowKey = ROW_DEFS[m].key;
      if (!(isSameDate && state.dirtyRows[rowKey])) {
        state.rows[rowKey] = cloneRow(nextRows[rowKey]);
      }
    }

    if (!state.draftHydratedDates[dateIso]) {
      state.draftHydratedDates[dateIso] = true;
      var savedDraft = await readLocalDraft(dateIso);
      if (seq !== state.loadSeq || dateIso !== state.date) {
        return;
      }
      if (savedDraft) {
        if (savedDraft.dirtyMeta && savedDraft.meta) {
          state.meta = cloneMeta(savedDraft.meta);
          state.dirtyMeta = true;
        }
        if (savedDraft.dirtyRows && typeof savedDraft.dirtyRows === 'object') {
          var draftKeys = Object.keys(savedDraft.dirtyRows);
          for (var dk = 0; dk < draftKeys.length; dk += 1) {
            var drk = draftKeys[dk];
            if (!VALID_ROW_KEYS[drk]) continue;
            state.rows[drk] = cloneRow(savedDraft.dirtyRows[drk]);
            state.rows[drk].fromBaseline = false;
            state.dirtyRows[drk] = true;
          }
        }
        if (Array.isArray(savedDraft.pendingReasons) && savedDraft.pendingReasons.length > 0) {
          state.pendingReasons = savedDraft.pendingReasons.slice(0, MAX_REASON_PRESETS);
          state.reasonPresets = mergeReasonLinesIntoList(
            state.reasonPresets,
            state.pendingReasons,
            savedDraft.savedAt || Date.now()
          ).list;
        }
      }
    }

    state.lastSyncTime = Date.now();
    syncInputsFromState();
  }

  function setActiveTab(tab) {
    state.activeTab = tab;
    var isSheet = tab === 'sheet';
    var isQuick = tab === 'quick';
    var isSetup = tab === 'setup';
    el.tabSheetBtn.className = 'tz-tab' + (isSheet ? ' is-active' : '');
    el.tabSheetBtn.setAttribute('aria-selected', isSheet ? 'true' : 'false');
    el.tabQuickBtn.className = 'tz-tab' + (isQuick ? ' is-active' : '');
    el.tabQuickBtn.setAttribute('aria-selected', isQuick ? 'true' : 'false');
    el.tabSetupBtn.className = 'tz-tab' + (isSetup ? ' is-active' : '');
    el.tabSetupBtn.setAttribute('aria-selected', isSetup ? 'true' : 'false');
    el.panelSheet.hidden = !isSheet;
    el.panelQuick.hidden = !isQuick;
    el.panelSetup.hidden = !isSetup;
    if (isQuick) {
      updateQuickPreview();
      renderQuickReasonChips();
      renderActivityList();
    } else if (isSetup) {
      syncSetupInputsFromBaseline();
      renderPresetList();
    }
  }

  function buildExportPayload() {
    var rowsPayload = {};
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var key = ROW_DEFS[i].key;
      var r = state.rows[key] || emptyRowState(0);
      rowsPayload[key] = {
        nWorking: toNonNegInt(r.nWorking),
        ot: toNonNegInt(r.ot),
        remark: String(r.remark || '')
      };
    }
    return {
      template: 'manpower_daily',
      date: state.date,
      dept: (state.meta.dept || '').trim() || 'WH',
      dayShiftCode: (state.meta.dayShiftCode || '').trim(),
      nightShiftCode: (state.meta.nightShiftCode || '').trim(),
      vpNightOt: toNonNegInt(state.meta.vpNightOt),
      rows: rowsPayload
    };
  }

  function applyQuickEntryToDraft() {
    var rowKey = el.quickPosition.value;
    var mode = el.quickMode.value;
    var adjustNw = Boolean(el.quickAdjustNwToggle.checked);
    var inputNw = toNonNegInt(el.quickNWorking.value);
    var inputOt = toNonNegInt(el.quickOt.value);
    var inputRemark = String(el.quickRemark.value || '').trim();

    var baseNw = toNonNegInt((state.baseline.workingByRow && state.baseline.workingByRow[rowKey]) || 0);
    var current = state.rows[rowKey] || emptyRowState(baseNw);
    var nextNw = adjustNw ? inputNw : toNonNegInt(current.nWorking || baseNw);
    var nextOt = mode === 'add' ? (toNonNegInt(current.ot) + inputOt) : inputOt;
    var nextRemark = mode === 'add'
      ? appendReasonToText(current.remark, inputRemark)
      : inputRemark;

    var myName = state.groupInfo.myName || state.groupInfo.myUid;
    var now = Date.now();
    var contributors = Array.isArray(current.contributors) ? current.contributors.slice(-29) : [];
    contributors.push({
      uid: state.groupInfo.myUid,
      name: myName,
      mode: mode,
      nWorking: nextNw,
      ot: inputOt,
      remark: inputRemark,
      at: now
    });

    state.rows[rowKey] = {
      nWorking: nextNw,
      ot: nextOt,
      remark: nextRemark,
      updatedBy: myName,
      updatedAt: now,
      contributors: contributors,
      fromBaseline: false
    };

    if (inputRemark) {
      rememberReasonsLocally(inputRemark);
    }
    state.dirtyRows[rowKey] = true;
    syncInputsFromState();
    scheduleSaveLocalDraft();

    var def = ROW_DEFS.find(function (d) { return d.key === rowKey; });
    var rowLabel = def ? (def.section + ' - ' + def.position) : rowKey;
    if (mode === 'add') {
      el.quickRemark.value = '';
    }
    el.quickAdjustNwToggle.checked = false;
    el.quickNwFieldWrap.hidden = true;
    renderQuickReasonChips();
    return { rowKey: rowKey, rowLabel: rowLabel, mode: mode };
  }

  // Commit bar actions
  el.commitUpdateBtn.addEventListener('click', function () {
    void commitPendingUpdates();
  });

  el.discardDraftBtn.addEventListener('click', async function () {
    if (state.committing) return;
    if (state.localDraftTimer) {
      clearTimeout(state.localDraftTimer);
      state.localDraftTimer = null;
    }
    state.dirtyMeta = false;
    state.dirtyRows = {};
    state.pendingReasons = [];
    state.draftHydratedDates[state.date] = true;
    await deleteLocalDraft(state.date);
    state.meta = cloneMeta(state.syncedMeta);
    state.rows = cloneRows(state.syncedRows);
    await loadDateData(state.date);
    await Teza.ui.toast('Đã hủy thay đổi nháp và khôi phục dữ liệu nhóm', 'info');
  });

  // Tab navigation
  el.tabSheetBtn.addEventListener('click', function () { setActiveTab('sheet'); });
  el.tabQuickBtn.addEventListener('click', function () { setActiveTab('quick'); });
  el.tabSetupBtn.addEventListener('click', function () { setActiveTab('setup'); });
  el.openSetupFromBannerBtn.addEventListener('click', function () { setActiveTab('setup'); });
  el.closeSheetReasonBarBtn.addEventListener('click', function () {
    state.focusedSheetRowKey = null;
    el.sheetReasonBar.hidden = true;
  });

  el.sheetDate.addEventListener('change', function () {
    if (el.sheetDate.value) void switchDate(el.sheetDate.value);
  });
  el.quickDate.addEventListener('change', function () {
    if (el.quickDate.value) void switchDate(el.quickDate.value);
  });
  el.todayBtn.addEventListener('click', function () {
    void switchDate(todayIso());
  });
  el.refreshBtn.addEventListener('click', async function () {
    await loadDateData(state.date);
    if (hasPendingChanges()) {
      await Teza.ui.toast(
        'Đã làm mới từ nhóm (vẫn giữ nguyên các ô bạn đang sửa nháp)',
        'info'
      );
    } else {
      await Teza.ui.toast('Đã làm mới bảng ngày ' + formatExcelDate(state.date), 'info');
    }
  });

  el.saveBaselineFromSheetBtn.addEventListener('click', async function () {
    el.saveBaselineFromSheetBtn.disabled = true;
    try {
      var working = createEmptyWorkingMap();
      for (var i = 0; i < ROW_DEFS.length; i += 1) {
        var rk = ROW_DEFS[i].key;
        working[rk] = toNonNegInt((state.rows[rk] && state.rows[rk].nWorking) || 0);
      }
      await commitBaselinePayload(working, state.meta.dept, state.meta.dayShiftCode, state.meta.nightShiftCode);
      await Teza.ui.toast('Đã lưu cột N Working làm Manpower chuẩn cho các ngày sau', 'success');
    } catch (err) {
      await Teza.ui.toast('Không lưu được Manpower chuẩn: ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      el.saveBaselineFromSheetBtn.disabled = false;
    }
  });

  el.copyCurrentDayToSetupBtn.addEventListener('click', function () {
    el.setupDept.value = state.meta.dept || 'WH';
    el.setupDayShift.value = state.meta.dayShiftCode || 'B';
    el.setupNightShift.value = state.meta.nightShiftCode || 'A';
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var rk = ROW_DEFS[i].key;
      if (setupInputs[rk]) {
        setupInputs[rk].value = String(toNonNegInt((state.rows[rk] && state.rows[rk].nWorking) || 0));
      }
    }
    updateSetupTotals();
  });

  el.saveBaselineBtn.addEventListener('click', async function () {
    el.saveBaselineBtn.disabled = true;
    try {
      var working = createEmptyWorkingMap();
      for (var i = 0; i < ROW_DEFS.length; i += 1) {
        var rk = ROW_DEFS[i].key;
        working[rk] = toNonNegInt(setupInputs[rk] ? setupInputs[rk].value : 0);
      }
      await commitBaselinePayload(working, el.setupDept.value, el.setupDayShift.value, el.setupNightShift.value);
      await Teza.ui.toast('Đã lưu Manpower chuẩn cho cả nhóm (' + sumWorkingMap(working) + ' người)', 'success');
    } catch (err) {
      await Teza.ui.toast('Không lưu được Manpower chuẩn: ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      el.saveBaselineBtn.disabled = false;
    }
  });

  el.applyBaselineToDateBtn.addEventListener('click', async function () {
    el.applyBaselineToDateBtn.disabled = true;
    try {
      var working = createEmptyWorkingMap();
      for (var i = 0; i < ROW_DEFS.length; i += 1) {
        var rk = ROW_DEFS[i].key;
        working[rk] = toNonNegInt(setupInputs[rk] ? setupInputs[rk].value : 0);
      }
      var deptVal = el.setupDept.value;
      var dayVal = el.setupDayShift.value;
      var nightVal = el.setupNightShift.value;
      if (!isBaselineUnchanged(working, deptVal, dayVal, nightVal)) {
        await commitBaselinePayload(working, deptVal, dayVal, nightVal);
      }
      var now = Date.now();
      var myName = state.groupInfo.myName || state.groupInfo.myUid;
      var stagedCount = 0;
      for (var j = 0; j < ROW_DEFS.length; j += 1) {
        var key = ROW_DEFS[j].key;
        var cur = state.rows[key] || emptyRowState(working[key]);
        if (toNonNegInt(cur.nWorking) !== working[key] || cur.fromBaseline) {
          cur.nWorking = working[key];
          cur.fromBaseline = false;
          cur.updatedBy = myName;
          cur.updatedAt = now;
          state.rows[key] = cur;
          state.dirtyRows[key] = true;
          stagedCount += 1;
        }
      }
      if (stagedCount === 0) {
        for (var a = 0; a < ROW_DEFS.length; a += 1) {
          var rkAll = ROW_DEFS[a].key;
          var curAll = state.rows[rkAll] || emptyRowState(working[rkAll]);
          curAll.nWorking = working[rkAll];
          curAll.fromBaseline = false;
          curAll.updatedBy = myName;
          curAll.updatedAt = now;
          state.rows[rkAll] = curAll;
          state.dirtyRows[rkAll] = true;
        }
      }
      syncInputsFromState();
      await saveLocalDraftNow(state.date);
      setActiveTab('sheet');
      await Teza.ui.toast(
        'Đã áp dụng Manpower chuẩn vào nháp ngày ' + formatExcelDate(state.date) + ' — bấm "Cập nhật lên nhóm" để gửi 1 tin duy nhất',
        'success'
      );
    } catch (err) {
      await Teza.ui.toast('Lỗi áp dụng Manpower chuẩn: ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      el.applyBaselineToDateBtn.disabled = false;
    }
  });

  async function handleAddReasonPreset() {
    var clean = String(el.newReasonInput.value || '').trim().slice(0, 160);
    if (clean.length < 2) {
      await Teza.ui.toast('Nhập lý do tối thiểu 2 ký tự', 'info');
      return;
    }
    el.newReasonInput.value = '';
    await rememberReasonsFromText(clean);
    await Teza.ui.toast('Đã thêm lý do gợi ý: ' + clean, 'success');
  }

  el.addReasonBtn.addEventListener('click', handleAddReasonPreset);
  el.newReasonInput.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      void handleAddReasonPreset();
    }
  });

  el.metaDept.addEventListener('input', function () {
    state.meta.dept = el.metaDept.value;
    updateComputedCells();
    markMetaDirty();
  });

  el.metaDayShift.addEventListener('input', function () {
    state.meta.dayShiftCode = el.metaDayShift.value;
    if (summaryUi.dayShiftInput) summaryUi.dayShiftInput.value = state.meta.dayShiftCode;
    markMetaDirty();
  });

  el.metaNightShift.addEventListener('input', function () {
    state.meta.nightShiftCode = el.metaNightShift.value;
    if (summaryUi.nightShiftInput) summaryUi.nightShiftInput.value = state.meta.nightShiftCode;
    markMetaDirty();
  });

  el.metaVpNightOt.addEventListener('input', function () {
    state.meta.vpNightOt = toNonNegInt(el.metaVpNightOt.value);
    updateComputedCells();
    markMetaDirty();
  });
  el.metaVpNightOt.addEventListener('blur', function () {
    el.metaVpNightOt.value = String(toNonNegInt(el.metaVpNightOt.value));
  });

  el.quickAdjustNwToggle.addEventListener('change', function () {
    el.quickNwFieldWrap.hidden = !el.quickAdjustNwToggle.checked;
    if (el.quickAdjustNwToggle.checked) {
      var r = state.rows[el.quickPosition.value] || emptyRowState(0);
      el.quickNWorking.value = String(toNonNegInt(r.nWorking));
    }
  });

  el.quickSection.addEventListener('change', populateQuickPositions);
  el.quickPosition.addEventListener('change', function () {
    updateQuickPreview();
    var r = state.rows[el.quickPosition.value] || emptyRowState(0);
    el.quickNWorking.value = String(toNonNegInt(r.nWorking));
    if (el.quickMode.value === 'overwrite') {
      el.quickOt.value = String(toNonNegInt(r.ot));
      el.quickRemark.value = r.remark || '';
      renderQuickReasonChips();
    }
  });
  el.quickMode.addEventListener('change', function () {
    var r = state.rows[el.quickPosition.value] || emptyRowState(0);
    if (el.quickMode.value === 'overwrite') {
      el.quickOt.value = String(toNonNegInt(r.ot));
      el.quickRemark.value = r.remark || '';
    } else {
      el.quickOt.value = '1';
      el.quickRemark.value = '';
    }
    renderQuickReasonChips();
  });
  el.quickRemark.addEventListener('input', renderQuickReasonChips);

  el.quickResetBtn.addEventListener('click', function () {
    el.quickOt.value = el.quickMode.value === 'add' ? '1' : '0';
    el.quickRemark.value = '';
    el.quickAdjustNwToggle.checked = false;
    el.quickNwFieldWrap.hidden = true;
    updateQuickPreview();
    renderQuickReasonChips();
  });

  el.quickStageBtn.addEventListener('click', async function () {
    if (state.quickSaving || state.committing) return;
    var dateIso = el.quickDate.value || state.date;
    if (dateIso !== state.date) {
      await switchDate(dateIso);
    }
    var staged = applyQuickEntryToDraft();
    await saveLocalDraftNow(state.date);
    await Teza.ui.toast(
      'Đã thêm ' + staged.rowLabel + ' vào nháp — bấm "Cập nhật lên nhóm" khi điền xong',
      'info'
    );
  });

  el.quickSaveBtn.addEventListener('click', async function () {
    if (state.quickSaving || state.committing) return;
    state.quickSaving = true;
    el.quickSaveBtn.disabled = true;
    el.quickStageBtn.disabled = true;
    try {
      var dateIso = el.quickDate.value || state.date;
      if (dateIso !== state.date) {
        await switchDate(dateIso);
      } else {
        await loadDateData(state.date);
      }
      var res = applyQuickEntryToDraft();
      var toastMsg = (res.mode === 'add' ? 'Đã cộng dồn & cập nhật lên nhóm: ' : 'Đã cập nhật lên nhóm: ') + res.rowLabel;
      await commitPendingUpdates(toastMsg);
    } finally {
      state.quickSaving = false;
      el.quickSaveBtn.disabled = false;
      el.quickStageBtn.disabled = false;
    }
  });

  el.exportXlsxBtn.addEventListener('click', async function () {
    el.exportXlsxBtn.disabled = true;
    try {
      var filename = 'Manpower_control_daily_' + state.date + '.xlsx';
      var res = await Teza.ui.exportXlsx(filename, buildExportPayload());
      if (res && res.cancelled) {
        await Teza.ui.toast('Đã hủy lưu tệp Excel (.xlsx)', 'info');
      } else if (res && res.demoMode) {
        await Teza.ui.toast('Chế độ xem thử trình duyệt: mở trên Teza Desktop để lưu tệp .xlsx', 'info');
      } else {
        await Teza.ui.toast(
          'Đã xuất Excel: ' + ((res && res.fileName) ? res.fileName : filename),
          'success'
        );
      }
    } catch (err) {
      await Teza.ui.toast(
        'Lỗi xuất Excel (.xlsx): ' + (err && err.message ? err.message : String(err)),
        'error'
      );
    } finally {
      el.exportXlsxBtn.disabled = false;
    }
  });

  function wrapCanvasLines(ctx, rawText, maxWidth) {
    var clean = String(rawText || '').replace(/\r\n/g, '\n');
    if (!clean.trim()) return [];
    var paragraphs = clean.split('\n');
    var lines = [];
    for (var p = 0; p < paragraphs.length; p += 1) {
      var para = paragraphs[p].trim();
      if (!para) {
        lines.push('');
        continue;
      }
      var words = para.split(/\s+/);
      var current = '';
      for (var w = 0; w < words.length; w += 1) {
        var word = words[w];
        var candidate = current ? (current + ' ' + word) : word;
        if (ctx.measureText(candidate).width <= maxWidth) {
          current = candidate;
        } else {
          if (current) {
            lines.push(current);
            current = '';
          }
          if (ctx.measureText(word).width <= maxWidth) {
            current = word;
          } else {
            // Hard-break long unbroken token so it never overflows the cell
            var chunk = '';
            for (var chIdx = 0; chIdx < word.length; chIdx += 1) {
              var nextChunk = chunk + word.charAt(chIdx);
              if (chunk && ctx.measureText(nextChunk).width > maxWidth) {
                lines.push(chunk);
                chunk = word.charAt(chIdx);
              } else {
                chunk = nextChunk;
              }
            }
            current = chunk;
          }
        }
      }
      if (current) lines.push(current);
    }
    return lines;
  }

  function renderSheetToPngDataUrl() {
    var dept = (state.meta.dept || '').trim() || 'WH';
    var dateText = formatExcelDate(state.date);
    var weekdayText = formatExcelWeekday(state.date);
    var totals = computeAllTotals();
    var vpNight = toNonNegInt(state.meta.vpNightOt);

    var FONT_FAMILY = 'Tahoma, "Segoe UI", Arial, sans-serif';
    var SCALE = 2;
    var PAD_X = 20;
    var PAD_Y = 18;
    var COL_W = [88, 132, 86, 74, 74, 366];
    var TABLE_W = 0;
    for (var ci = 0; ci < COL_W.length; ci += 1) {
      TABLE_W += COL_W[ci];
    }
    var CANVAS_W = TABLE_W + PAD_X * 2;
    var REMARK_PAD_X = 8;
    var REMARK_MAX_W = COL_W[5] - REMARK_PAD_X * 2;
    var LINE_H = 16;

    // Measure wrapped remark lines for every data row before finalizing canvas height
    var measureCanvas = document.createElement('canvas');
    var mCtx = measureCanvas.getContext('2d');
    if (!mCtx) {
      throw new Error('Trình duyệt không hỗ trợ vẽ bảng sang ảnh PNG.');
    }
    mCtx.font = '11.5px ' + FONT_FAMILY;

    var bodyRows = [];
    for (var sIdx = 0; sIdx < SECTIONS.length; sIdx += 1) {
      var sec = SECTIONS[sIdx];
      var secDefs = ROW_DEFS.filter(function (d) { return d.section === sec; });
      for (var rIdx = 0; rIdx < secDefs.length; rIdx += 1) {
        var def = secDefs[rIdx];
        var r = state.rows[def.key] || emptyRowState(0);
        var nw = toNonNegInt(r.nWorking);
        var ot = toNonNegInt(r.ot);
        var bal = ot - nw;
        var remLines = wrapCanvasLines(mCtx, r.remark || '', REMARK_MAX_W);
        var rowH = Math.max(24, remLines.length * LINE_H + 8);
        var secText = def.isFirst
          ? def.section
          : (def.shiftField ? String(state.meta[def.shiftField] || '') : '');
        bodyRows.push({
          kind: 'data',
          secText: secText,
          secTopBorder: Boolean(def.isFirst),
          secBottomBorder: false,
          position: def.position,
          nw: nw,
          ot: ot,
          bal: bal,
          remLines: remLines,
          height: rowH,
          fillBg: null,
          boldRow: false
        });
      }
      bodyRows.push({
        kind: 'subtotal',
        secText: '',
        secTopBorder: false,
        secBottomBorder: true,
        position: 'SUB Total',
        nw: totals[sec].nw,
        ot: totals[sec].ot,
        bal: totals[sec].bal,
        remLines: [],
        height: 25,
        fillBg: '#dce6f1',
        boldRow: true
      });
    }

    var totalMetaRows = [
      { key: 'Direct', label: 'Direct', first: true, bg: null },
      { key: 'Day', label: 'Day', first: false, bg: '#f2f2f2' },
      { key: 'Night', label: 'Night', first: false, bg: null }
    ];
    for (var tIdx = 0; tIdx < totalMetaRows.length; tIdx += 1) {
      var tm = totalMetaRows[tIdx];
      bodyRows.push({
        kind: 'total',
        secText: tm.first ? 'TOTAL' : '',
        secTopBorder: tm.first,
        secBottomBorder: false,
        position: tm.label,
        nw: totals[tm.key].nw,
        ot: totals[tm.key].ot,
        bal: totals[tm.key].bal,
        remLines: [],
        height: 24,
        fillBg: tm.bg,
        boldRow: Boolean(tm.bg)
      });
    }
    bodyRows.push({
      kind: 'sum',
      secText: '',
      secTopBorder: false,
      secBottomBorder: true,
      position: 'SUM',
      nw: totals.totalNw,
      ot: totals.totalOt,
      bal: totals.totalBal,
      remLines: [],
      height: 26,
      fillBg: '#f2f2f2',
      boldRow: true
    });

    var TITLE_H = 30;
    var TOP_ROW_H = 23;
    var TOP_TABLE_H = TOP_ROW_H * 4;
    var GAP_AFTER_TOP = 14;
    var HEADER_H = 24 * 2;
    var BODY_H = 0;
    for (var bi = 0; bi < bodyRows.length; bi += 1) {
      BODY_H += bodyRows[bi].height;
    }
    var RATIO_H = 24;
    var LEGEND_H = 74;
    var CANVAS_H = PAD_Y + TITLE_H + TOP_TABLE_H + GAP_AFTER_TOP + HEADER_H + BODY_H + RATIO_H + LEGEND_H + PAD_Y;

    var canvas = document.createElement('canvas');
    canvas.width = Math.round(CANVAS_W * SCALE);
    canvas.height = Math.round(CANVAS_H * SCALE);
    var ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Không thể khởi tạo vùng vẽ ảnh PNG.');
    }
    ctx.scale(SCALE, SCALE);

    // Crisp white paper background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    function drawLine(x1, y1, x2, y2, color, width) {
      ctx.save();
      ctx.strokeStyle = color || '#a6a6a6';
      ctx.lineWidth = width || 1;
      ctx.beginPath();
      var offset = (width || 1) % 2 === 1 ? 0.5 : 0;
      ctx.moveTo(Math.round(x1) + offset, Math.round(y1) + offset);
      ctx.lineTo(Math.round(x2) + offset, Math.round(y2) + offset);
      ctx.stroke();
      ctx.restore();
    }

    function drawRectBorder(x, y, w, h, color, width) {
      ctx.save();
      ctx.strokeStyle = color || '#a6a6a6';
      ctx.lineWidth = width || 1;
      var offset = (width || 1) % 2 === 1 ? 0.5 : 0;
      ctx.strokeRect(
        Math.round(x) + offset,
        Math.round(y) + offset,
        Math.round(w),
        Math.round(h)
      );
      ctx.restore();
    }

    function drawCellText(text, x, y, w, h, align, font, color) {
      ctx.save();
      ctx.font = font;
      ctx.fillStyle = color || '#111827';
      ctx.textBaseline = 'middle';
      var str = String(text == null ? '' : text);
      if (align === 'center') {
        ctx.textAlign = 'center';
        ctx.fillText(str, x + w / 2, y + h / 2);
      } else if (align === 'right') {
        ctx.textAlign = 'right';
        ctx.fillText(str, x + w - 8, y + h / 2);
      } else {
        ctx.textAlign = 'left';
        ctx.fillText(str, x + 8, y + h / 2);
      }
      ctx.restore();
    }

    // 1. Compact Header Banner
    var curY = PAD_Y;
    ctx.save();
    ctx.font = 'bold 15px ' + FONT_FAMILY;
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('MANPOWER CONTROL DAILY — ' + dept, PAD_X, curY + 11);

    ctx.font = '11.5px ' + FONT_FAMILY;
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'right';
    var groupTag = (state.groupInfo && state.groupInfo.name) ? (' • ' + state.groupInfo.name) : '';
    ctx.fillText(dateText + ' (' + weekdayText + ')' + groupTag, PAD_X + TABLE_W, curY + 11);
    ctx.restore();
    curY += TITLE_H;

    // 2. Top Summary Mini-Table (4 cols)
    var topCols = [88, 108, 78, 78];
    var topX = [
      PAD_X,
      PAD_X + topCols[0],
      PAD_X + topCols[0] + topCols[1],
      PAD_X + topCols[0] + topCols[1] + topCols[2]
    ];
    var TOP_BORDER = '#7f7f7f';

    // Row 0: [dateText spanning col 2..3]
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(topX[2], curY, topCols[2] + topCols[3], TOP_ROW_H);
    drawRectBorder(topX[2], curY, topCols[2] + topCols[3], TOP_ROW_H, TOP_BORDER, 1);
    drawCellText(dateText, topX[2], curY, topCols[2] + topCols[3], TOP_ROW_H, 'center', 'bold 12px ' + FONT_FAMILY, '#111827');

    // Row 1: [Day] [Night]
    var tr1Y = curY + TOP_ROW_H;
    ctx.fillStyle = '#f2f2f2';
    ctx.fillRect(topX[2], tr1Y, topCols[2], TOP_ROW_H);
    ctx.fillRect(topX[3], tr1Y, topCols[3], TOP_ROW_H);
    drawRectBorder(topX[2], tr1Y, topCols[2], TOP_ROW_H, TOP_BORDER, 1);
    drawRectBorder(topX[3], tr1Y, topCols[3], TOP_ROW_H, TOP_BORDER, 1);
    drawCellText('Day', topX[2], tr1Y, topCols[2], TOP_ROW_H, 'left', 'bold 12px ' + FONT_FAMILY, '#111827');
    drawCellText('Night', topX[3], tr1Y, topCols[3], TOP_ROW_H, 'left', 'bold 12px ' + FONT_FAMILY, '#111827');

    // Row 2..3: [dept rowspan 2] | [Sản xuất / VP] | [Day OT] | [Night OT]
    var tr2Y = curY + TOP_ROW_H * 2;
    var tr3Y = curY + TOP_ROW_H * 3;
    drawRectBorder(topX[0], tr2Y, topCols[0], TOP_ROW_H * 2, TOP_BORDER, 1);
    drawCellText(dept, topX[0], tr2Y, topCols[0], TOP_ROW_H * 2, 'center', 'bold 13px ' + FONT_FAMILY, '#111827');

    var prodDayStr = totals.Day.ot === 0 ? '-' : String(totals.Day.ot);
    var prodNightStr = totals.Night.ot === 0 ? '-' : String(totals.Night.ot);
    var vpDayStr = totals.Direct.ot === 0 ? '-' : String(totals.Direct.ot);
    var vpNightStr = vpNight === 0 ? '-' : String(vpNight);

    drawRectBorder(topX[1], tr2Y, topCols[1], TOP_ROW_H, TOP_BORDER, 1);
    drawRectBorder(topX[2], tr2Y, topCols[2], TOP_ROW_H, TOP_BORDER, 1);
    drawRectBorder(topX[3], tr2Y, topCols[3], TOP_ROW_H, TOP_BORDER, 1);
    drawCellText('Sản xuất', topX[1], tr2Y, topCols[1], TOP_ROW_H, 'center', '12px ' + FONT_FAMILY, '#111827');
    drawCellText(prodDayStr, topX[2], tr2Y, topCols[2], TOP_ROW_H, 'center', 'bold 12px ' + FONT_FAMILY, '#111827');
    drawCellText(prodNightStr, topX[3], tr2Y, topCols[3], TOP_ROW_H, 'center', 'bold 12px ' + FONT_FAMILY, '#111827');

    drawRectBorder(topX[1], tr3Y, topCols[1], TOP_ROW_H, TOP_BORDER, 1);
    drawRectBorder(topX[2], tr3Y, topCols[2], TOP_ROW_H, TOP_BORDER, 1);
    drawRectBorder(topX[3], tr3Y, topCols[3], TOP_ROW_H, TOP_BORDER, 1);
    drawCellText('VP', topX[1], tr3Y, topCols[1], TOP_ROW_H, 'center', '12px ' + FONT_FAMILY, '#111827');
    drawCellText(vpDayStr, topX[2], tr3Y, topCols[2], TOP_ROW_H, 'center', 'bold 12px ' + FONT_FAMILY, '#111827');
    drawCellText(vpNightStr, topX[3], tr3Y, topCols[3], TOP_ROW_H, 'center', 'bold 12px ' + FONT_FAMILY, '#111827');

    // Quick KPI pill box on the right side of the top summary row
    var kpiX = PAD_X + TABLE_W - 250;
    var kpiY = curY + 12;
    var kpiW = 250;
    var kpiH = TOP_TABLE_H - 18;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(kpiX, kpiY, kpiW, kpiH);
    drawRectBorder(kpiX, kpiY, kpiW, kpiH, '#cbd5e1', 1);
    drawCellText(
      'Tổng MP: ' + totals.totalNw + '  |  Tổng OT: ' + totals.totalOt,
      kpiX,
      kpiY + 6,
      kpiW,
      24,
      'center',
      'bold 12.5px ' + FONT_FAMILY,
      '#0f172a'
    );
    drawCellText(
      'Tỷ lệ OT: ' + totals.ratioPct + '%  |  Bal: ' + totals.totalBal,
      kpiX,
      kpiY + 34,
      kpiW,
      24,
      'center',
      'bold 12px ' + FONT_FAMILY,
      totals.totalBal < 0 ? '#dc2626' : '#15803d'
    );

    curY += TOP_TABLE_H + GAP_AFTER_TOP;

    // 3. Main Manpower Control Daily Table
    var tableTopY = curY;
    var colX = [PAD_X];
    for (var cx = 0; cx < COL_W.length; cx += 1) {
      colX.push(colX[cx] + COL_W[cx]);
    }
    var GRID_COLOR = '#a6a6a6';
    var OUTER_BORDER = '#595959';

    // Header background (#f2f2f2)
    ctx.fillStyle = '#f2f2f2';
    ctx.fillRect(PAD_X, tableTopY, TABLE_W, HEADER_H);

    // Header text
    drawCellText(dept, colX[0], tableTopY, COL_W[0] + COL_W[1], HEADER_H, 'center', 'bold 13.5px ' + FONT_FAMILY, '#111827');
    drawCellText(weekdayText, colX[2], tableTopY, TABLE_W - COL_W[0] - COL_W[1], 24, 'center', 'bold 13px ' + FONT_FAMILY, '#111827');
    drawCellText('N Working', colX[2], tableTopY + 24, COL_W[2], 24, 'center', 'bold 12px ' + FONT_FAMILY, '#111827');
    drawCellText('OT', colX[3], tableTopY + 24, COL_W[3], 24, 'center', 'bold 12px ' + FONT_FAMILY, '#111827');
    drawCellText('Bal', colX[4], tableTopY + 24, COL_W[4], 24, 'center', 'bold 12px ' + FONT_FAMILY, '#111827');
    drawCellText('Remark (Lý do OT)', colX[5], tableTopY + 24, COL_W[5], 24, 'center', 'bold 12px ' + FONT_FAMILY, '#111827');

    // Header internal lines
    drawLine(colX[2], tableTopY, colX[2], tableTopY + HEADER_H, GRID_COLOR, 1);
    drawLine(colX[2], tableTopY + 24, colX[6], tableTopY + 24, GRID_COLOR, 1);
    drawLine(colX[3], tableTopY + 24, colX[3], tableTopY + HEADER_H, GRID_COLOR, 1);
    drawLine(colX[4], tableTopY + 24, colX[4], tableTopY + HEADER_H, GRID_COLOR, 1);
    drawLine(colX[5], tableTopY + 24, colX[5], tableTopY + HEADER_H, GRID_COLOR, 1);
    drawLine(colX[0], tableTopY + HEADER_H, colX[6], tableTopY + HEADER_H, OUTER_BORDER, 1);

    // Body rows
    var y = tableTopY + HEADER_H;
    for (var ri = 0; ri < bodyRows.length; ri += 1) {
      var row = bodyRows[ri];
      var rh = row.height;

      if (row.fillBg) {
        ctx.fillStyle = row.fillBg;
        ctx.fillRect(colX[1], y, COL_W[1] + COL_W[2] + COL_W[3] + COL_W[4], rh);
      }

      // Section label / shift code in col 0
      if (row.secText) {
        drawCellText(
          row.secText,
          colX[0],
          y,
          COL_W[0],
          rh,
          'center',
          'bold 12px ' + FONT_FAMILY,
          '#111827'
        );
      }

      var textFont = (row.boldRow ? 'bold ' : '') + '12px ' + FONT_FAMILY;
      var otFont = (row.boldRow || row.ot > 0 ? 'bold ' : '') + '12px ' + FONT_FAMILY;
      var balFont = (row.boldRow || row.bal < 0 ? 'bold ' : '') + '12px ' + FONT_FAMILY;
      var balColor = row.bal < 0 ? '#dc2626' : '#111827';

      drawCellText(row.position, colX[1], y, COL_W[1], rh, 'left', textFont, '#111827');
      drawCellText(String(row.nw), colX[2], y, COL_W[2], rh, 'center', textFont, '#111827');
      drawCellText(String(row.ot), colX[3], y, COL_W[3], rh, 'center', otFont, '#111827');
      drawCellText(String(row.bal), colX[4], y, COL_W[4], rh, 'center', balFont, balColor);

      if (row.remLines && row.remLines.length > 0) {
        ctx.save();
        ctx.font = '11.5px ' + FONT_FAMILY;
        ctx.fillStyle = '#111827';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        var blockH = row.remLines.length * LINE_H;
        var startLineY = y + (rh - blockH) / 2 + LINE_H / 2;
        for (var li = 0; li < row.remLines.length; li += 1) {
          ctx.fillText(row.remLines[li], colX[5] + REMARK_PAD_X, startLineY + li * LINE_H);
        }
        ctx.restore();
      }

      // Horizontal borders: col 0 only gets borders at section boundaries; col 1..5 always have grid lines
      if (row.secTopBorder && ri > 0) {
        drawLine(colX[0], y, colX[1], y, OUTER_BORDER, 1);
      }
      var bottomY = y + rh;
      if (row.secBottomBorder) {
        drawLine(colX[0], bottomY, colX[6], bottomY, OUTER_BORDER, 1);
      } else {
        drawLine(colX[1], bottomY, colX[6], bottomY, GRID_COLOR, 1);
      }

      y = bottomY;
    }

    // Vertical borders across body rows
    for (var vx = 1; vx <= 5; vx += 1) {
      drawLine(colX[vx], tableTopY + HEADER_H, colX[vx], y, GRID_COLOR, 1);
    }

    // Thick outer border around Main Table
    drawRectBorder(PAD_X, tableTopY, TABLE_W, y - tableTopY, OUTER_BORDER, 2);

    // 4. OT Ratio centered under OT column (Col 3)
    drawCellText(
      totals.ratioPct + '%',
      colX[3],
      y + 2,
      COL_W[3],
      RATIO_H,
      'center',
      'bold 12.5px ' + FONT_FAMILY,
      '#111827'
    );
    y += RATIO_H + 4;

    // 5. Legend (bottom-left) & status stamp (bottom-right)
    var legendLines = [
      'Annual leave : Permission leave',
      'Bal : Lack of manpower compared to TO',
      'Results : Actual number of employees absent',
      'Unexpected : Not Permission leave'
    ];
    ctx.save();
    ctx.font = 'bold 11.5px ' + FONT_FAMILY;
    ctx.fillStyle = '#111827';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (var lgi = 0; lgi < legendLines.length; lgi += 1) {
      ctx.fillText(legendLines[lgi], PAD_X, y + lgi * 16);
    }

    ctx.font = '10.5px ' + FONT_FAMILY;
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    var stampLabel = hasPendingChanges()
      ? 'Bản nháp chưa đồng bộ nhóm'
      : (state.lastSyncTime ? ('Đồng bộ lúc ' + formatTimeShort(state.lastSyncTime)) : 'Teza Manpower Daily');
    ctx.fillText(stampLabel + ' • ' + dateText, PAD_X + TABLE_W, y + 60);
    ctx.restore();

    return canvas.toDataURL('image/png');
  }

  function buildImageCaption() {
    var dept = (state.meta.dept || '').trim() || 'WH';
    var totals = computeAllTotals();
    return (
      'Manpower Control Daily — ' + dept +
      ' (' + formatExcelDate(state.date) + ' / ' + formatExcelWeekday(state.date) + ') • ' +
      'Tổng OT: ' + totals.totalOt + ' / MP: ' + totals.totalNw + ' (' + totals.ratioPct + '%)'
    );
  }

  el.copyImageBtn.addEventListener('click', async function () {
    el.copyImageBtn.disabled = true;
    try {
      var dataUrl = renderSheetToPngDataUrl();
      var res = await Teza.ui.copyImage(dataUrl);
      if (res && res.demoMode) {
        await Teza.ui.toast('Chế độ xem thử trình duyệt: mở trên Teza Desktop để copy ảnh bảng', 'info');
      } else {
        await Teza.ui.toast('Đã copy ảnh bảng Manpower vào Clipboard (dán bằng Ctrl+V)', 'success');
      }
    } catch (err) {
      await Teza.ui.toast(
        'Lỗi copy ảnh: ' + (err && err.message ? err.message : String(err)),
        'error'
      );
    } finally {
      el.copyImageBtn.disabled = false;
    }
  });

  el.exportImageBtn.addEventListener('click', async function () {
    el.exportImageBtn.disabled = true;
    try {
      var filename = 'Manpower_control_daily_' + state.date + '.png';
      var dataUrl = renderSheetToPngDataUrl();
      var res = await Teza.ui.exportImage(filename, dataUrl);
      if (res && res.cancelled) {
        await Teza.ui.toast('Đã hủy lưu ảnh PNG', 'info');
      } else if (res && res.demoMode) {
        await Teza.ui.toast('Chế độ xem thử trình duyệt: mở trên Teza Desktop để lưu ảnh .png', 'info');
      } else {
        await Teza.ui.toast(
          'Đã xuất ảnh: ' + ((res && res.fileName) ? res.fileName : filename),
          'success'
        );
      }
    } catch (err) {
      await Teza.ui.toast(
        'Lỗi xuất ảnh PNG: ' + (err && err.message ? err.message : String(err)),
        'error'
      );
    } finally {
      el.exportImageBtn.disabled = false;
    }
  });

  el.postImageBtn.addEventListener('click', async function () {
    el.postImageBtn.disabled = true;
    try {
      var filename = 'Manpower_control_daily_' + state.date + '.png';
      var dataUrl = renderSheetToPngDataUrl();
      var res = await Teza.chat.postImage(dataUrl, {
        filename: filename,
        caption: buildImageCaption()
      });
      if (res && res.sandbox) {
        await Teza.ui.toast('Sandbox Preview: đã tạo ảnh bảng hợp lệ (không gửi thật vào nhóm)', 'info');
      }
    } catch (err) {
      await Teza.ui.toast(
        'Lỗi gửi ảnh vào nhóm: ' + (err && err.message ? err.message : String(err)),
        'error'
      );
    } finally {
      el.postImageBtn.disabled = false;
    }
  });

  el.postSummaryBtn.addEventListener('click', async function () {
    var dept = (state.meta.dept || '').trim() || 'WH';
    var totals = computeAllTotals();
    var vpNight = toNonNegInt(state.meta.vpNightOt);
    var lines = [
      'MANPOWER CONTROL DAILY — ' + dept + ' (' + formatExcelDate(state.date) + ' / ' + formatExcelWeekday(state.date) + ')',
      'Sản xuất OT: Day=' + totals.Day.ot + ' | Night=' + totals.Night.ot,
      'VP OT: Day=' + totals.Direct.ot + ' | Night=' + vpNight,
      '---',
      'Direct: N Working=' + totals.Direct.nw + ', OT=' + totals.Direct.ot + ', Bal=' + totals.Direct.bal,
      'Day (' + (state.meta.dayShiftCode || '-') + '): N Working=' + totals.Day.nw + ', OT=' + totals.Day.ot + ', Bal=' + totals.Day.bal,
      'Night (' + (state.meta.nightShiftCode || '-') + '): N Working=' + totals.Night.nw + ', OT=' + totals.Night.ot + ', Bal=' + totals.Night.bal,
      'SUM: N Working=' + totals.totalNw + ', OT=' + totals.totalOt + ', Bal=' + totals.totalBal + ' (' + totals.ratioPct + '% OT)'
    ];
    var remarkLines = [];
    for (var i = 0; i < ROW_DEFS.length; i += 1) {
      var def = ROW_DEFS[i];
      var r = state.rows[def.key] || emptyRowState(0);
      var rem = String(r.remark || '').trim();
      if (rem) {
        remarkLines.push('- [' + def.section + ' / ' + def.position + '] ' + rem.replace(/\n+/g, '; '));
      }
    }
    if (remarkLines.length > 0) {
      lines.push('--- Lý do OT ---');
      lines = lines.concat(remarkLines);
    }
    await Teza.chat.postSummary(lines.join('\n'));
  });

  Teza.groupDb.onChange(function () {
    if (state.committing) {
      state.pendingReloadAfterCommit = true;
      return;
    }
    void loadDateData(state.date);
  });

  async function init() {
    buildExcelTableSkeleton();
    buildSetupBaselineSkeleton();
    populateQuickPositions();
    renderQuickReasonChips();
    updateCommitBar();
    try {
      var info = await Teza.group.getInfo();
      if (info && typeof info === 'object') {
        state.groupInfo = Object.assign(state.groupInfo, info);
      }
    } catch (_) {}
    renderHeader();
    await loadDateData(state.date);
  }

  init();
})();
"#;

// ============================================================================
// 5. vn.teza.bulletin-board — Bảng tin Ghim không giới hạn (Độc lập với Zalo)
// ============================================================================

const BULLETIN_BOARD_MANIFEST: &str = r#"{
  "schemaVersion": 1,
  "id": "vn.teza.bulletin-board",
  "name": "Bảng tin Ghim",
  "version": "1.3.0",
  "author": "Teza Official",
  "description": "Bảng tin ghim không giới hạn (độc lập trần 3 ghim Zalo): hỗ trợ Ghim cá nhân riêng tư theo từng hội thoại (không cần duyệt, không gửi tin lên nhóm) và Bảng tin dùng chung cả nhóm kèm bình luận và nhảy về tin gốc.",
  "scope": "both",
  "placements": ["side-panel", "full"],
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": [
    "theme:read",
    "storage:local",
    "thread:context",
    "messages:selection",
    "messages:read_recent",
    "group:info",
    "group:db",
    "composer:insert",
    "chat:post_summary",
    "ui:toast",
    "ui:export_csv"
  ],
  "networkAllowlist": []
}"#;

const BULLETIN_BOARD_ICON: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="16" fill="#D97706"/>
  <rect x="11" y="14" width="42" height="38" rx="7" fill="#FFFFFF" fill-opacity="0.18" stroke="#FFFFFF" stroke-width="2.5"/>
  <circle cx="32" cy="14" r="5" fill="#FEF08A" stroke="#FFFFFF" stroke-width="2"/>
  <rect x="18" y="24" width="28" height="4.5" rx="2.25" fill="#FFFFFF"/>
  <rect x="18" y="33" width="22" height="3.5" rx="1.75" fill="#FEF3C7"/>
  <rect x="18" y="40.5" width="16" height="3.5" rx="1.75" fill="#FEF3C7"/>
  <circle cx="44" cy="40" r="4" fill="#FDE047"/>
</svg>"##;

const BULLETIN_BOARD_HTML: &str = r#"<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Bảng tin Ghim</title>
  <link rel="stylesheet" href="teza-app://_sdk/teza-ui.css" />
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <main class="tz-app bb-app">
    <div id="feedView" class="bb-view">
      <header class="bb-topbar">
        <div class="bb-topbar-title">
          <span id="storageDot" class="bb-dot" title="Đang đồng bộ..."></span>
          <h1 id="threadSubtitle" class="bb-heading">Bảng tin Ghim</h1>
          <span id="lockBadge" class="bb-lock-badge is-hidden" title="Chỉ Trưởng/Phó nhóm được đăng tin ghim; thành viên tự do bình luận">🔒 Chỉ Admin</span>
        </div>
        <div class="bb-topbar-actions">
          <button id="toggleComposeBtn" class="tz-btn tz-btn-primary tz-btn-sm" type="button">+ Đăng</button>
          <button id="toggleRecentBtn" class="tz-btn tz-btn-sm" type="button">Từ chat</button>
          <button id="toolbarMoreBtn" class="bb-icon-btn" type="button" aria-haspopup="menu" aria-expanded="false" title="Thêm thao tác">⋯</button>
        </div>
      </header>

      <div id="boardModeBar" class="bb-mode-bar is-hidden" role="tablist" aria-label="Phạm vi lưu bảng tin">
        <button id="modePersonalBtn" class="bb-mode-btn is-active" type="button" role="tab" aria-selected="true">🔒 Cá nhân</button>
        <button id="modeGroupBtn" class="bb-mode-btn" type="button" role="tab" aria-selected="false">👥 Cả nhóm</button>
      </div>
      <div id="modeNotice" class="bb-mode-notice"></div>

      <section id="composeDrawer" class="tz-card bb-drawer is-hidden" aria-label="Biểu mẫu đăng bảng tin">
        <div class="bb-drawer-head">
          <h2 id="composeHeading" class="bb-drawer-title">Đăng tin lên bảng</h2>
          <button id="closeComposeBtn" class="tz-btn tz-btn-sm" type="button">Đóng</button>
        </div>
        <div class="tz-stack">
          <div id="composeTargetWrap" class="tz-field is-hidden">
            <label class="tz-label" for="formBoardTarget">Lưu vào bảng tin</label>
            <select id="formBoardTarget" class="tz-select">
              <option value="personal">🔒 Ghim cá nhân (chỉ mình tôi · không gửi lên nhóm)</option>
              <option value="group">👥 Bảng tin cả nhóm (chia sẻ mọi thành viên)</option>
            </select>
          </div>
          <div class="bb-form-grid">
            <div class="tz-field">
              <label class="tz-label" for="formTitle">Tiêu đề (tùy chọn)</label>
              <input id="formTitle" class="tz-input" type="text" maxlength="120" placeholder="Ví dụ: Lịch họp giao ban tuần 12..." />
            </div>
            <div class="tz-field">
              <label class="tz-label" for="formCategory">Phân loại</label>
              <select id="formCategory" class="tz-select">
                <option value="notice">Thông báo</option>
                <option value="important">Quan trọng</option>
                <option value="policy">Quy định</option>
                <option value="doc">Tài liệu</option>
                <option value="plan">Kế hoạch</option>
              </select>
            </div>
          </div>
          <div class="tz-field">
            <label class="tz-label" for="formContent">Nội dung tin ghim</label>
            <textarea id="formContent" class="tz-textarea" rows="3" maxlength="4000" placeholder="Nhập nội dung cần ghim trên bảng tin..."></textarea>
          </div>
          <div class="bb-form-grid">
            <div class="tz-field">
              <label class="tz-label" for="formNote">Ghi chú thêm</label>
              <input id="formNote" class="tz-input" type="text" maxlength="240" placeholder="Tùy chọn..." />
            </div>
            <div class="tz-field">
              <label class="tz-label" for="formDueDate">Hạn / Ngày hiệu lực</label>
              <input id="formDueDate" class="tz-input" type="date" />
            </div>
          </div>
          <label class="bb-checkbox-row">
            <input id="formPinnedTop" type="checkbox" checked />
            <span>Ghim nổi bật lên đầu bảng tin</span>
          </label>
          <div id="composeTargetHint" class="bb-compose-hint"></div>
          <div class="bb-drawer-foot">
            <button id="saveBulletinBtn" class="tz-btn tz-btn-primary tz-btn-sm" type="button">Lưu</button>
            <button id="cancelComposeBtn" class="tz-btn tz-btn-sm" type="button">Hủy</button>
          </div>
        </div>
      </section>

      <section id="recentDrawer" class="tz-card bb-drawer is-hidden" aria-label="Chọn tin nhắn gần đây để ghim">
        <div class="bb-drawer-head">
          <h2 class="bb-drawer-title">Ghim từ tin nhắn gần đây</h2>
          <button id="closeRecentBtn" class="tz-btn tz-btn-sm" type="button">Đóng</button>
        </div>
        <div id="recentTargetHint" class="bb-compose-hint"></div>
        <div class="bb-recent-controls">
          <input id="recentSearchInput" class="tz-input" type="search" placeholder="Tìm trong 50 tin gần nhất..." />
          <select id="recentCategorySelect" class="tz-select bb-recent-cat">
            <option value="notice">Thông báo</option>
            <option value="important">Quan trọng</option>
            <option value="policy">Quy định</option>
            <option value="doc">Tài liệu</option>
            <option value="plan">Kế hoạch</option>
          </select>
          <button id="reloadRecentBtn" class="tz-btn tz-btn-sm" type="button">Tải lại</button>
        </div>
        <div id="recentMsgList" class="bb-recent-list"></div>
      </section>

      <section class="bb-filter-bar" aria-label="Tìm kiếm và lọc bảng tin">
        <div id="scopeTabs" class="bb-scope-tabs" role="tablist" aria-label="Chế độ xem bảng tin"></div>
        <div class="bb-search-row">
          <input id="searchInput" class="tz-input bb-search-input" type="search" placeholder="Tìm tin ghim..." />
          <select id="categoryFilter" class="tz-select bb-cat-select" aria-label="Lọc theo phân loại">
            <option value="all">Tất cả mục</option>
            <option value="notice">Thông báo</option>
            <option value="important">Quan trọng</option>
            <option value="policy">Quy định</option>
            <option value="doc">Tài liệu</option>
            <option value="plan">Kế hoạch</option>
          </select>
        </div>
      </section>

      <section id="bulletinFeed" class="bb-feed" aria-live="polite"></section>
    </div>

    <div id="threadView" class="bb-view bb-thread-view is-hidden" aria-label="Luồng bình luận con">
      <header class="bb-topbar bb-thread-topbar">
        <button id="backToFeedBtn" class="tz-btn tz-btn-sm bb-back-btn" type="button">← Bảng tin</button>
        <div class="bb-thread-title-wrap">
          <h2 id="threadCommentHeading" class="bb-thread-heading">Bình luận</h2>
        </div>
        <div class="bb-topbar-actions">
          <button id="threadJumpBtn" class="bb-icon-btn is-hidden" type="button" title="Đi tới tin gốc">↗</button>
          <button id="threadMoreBtn" class="bb-icon-btn" type="button" aria-haspopup="menu" aria-expanded="false" title="Thao tác tin ghim">⋯</button>
        </div>
      </header>

      <section id="threadOriginCard" class="bb-thread-origin"></section>
      <section id="commentList" class="bb-comment-list" aria-live="polite"></section>

      <footer class="bb-comment-composer">
        <textarea id="commentInput" class="tz-textarea bb-comment-input" rows="1" maxlength="2000" placeholder="Viết bình luận... (Enter gửi, Shift+Enter xuống dòng)"></textarea>
        <button id="sendCommentBtn" class="tz-btn tz-btn-primary tz-btn-sm bb-send-btn" type="button">Gửi</button>
      </footer>
    </div>

    <div id="toolbarMenu" class="bb-menu is-hidden" role="menu" aria-label="Thao tác bảng tin"></div>
    <div id="itemMenu" class="bb-menu is-hidden" role="menu" aria-label="Thao tác tin ghim"></div>
  </main>
  <script src="app.js" defer></script>
</body>
</html>
"#;

const BULLETIN_BOARD_CSS: &str = r##"
html, body {
  height: 100%;
  margin: 0;
  padding: 0;
}

.is-hidden {
  display: none !important;
}

.bb-app {
  max-width: 680px;
  height: 100vh;
  margin: 0 auto;
  padding: 10px 12px 12px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.bb-view {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  flex: 1;
}

.bb-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 32px;
  flex-shrink: 0;
}

.bb-topbar-title {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}

.bb-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
  background: #94a3b8;
}

.bb-dot.is-group {
  background: #16a34a;
  box-shadow: 0 0 0 3px rgba(22, 163, 74, 0.18);
}

.bb-dot.is-local {
  background: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.18);
}

.bb-heading {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bb-lock-badge {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(217, 119, 6, 0.16);
  color: var(--status-warn-text, #fbbf24);
}

.bb-topbar-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.bb-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary, #9c9ca8);
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}

.bb-icon-btn:hover,
.bb-icon-btn[aria-expanded="true"] {
  background: var(--bg-input, rgba(127, 127, 127, 0.14));
  border-color: var(--border-subtle, rgba(127, 127, 127, 0.22));
  color: var(--text-primary, inherit);
}

.bb-mode-bar {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-input, rgba(127, 127, 127, 0.1));
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.18));
  flex-shrink: 0;
}

.bb-mode-btn {
  appearance: none;
  border: 1px solid transparent;
  border-radius: 8px;
  padding: 5px 8px;
  font-size: 12px;
  font-weight: 600;
  background: transparent;
  color: var(--text-secondary, #9c9ca8);
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.bb-mode-btn:hover {
  color: var(--text-primary, inherit);
}

.bb-mode-btn.is-active {
  background: var(--bg-surface, var(--bg-elevated, #1d1a15));
  color: var(--text-primary, #e2dacd);
  border-color: var(--border-subtle, rgba(127, 127, 127, 0.22));
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.14);
}

[data-color-mode="light"] .bb-mode-btn.is-active,
[data-theme="light"] .bb-mode-btn.is-active {
  background: var(--bg-surface, #ffffff);
  color: var(--text-primary, #26211b);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.bb-mode-btn.is-locked {
  opacity: 0.72;
}

.bb-mode-notice {
  font-size: 11px;
  line-height: 1.35;
  padding: 4px 8px;
  border-radius: 7px;
  background: rgba(37, 99, 235, 0.08);
  color: var(--text-secondary, #9c9ca8);
  border: 1px solid rgba(37, 99, 235, 0.16);
  flex-shrink: 0;
}

.bb-mode-notice.is-group-zalo {
  background: rgba(217, 119, 6, 0.12);
  border-color: rgba(217, 119, 6, 0.24);
  color: var(--status-warn-text, #fbbf24);
}

.bb-mode-notice.is-group-quiet {
  background: rgba(22, 163, 74, 0.12);
  border-color: rgba(22, 163, 74, 0.24);
  color: var(--status-success-text, #4ade80);
}

.bb-compose-hint {
  font-size: 11px;
  line-height: 1.35;
  padding: 5px 8px;
  border-radius: 7px;
  background: var(--bg-input, rgba(127, 127, 127, 0.09));
  color: var(--text-secondary, #9c9ca8);
}

.bb-compose-hint.is-warn {
  background: rgba(217, 119, 6, 0.12);
  color: var(--status-warn-text, #fbbf24);
}

.bb-drawer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-left: 3px solid var(--accent, #2563eb);
  flex-shrink: 0;
  max-height: 55vh;
  overflow-y: auto;
}

.bb-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bb-drawer-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
}

.bb-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}

.bb-checkbox-row {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  cursor: pointer;
  user-select: none;
}

.bb-drawer-foot {
  display: flex;
  gap: 6px;
}

.bb-recent-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.bb-recent-controls .tz-input {
  flex: 1 1 140px;
}

.bb-recent-cat {
  width: auto;
  min-width: 108px;
}

.bb-recent-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 220px;
  overflow-y: auto;
  padding-right: 2px;
}

.bb-recent-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.2));
  background: var(--bg-input, rgba(127, 127, 127, 0.05));
}

.bb-recent-meta {
  min-width: 0;
  flex: 1;
}

.bb-recent-sender {
  font-size: 11.5px;
  font-weight: 600;
}

.bb-recent-time {
  margin-left: 6px;
  font-size: 10.5px;
  color: var(--text-secondary, #64748b);
}

.bb-recent-text {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.38;
  word-break: break-word;
  white-space: pre-wrap;
}

.bb-filter-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

.bb-scope-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-input, rgba(127, 127, 127, 0.1));
}

.bb-tab {
  border: none;
  background: transparent;
  color: var(--text-secondary, #64748b);
  border-radius: 7px;
  padding: 4px 6px;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background 0.12s ease, color 0.12s ease, box-shadow 0.12s ease;
}

.bb-tab:hover {
  color: var(--text-primary, inherit);
}

.bb-tab.is-active {
  background: var(--bg-elevated, var(--bg-surface));
  color: var(--accent, #2563eb);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
}

.bb-search-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bb-search-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding-top: 4px;
  padding-bottom: 4px;
  font-size: 12.5px;
}

.bb-cat-select {
  width: auto;
  min-width: 106px;
  max-width: 128px;
  height: 30px;
  padding-top: 3px;
  padding-bottom: 3px;
  font-size: 12px;
}

.bb-feed {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 2px 2px 10px;
}

.bb-date-sep {
  align-self: center;
  margin: 4px 0 1px;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-secondary, #64748b);
  background: var(--bg-input, rgba(127, 127, 127, 0.12));
}

.bb-post {
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  background: var(--bg-surface, var(--bg-panel, rgba(127, 127, 127, 0.08)));
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.2));
  overflow: hidden;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.bb-post:hover {
  border-color: var(--border-strong, rgba(127, 127, 127, 0.34));
}

.bb-post.is-archived {
  opacity: 0.72;
  border-style: dashed;
}

.bb-post.is-focused {
  border-color: var(--accent, #2563eb);
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.22);
}

.bb-post-main {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 11px 8px;
}

.bb-post-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.bb-post-author-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
  flex: 1;
}

.bb-post-author {
  font-size: 12px;
  font-weight: 700;
  color: var(--accent, #2563eb);
  max-width: 165px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bb-row-controls {
  display: flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}

.bb-row-controls .bb-icon-btn {
  width: 24px;
  height: 24px;
  font-size: 13px;
}

.bb-tag {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 0 6px;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.6;
}

.bb-tag-notice { background: rgba(37, 99, 235, 0.14); color: var(--status-info-text, #60a5fa); }
.bb-tag-important { background: rgba(220, 38, 38, 0.16); color: var(--danger-text, #f87171); }
.bb-tag-policy { background: rgba(124, 58, 237, 0.16); color: #c4b5fd; }
.bb-tag-doc { background: rgba(13, 148, 136, 0.16); color: #5eead4; }
.bb-tag-plan { background: rgba(22, 163, 74, 0.15); color: var(--status-success-text, #4ade80); }
.bb-tag-due { background: rgba(100, 116, 139, 0.16); color: var(--text-secondary, #9c9ca8); }

[data-color-mode="light"] .bb-tag-policy,
[data-theme="light"] .bb-tag-policy { color: #7c3aed; }
[data-color-mode="light"] .bb-tag-doc,
[data-theme="light"] .bb-tag-doc { color: #0d9488; }

.bb-post-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.35;
  word-break: break-word;
}

.bb-post-body {
  margin: 0;
  font-size: 13px;
  line-height: 1.48;
  white-space: pre-wrap;
  word-break: break-word;
}

.bb-expand-btn {
  align-self: flex-start;
  background: transparent;
  border: none;
  padding: 0;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--accent, #2563eb);
  cursor: pointer;
}

.bb-post-note {
  font-size: 11.5px;
  line-height: 1.38;
  padding: 5px 8px;
  border-radius: 8px;
  background: var(--bg-input, rgba(127, 127, 127, 0.08));
  color: var(--text-secondary, #64748b);
  word-break: break-word;
}

.bb-post-stamp {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  font-size: 10.5px;
  color: var(--text-secondary, #64748b);
  margin-top: 1px;
}

.bb-star-mark {
  color: var(--status-warn-text, #fbbf24);
  font-weight: 700;
}

.bb-post-comments-bar {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 11px;
  border: none;
  border-top: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.18));
  background: transparent;
  color: var(--accent, #2563eb);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
  transition: background 0.12s ease;
}

.bb-post-comments-bar:hover {
  background: var(--bg-input, rgba(127, 127, 127, 0.1));
}

.bb-post-comments-bar.is-empty {
  color: var(--text-secondary, #64748b);
  font-weight: 500;
}

.bb-post-comments-bar.is-empty:hover {
  color: var(--accent, #2563eb);
}

.bb-comments-bar-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.bb-comments-bar-latest {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-secondary, #64748b);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bb-comments-chevron {
  font-size: 15px;
  line-height: 1;
  opacity: 0.75;
  flex-shrink: 0;
}

/* ---- View 2: Comment Sub-thread (Telegram Discussion style) ---- */

.bb-thread-topbar {
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.18));
}

.bb-back-btn {
  flex-shrink: 0;
}

.bb-thread-title-wrap {
  min-width: 0;
  flex: 1;
}

.bb-thread-heading {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bb-thread-origin {
  flex-shrink: 0;
  padding: 8px 10px;
  border-radius: 12px;
  background: var(--bg-surface, var(--bg-panel, rgba(127, 127, 127, 0.08)));
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.2));
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 36vh;
  overflow-y: auto;
}

.bb-thread-origin-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--text-secondary, #64748b);
}

.bb-thread-origin-body {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.44;
  white-space: pre-wrap;
  word-break: break-word;
}

.bb-comment-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 2px 6px;
}

.bb-comment {
  max-width: 88%;
  align-self: flex-start;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 7px 10px;
  border-radius: 12px 12px 12px 4px;
  background: var(--bg-surface, var(--bg-panel, rgba(127, 127, 127, 0.1)));
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.18));
}

.bb-comment.is-mine {
  align-self: flex-end;
  border-radius: 12px 12px 4px 12px;
  background: rgba(37, 99, 235, 0.12);
  border-color: rgba(37, 99, 235, 0.25);
}

.bb-comment-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bb-comment-author {
  font-size: 11px;
  font-weight: 700;
  color: var(--accent, #2563eb);
}

.bb-comment-del {
  border: none;
  background: transparent;
  color: var(--text-secondary, #64748b);
  font-size: 12px;
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
  opacity: 0.65;
}

.bb-comment-del:hover {
  opacity: 1;
  color: var(--danger-text, #f87171);
}

.bb-comment-text {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.42;
  white-space: pre-wrap;
  word-break: break-word;
}

.bb-comment-time {
  align-self: flex-end;
  font-size: 10px;
  color: var(--text-secondary, #64748b);
}

.bb-comment-composer {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.2));
}

.bb-comment-input {
  flex: 1;
  min-width: 0;
  min-height: 34px;
  max-height: 96px;
  resize: none;
  padding: 7px 9px;
  font-size: 12.5px;
  line-height: 1.38;
}

.bb-send-btn {
  height: 34px;
  padding: 0 12px;
  flex-shrink: 0;
}

.bb-empty {
  text-align: center;
  padding: 24px 14px;
  border-radius: 12px;
  border: 1px dashed var(--border-subtle, rgba(127, 127, 127, 0.28));
  color: var(--text-secondary, #64748b);
  font-size: 12.5px;
  line-height: 1.55;
}

.bb-menu {
  position: fixed;
  z-index: 90;
  min-width: 196px;
  max-width: 256px;
  padding: 4px;
  border-radius: 10px;
  background: var(--bg-panel-solid, var(--bg-elevated, var(--bg-surface)));
  color: var(--text-primary, inherit);
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.28));
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.28);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.bb-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  border: none;
  background: transparent;
  color: var(--text-primary, inherit);
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  padding: 6px 9px;
  border-radius: 7px;
  cursor: pointer;
}

.bb-menu-item:hover {
  background: var(--bg-hover, rgba(127, 127, 127, 0.14));
}

.bb-menu-item.is-danger {
  color: var(--danger-text, #f87171);
}

.bb-menu-sep {
  height: 1px;
  margin: 2px 6px;
  background: var(--border-subtle, rgba(127, 127, 127, 0.2));
}
"##;

const BULLETIN_BOARD_JS: &str = r#"
(function () {
  'use strict';

  var COLLECTION_POSTS = 'bulletins';
  var COLLECTION_COMMENTS = 'bulletin_comments';
  var COLLECTION_SETTINGS = 'board_settings';
  var SETTINGS_RECORD_ID = 'config';

  var LOCAL_POSTS_KEY = 'bulletins_v1';
  var LOCAL_COMMENTS_KEY = 'bulletin_comments_v1';
  var LOCAL_SETTINGS_KEY = 'board_settings_v1';

  var SCOPE_TABS = [
    { id: 'feed', label: 'Bảng tin' },
    { id: 'starred', label: 'Nổi bật' },
    { id: 'archived', label: 'Lưu trữ' }
  ];

  var CATEGORY_LABELS = {
    notice: 'Thông báo',
    important: 'Quan trọng',
    policy: 'Quy định',
    doc: 'Tài liệu',
    plan: 'Kế hoạch'
  };

  var state = {
    thread: null,
    groupInfo: null,
    isGroupThread: false,
    groupApproved: false,
    groupDbDriver: 'zalo_native',
    boardMode: 'personal',
    storageMode: 'local',
    booted: false,
    scopeSeq: 0,
    loadSeq: 0,
    lastBoardModeByThread: {},
    personalItems: [],
    personalComments: [],
    groupItems: [],
    groupComments: [],
    items: [],
    comments: [],
    adminOnlyPost: false,
    recentMessages: [],
    scopeTab: 'feed',
    categoryFilter: 'all',
    searchQuery: '',
    recentQuery: '',
    editingId: null,
    activeThreadId: null,
    originExpanded: false,
    focusedPostId: null,
    expandedIds: {},
    openMenuItemId: null,
    menuAnchorBtn: null,
    confirmDeleteId: null,
    sendingComment: false,
    pendingDeepLink: null,
    pendingPinPersonal: [],
    pendingForwards: []
  };

  var el = {
    feedView: document.getElementById('feedView'),
    threadView: document.getElementById('threadView'),
    storageDot: document.getElementById('storageDot'),
    threadSubtitle: document.getElementById('threadSubtitle'),
    lockBadge: document.getElementById('lockBadge'),
    boardModeBar: document.getElementById('boardModeBar'),
    modePersonalBtn: document.getElementById('modePersonalBtn'),
    modeGroupBtn: document.getElementById('modeGroupBtn'),
    modeNotice: document.getElementById('modeNotice'),
    toggleComposeBtn: document.getElementById('toggleComposeBtn'),
    toggleRecentBtn: document.getElementById('toggleRecentBtn'),
    toolbarMoreBtn: document.getElementById('toolbarMoreBtn'),
    composeDrawer: document.getElementById('composeDrawer'),
    composeHeading: document.getElementById('composeHeading'),
    composeTargetWrap: document.getElementById('composeTargetWrap'),
    formBoardTarget: document.getElementById('formBoardTarget'),
    composeTargetHint: document.getElementById('composeTargetHint'),
    closeComposeBtn: document.getElementById('closeComposeBtn'),
    cancelComposeBtn: document.getElementById('cancelComposeBtn'),
    saveBulletinBtn: document.getElementById('saveBulletinBtn'),
    formTitle: document.getElementById('formTitle'),
    formCategory: document.getElementById('formCategory'),
    formContent: document.getElementById('formContent'),
    formNote: document.getElementById('formNote'),
    formDueDate: document.getElementById('formDueDate'),
    formPinnedTop: document.getElementById('formPinnedTop'),
    recentDrawer: document.getElementById('recentDrawer'),
    recentTargetHint: document.getElementById('recentTargetHint'),
    closeRecentBtn: document.getElementById('closeRecentBtn'),
    recentSearchInput: document.getElementById('recentSearchInput'),
    recentCategorySelect: document.getElementById('recentCategorySelect'),
    reloadRecentBtn: document.getElementById('reloadRecentBtn'),
    recentMsgList: document.getElementById('recentMsgList'),
    scopeTabs: document.getElementById('scopeTabs'),
    searchInput: document.getElementById('searchInput'),
    categoryFilter: document.getElementById('categoryFilter'),
    bulletinFeed: document.getElementById('bulletinFeed'),
    backToFeedBtn: document.getElementById('backToFeedBtn'),
    threadCommentHeading: document.getElementById('threadCommentHeading'),
    threadJumpBtn: document.getElementById('threadJumpBtn'),
    threadMoreBtn: document.getElementById('threadMoreBtn'),
    threadOriginCard: document.getElementById('threadOriginCard'),
    commentList: document.getElementById('commentList'),
    commentInput: document.getElementById('commentInput'),
    sendCommentBtn: document.getElementById('sendCommentBtn'),
    toolbarMenu: document.getElementById('toolbarMenu'),
    itemMenu: document.getElementById('itemMenu')
  };

  function foldVi(input) {
    return String(input || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .trim();
  }

  function clearNode(node) {
    while (node && node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatClock(ts) {
    if (!ts || !Number.isFinite(Number(ts))) return '';
    var d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function formatTsShort(ts) {
    if (!ts || !Number.isFinite(Number(ts))) return '';
    var d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ' ' + pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1);
  }

  function formatTsFull(ts) {
    if (!ts || !Number.isFinite(Number(ts))) return '';
    var d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '';
    return pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear()
      + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function formatDateGroupKey(ts) {
    if (!ts || !Number.isFinite(Number(ts))) return '';
    var d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function formatDateSeparatorLabel(ts) {
    if (!ts || !Number.isFinite(Number(ts))) return '';
    var d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '';
    var now = new Date();
    var todayKey = formatDateGroupKey(now.getTime());
    var yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    var yestKey = formatDateGroupKey(yest.getTime());
    var key = formatDateGroupKey(d.getTime());
    if (key === todayKey) return 'Hôm nay';
    if (key === yestKey) return 'Hôm qua';
    return pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear();
  }

  function truncateSummary(text, maxLen) {
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (clean.length <= maxLen) return clean;
    return clean.slice(0, Math.max(1, maxLen - 1)).trim() + '…';
  }

  function deriveTitleFromText(text) {
    var clean = String(text || '').trim().replace(/\s+/g, ' ');
    if (!clean) return 'Tin nhắn đã ghim';
    var firstLine = String(text || '').split(/\r?\n/)[0].trim();
    var base = firstLine || clean;
    return base.length > 72 ? base.slice(0, 72) + '...' : base;
  }

  function normalizeCategory(cat) {
    return CATEGORY_LABELS[cat] ? cat : 'notice';
  }

  function normalizeItem(raw, fallbackId) {
    if (!raw || typeof raw !== 'object') return null;
    var content = String(raw.content || '').trim();
    var title = String(raw.title || '').trim();
    if (!content && !title) return null;
    var now = Date.now();
    return {
      id: String(raw.id || fallbackId || ('blt_' + now + '_' + Math.random().toString(36).slice(2, 7))),
      title: title,
      content: content || title,
      category: normalizeCategory(raw.category),
      pinnedTop: Boolean(raw.pinnedTop),
      archived: Boolean(raw.archived),
      source: raw.source === 'message' ? 'message' : 'manual',
      sourceMsgId: String(raw.sourceMsgId || ''),
      sourceSender: String(raw.sourceSender || ''),
      sourceTs: Number(raw.sourceTs || 0),
      authorName: String(raw.authorName || ''),
      note: String(raw.note || ''),
      dueDate: String(raw.dueDate || ''),
      createdAt: Number(raw.createdAt || now),
      updatedAt: Number(raw.updatedAt || now)
    };
  }

  function normalizeComment(raw, fallbackId, fallbackUid, fallbackName, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    var text = String(raw.text || raw.content || '').trim();
    var bulletinId = String(raw.bulletinId || '').trim();
    if (!text || !bulletinId) return null;
    var now = Date.now();
    return {
      id: String(raw.id || fallbackId || ('cmt_' + now + '_' + Math.random().toString(36).slice(2, 7))),
      bulletinId: bulletinId,
      bulletinTitle: String(raw.bulletinTitle || ''),
      text: text,
      authorUid: String(raw.authorUid || fallbackUid || ''),
      authorName: String(raw.authorName || fallbackName || 'Thành viên'),
      createdAt: Number(raw.createdAt || fallbackTs || now)
    };
  }

  function hasDistinctTitle(item) {
    var t = String(item.title || '').trim();
    var c = String(item.content || '').trim();
    if (!t || !c) return false;
    if (t === c) return false;
    if (item.source === 'message' && t === deriveTitleFromText(c)) return false;
    return true;
  }

  function postDisplayTitle(item) {
    if (!item) return 'Tin ghim';
    if (hasDistinctTitle(item)) return item.title;
    return deriveTitleFromText(item.content);
  }

  function postTimeValue(item) {
    return item.source === 'message' && item.sourceTs ? item.sourceTs : (item.createdAt || item.updatedAt || 0);
  }

  function sortItems(list) {
    return list.slice().sort(function (a, b) {
      if (a.archived !== b.archived) return a.archived ? 1 : -1;
      if (a.pinnedTop !== b.pinnedTop) return a.pinnedTop ? -1 : 1;
      return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
    });
  }

  function sortCommentsAsc(list) {
    return list.slice().sort(function (a, b) {
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      return String(a.id).localeCompare(String(b.id));
    });
  }

  function currentThreadId() {
    if (state.thread && state.thread.threadId) return String(state.thread.threadId).trim();
    if (state.groupInfo && state.groupInfo.groupId) return String(state.groupInfo.groupId).trim();
    return '';
  }

  function personalStorageOpts(overrideTid) {
    var tid = overrideTid !== undefined ? String(overrideTid || '').trim() : currentThreadId();
    return tid ? { perThread: true, threadId: tid } : { perThread: true };
  }

  function isGroupMode() {
    return state.boardMode === 'group' && state.groupApproved;
  }

  function syncActiveCollections() {
    if (isGroupMode()) {
      state.storageMode = 'groupDb';
      state.items = state.groupItems;
      state.comments = state.groupComments;
    } else {
      state.storageMode = 'local';
      state.items = state.personalItems;
      state.comments = state.personalComments;
    }
  }

  function currentAuthorUid() {
    if (state.groupInfo && state.groupInfo.myUid) return String(state.groupInfo.myUid);
    return 'me';
  }

  function currentAuthorName() {
    if (state.groupInfo && state.groupInfo.myName) return String(state.groupInfo.myName);
    return 'Bạn';
  }

  function isGroupAdmin() {
    if (!state.groupInfo) return false;
    var role = String(state.groupInfo.myRole || '').toLowerCase();
    return role === 'owner' || role === 'admin';
  }

  function canManagePostsFor(mode) {
    if (mode !== 'group') return Boolean(currentThreadId());
    if (!state.groupApproved) return false;
    if (!state.adminOnlyPost) return true;
    return isGroupAdmin();
  }

  function canManagePosts() {
    return canManagePostsFor(isGroupMode() ? 'group' : 'personal');
  }

  function buildTargetHint(mode) {
    if (mode === 'group') {
      if (state.groupDbDriver === 'shared_folder') {
        return {
          text: '👥 Lưu lên Bảng tin cả nhóm qua Thư mục LAN/NAS (không gửi tin vào chat Zalo).',
          warn: false
        };
      }
      if (state.groupDbDriver === 'hub') {
        return {
          text: '👥 Lưu lên Bảng tin cả nhóm qua Teza Hub (không gửi tin vào chat Zalo).',
          warn: false
        };
      }
      return {
        text: '📣 Lưu lên Bảng tin cả nhóm — sẽ gửi thẻ thông báo vào khung chat nhóm Zalo.',
        warn: true
      };
    }
    return {
      text: '🔒 Lưu riêng trên máy cho hội thoại này — không gửi tin nhắn lên nhóm.',
      warn: false
    };
  }

  function updateComposeTargetHint() {
    var mode = (!state.editingId && !el.composeTargetWrap.classList.contains('is-hidden'))
      ? (el.formBoardTarget.value === 'group' ? 'group' : 'personal')
      : (isGroupMode() ? 'group' : 'personal');
    var info = buildTargetHint(mode);
    el.composeTargetHint.textContent = info.text;
    el.composeTargetHint.className = 'bb-compose-hint' + (info.warn ? ' is-warn' : '');
  }

  function setBoardMode(nextMode, opts) {
    if (nextMode === 'group') {
      if (!state.isGroupThread) return false;
      if (!state.groupApproved) {
        if (!opts || !opts.silent) {
          void Teza.ui.toast(
            'Cần Trưởng/Phó nhóm bật Bảng tin Ghim trong Thông tin nhóm -> Mini App nhóm để dùng chung cả nhóm. Bạn vẫn dùng Ghim cá nhân bình thường (không gửi tin lên nhóm).',
            'info'
          );
        }
        return false;
      }
    }
    var target = nextMode === 'group' && state.groupApproved ? 'group' : 'personal';
    var tid = currentThreadId();
    if (tid) {
      state.lastBoardModeByThread[tid] = target;
    }
    state.boardMode = target;
    state.activeThreadId = null;
    state.originExpanded = false;
    closeAllMenus();
    closeComposeDrawer();
    el.recentDrawer.classList.add('is-hidden');
    syncActiveCollections();
    renderAll();
    return true;
  }

  function findItemById(id) {
    if (!id) return null;
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].id === id) return state.items[i];
    }
    return null;
  }

  function commentsForPost(bulletinId) {
    var list = [];
    for (var i = 0; i < state.comments.length; i++) {
      if (state.comments[i].bulletinId === bulletinId) {
        list.push(state.comments[i]);
      }
    }
    return sortCommentsAsc(list);
  }

  function buildPostSummary(item) {
    var cat = CATEGORY_LABELS[item.category] || 'Thông báo';
    var headline = hasDistinctTitle(item)
      ? (item.title + ' — ' + item.content)
      : item.content;
    return '📌 [Bảng tin · ' + cat + '] ' + truncateSummary(headline, 210);
  }

  function buildCommentSummary(comment, item) {
    var title = item ? truncateSummary(postDisplayTitle(item), 48) : truncateSummary(comment.bulletinTitle || 'Tin ghim', 48);
    return '💬 [Bảng tin · ' + title + '] ' + truncateSummary(comment.text, 170);
  }

  function closeAllMenus() {
    el.toolbarMenu.classList.add('is-hidden');
    el.toolbarMoreBtn.setAttribute('aria-expanded', 'false');
    el.itemMenu.classList.add('is-hidden');
    if (state.menuAnchorBtn) {
      state.menuAnchorBtn.setAttribute('aria-expanded', 'false');
      state.menuAnchorBtn = null;
    }
    state.openMenuItemId = null;
    state.confirmDeleteId = null;
  }

  function positionFloatingMenu(menuEl, x, y) {
    menuEl.classList.remove('is-hidden');
    menuEl.style.left = '0px';
    menuEl.style.top = '0px';
    var rect = menuEl.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth || 360;
    var vh = window.innerHeight || document.documentElement.clientHeight || 600;
    var left = Math.min(Math.max(8, x), Math.max(8, vw - rect.width - 8));
    var top = y;
    if (top + rect.height > vh - 8) {
      top = Math.max(8, y - rect.height);
    }
    menuEl.style.left = Math.round(left) + 'px';
    menuEl.style.top = Math.round(top) + 'px';
  }

  function appendMenuButton(menuEl, label, onClick, opts) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.className = 'bb-menu-item' + (opts && opts.danger ? ' is-danger' : '');
    btn.textContent = label;
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      void onClick();
    });
    menuEl.appendChild(btn);
  }

  function appendMenuSep(menuEl) {
    var sep = document.createElement('div');
    sep.className = 'bb-menu-sep';
    sep.setAttribute('role', 'separator');
    menuEl.appendChild(sep);
  }

  async function toggleAdminOnlyPost() {
    if (!isGroupAdmin() || !isGroupMode()) {
      await Teza.ui.toast('Chỉ Trưởng/Phó nhóm mới thay đổi được quyền đăng bảng tin.', 'warn');
      return;
    }
    var nextVal = !state.adminOnlyPost;
    var payload = {
      adminOnlyPost: nextVal,
      updatedAt: Date.now()
    };
    var summary = nextVal
      ? '🔒 [Bảng tin] Đã bật chế độ: Chỉ Trưởng/Phó nhóm đăng tin ghim'
      : '🔓 [Bảng tin] Đã tắt khóa đăng tin: Mọi thành viên đều có thể đăng tin ghim';
    try {
      await Teza.groupDb.put(COLLECTION_SETTINGS, SETTINGS_RECORD_ID, payload, { summary: summary });
      state.adminOnlyPost = nextVal;
      renderAll();
      await Teza.ui.toast(
        nextVal ? 'Đã bật: Chỉ Trưởng/Phó nhóm đăng bài (thành viên vẫn bình luận tự do).' : 'Đã mở quyền đăng tin cho mọi thành viên.',
        'info'
      );
    } catch (err) {
      await Teza.ui.toast('Không lưu được cài đặt quyền: ' + (err && err.message ? err.message : String(err)), 'error');
    }
  }

  function openToolbarMenu() {
    var wasOpen = !el.toolbarMenu.classList.contains('is-hidden');
    closeAllMenus();
    if (wasOpen) return;
    clearNode(el.toolbarMenu);
    if (isGroupMode() && isGroupAdmin()) {
      appendMenuButton(
        el.toolbarMenu,
        state.adminOnlyPost ? '🔓 Cho phép mọi thành viên đăng tin' : '🔒 Chỉ Trưởng/Phó nhóm đăng tin',
        async function () {
          closeAllMenus();
          await toggleAdminOnlyPost();
        }
      );
      appendMenuSep(el.toolbarMenu);
    }
    appendMenuButton(el.toolbarMenu, 'Gửi tóm tắt vào chat', async function () {
      closeAllMenus();
      var summary = buildSummaryText();
      if (!summary) {
        await Teza.ui.toast('Chưa có tin ghim đang hiển thị để gửi tóm tắt.', 'warn');
        return;
      }
      try {
        await Teza.chat.postSummary(summary);
      } catch (err) {
        await Teza.ui.toast('Không thể gửi tóm tắt: ' + (err && err.message ? err.message : String(err)), 'error');
      }
    });
    appendMenuButton(el.toolbarMenu, 'Xuất CSV', async function () {
      closeAllMenus();
      await exportCsvNow();
    });
    appendMenuSep(el.toolbarMenu);
    appendMenuButton(el.toolbarMenu, 'Làm mới bảng tin', async function () {
      closeAllMenus();
      await loadAll();
      await Teza.ui.toast('Đã làm mới bảng tin.', 'info');
    });
    el.toolbarMoreBtn.setAttribute('aria-expanded', 'true');
    var rect = el.toolbarMoreBtn.getBoundingClientRect();
    positionFloatingMenu(el.toolbarMenu, rect.right - 208, rect.bottom + 4);
  }

  function openItemMenu(item, x, y, anchorBtn) {
    var sameToggle = anchorBtn && state.openMenuItemId === item.id && !el.itemMenu.classList.contains('is-hidden');
    closeAllMenus();
    if (sameToggle) return;
    state.openMenuItemId = item.id;
    state.menuAnchorBtn = anchorBtn || null;
    if (anchorBtn) anchorBtn.setAttribute('aria-expanded', 'true');

    var editable = canManagePosts();

    function rebuildItemMenu() {
      clearNode(el.itemMenu);
      if (state.activeThreadId !== item.id) {
        var cCount = commentsForPost(item.id).length;
        appendMenuButton(
          el.itemMenu,
          cCount > 0 ? ('💬 Mở bình luận (' + cCount + ')') : '💬 Viết bình luận',
          function () {
            closeAllMenus();
            openCommentThread(item.id, true);
          }
        );
      }
      if (item.sourceMsgId) {
        appendMenuButton(el.itemMenu, '↗ Đi tới tin gốc', async function () {
          closeAllMenus();
          try {
            await Teza.messages.jumpTo(item.sourceMsgId);
          } catch (err) {
            await Teza.ui.toast('Không nhảy được tới tin gốc: ' + (err && err.message ? err.message : String(err)), 'warn');
          }
        });
      }
      appendMenuButton(el.itemMenu, '↳ Chèn vào khung chat', async function () {
        closeAllMenus();
        var snippet = hasDistinctTitle(item)
          ? ('[' + (CATEGORY_LABELS[item.category] || 'Bảng tin') + '] ' + item.title + '\n' + item.content)
          : item.content;
        try {
          await Teza.composer.insertText(snippet, { mode: 'append' });
        } catch (err) {
          await Teza.ui.toast('Không chèn được vào khung chat: ' + (err && err.message ? err.message : String(err)), 'warn');
        }
      });
      if (!isGroupMode() && state.groupApproved && canManagePostsFor('group')) {
        appendMenuButton(el.itemMenu, '👥 Chia sẻ lên Bảng tin nhóm', async function () {
          closeAllMenus();
          await promoteItemToGroup(item);
        });
      }

      if (editable) {
        appendMenuSep(el.itemMenu);
        if (!item.archived) {
          appendMenuButton(el.itemMenu, item.pinnedTop ? '☆ Bỏ ghim nổi bật' : '★ Ghim nổi bật đầu bảng', async function () {
            closeAllMenus();
            if (!state.booted) return;
            await saveItem(Object.assign({}, item, { pinnedTop: !item.pinnedTop }));
          });
        }
        appendMenuButton(el.itemMenu, '✎ Sửa / đổi phân loại', function () {
          closeAllMenus();
          if (!state.booted) return;
          closeCommentThread();
          openComposeDrawer(item);
        });
        appendMenuButton(el.itemMenu, item.archived ? '↩ Khôi phục lên bảng' : '⤓ Lưu trữ tin này', async function () {
          closeAllMenus();
          if (!state.booted) return;
          var next = Object.assign({}, item, { archived: !item.archived });
          var saved = await saveItem(next);
          if (saved) {
            await Teza.ui.toast(next.archived ? 'Đã chuyển sang Lưu trữ.' : 'Đã khôi phục lên bảng tin.', 'info');
          }
        });
        var confirming = state.confirmDeleteId === item.id;
        appendMenuButton(
          el.itemMenu,
          confirming ? '✕ Bấm lại để xác nhận xóa' : '✕ Xóa khỏi bảng tin',
          async function () {
            if (!state.booted) return;
            if (state.confirmDeleteId !== item.id) {
              state.confirmDeleteId = item.id;
              rebuildItemMenu();
              return;
            }
            closeAllMenus();
            if (state.activeThreadId === item.id) {
              closeCommentThread();
            }
            var removed = await removeItem(item);
            if (removed) {
              await Teza.ui.toast('Đã xóa khỏi bảng tin.', 'info');
            }
          },
          { danger: true }
        );
      }
    }

    rebuildItemMenu();
    positionFloatingMenu(el.itemMenu, x, y);
  }

  async function loadAll(expectedSeq, opts) {
    var seq = expectedSeq !== undefined ? expectedSeq : state.scopeSeq;
    var tid = currentThreadId();
    var loadedPersonalPosts = [];
    var loadedPersonalComments = [];
    var loadedGroupPosts = [];
    var loadedGroupComments = [];
    var adminOnly = false;
    var localReadFailed = false;

    if (tid) {
      var localOpts = personalStorageOpts(tid);
      try {
        var rawPosts = await Teza.local.get(LOCAL_POSTS_KEY, localOpts);
        if (seq !== state.scopeSeq) return;
        if (Array.isArray(rawPosts)) {
          for (var j = 0; j < rawPosts.length; j++) {
            var normP = normalizeItem(rawPosts[j]);
            if (normP) loadedPersonalPosts.push(normP);
          }
        }
      } catch (_) {
        if (seq !== state.scopeSeq) return;
        localReadFailed = true;
      }
      try {
        var rawCmts = await Teza.local.get(LOCAL_COMMENTS_KEY, localOpts);
        if (seq !== state.scopeSeq) return;
        if (Array.isArray(rawCmts)) {
          for (var k = 0; k < rawCmts.length; k++) {
            var normC = normalizeComment(rawCmts[k]);
            if (normC) loadedPersonalComments.push(normC);
          }
        }
      } catch (_) {
        if (seq !== state.scopeSeq) return;
        localReadFailed = true;
      }
    }

    if (state.groupApproved) {
      try {
        var results = await Promise.all([
          Teza.groupDb.list(COLLECTION_POSTS),
          Teza.groupDb.list(COLLECTION_COMMENTS).catch(function () { return []; }),
          Teza.groupDb.get(COLLECTION_SETTINGS, SETTINGS_RECORD_ID).catch(function () { return null; })
        ]);
        if (seq !== state.scopeSeq) return;
        var postRows = results[0];
        var cmtRows = results[1];
        var cfgRec = results[2];

        if (Array.isArray(postRows)) {
          for (var i = 0; i < postRows.length; i++) {
            var r = postRows[i];
            if (!r || r.deleted) continue;
            var item = normalizeItem(r.payload || r, r.recordId || r.record_id);
            if (item) loadedGroupPosts.push(item);
          }
        }
        if (Array.isArray(cmtRows)) {
          for (var c = 0; c < cmtRows.length; c++) {
            var cr = cmtRows[c];
            if (!cr || cr.deleted) continue;
            var cmt = normalizeComment(
              cr.payload || cr,
              cr.recordId || cr.record_id,
              cr.updatedByUid || cr.updated_by_uid,
              cr.updatedByName || cr.updated_by_name,
              cr.updatedAtMs || cr.updated_at_ms
            );
            if (cmt) loadedGroupComments.push(cmt);
          }
        }
        if (cfgRec && cfgRec.payload && typeof cfgRec.payload === 'object') {
          adminOnly = Boolean(cfgRec.payload.adminOnlyPost);
        }
      } catch (_) {
        if (seq !== state.scopeSeq) return;
        state.groupApproved = false;
      }
    }

    if (seq !== state.scopeSeq) return;
    if (localReadFailed && !state.groupApproved) {
      renderAll();
      return;
    }

    state.personalItems = sortItems(loadedPersonalPosts);
    state.personalComments = sortCommentsAsc(loadedPersonalComments);
    state.groupItems = sortItems(loadedGroupPosts);
    state.groupComments = sortCommentsAsc(loadedGroupComments);
    state.adminOnlyPost = adminOnly;

    if (opts && opts.chooseInitialMode) {
      if (state.pendingDeepLink && state.groupApproved) {
        state.boardMode = 'group';
      } else if (state.pendingPinPersonal.length > 0) {
        state.boardMode = 'personal';
      } else if (state.groupApproved && tid && state.lastBoardModeByThread[tid]) {
        state.boardMode = state.lastBoardModeByThread[tid];
      } else if (state.groupApproved && state.groupItems.length > 0 && state.personalItems.length === 0) {
        state.boardMode = 'group';
      } else {
        state.boardMode = 'personal';
      }
    } else if (!state.groupApproved && state.boardMode === 'group') {
      state.boardMode = 'personal';
    }

    syncActiveCollections();
    state.booted = true;

    if (state.activeThreadId && !findItemById(state.activeThreadId)) {
      state.activeThreadId = null;
    }

    renderAll();

    if (state.pendingDeepLink) {
      var dl = state.pendingDeepLink;
      state.pendingDeepLink = null;
      if (state.groupApproved && state.boardMode !== 'group') {
        setBoardMode('group', { silent: true });
      }
      applyDeepLink(dl.id, dl.openComments);
    }

    if (state.pendingPinPersonal.length > 0) {
      var pinQueue = state.pendingPinPersonal.splice(0);
      if (state.boardMode !== 'personal') {
        setBoardMode('personal', { silent: true });
      }
      for (var pi = 0; pi < pinQueue.length; pi++) {
        if (seq !== state.scopeSeq || !state.booted) break;
        try {
          await pinMessageToBoard(pinQueue[pi], 'notice', 'personal');
        } catch (_) {}
      }
    }

    if (state.pendingForwards.length > 0) {
      var fwdQueue = state.pendingForwards.splice(0);
      for (var fi = 0; fi < fwdQueue.length; fi++) {
        if (seq !== state.scopeSeq || !state.booted) break;
        try {
          await pinMessageToBoard(fwdQueue[fi], 'notice');
        } catch (_) {}
      }
    }
  }

  function applyDeepLink(bulletinId, openComments) {
    var target = findItemById(bulletinId);
    if (!target) {
      return;
    }
    if (openComments) {
      openCommentThread(target.id, true);
      return;
    }
    closeCommentThread();
    state.scopeTab = target.archived ? 'archived' : 'feed';
    state.categoryFilter = 'all';
    state.searchQuery = '';
    el.categoryFilter.value = 'all';
    el.searchInput.value = '';
    state.focusedPostId = target.id;
    renderAll();
    var node = el.bulletinFeed.querySelector('[data-post-id="' + target.id.replace(/"/g, '') + '"]');
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    window.setTimeout(function () {
      if (state.focusedPostId === target.id) {
        state.focusedPostId = null;
        renderFeed();
      }
    }, 2400);
  }

  async function saveItem(item, targetModeOverride) {
    if (!state.booted) return false;
    var next = normalizeItem(item, item && item.id);
    if (!next) return false;
    next.updatedAt = Date.now();
    var targetMode = targetModeOverride === 'group' || targetModeOverride === 'personal'
      ? targetModeOverride
      : (isGroupMode() ? 'group' : 'personal');
    if (targetMode === 'group') {
      if (!state.groupApproved) {
        throw new Error('Nhóm chưa bật Bảng tin Ghim dùng chung.');
      }
      await Teza.groupDb.put(COLLECTION_POSTS, next.id, next, {
        summary: buildPostSummary(next)
      });
      await loadAll();
      return true;
    }
    var tid = currentThreadId();
    if (!tid) {
      throw new Error('Vui lòng chọn một cuộc hội thoại trước khi ghim cá nhân.');
    }
    var list = state.personalItems.filter(function (x) { return x.id !== next.id; });
    list.unshift(next);
    state.personalItems = sortItems(list);
    syncActiveCollections();
    await Teza.local.set(LOCAL_POSTS_KEY, state.personalItems, personalStorageOpts(tid));
    renderAll();
    return true;
  }

  async function promoteItemToGroup(item) {
    if (!state.booted) return;
    if (!item || !state.groupApproved) {
      await Teza.ui.toast('Nhóm này chưa bật Bảng tin Ghim dùng chung.', 'warn');
      return;
    }
    if (!canManagePostsFor('group')) {
      await Teza.ui.toast('Bảng tin nhóm đang bật chế độ chỉ Trưởng/Phó nhóm đăng tin.', 'warn');
      return;
    }
    var now = Date.now();
    var sharedId = item.sourceMsgId
      ? ('msg_' + item.sourceMsgId.replace(/[^a-zA-Z0-9_-]/g, '_'))
      : ('blt_' + now + '_' + Math.random().toString(36).slice(2, 7));
    var sharedItem = Object.assign({}, item, {
      id: sharedId,
      archived: false,
      updatedAt: now
    });
    try {
      var saved = await saveItem(sharedItem, 'group');
      if (saved) {
        await Teza.ui.toast('Đã chia sẻ tin ghim lên Bảng tin cả nhóm.', 'success');
      }
    } catch (err) {
      await Teza.ui.toast('Không chia sẻ được lên Bảng tin nhóm: ' + (err && err.message ? err.message : String(err)), 'error');
    }
  }

  async function removeItem(item) {
    if (!state.booted) return false;
    var id = typeof item === 'string' ? item : item.id;
    var label = typeof item === 'object' && item ? truncateSummary(postDisplayTitle(item), 80) : id;
    if (isGroupMode()) {
      await Teza.groupDb.delete(COLLECTION_POSTS, id, {
        summary: '📌 [Bảng tin] Đã xóa tin: ' + label
      });
      await loadAll();
      return true;
    }
    var tid = currentThreadId();
    if (!tid) return false;
    state.personalItems = state.personalItems.filter(function (x) { return x.id !== id; });
    state.personalComments = state.personalComments.filter(function (c) { return c.bulletinId !== id; });
    syncActiveCollections();
    var opts = personalStorageOpts(tid);
    await Teza.local.set(LOCAL_POSTS_KEY, state.personalItems, opts);
    await Teza.local.set(LOCAL_COMMENTS_KEY, state.personalComments, opts);
    renderAll();
    return true;
  }

  async function addComment(bulletinId, rawText) {
    if (!state.booted) return false;
    var text = String(rawText || '').trim();
    if (!text) return false;
    var post = findItemById(bulletinId);
    if (!post) return false;
    var now = Date.now();
    var cmt = {
      id: 'cmt_' + now + '_' + Math.random().toString(36).slice(2, 7),
      bulletinId: post.id,
      bulletinTitle: truncateSummary(postDisplayTitle(post), 80),
      text: text,
      authorUid: currentAuthorUid(),
      authorName: currentAuthorName(),
      createdAt: now
    };
    if (isGroupMode()) {
      await Teza.groupDb.put(COLLECTION_COMMENTS, cmt.id, cmt, {
        summary: buildCommentSummary(cmt, post)
      });
      await loadAll();
      scrollCommentsToBottom();
      return true;
    }
    var tid = currentThreadId();
    if (!tid) return false;
    state.personalComments.push(cmt);
    state.personalComments = sortCommentsAsc(state.personalComments);
    syncActiveCollections();
    await Teza.local.set(LOCAL_COMMENTS_KEY, state.personalComments, personalStorageOpts(tid));
    renderAll();
    scrollCommentsToBottom();
    return true;
  }

  async function removeComment(comment) {
    if (!state.booted) return false;
    if (!comment || !comment.id) return false;
    if (isGroupMode()) {
      await Teza.groupDb.delete(COLLECTION_COMMENTS, comment.id, {
        summary: '💬 [Bảng tin] Đã xóa một bình luận'
      });
      await loadAll();
      return true;
    }
    var tid = currentThreadId();
    if (!tid) return false;
    state.personalComments = state.personalComments.filter(function (c) { return c.id !== comment.id; });
    syncActiveCollections();
    await Teza.local.set(LOCAL_COMMENTS_KEY, state.personalComments, personalStorageOpts(tid));
    renderAll();
    return true;
  }

  function scrollCommentsToBottom() {
    window.requestAnimationFrame(function () {
      if (el.commentList) {
        el.commentList.scrollTop = el.commentList.scrollHeight;
      }
    });
  }

  function openCommentThread(bulletinId, focusComposer) {
    var post = findItemById(bulletinId);
    if (!post) return;
    closeAllMenus();
    closeComposeDrawer();
    el.recentDrawer.classList.add('is-hidden');
    state.activeThreadId = post.id;
    state.originExpanded = false;
    renderAll();
    scrollCommentsToBottom();
    if (focusComposer && el.commentInput) {
      el.commentInput.focus();
    }
  }

  function closeCommentThread() {
    closeAllMenus();
    state.activeThreadId = null;
    state.originExpanded = false;
    renderAll();
  }

  function hasPinnedMessageId(msgId) {
    if (!msgId) return false;
    var clean = String(msgId);
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].sourceMsgId === clean) return true;
    }
    return false;
  }

  function extractMessageDisplayText(msg) {
    if (!msg || typeof msg !== 'object') return '';
    var raw = String(msg.text || '').trim();
    if (raw) return raw;
    var rawAtt = String(msg.attachmentName || msg.attachment_name || '').trim();
    var mType = String(msg.msgType || msg.msg_type || '').trim().toLowerCase();
    if (rawAtt.indexOf('sticker:') === 0 || mType.indexOf('sticker') !== -1) {
      return '[Nhãn dán]';
    }
    var cleanAtt = rawAtt && rawAtt.indexOf('teza-') !== 0 ? rawAtt : '';
    if (mType.indexOf('photo') !== -1 || mType.indexOf('image') !== -1) {
      return cleanAtt ? '[Hình ảnh] ' + cleanAtt : '[Hình ảnh]';
    }
    if (mType.indexOf('video') !== -1) {
      return cleanAtt ? '[Video] ' + cleanAtt : '[Video]';
    }
    if (mType.indexOf('voice') !== -1 || mType.indexOf('audio') !== -1) {
      return '[Tin nhắn thoại]';
    }
    if (mType.indexOf('gif') !== -1) {
      return '[GIF]';
    }
    if (mType.indexOf('file') !== -1 || cleanAtt) {
      return cleanAtt ? '[Tệp] ' + cleanAtt : '[Tệp đính kèm]';
    }
    if (mType.indexOf('link') !== -1) {
      return '[Liên kết]';
    }
    if (mType.indexOf('card') !== -1 || mType.indexOf('contact') !== -1) {
      return '[Danh thiếp]';
    }
    if (mType.indexOf('location') !== -1) {
      return '[Vị trí]';
    }
    return '';
  }

  async function pinMessageToBoard(msg, categoryOverride, targetModeOverride) {
    if (!state.booted) return false;
    var targetMode = targetModeOverride === 'group' || targetModeOverride === 'personal'
      ? targetModeOverride
      : (isGroupMode() ? 'group' : 'personal');
    if (targetMode === 'group' && !canManagePostsFor('group')) {
      await Teza.ui.toast('Bảng tin nhóm đang bật chế độ chỉ Trưởng/Phó nhóm đăng tin.', 'warn');
      return false;
    }
    if (targetMode === 'personal' && !currentThreadId()) {
      await Teza.ui.toast('Hãy chọn một cuộc hội thoại trước khi ghim tin nhắn.', 'warn');
      return false;
    }
    var text = extractMessageDisplayText(msg);
    var msgId = String((msg && (msg.msgId || msg.msg_id)) || '').trim();
    if (!text) {
      await Teza.ui.toast('Tin nhắn không có nội dung để đưa lên bảng tin.', 'warn');
      return false;
    }
    if (text.indexOf('[TezaApp|v1|') !== -1 || text.indexOf('[TezaApp-Approve|') !== -1) {
      await Teza.ui.toast('Tin nhắn này là sự kiện đồng bộ Mini App, không cần ghim lại.', 'info');
      return false;
    }
    var pool = targetMode === 'group' ? state.groupItems : state.personalItems;
    var existing = null;
    if (msgId) {
      for (var i = 0; i < pool.length; i++) {
        if (pool[i].sourceMsgId === msgId) {
          existing = pool[i];
          break;
        }
      }
    }
    var now = Date.now();
    var sender = String((msg && (msg.senderName || msg.sender_name)) || '');
    var sourceTs = Number((msg && msg.ts) || now);
    if (existing) {
      existing.archived = false;
      existing.pinnedTop = true;
      existing.updatedAt = now;
      var updated = await saveItem(existing, targetMode);
      if (!updated) return false;
      await Teza.ui.toast(
        targetMode === 'group'
          ? 'Tin nhắn này đã có trên Bảng tin nhóm và vừa được đưa lên đầu.'
          : 'Tin nhắn này đã có trong Ghim cá nhân và vừa được đưa lên đầu.',
        'info'
      );
      return true;
    }
    var id = msgId ? ('msg_' + msgId.replace(/[^a-zA-Z0-9_-]/g, '_')) : ('blt_' + now);
    var item = {
      id: id,
      title: '',
      content: text,
      category: normalizeCategory(categoryOverride || 'notice'),
      pinnedTop: true,
      archived: false,
      source: 'message',
      sourceMsgId: msgId,
      sourceSender: sender,
      sourceTs: sourceTs,
      authorName: currentAuthorName(),
      note: '',
      dueDate: '',
      createdAt: now,
      updatedAt: now
    };
    var saved = await saveItem(item, targetMode);
    if (!saved) return false;
    await Teza.ui.toast(
      targetMode === 'group'
        ? 'Đã ghim tin nhắn lên Bảng tin cả nhóm.'
        : 'Đã ghim vào Bảng tin cá nhân (lưu riêng trên máy, không gửi lên nhóm).',
      'success'
    );
    return true;
  }

  function openComposeDrawer(editItem) {
    if (!canManagePosts()) {
      void Teza.ui.toast('Bảng tin nhóm đang bật chế độ chỉ Trưởng/Phó nhóm đăng tin.', 'warn');
      return;
    }
    closeAllMenus();
    el.recentDrawer.classList.add('is-hidden');
    el.composeDrawer.classList.remove('is-hidden');
    if (editItem) {
      state.editingId = editItem.id;
      el.composeHeading.textContent = isGroupMode() ? 'Chỉnh sửa tin bảng nhóm' : 'Chỉnh sửa ghim cá nhân';
      el.composeTargetWrap.classList.add('is-hidden');
      el.formTitle.value = hasDistinctTitle(editItem) ? editItem.title : '';
      el.formCategory.value = normalizeCategory(editItem.category);
      el.formContent.value = editItem.content || '';
      el.formNote.value = editItem.note || '';
      el.formDueDate.value = editItem.dueDate || '';
      el.formPinnedTop.checked = Boolean(editItem.pinnedTop);
    } else {
      state.editingId = null;
      el.composeHeading.textContent = isGroupMode() ? 'Đăng lên Bảng tin nhóm' : 'Tạo Ghim cá nhân';
      var showTargetPicker = state.groupApproved && canManagePostsFor('group');
      el.composeTargetWrap.classList.toggle('is-hidden', !showTargetPicker);
      el.formBoardTarget.value = isGroupMode() ? 'group' : 'personal';
      el.formTitle.value = '';
      el.formCategory.value = 'notice';
      el.formContent.value = '';
      el.formNote.value = '';
      el.formDueDate.value = '';
      el.formPinnedTop.checked = true;
    }
    updateComposeTargetHint();
    el.formContent.focus();
  }

  function closeComposeDrawer() {
    state.editingId = null;
    el.composeDrawer.classList.add('is-hidden');
  }

  async function loadRecentMessages() {
    clearNode(el.recentMsgList);
    var loadingDiv = document.createElement('div');
    loadingDiv.className = 'bb-empty';
    loadingDiv.textContent = 'Đang tải 50 tin nhắn gần đây...';
    el.recentMsgList.appendChild(loadingDiv);
    try {
      var list = await Teza.messages.getRecent(50);
      state.recentMessages = Array.isArray(list) ? list.slice().reverse() : [];
      renderRecentMessages();
    } catch (err) {
      clearNode(el.recentMsgList);
      var errDiv = document.createElement('div');
      errDiv.className = 'bb-empty';
      errDiv.textContent = 'Không thể đọc tin nhắn gần đây (' + (err && err.message ? err.message : 'cần cấp quyền messages:read_recent') + ').';
      el.recentMsgList.appendChild(errDiv);
    }
  }

  function renderRecentMessages() {
    clearNode(el.recentMsgList);
    var q = foldVi(state.recentQuery);
    var filtered = state.recentMessages.filter(function (m) {
      var txt = extractMessageDisplayText(m);
      if (!txt) return false;
      if (txt.indexOf('[TezaApp|v1|') !== -1 || txt.indexOf('[TezaApp-Approve|') !== -1) return false;
      if (!q) return true;
      var sender = String((m && (m.senderName || m.sender_name)) || '');
      return foldVi(txt + ' ' + sender).indexOf(q) !== -1;
    });

    if (filtered.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'bb-empty';
      empty.textContent = state.recentMessages.length === 0
        ? 'Chưa có tin nhắn gần đây trong hội thoại này.'
        : 'Không tìm thấy tin nhắn nào khớp bộ lọc.';
      el.recentMsgList.appendChild(empty);
      return;
    }

    for (var i = 0; i < filtered.length; i++) {
      (function (msg) {
        var msgId = String(msg.msgId || msg.msg_id || '');
        var sender = String(msg.senderName || msg.sender_name || 'Thành viên');
        var text = extractMessageDisplayText(msg);
        var already = hasPinnedMessageId(msgId);

        var row = document.createElement('div');
        row.className = 'bb-recent-row';

        var meta = document.createElement('div');
        meta.className = 'bb-recent-meta';

        var header = document.createElement('div');
        var senderSpan = document.createElement('span');
        senderSpan.className = 'bb-recent-sender';
        senderSpan.textContent = sender;
        header.appendChild(senderSpan);

        var timeSpan = document.createElement('span');
        timeSpan.className = 'bb-recent-time';
        timeSpan.textContent = formatTsShort(msg.ts);
        header.appendChild(timeSpan);
        meta.appendChild(header);

        var body = document.createElement('div');
        body.className = 'bb-recent-text';
        body.textContent = text.length > 200 ? text.slice(0, 200) + '...' : text;
        meta.appendChild(body);

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = already ? 'tz-btn tz-btn-sm' : 'tz-btn tz-btn-primary tz-btn-sm';
        btn.textContent = already ? 'Đã ghim' : 'Ghim';
        btn.disabled = already;
        btn.addEventListener('click', async function () {
          btn.disabled = true;
          try {
            await pinMessageToBoard(msg, el.recentCategorySelect.value);
            renderRecentMessages();
          } catch (err) {
            btn.disabled = false;
            await Teza.ui.toast('Không lưu được: ' + (err && err.message ? err.message : String(err)), 'error');
          }
        });

        row.appendChild(meta);
        row.appendChild(btn);
        el.recentMsgList.appendChild(row);
      })(filtered[i]);
    }
  }

  function countActiveItems(list) {
    var count = 0;
    for (var i = 0; i < list.length; i++) {
      if (!list[i].archived) count++;
    }
    return count;
  }

  function renderHeader() {
    var name = (state.groupInfo && state.groupInfo.name)
      || (state.thread && (state.thread.name || state.thread.title))
      || 'Bảng tin Ghim';
    el.threadSubtitle.textContent = name;
    var groupMode = isGroupMode();
    if (groupMode) {
      el.storageDot.className = 'bb-dot is-group';
      el.storageDot.title = 'Bảng tin dùng chung nhóm · Lưu không giới hạn';
    } else {
      el.storageDot.className = 'bb-dot is-local';
      el.storageDot.title = 'Ghim cá nhân riêng tư theo hội thoại · Không gửi tin lên nhóm';
    }

    el.boardModeBar.classList.toggle('is-hidden', !state.isGroupThread);
    var pCount = countActiveItems(state.personalItems);
    var gCount = countActiveItems(state.groupItems);
    el.modePersonalBtn.textContent = '🔒 Cá nhân (' + pCount + ')';
    el.modePersonalBtn.classList.toggle('is-active', !groupMode);
    el.modePersonalBtn.setAttribute('aria-selected', !groupMode ? 'true' : 'false');

    if (state.groupApproved) {
      el.modeGroupBtn.textContent = '👥 Cả nhóm (' + gCount + ')';
      el.modeGroupBtn.classList.remove('is-locked');
      el.modeGroupBtn.title = 'Bảng tin dùng chung cho mọi thành viên Teza trong nhóm';
    } else {
      el.modeGroupBtn.textContent = '👥 Cả nhóm · Chưa bật';
      el.modeGroupBtn.classList.add('is-locked');
      el.modeGroupBtn.title = 'Cần Trưởng/Phó nhóm bật Bảng tin Ghim trong Mini App nhóm';
    }
    el.modeGroupBtn.classList.toggle('is-active', groupMode);
    el.modeGroupBtn.setAttribute('aria-selected', groupMode ? 'true' : 'false');

    if (!currentThreadId()) {
      el.modeNotice.className = 'bb-mode-notice';
      el.modeNotice.textContent = 'Hãy chọn một cuộc hội thoại ở cột bên trái để lưu Ghim cá nhân.';
    } else if (groupMode) {
      if (state.groupDbDriver === 'shared_folder') {
        el.modeNotice.className = 'bb-mode-notice is-group-quiet';
        el.modeNotice.textContent = '👥 Bảng tin chung · Đồng bộ qua Thư mục LAN/NAS (không gửi tin lên Zalo)';
      } else if (state.groupDbDriver === 'hub') {
        el.modeNotice.className = 'bb-mode-notice is-group-quiet';
        el.modeNotice.textContent = '👥 Bảng tin chung · Đồng bộ qua Teza Hub (không gửi tin lên Zalo)';
      } else {
        el.modeNotice.className = 'bb-mode-notice is-group-zalo';
        el.modeNotice.textContent = '👥 Bảng tin chung · Đăng/bình luận sẽ gửi thẻ thông báo vào khung chat nhóm';
      }
    } else {
      el.modeNotice.className = 'bb-mode-notice';
      el.modeNotice.textContent = state.isGroupThread && !state.groupApproved
        ? '🔒 Ghim cá nhân (lưu riêng trên máy, không gửi lên nhóm) · Muốn dùng chung cần Admin bật'
        : '🔒 Ghim cá nhân · Lưu riêng trên máy theo hội thoại này, không gửi tin lên nhóm';
    }

    var recentInfo = buildTargetHint(groupMode ? 'group' : 'personal');
    el.recentTargetHint.textContent = recentInfo.text;
    el.recentTargetHint.className = 'bb-compose-hint' + (recentInfo.warn ? ' is-warn' : '');

    var locked = groupMode && state.adminOnlyPost;
    el.lockBadge.classList.toggle('is-hidden', !locked);

    var editable = canManagePosts();
    el.toggleComposeBtn.classList.toggle('is-hidden', !editable);
    el.toggleRecentBtn.classList.toggle('is-hidden', !editable);
    if (!editable) {
      closeComposeDrawer();
      el.recentDrawer.classList.add('is-hidden');
    }
  }

  function countForScope(scopeId) {
    var count = 0;
    for (var i = 0; i < state.items.length; i++) {
      var it = state.items[i];
      if (scopeId === 'archived') {
        if (it.archived) count++;
      } else if (!it.archived) {
        if (scopeId === 'feed') count++;
        else if (scopeId === 'starred' && it.pinnedTop) count++;
      }
    }
    return count;
  }

  function renderScopeTabs() {
    clearNode(el.scopeTabs);
    for (var i = 0; i < SCOPE_TABS.length; i++) {
      (function (tab) {
        var count = countForScope(tab.id);
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'bb-tab' + (state.scopeTab === tab.id ? ' is-active' : '');
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', state.scopeTab === tab.id ? 'true' : 'false');
        btn.textContent = tab.label + ' (' + count + ')';
        btn.addEventListener('click', function () {
          closeAllMenus();
          state.scopeTab = tab.id;
          renderScopeTabs();
          renderFeed();
        });
        el.scopeTabs.appendChild(btn);
      })(SCOPE_TABS[i]);
    }
  }

  function getFilteredItems() {
    var q = foldVi(state.searchQuery);
    return state.items.filter(function (it) {
      if (state.scopeTab === 'archived') {
        if (!it.archived) return false;
      } else {
        if (it.archived) return false;
        if (state.scopeTab === 'starred' && !it.pinnedTop) return false;
      }
      if (state.categoryFilter !== 'all' && it.category !== state.categoryFilter) {
        return false;
      }
      if (!q) return true;
      var hay = foldVi(it.title + ' ' + it.content + ' ' + it.note + ' ' + it.sourceSender + ' ' + it.authorName);
      return hay.indexOf(q) !== -1;
    });
  }

  function renderFeed() {
    clearNode(el.bulletinFeed);
    var visible = getFilteredItems();

    if (visible.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'bb-empty';
      if (state.items.length === 0) {
        if (!currentThreadId()) {
          empty.textContent = 'Hãy chọn một cuộc hội thoại bên trái để xem hoặc tạo Ghim cá nhân.';
        } else if (!isGroupMode()) {
          empty.textContent = 'Chưa có Ghim cá nhân nào cho hội thoại này. Bấm "+ Đăng", "Từ chat" hoặc chuột phải tin nhắn -> "Ghim vào Bảng tin Teza" để lưu riêng (không gửi tin lên nhóm).';
        } else {
          empty.textContent = canManagePosts()
            ? 'Chưa có tin ghim chung nào cho cả nhóm. Bấm "+ Đăng" hoặc "Từ chat" để chia sẻ lên Bảng tin nhóm.'
            : 'Chưa có tin ghim nào trên bảng tin nhóm.';
        }
      } else {
        empty.textContent = 'Không có tin ghim nào khớp bộ lọc hiện tại.';
      }
      el.bulletinFeed.appendChild(empty);
      return;
    }

    var lastSectionKey = '';

    for (var i = 0; i < visible.length; i++) {
      (function (item) {
        var tsVal = postTimeValue(item);
        var sectionKey = (state.scopeTab === 'feed' && item.pinnedTop && !item.archived)
          ? '__pinned__'
          : formatDateGroupKey(tsVal);
        if (sectionKey && sectionKey !== lastSectionKey) {
          lastSectionKey = sectionKey;
          var sep = document.createElement('div');
          sep.className = 'bb-date-sep';
          sep.textContent = sectionKey === '__pinned__' ? '★ Tin nổi bật' : formatDateSeparatorLabel(tsVal);
          el.bulletinFeed.appendChild(sep);
        }

        var post = document.createElement('article');
        post.className = 'bb-post'
          + (item.archived ? ' is-archived' : '')
          + (state.focusedPostId === item.id ? ' is-focused' : '');
        post.setAttribute('data-post-id', item.id);
        post.addEventListener('contextmenu', function (ev) {
          ev.preventDefault();
          openItemMenu(item, ev.clientX, ev.clientY, null);
        });

        var main = document.createElement('div');
        main.className = 'bb-post-main';

        var head = document.createElement('div');
        head.className = 'bb-post-head';

        var authorRow = document.createElement('div');
        authorRow.className = 'bb-post-author-row';

        var senderText = item.source === 'message' && item.sourceSender
          ? item.sourceSender
          : (item.authorName || 'Bạn');
        var authorEl = document.createElement('span');
        authorEl.className = 'bb-post-author';
        authorEl.textContent = senderText;
        authorEl.title = senderText;
        authorRow.appendChild(authorEl);

        var catTag = document.createElement('span');
        catTag.className = 'bb-tag bb-tag-' + item.category;
        catTag.textContent = CATEGORY_LABELS[item.category] || 'Thông báo';
        authorRow.appendChild(catTag);

        if (item.dueDate) {
          var dueTag = document.createElement('span');
          dueTag.className = 'bb-tag bb-tag-due';
          dueTag.textContent = 'Hạn ' + item.dueDate;
          authorRow.appendChild(dueTag);
        }

        head.appendChild(authorRow);

        var controls = document.createElement('div');
        controls.className = 'bb-row-controls';

        if (item.sourceMsgId) {
          var jumpBtn = document.createElement('button');
          jumpBtn.type = 'button';
          jumpBtn.className = 'bb-icon-btn';
          jumpBtn.textContent = '↗';
          jumpBtn.title = 'Đi tới tin gốc';
          jumpBtn.setAttribute('aria-label', 'Đi tới tin gốc');
          jumpBtn.addEventListener('click', async function (ev) {
            ev.stopPropagation();
            closeAllMenus();
            try {
              await Teza.messages.jumpTo(item.sourceMsgId);
            } catch (err) {
              await Teza.ui.toast('Không nhảy được tới tin gốc: ' + (err && err.message ? err.message : String(err)), 'warn');
            }
          });
          controls.appendChild(jumpBtn);
        }

        var moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'bb-icon-btn';
        moreBtn.textContent = '⋯';
        moreBtn.title = 'Thao tác (hoặc chuột phải vào bài)';
        moreBtn.setAttribute('aria-label', 'Thao tác tin ghim');
        moreBtn.setAttribute('aria-haspopup', 'menu');
        moreBtn.setAttribute('aria-expanded', 'false');
        moreBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var rect = moreBtn.getBoundingClientRect();
          openItemMenu(item, rect.right - 200, rect.bottom + 4, moreBtn);
        });
        controls.appendChild(moreBtn);

        head.appendChild(controls);
        main.appendChild(head);

        if (hasDistinctTitle(item)) {
          var titleEl = document.createElement('h3');
          titleEl.className = 'bb-post-title';
          titleEl.textContent = item.title;
          main.appendChild(titleEl);
        }

        var body = document.createElement('p');
        body.className = 'bb-post-body';
        var isLong = item.content.length > 320;
        var expanded = Boolean(state.expandedIds[item.id]);
        body.textContent = isLong && !expanded ? item.content.slice(0, 320) + '…' : item.content;
        main.appendChild(body);

        if (isLong) {
          var expBtn = document.createElement('button');
          expBtn.type = 'button';
          expBtn.className = 'bb-expand-btn';
          expBtn.textContent = expanded ? 'Thu gọn' : 'Xem thêm';
          expBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            state.expandedIds[item.id] = !expanded;
            renderFeed();
          });
          main.appendChild(expBtn);
        }

        if (item.note) {
          var noteBox = document.createElement('div');
          noteBox.className = 'bb-post-note';
          noteBox.textContent = 'Ghi chú: ' + item.note;
          main.appendChild(noteBox);
        }

        var stamp = document.createElement('div');
        stamp.className = 'bb-post-stamp';
        if (item.pinnedTop && !item.archived) {
          var starSpan = document.createElement('span');
          starSpan.className = 'bb-star-mark';
          starSpan.textContent = '★';
          starSpan.title = 'Ghim nổi bật đầu bảng';
          stamp.appendChild(starSpan);
        }
        var clockSpan = document.createElement('span');
        clockSpan.textContent = sectionKey === '__pinned__' ? formatTsShort(tsVal) : formatClock(tsVal);
        clockSpan.title = formatTsFull(tsVal);
        stamp.appendChild(clockSpan);
        main.appendChild(stamp);

        post.appendChild(main);

        // Telegram-style per-post comments bar
        var postComments = commentsForPost(item.id);
        var cBar = document.createElement('button');
        cBar.type = 'button';
        cBar.className = 'bb-post-comments-bar' + (postComments.length === 0 ? ' is-empty' : '');
        cBar.addEventListener('click', function () {
          openCommentThread(item.id, postComments.length === 0);
        });

        var cLeft = document.createElement('span');
        cLeft.className = 'bb-comments-bar-left';

        var cLabel = document.createElement('span');
        cLabel.textContent = postComments.length > 0
          ? ('💬 ' + postComments.length + ' bình luận')
          : '💬 Bình luận';
        cLeft.appendChild(cLabel);

        if (postComments.length > 0) {
          var lastC = postComments[postComments.length - 1];
          var latestSpan = document.createElement('span');
          latestSpan.className = 'bb-comments-bar-latest';
          latestSpan.textContent = '· ' + lastC.authorName + ': ' + truncateSummary(lastC.text, 44);
          cLeft.appendChild(latestSpan);
        }

        var chevron = document.createElement('span');
        chevron.className = 'bb-comments-chevron';
        chevron.textContent = '›';

        cBar.appendChild(cLeft);
        cBar.appendChild(chevron);
        post.appendChild(cBar);

        el.bulletinFeed.appendChild(post);
      })(visible[i]);
    }
  }

  function renderThreadView() {
    var post = findItemById(state.activeThreadId);
    if (!post) {
      el.threadView.classList.add('is-hidden');
      el.feedView.classList.remove('is-hidden');
      return;
    }

    el.feedView.classList.add('is-hidden');
    el.threadView.classList.remove('is-hidden');

    var list = commentsForPost(post.id);
    el.threadCommentHeading.textContent = 'Bình luận (' + list.length + ')';
    el.threadJumpBtn.classList.toggle('is-hidden', !post.sourceMsgId);

    clearNode(el.threadOriginCard);
    var originMeta = document.createElement('div');
    originMeta.className = 'bb-thread-origin-meta';

    var metaLeft = document.createElement('div');
    metaLeft.className = 'bb-post-author-row';

    var senderText = post.source === 'message' && post.sourceSender
      ? post.sourceSender
      : (post.authorName || 'Bạn');
    var authorEl = document.createElement('span');
    authorEl.className = 'bb-post-author';
    authorEl.textContent = senderText;
    metaLeft.appendChild(authorEl);

    var catTag = document.createElement('span');
    catTag.className = 'bb-tag bb-tag-' + post.category;
    catTag.textContent = CATEGORY_LABELS[post.category] || 'Thông báo';
    metaLeft.appendChild(catTag);

    var timeEl = document.createElement('span');
    timeEl.textContent = formatTsShort(postTimeValue(post));
    originMeta.appendChild(metaLeft);
    originMeta.appendChild(timeEl);
    el.threadOriginCard.appendChild(originMeta);

    if (hasDistinctTitle(post)) {
      var originTitle = document.createElement('h3');
      originTitle.className = 'bb-post-title';
      originTitle.textContent = post.title;
      el.threadOriginCard.appendChild(originTitle);
    }

    var originBody = document.createElement('p');
    originBody.className = 'bb-thread-origin-body';
    var longOrigin = post.content.length > 220;
    originBody.textContent = longOrigin && !state.originExpanded
      ? post.content.slice(0, 220) + '…'
      : post.content;
    el.threadOriginCard.appendChild(originBody);

    if (longOrigin) {
      var toggleOriginBtn = document.createElement('button');
      toggleOriginBtn.type = 'button';
      toggleOriginBtn.className = 'bb-expand-btn';
      toggleOriginBtn.textContent = state.originExpanded ? 'Thu gọn bài gốc' : 'Xem đủ bài gốc';
      toggleOriginBtn.addEventListener('click', function () {
        state.originExpanded = !state.originExpanded;
        renderThreadView();
      });
      el.threadOriginCard.appendChild(toggleOriginBtn);
    }

    clearNode(el.commentList);
    if (list.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'bb-empty';
      empty.textContent = 'Chưa có bình luận nào. Viết bên dưới để trao đổi riêng về tin ghim này mà không làm trôi khung chat chính.';
      el.commentList.appendChild(empty);
      return;
    }

    var myUid = currentAuthorUid();
    var lastDay = '';
    for (var i = 0; i < list.length; i++) {
      (function (cmt) {
        var dayKey = formatDateGroupKey(cmt.createdAt);
        if (dayKey && dayKey !== lastDay) {
          lastDay = dayKey;
          var dSep = document.createElement('div');
          dSep.className = 'bb-date-sep';
          dSep.textContent = formatDateSeparatorLabel(cmt.createdAt);
          el.commentList.appendChild(dSep);
        }

        var isMine = Boolean(cmt.authorUid && cmt.authorUid === myUid);
        var canDel = isMine || isGroupAdmin() || state.storageMode === 'local';

        var bubble = document.createElement('div');
        bubble.className = 'bb-comment' + (isMine ? ' is-mine' : '');

        var head = document.createElement('div');
        head.className = 'bb-comment-head';

        var aName = document.createElement('span');
        aName.className = 'bb-comment-author';
        aName.textContent = isMine ? 'Bạn' : (cmt.authorName || 'Thành viên');
        head.appendChild(aName);

        if (canDel) {
          var delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'bb-comment-del';
          delBtn.textContent = '×';
          delBtn.title = 'Xóa bình luận';
          delBtn.setAttribute('aria-label', 'Xóa bình luận');
          delBtn.addEventListener('click', async function () {
            try {
              await removeComment(cmt);
            } catch (err) {
              await Teza.ui.toast('Không xóa được bình luận: ' + (err && err.message ? err.message : String(err)), 'error');
            }
          });
          head.appendChild(delBtn);
        }
        bubble.appendChild(head);

        var textEl = document.createElement('p');
        textEl.className = 'bb-comment-text';
        textEl.textContent = cmt.text;
        bubble.appendChild(textEl);

        var tEl = document.createElement('span');
        tEl.className = 'bb-comment-time';
        tEl.textContent = formatClock(cmt.createdAt);
        tEl.title = formatTsFull(cmt.createdAt);
        bubble.appendChild(tEl);

        el.commentList.appendChild(bubble);
      })(list[i]);
    }
  }

  function renderAll() {
    renderHeader();
    renderScopeTabs();
    if (state.activeThreadId) {
      renderThreadView();
    } else {
      el.threadView.classList.add('is-hidden');
      el.feedView.classList.remove('is-hidden');
      renderFeed();
    }
  }

  function buildSummaryText() {
    var active = state.items.filter(function (it) { return !it.archived; });
    if (active.length === 0) return '';
    var title = (state.groupInfo && state.groupInfo.name)
      || (state.thread && state.thread.name)
      || 'Hội thoại';
    var lines = ['📌 BẢNG TIN GHIM — ' + title + ' (' + active.length + ' tin)', ''];
    var limit = Math.min(active.length, 15);
    for (var i = 0; i < limit; i++) {
      var it = active[i];
      var prefix = (it.pinnedTop ? '★ ' : '• ') + '[' + (CATEGORY_LABELS[it.category] || 'Thông báo') + '] ';
      var body = it.content.replace(/\s+/g, ' ').trim();
      if (body.length > 140) body = body.slice(0, 140) + '...';
      var line = hasDistinctTitle(it) ? (prefix + it.title + ' — ' + body) : (prefix + body);
      if (it.dueDate) line += ' (Hạn: ' + it.dueDate + ')';
      var cCount = commentsForPost(it.id).length;
      if (cCount > 0) line += ' [💬 ' + cCount + ']';
      lines.push(line);
    }
    if (active.length > limit) {
      lines.push('... và còn ' + (active.length - limit) + ' tin khác trên Bảng tin Ghim.');
    }
    return lines.join('\n');
  }

  async function exportCsvNow() {
    if (state.items.length === 0) {
      await Teza.ui.toast('Chưa có dữ liệu bảng tin để xuất CSV.', 'warn');
      return;
    }
    var headers = ['Tiêu đề', 'Danh mục', 'Nội dung', 'Ghi chú', 'Hạn', 'Nổi bật', 'Bình luận', 'Trạng thái', 'Nguồn', 'Người gửi / Đăng', 'Cập nhật'];
    var rows = state.items.map(function (it) {
      return [
        hasDistinctTitle(it) ? it.title : deriveTitleFromText(it.content),
        CATEGORY_LABELS[it.category] || 'Thông báo',
        it.content,
        it.note,
        it.dueDate,
        it.pinnedTop ? 'Có' : 'Không',
        String(commentsForPost(it.id).length),
        it.archived ? 'Lưu trữ' : 'Đang hiển thị',
        it.source === 'message' ? 'Tin nhắn chat' : 'Đăng trực tiếp',
        it.sourceSender || it.authorName,
        formatTsFull(it.updatedAt)
      ];
    });
    try {
      await Teza.ui.exportCsv('bang-tin-ghim.csv', headers, rows);
    } catch (err) {
      await Teza.ui.toast('Không xuất được CSV: ' + (err && err.message ? err.message : String(err)), 'error');
    }
  }

  async function syncContextAndStorage(preloadedThread) {
    closeAllMenus();
    closeComposeDrawer();
    el.recentDrawer.classList.add('is-hidden');
    var prevTid = currentThreadId();
    var mySeq = ++state.scopeSeq;
    state.loadSeq = mySeq;
    var hasPreloaded = arguments.length > 0;
    state.thread = hasPreloaded ? (preloadedThread || null) : null;
    var nextTid = currentThreadId();
    if (prevTid && nextTid && prevTid !== nextTid) {
      state.pendingDeepLink = null;
      state.pendingPinPersonal = [];
      state.pendingForwards = [];
    }
    state.groupInfo = null;
    state.isGroupThread = false;
    state.groupApproved = false;
    state.groupDbDriver = 'zalo_native';
    state.storageMode = 'local';
    state.activeThreadId = null;
    state.booted = false;
    state.personalItems = [];
    state.personalComments = [];
    state.groupItems = [];
    state.groupComments = [];
    state.items = [];
    state.comments = [];
    renderAll();

    if (!hasPreloaded) {
      try {
        state.thread = await Teza.context.getActiveThread();
      } catch (_) {}
      if (mySeq !== state.scopeSeq) return;
    }

    var maybeGroup = Boolean(
      !state.thread || state.thread.isGroup || state.thread.kind === 'group'
    );
    if (maybeGroup) {
      try {
        var info = await Teza.group.getInfo();
        if (mySeq !== state.scopeSeq) return;
        if (info && info.groupId) {
          state.groupInfo = info;
          state.isGroupThread = true;
          state.groupDbDriver = String(info.groupDbDriver || 'zalo_native');
          if (typeof info.groupAppApproved === 'boolean') {
            state.groupApproved = info.groupAppApproved;
          } else {
            try {
              await Teza.groupDb.list(COLLECTION_POSTS);
              if (mySeq !== state.scopeSeq) return;
              state.groupApproved = true;
            } catch (_) {
              if (mySeq !== state.scopeSeq) return;
              state.groupApproved = false;
            }
          }
        }
      } catch (_) {
        if (mySeq !== state.scopeSeq) return;
        state.isGroupThread = Boolean(state.thread && (state.thread.isGroup || state.thread.kind === 'group'));
        state.groupApproved = false;
      }
    }
    if (mySeq !== state.scopeSeq) return;
    await loadAll(mySeq, { chooseInitialMode: true });
  }

  async function submitCommentFromInput() {
    if (!state.booted || state.sendingComment || !state.activeThreadId) return;
    var val = String(el.commentInput.value || '').trim();
    if (!val) return;
    state.sendingComment = true;
    el.sendCommentBtn.disabled = true;
    try {
      var ok = await addComment(state.activeThreadId, val);
      if (ok) {
        el.commentInput.value = '';
        el.commentInput.style.height = 'auto';
      }
    } catch (err) {
      await Teza.ui.toast('Không gửi được bình luận: ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.sendingComment = false;
      el.sendCommentBtn.disabled = false;
      el.commentInput.focus();
    }
  }

  el.modePersonalBtn.addEventListener('click', function () {
    setBoardMode('personal');
  });

  el.modeGroupBtn.addEventListener('click', function () {
    setBoardMode('group');
  });

  el.formBoardTarget.addEventListener('change', function () {
    updateComposeTargetHint();
  });

  el.toggleComposeBtn.addEventListener('click', function () {
    closeAllMenus();
    if (!el.composeDrawer.classList.contains('is-hidden') && !state.editingId) {
      closeComposeDrawer();
    } else {
      openComposeDrawer(null);
    }
  });

  el.toolbarMoreBtn.addEventListener('click', function (ev) {
    ev.stopPropagation();
    openToolbarMenu();
  });

  el.closeComposeBtn.addEventListener('click', closeComposeDrawer);
  el.cancelComposeBtn.addEventListener('click', closeComposeDrawer);

  el.saveBulletinBtn.addEventListener('click', async function () {
    if (!state.booted) return;
    var existing = state.editingId ? findItemById(state.editingId) : null;
    var targetMode = (!existing && !el.composeTargetWrap.classList.contains('is-hidden'))
      ? (el.formBoardTarget.value === 'group' ? 'group' : 'personal')
      : (isGroupMode() ? 'group' : 'personal');
    if (targetMode === 'group' && !canManagePostsFor('group')) {
      await Teza.ui.toast('Bảng tin nhóm đang bật chế độ chỉ Trưởng/Phó nhóm đăng tin.', 'warn');
      return;
    }
    if (targetMode === 'personal' && !currentThreadId()) {
      await Teza.ui.toast('Vui lòng chọn một cuộc hội thoại trước khi lưu Ghim cá nhân.', 'warn');
      return;
    }
    var title = String(el.formTitle.value || '').trim();
    var content = String(el.formContent.value || '').trim();
    if (!title && !content) {
      await Teza.ui.toast('Vui lòng nhập nội dung hoặc tiêu đề tin ghim.', 'warn');
      return;
    }
    var now = Date.now();
    var next = existing
      ? Object.assign({}, existing, {
          title: title,
          content: content || title,
          category: normalizeCategory(el.formCategory.value),
          note: String(el.formNote.value || '').trim(),
          dueDate: String(el.formDueDate.value || '').trim(),
          pinnedTop: Boolean(el.formPinnedTop.checked),
          updatedAt: now
        })
      : {
          id: 'blt_' + now + '_' + Math.random().toString(36).slice(2, 7),
          title: title,
          content: content || title,
          category: normalizeCategory(el.formCategory.value),
          pinnedTop: Boolean(el.formPinnedTop.checked),
          archived: false,
          source: 'manual',
          sourceMsgId: '',
          sourceSender: '',
          sourceTs: 0,
          authorName: currentAuthorName(),
          note: String(el.formNote.value || '').trim(),
          dueDate: String(el.formDueDate.value || '').trim(),
          createdAt: now,
          updatedAt: now
        };
    try {
      var saved = await saveItem(next, targetMode);
      if (!saved) return;
      closeComposeDrawer();
      if (!existing && targetMode !== (isGroupMode() ? 'group' : 'personal')) {
        setBoardMode(targetMode, { silent: true });
      }
      await Teza.ui.toast(
        existing
          ? 'Đã cập nhật tin ghim.'
          : (targetMode === 'group'
              ? 'Đã đăng lên Bảng tin cả nhóm.'
              : 'Đã lưu vào Ghim cá nhân (không gửi tin lên nhóm).'),
        'success'
      );
    } catch (err) {
      await Teza.ui.toast('Không lưu được bảng tin: ' + (err && err.message ? err.message : String(err)), 'error');
    }
  });

  el.toggleRecentBtn.addEventListener('click', function () {
    if (!canManagePosts()) {
      void Teza.ui.toast('Bảng tin đang bật chế độ chỉ Trưởng/Phó nhóm đăng tin.', 'warn');
      return;
    }
    closeAllMenus();
    el.composeDrawer.classList.add('is-hidden');
    var willOpen = el.recentDrawer.classList.contains('is-hidden');
    el.recentDrawer.classList.toggle('is-hidden', !willOpen);
    if (willOpen) {
      void loadRecentMessages();
    }
  });

  el.closeRecentBtn.addEventListener('click', function () {
    el.recentDrawer.classList.add('is-hidden');
  });

  el.reloadRecentBtn.addEventListener('click', function () {
    void loadRecentMessages();
  });

  el.recentSearchInput.addEventListener('input', function () {
    state.recentQuery = el.recentSearchInput.value || '';
    renderRecentMessages();
  });

  el.searchInput.addEventListener('input', function () {
    closeAllMenus();
    state.searchQuery = el.searchInput.value || '';
    renderFeed();
  });

  el.categoryFilter.addEventListener('change', function () {
    closeAllMenus();
    state.categoryFilter = el.categoryFilter.value || 'all';
    renderFeed();
  });

  el.backToFeedBtn.addEventListener('click', closeCommentThread);

  el.threadJumpBtn.addEventListener('click', async function () {
    var post = findItemById(state.activeThreadId);
    if (!post || !post.sourceMsgId) return;
    try {
      await Teza.messages.jumpTo(post.sourceMsgId);
    } catch (err) {
      await Teza.ui.toast('Không nhảy được tới tin gốc: ' + (err && err.message ? err.message : String(err)), 'warn');
    }
  });

  el.threadMoreBtn.addEventListener('click', function (ev) {
    ev.stopPropagation();
    var post = findItemById(state.activeThreadId);
    if (!post) return;
    var rect = el.threadMoreBtn.getBoundingClientRect();
    openItemMenu(post, rect.right - 200, rect.bottom + 4, el.threadMoreBtn);
  });

  el.sendCommentBtn.addEventListener('click', function () {
    void submitCommentFromInput();
  });

  el.commentInput.addEventListener('input', function () {
    el.commentInput.style.height = 'auto';
    el.commentInput.style.height = Math.min(96, el.commentInput.scrollHeight) + 'px';
  });

  el.commentInput.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      void submitCommentFromInput();
    }
  });

  document.addEventListener('click', function () {
    closeAllMenus();
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      var hadMenu = !el.toolbarMenu.classList.contains('is-hidden')
        || !el.itemMenu.classList.contains('is-hidden');
      closeAllMenus();
      if (!hadMenu && state.activeThreadId) {
        closeCommentThread();
      }
    }
  });

  window.addEventListener('scroll', closeAllMenus, true);
  window.addEventListener('resize', closeAllMenus);

  try {
    Teza.theme.get().catch(function () {});
    Teza.theme.onChange(function () {});
  } catch (_) {}

  try {
    Teza.context.onThreadChange(function (thread) {
      void syncContextAndStorage(thread);
    });
  } catch (_) {}

  try {
    Teza.groupDb.onChange(function () {
      if (state.booted && state.groupApproved) {
        void loadAll();
      }
    });
  } catch (_) {}

  try {
    Teza.messages.onForwarded(function (msg) {
      if (!msg) return;
      var mType = String(msg.msgType || msg.msg_type || '');
      if (mType === 'teza_bulletin_open') {
        var targetId = String(msg.msgId || msg.msg_id || '').trim();
        var wantComments = String(msg.text || '') === 'comments';
        if (targetId) {
          if (state.booted) {
            if (state.groupApproved && state.boardMode !== 'group') {
              setBoardMode('group', { silent: true });
            }
            applyDeepLink(targetId, wantComments);
          } else {
            state.pendingDeepLink = { id: targetId, openComments: wantComments };
          }
        }
        return;
      }
      if (mType === 'teza_bulletin_pin_personal') {
        if (state.booted) {
          if (state.boardMode !== 'personal') {
            setBoardMode('personal', { silent: true });
          }
          void pinMessageToBoard(msg, 'notice', 'personal');
        } else {
          state.pendingPinPersonal.push(msg);
        }
        return;
      }
      if (state.booted) {
        void pinMessageToBoard(msg, 'notice');
      } else {
        state.pendingForwards.push(msg);
      }
    });
  } catch (_) {}

  void syncContextAndStorage();
})();
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::manifest::{MiniAppPermission, MiniAppScope};

    #[test]
    fn all_five_builtin_miniapps_have_valid_manifests_and_pack_cleanly() {
        let list = list_builtin_miniapps();
        assert_eq!(list.len(), 5);

        let expected = [
            (BUILTIN_ID_THREAD_NOTES, MiniAppScope::Personal),
            (BUILTIN_ID_QUICK_QUOTE, MiniAppScope::Personal),
            (BUILTIN_ID_BILL_SPLIT, MiniAppScope::Personal),
            (BUILTIN_ID_OVERTIME_REGISTER, MiniAppScope::Group),
            (BUILTIN_ID_BULLETIN_BOARD, MiniAppScope::Both),
        ];

        for (id, scope) in expected {
            let builtin = get_builtin_miniapp(id).unwrap();
            let manifest = builtin.manifest().unwrap();
            assert_eq!(manifest.id, id);
            assert_eq!(manifest.scope, scope);
            assert!(manifest.network_allowlist.is_empty());

            // Must embed teza-ui.css reference and zero external URLs.
            let html = std::str::from_utf8(get_builtin_asset(id, "index.html").unwrap()).unwrap();
            assert!(html.contains("teza-app://_sdk/teza-ui.css"));
            assert!(!html.contains("https://"));
            assert!(!html.contains("http://"));

            // Must pack & verify deterministically.
            let (packed, bytes) = pack_builtin_miniapp(id).unwrap();
            assert_eq!(packed.manifest.id, id);
            assert_eq!(packed.sha256.len(), 64);
            assert!(!bytes.is_empty());
        }

        // Overtime / Manpower Daily app declares storage:local, group:info, group:db, chat:post_summary, ui:export_csv
        // (ui:export_csv grants native .xlsx, copy image, and export image while staying 100% compatible with Teza Hub v1)
        let ot = get_builtin_miniapp(BUILTIN_ID_OVERTIME_REGISTER)
            .unwrap()
            .manifest()
            .unwrap();
        assert_eq!(ot.version, "2.3.0");
        assert!(ot.has_permission(MiniAppPermission::StorageLocal));
        assert!(ot.has_permission(MiniAppPermission::GroupInfo));
        assert!(ot.has_permission(MiniAppPermission::GroupDb));
        assert!(ot.has_permission(MiniAppPermission::ChatPostSummary));
        assert!(ot.has_permission(MiniAppPermission::UiExportCsv));

        // Verify zero innerHTML usage, CSV export removed, native xlsx + PNG copy/export/send image,
        // saved Manpower baseline, OT reason presets, and manual commit button + local draft persistence.
        let ot_html = std::str::from_utf8(
            get_builtin_asset(BUILTIN_ID_OVERTIME_REGISTER, "index.html").unwrap(),
        )
        .unwrap();
        assert!(!ot_html.contains("id=\"exportCsvBtn\""));
        assert!(ot_html.contains("id=\"exportXlsxBtn\""));
        assert!(ot_html.contains("id=\"copyImageBtn\""));
        assert!(ot_html.contains("id=\"exportImageBtn\""));
        assert!(ot_html.contains("id=\"postImageBtn\""));
        assert!(ot_html.contains("id=\"tabSetupBtn\""));
        assert!(ot_html.contains("id=\"saveBaselineBtn\""));
        assert!(ot_html.contains("id=\"quickAdjustNwToggle\""));
        assert!(ot_html.contains("id=\"quickReasonChips\""));
        assert!(ot_html.contains("id=\"sheetReasonChips\""));
        assert!(ot_html.contains("id=\"commitBar\""));
        assert!(ot_html.contains("id=\"commitUpdateBtn\""));
        assert!(ot_html.contains("id=\"discardDraftBtn\""));
        assert!(ot_html.contains("id=\"quickStageBtn\""));

        let ot_js = std::str::from_utf8(
            get_builtin_asset(BUILTIN_ID_OVERTIME_REGISTER, "app.js").unwrap(),
        )
        .unwrap();
        assert!(!ot_js.contains("innerHTML"));
        assert!(!ot_js.contains("Teza.ui.exportCsv("));
        assert!(!ot_js.contains("exportCsvBtn"));
        assert!(!ot_js.contains("scheduleSaveRow"));
        assert!(!ot_js.contains("scheduleSaveMeta"));
        assert!(ot_js.contains("Teza.ui.exportXlsx("));
        assert!(ot_js.contains("Teza.ui.copyImage("));
        assert!(ot_js.contains("Teza.ui.exportImage("));
        assert!(ot_js.contains("Teza.chat.postImage("));
        assert!(ot_js.contains("renderSheetToPngDataUrl"));
        assert!(ot_js.contains("manpower_daily"));
        assert!(ot_js.contains("baseline_manpower"));
        assert!(ot_js.contains("reason_presets"));
        assert!(ot_js.contains("rememberReasonsFromText"));
        assert!(ot_js.contains("commitPendingUpdates"));
        assert!(ot_js.contains("kind: 'batch'"));
        assert!(ot_js.contains("Teza.local.get("));
        assert!(ot_js.contains("Teza.local.set("));
        assert!(ot_js.contains("Teza.local.delete("));

        // Standalone Bulletin Board app supports both private per-thread personal pinning (zero group spam,
        // no admin approval needed) and admin-approved shared group bulletin board.
        let bb = get_builtin_miniapp(BUILTIN_ID_BULLETIN_BOARD)
            .unwrap()
            .manifest()
            .unwrap();
        assert_eq!(bb.scope, MiniAppScope::Both);
        assert_eq!(bb.version, "1.3.0");
        assert!(bb.has_permission(MiniAppPermission::StorageLocal));
        assert!(bb.has_permission(MiniAppPermission::GroupDb));
        assert!(bb.has_permission(MiniAppPermission::MessagesReadRecent));
        assert!(bb.has_permission(MiniAppPermission::MessagesSelection));
        assert!(bb.has_permission(MiniAppPermission::ThreadContext));
        let bb_html = std::str::from_utf8(
            get_builtin_asset(BUILTIN_ID_BULLETIN_BOARD, "index.html").unwrap(),
        )
        .unwrap();
        assert!(!bb_html.contains("bb-kpi"));
        assert!(bb_html.contains("id=\"boardModeBar\""));
        assert!(bb_html.contains("id=\"modePersonalBtn\""));
        assert!(bb_html.contains("id=\"modeGroupBtn\""));
        assert!(bb_html.contains("id=\"formBoardTarget\""));
        assert!(bb_html.contains("id=\"itemMenu\""));
        assert!(bb_html.contains("id=\"toolbarMenu\""));
        assert!(bb_html.contains("id=\"threadView\""));
        assert!(bb_html.contains("id=\"commentInput\""));
        assert!(bb_html.contains("id=\"scopeTabs\""));

        let bb_js = std::str::from_utf8(
            get_builtin_asset(BUILTIN_ID_BULLETIN_BOARD, "app.js").unwrap(),
        )
        .unwrap();
        assert!(!bb_js.contains("innerHTML"));
        assert!(bb_js.contains("contextmenu"));
        assert!(bb_js.contains("openItemMenu("));
        assert!(bb_js.contains("promoteItemToGroup("));
        assert!(bb_js.contains("setBoardMode("));
        assert!(bb_js.contains("teza_bulletin_pin_personal"));
        assert!(bb_js.contains("groupAppApproved"));
        assert!(bb_js.contains("groupDbDriver"));
        assert!(bb_js.contains("bulletin_comments"));
        assert!(bb_js.contains("board_settings"));
        assert!(bb_js.contains("teza_bulletin_open"));
        assert!(bb_js.contains("summary:"));
        assert!(bb_js.contains("Teza.messages.jumpTo("));
        assert!(bb_js.contains("Teza.messages.getRecent("));
        assert!(bb_js.contains("Teza.groupDb."));
        assert!(bb_js.contains("Teza.local."));
        assert!(bb_js.contains("pendingForwards"));
        assert!(bb_js.contains("state.scopeSeq"));
        assert!(bb_js.contains("if (!state.booted) return false;"));
        assert!(bb_js.contains("extractMessageDisplayText("));

        let bb_css = std::str::from_utf8(
            get_builtin_asset(BUILTIN_ID_BULLETIN_BOARD, "style.css").unwrap(),
        )
        .unwrap();
        assert!(bb_css.contains("var(--danger-text"));
        assert!(bb_css.contains("var(--status-warn-text"));
        assert!(bb_css.contains("var(--status-info-text"));
        assert!(bb_css.contains("var(--status-success-text"));
        assert!(!bb_css.contains("color: #dc2626;"));
        assert!(!bb_css.contains("color: #2563eb;"));
        assert!(!bb_css.contains("color: #b45309;"));
        assert!(!bb_css.contains("color: #d97706;"));

        // Thread Notes must queue cold-start forwards until existing tasks finish loading,
        // isolate async scope loads via scopeSeq, serialize prev-thread flush before reading,
        // guard Enter against IME composition, and synthesize attachment-only forwards.
        let tn_js = std::str::from_utf8(
            get_builtin_asset(BUILTIN_ID_THREAD_NOTES, "app.js").unwrap(),
        )
        .unwrap();
        assert!(!tn_js.contains("innerHTML"));
        assert!(tn_js.contains("state.scopeSeq"));
        assert!(tn_js.contains("state.pendingForwards"));
        assert!(tn_js.contains("state.loadingPromise"));
        assert!(tn_js.contains("drainPendingForwards("));
        assert!(tn_js.contains("ev.isComposing"));
        assert!(tn_js.contains("pendingFlushPromise"));
        assert!(tn_js.contains("extractForwardedTaskText("));
    }
}
