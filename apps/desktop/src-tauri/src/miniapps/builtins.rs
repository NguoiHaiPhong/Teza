//! Embedded built-in Teza Mini Apps (100% offline, using `teza-app://_sdk/teza-ui.css` and `window.Teza`).
//!
//! 1. `vn.teza.thread-notes` (Personal): Ghi chú & Việc cần làm theo hội thoại
//! 2. `vn.teza.quick-quote` (Personal): Mẫu trả lời nhanh & Tính báo giá
//! 3. `vn.teza.bill-split` (Personal): Chia tiền nhóm & Tính nhanh
//! 4. `vn.teza.overtime-register` (Group): Đăng ký tăng ca

use std::collections::BTreeMap;

use anyhow::{anyhow, Result};

use crate::miniapps::manifest::{validate_relative_asset_path, MiniAppManifest};
use crate::miniapps::package::{build_teza_app_zip_bytes, parse_teza_app_zip_bytes, PackedMiniApp};

pub const BUILTIN_ID_THREAD_NOTES: &str = "vn.teza.thread-notes";
pub const BUILTIN_ID_QUICK_QUOTE: &str = "vn.teza.quick-quote";
pub const BUILTIN_ID_BILL_SPLIT: &str = "vn.teza.bill-split";
pub const BUILTIN_ID_OVERTIME_REGISTER: &str = "vn.teza.overtime-register";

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
            ("app.js", OVERTIME_JS),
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
  "version": "1.0.0",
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
    memo: ''
  };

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

  function storageOpts() {
    return { perThread: state.perThread };
  }

  async function saveTasks() {
    await Teza.local.set('tasks', state.tasks, storageOpts());
  }

  async function saveMemo(showToast) {
    state.memo = el.memoInput.value;
    await Teza.local.set('memo', state.memo, storageOpts());
    el.memoStatus.textContent = 'Đã lưu';
    if (showToast) {
      await Teza.ui.toast('Đã lưu ghi chú', 'success');
    }
  }

  function updateHeader() {
    if (!state.perThread) {
      el.threadLabel.textContent = 'Phạm vi: Ghi chú chung mọi hội thoại';
    } else if (state.activeThread && state.activeThread.name) {
      el.threadLabel.textContent = 'Hội thoại: ' + state.activeThread.name;
    } else {
      el.threadLabel.textContent = 'Chưa chọn hội thoại (lưu chung)';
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
        task.done = cb.checked;
        await saveTasks();
        renderTasks();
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
        state.tasks = state.tasks.filter(function (x) { return x.id !== task.id; });
        await saveTasks();
        renderTasks();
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
      return;
    }
    state.tasks.unshift({
      id: makeId(),
      title: clean.slice(0, 300),
      dueDate: dueDate || '',
      priority: priority || 'normal',
      done: false,
      sourceSender: sourceSender || '',
      createdAt: Date.now()
    });
    await saveTasks();
    renderTasks();
  }

  async function loadCurrentScope() {
    try {
      state.activeThread = await Teza.context.getActiveThread();
    } catch (_) {
      state.activeThread = null;
    }
    try {
      var storedTasks = await Teza.local.get('tasks', storageOpts());
      state.tasks = Array.isArray(storedTasks) ? storedTasks : [];
      var storedMemo = await Teza.local.get('memo', storageOpts());
      state.memo = typeof storedMemo === 'string' ? storedMemo : '';
    } catch (_) {
      state.tasks = [];
      state.memo = '';
    }
    el.memoInput.value = state.memo;
    el.memoStatus.textContent = 'Đã đồng bộ';
    renderTasks();
  }

  el.scopeThreadTab.addEventListener('click', function () {
    state.perThread = true;
    el.scopeThreadTab.classList.add('is-active');
    el.scopeThreadTab.setAttribute('aria-selected', 'true');
    el.scopeGlobalTab.classList.remove('is-active');
    el.scopeGlobalTab.setAttribute('aria-selected', 'false');
    loadCurrentScope();
  });

  el.scopeGlobalTab.addEventListener('click', function () {
    state.perThread = false;
    el.scopeGlobalTab.classList.add('is-active');
    el.scopeGlobalTab.setAttribute('aria-selected', 'true');
    el.scopeThreadTab.classList.remove('is-active');
    el.scopeThreadTab.setAttribute('aria-selected', 'false');
    loadCurrentScope();
  });

  el.addTaskBtn.addEventListener('click', async function () {
    await addTask(el.taskInput.value, el.dueInput.value, el.prioritySelect.value, '');
    el.taskInput.value = '';
    el.dueInput.value = '';
  });

  el.taskInput.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      el.addTaskBtn.click();
    }
  });

  el.filterAll.addEventListener('click', function () { state.filter = 'all'; renderTasks(); });
  el.filterOpen.addEventListener('click', function () { state.filter = 'open'; renderTasks(); });
  el.filterDone.addEventListener('click', function () { state.filter = 'done'; renderTasks(); });

  el.memoInput.addEventListener('input', function () {
    el.memoStatus.textContent = 'Chưa lưu...';
  });
  el.saveMemoBtn.addEventListener('click', function () { saveMemo(true); });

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
    state.activeThread = thread || null;
    if (state.perThread) {
      loadCurrentScope();
    }
  });

  Teza.messages.onForwarded(async function (msg) {
    if (!msg || !msg.text) return;
    var sender = msg.senderName || 'Tin nhắn';
    await addTask(msg.text, '', 'high', sender);
    await Teza.ui.toast('Đã tạo đầu việc từ tin nhắn của ' + sender, 'success');
  });

  loadCurrentScope();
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
// 4. vn.teza.overtime-register — Đăng ký tăng ca (Group Mini App)
// ============================================================================

const OVERTIME_MANIFEST: &str = r#"{
  "schemaVersion": 1,
  "id": "vn.teza.overtime-register",
  "name": "Đăng ký tăng ca",
  "version": "1.0.0",
  "author": "Teza Official",
  "description": "Nhân viên đăng ký tăng ca theo ngày/ca và lý do; Trưởng/Phó nhóm duyệt, chốt sổ, xuất Excel CSV và gửi bảng tổng hợp vào nhóm.",
  "scope": "group",
  "placements": ["side-panel", "full"],
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": [
    "theme:read",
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
  <rect width="64" height="64" rx="16" fill="#7C3AED"/>
  <circle cx="32" cy="34" r="17" fill="#FFFFFF" fill-opacity="0.18" stroke="#FFFFFF" stroke-width="2.5"/>
  <path d="M32 24v10l7 4" stroke="#FDE047" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M24 13h16" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round"/>
</svg>"##;

const OVERTIME_HTML: &str = r#"<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Đăng ký tăng ca</title>
  <link rel="stylesheet" href="teza-app://_sdk/teza-ui.css" />
</head>
<body>
  <main class="tz-app">
    <div class="tz-header">
      <div>
        <h1 class="tz-title">Đăng ký tăng ca</h1>
        <p id="groupHeaderMeta" class="tz-subtitle">Đang tải thông tin nhóm...</p>
      </div>
      <span id="roleBadge" class="tz-badge">Thành viên</span>
    </div>

    <div id="cutoffBanner" class="tz-card" hidden>
      <div class="tz-row-between">
        <span id="cutoffBannerText" class="tz-badge tz-badge-danger">Đã khóa chốt đăng ký</span>
      </div>
    </div>

    <section class="tz-card tz-stack">
      <span class="tz-label">Phiếu đăng ký tăng ca</span>
      <div class="tz-grid-2">
        <div class="tz-field">
          <label class="tz-label" for="otDate">Ngày tăng ca</label>
          <input id="otDate" class="tz-input" type="date" />
        </div>
        <div class="tz-field">
          <label class="tz-label" for="otShift">Ca / Khung giờ</label>
          <select id="otShift" class="tz-select">
            <option value="17:30 - 19:30" data-hours="2">17:30 - 19:30 (2h)</option>
            <option value="17:30 - 20:30" data-hours="3">17:30 - 20:30 (3h)</option>
            <option value="Thứ 7 / CN (nửa ngày)" data-hours="4">Thứ 7 / CN nửa ngày (4h)</option>
            <option value="Thứ 7 / CN (cả ngày)" data-hours="8">Thứ 7 / CN cả ngày (8h)</option>
            <option value="Ca tùy chỉnh" data-hours="1.5">Ca tùy chỉnh</option>
          </select>
        </div>
      </div>
      <div class="tz-grid-2">
        <div class="tz-field">
          <label class="tz-label" for="otHours">Số giờ</label>
          <input id="otHours" class="tz-input tz-num" type="number" min="0.5" max="16" step="0.5" value="2" />
        </div>
        <div class="tz-field">
          <label class="tz-label" for="otReason">Nội dung công việc / Lý do</label>
          <input id="otReason" class="tz-input" type="text" maxlength="200" placeholder="Ví dụ: Hoàn thiện báo cáo chốt tháng..." />
        </div>
      </div>
      <button id="submitOtBtn" class="tz-btn tz-btn-primary" type="button">Gửi đăng ký tăng ca</button>
    </section>

    <section id="adminCutoffCard" class="tz-card tz-stack" hidden>
      <div class="tz-row-between">
        <span class="tz-label">Quản trị chốt sổ (Trưởng / Phó nhóm)</span>
        <span id="lockStateBadge" class="tz-badge tz-badge-success">Đang mở đăng ký</span>
      </div>
      <div class="tz-row">
        <input id="cutoffNoteInput" class="tz-input tz-grow" type="text" maxlength="120" placeholder="Ví dụ: Chốt đăng ký lúc 16:30 hằng ngày" />
        <button id="toggleLockBtn" class="tz-btn tz-btn-danger" type="button">Khóa chốt sổ</button>
      </div>
    </section>

    <section class="tz-grid-2">
      <div class="tz-stat">
        <div class="tz-stat-label">Tổng đơn</div>
        <div id="statTotal" class="tz-stat-value">0</div>
      </div>
      <div class="tz-stat">
        <div class="tz-stat-label">Chờ duyệt</div>
        <div id="statPending" class="tz-stat-value">0</div>
      </div>
      <div class="tz-stat">
        <div class="tz-stat-label">Đã duyệt</div>
        <div id="statApproved" class="tz-stat-value">0</div>
      </div>
      <div class="tz-stat">
        <div class="tz-stat-label">Tổng giờ đã duyệt</div>
        <div id="statHours" class="tz-stat-value">0h</div>
      </div>
    </section>

    <section class="tz-card tz-stack">
      <div class="tz-row-between">
        <span class="tz-label">Danh sách tăng ca nhóm</span>
        <div class="tz-row">
          <select id="filterMode" class="tz-select" style="width:auto">
            <option value="month" selected>Theo tháng</option>
            <option value="day">Theo ngày</option>
            <option value="all">Tất cả</option>
          </select>
          <input id="filterMonth" class="tz-input" type="month" style="width:auto" />
          <input id="filterDay" class="tz-input" type="date" style="width:auto" hidden />
          <select id="filterStatus" class="tz-select" style="width:auto">
            <option value="all">Mọi trạng thái</option>
            <option value="pending">Chờ duyệt</option>
            <option value="approved">Đã duyệt</option>
            <option value="rejected">Từ chối</option>
          </select>
        </div>
      </div>

      <div class="tz-table-wrap">
        <table class="tz-table">
          <thead>
            <tr>
              <th>Ngày</th>
              <th>Nhân viên</th>
              <th>Ca / Giờ</th>
              <th>Lý do</th>
              <th>Trạng thái</th>
              <th>Thao tác</th>
            </tr>
          </thead>
          <tbody id="otTableBody"></tbody>
        </table>
      </div>
      <div id="otEmpty" class="tz-empty" hidden>Chưa có lượt đăng ký tăng ca nào trong khoảng lọc này.</div>

      <div class="tz-row">
        <button id="exportCsvBtn" class="tz-btn" type="button">Xuất Excel (CSV)</button>
        <button id="postSummaryBtn" class="tz-btn tz-btn-primary tz-grow" type="button">Gửi tổng hợp vào nhóm</button>
      </div>
    </section>
  </main>
  <script src="app.js" defer></script>
</body>
</html>
"#;

const OVERTIME_JS: &str = r#"(function () {
  'use strict';

  function todayIso() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  var state = {
    groupInfo: {
      groupId: '',
      name: 'Nhóm hiện tại',
      myUid: 'me',
      myName: 'Nhân viên',
      myRole: 'member'
    },
    entries: [],
    cutoff: { locked: false, note: '' }
  };

  var el = {
    groupHeaderMeta: document.getElementById('groupHeaderMeta'),
    roleBadge: document.getElementById('roleBadge'),
    cutoffBanner: document.getElementById('cutoffBanner'),
    cutoffBannerText: document.getElementById('cutoffBannerText'),
    otDate: document.getElementById('otDate'),
    otShift: document.getElementById('otShift'),
    otHours: document.getElementById('otHours'),
    otReason: document.getElementById('otReason'),
    submitOtBtn: document.getElementById('submitOtBtn'),
    adminCutoffCard: document.getElementById('adminCutoffCard'),
    lockStateBadge: document.getElementById('lockStateBadge'),
    cutoffNoteInput: document.getElementById('cutoffNoteInput'),
    toggleLockBtn: document.getElementById('toggleLockBtn'),
    statTotal: document.getElementById('statTotal'),
    statPending: document.getElementById('statPending'),
    statApproved: document.getElementById('statApproved'),
    statHours: document.getElementById('statHours'),
    filterMode: document.getElementById('filterMode'),
    filterMonth: document.getElementById('filterMonth'),
    filterDay: document.getElementById('filterDay'),
    filterStatus: document.getElementById('filterStatus'),
    otTableBody: document.getElementById('otTableBody'),
    otEmpty: document.getElementById('otEmpty'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    postSummaryBtn: document.getElementById('postSummaryBtn')
  };

  function isAdmin() {
    return state.groupInfo.myRole === 'owner' || state.groupInfo.myRole === 'admin';
  }

  function statusLabel(status) {
    if (status === 'approved') return 'Đã duyệt';
    if (status === 'rejected') return 'Từ chối';
    return 'Chờ duyệt';
  }

  function statusBadgeClass(status) {
    if (status === 'approved') return 'tz-badge tz-badge-success';
    if (status === 'rejected') return 'tz-badge tz-badge-danger';
    return 'tz-badge tz-badge-warn';
  }

  function filteredEntries() {
    var mode = el.filterMode.value;
    var monthVal = el.filterMonth.value;
    var dayVal = el.filterDay.value;
    var stVal = el.filterStatus.value;

    return state.entries
      .filter(function (rec) {
        var p = rec.payload || {};
        var d = String(p.date || '');
        if (mode === 'month' && monthVal && d.slice(0, 7) !== monthVal) return false;
        if (mode === 'day' && dayVal && d !== dayVal) return false;
        var st = p.status || 'pending';
        if (stVal !== 'all' && st !== stVal) return false;
        return true;
      })
      .sort(function (a, b) {
        var da = String((a.payload && a.payload.date) || '');
        var db = String((b.payload && b.payload.date) || '');
        if (da !== db) return db.localeCompare(da);
        return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
      });
  }

  function renderRoleAndCutoff() {
    var g = state.groupInfo;
    el.groupHeaderMeta.textContent = (g.name || 'Nhóm') + ' • ' + (g.myName || g.myUid);
    if (g.myRole === 'owner') {
      el.roleBadge.textContent = 'Trưởng nhóm';
      el.roleBadge.className = 'tz-badge tz-badge-info';
    } else if (g.myRole === 'admin') {
      el.roleBadge.textContent = 'Phó nhóm';
      el.roleBadge.className = 'tz-badge tz-badge-info';
    } else {
      el.roleBadge.textContent = 'Thành viên';
      el.roleBadge.className = 'tz-badge';
    }

    var locked = Boolean(state.cutoff && state.cutoff.locked);
    var note = (state.cutoff && state.cutoff.note) ? state.cutoff.note : '';

    el.cutoffBanner.hidden = !locked && !note;
    if (locked) {
      el.cutoffBannerText.className = 'tz-badge tz-badge-danger';
      el.cutoffBannerText.textContent = 'Đã khóa chốt sổ' + (note ? ' — ' + note : '');
    } else if (note) {
      el.cutoffBannerText.className = 'tz-badge tz-badge-info';
      el.cutoffBannerText.textContent = 'Lưu ý chốt ca: ' + note;
    }

    el.submitOtBtn.disabled = locked && !isAdmin();
    el.adminCutoffCard.hidden = !isAdmin();
    el.cutoffNoteInput.value = note;
    el.lockStateBadge.textContent = locked ? 'Đã khóa sổ' : 'Đang mở đăng ký';
    el.lockStateBadge.className = locked ? 'tz-badge tz-badge-danger' : 'tz-badge tz-badge-success';
    el.toggleLockBtn.textContent = locked ? 'Mở lại đăng ký' : 'Khóa chốt sổ';
  }

  function renderTable() {
    var rows = filteredEntries();
    el.otTableBody.textContent = '';

    var pendingCount = 0;
    var approvedCount = 0;
    var approvedHours = 0;
    rows.forEach(function (rec) {
      var p = rec.payload || {};
      var st = p.status || 'pending';
      if (st === 'pending') pendingCount += 1;
      if (st === 'approved') {
        approvedCount += 1;
        approvedHours += Number(p.hours) || 0;
      }
    });

    el.statTotal.textContent = String(rows.length);
    el.statPending.textContent = String(pendingCount);
    el.statApproved.textContent = String(approvedCount);
    el.statHours.textContent = (Math.round(approvedHours * 10) / 10) + 'h';

    el.otEmpty.hidden = rows.length > 0;

    rows.forEach(function (rec) {
      var p = rec.payload || {};
      var tr = document.createElement('tr');

      var tdDate = document.createElement('td');
      tdDate.className = 'tz-mono';
      tdDate.textContent = p.date || '';

      var tdName = document.createElement('td');
      tdName.textContent = p.employeeName || rec.updatedByName || p.uid || '';

      var tdShift = document.createElement('td');
      tdShift.textContent = (p.shift || '') + ' (' + (Number(p.hours) || 0) + 'h)';

      var tdReason = document.createElement('td');
      tdReason.textContent = p.reason || '';

      var tdStatus = document.createElement('td');
      var badge = document.createElement('span');
      badge.className = statusBadgeClass(p.status);
      badge.textContent = statusLabel(p.status);
      tdStatus.appendChild(badge);

      var tdAct = document.createElement('td');
      var actWrap = document.createElement('div');
      actWrap.className = 'tz-row';

      if (isAdmin()) {
        if (p.status !== 'approved') {
          var appBtn = document.createElement('button');
          appBtn.type = 'button';
          appBtn.className = 'tz-btn tz-btn-sm tz-btn-primary';
          appBtn.textContent = 'Duyệt';
          appBtn.addEventListener('click', function () {
            reviewEntry(rec, 'approved');
          });
          actWrap.appendChild(appBtn);
        }
        if (p.status !== 'rejected') {
          var rejBtn = document.createElement('button');
          rejBtn.type = 'button';
          rejBtn.className = 'tz-btn tz-btn-sm tz-btn-danger';
          rejBtn.textContent = 'Từ chối';
          rejBtn.addEventListener('click', function () {
            reviewEntry(rec, 'rejected');
          });
          actWrap.appendChild(rejBtn);
        }
      } else if (p.uid === state.groupInfo.myUid && (p.status || 'pending') === 'pending') {
        var cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'tz-btn tz-btn-sm tz-btn-danger';
        cancelBtn.textContent = 'Hủy';
        cancelBtn.addEventListener('click', async function () {
          await Teza.groupDb.delete('entries', rec.recordId);
          await Teza.ui.toast('Đã hủy đơn tăng ca', 'info');
          await refreshData();
        });
        actWrap.appendChild(cancelBtn);
      }

      tdAct.appendChild(actWrap);
      tr.appendChild(tdDate);
      tr.appendChild(tdName);
      tr.appendChild(tdShift);
      tr.appendChild(tdReason);
      tr.appendChild(tdStatus);
      tr.appendChild(tdAct);
      el.otTableBody.appendChild(tr);
    });
  }

  async function reviewEntry(rec, nextStatus) {
    var payload = Object.assign({}, rec.payload || {}, {
      status: nextStatus,
      reviewedBy: state.groupInfo.myName || state.groupInfo.myUid,
      reviewedByUid: state.groupInfo.myUid,
      reviewedAt: Date.now()
    });
    await Teza.groupDb.put('entries', rec.recordId, payload);
    await Teza.ui.toast(
      nextStatus === 'approved' ? 'Đã duyệt đơn tăng ca' : 'Đã từ chối đơn tăng ca',
      nextStatus === 'approved' ? 'success' : 'warn'
    );
    await refreshData();
  }

  async function refreshData() {
    try {
      var list = await Teza.groupDb.list('entries');
      state.entries = Array.isArray(list) ? list : [];
    } catch (_) {
      state.entries = [];
    }
    try {
      var cutoffRec = await Teza.groupDb.get('settings', 'cutoff');
      state.cutoff = (cutoffRec && cutoffRec.payload)
        ? cutoffRec.payload
        : { locked: false, note: '' };
    } catch (_) {
      state.cutoff = { locked: false, note: '' };
    }
    renderRoleAndCutoff();
    renderTable();
  }

  el.otShift.addEventListener('change', function () {
    var opt = el.otShift.options[el.otShift.selectedIndex];
    var hrs = opt && opt.getAttribute('data-hours');
    if (hrs) {
      el.otHours.value = hrs;
    }
  });

  el.submitOtBtn.addEventListener('click', async function () {
    if (state.cutoff && state.cutoff.locked && !isAdmin()) {
      await Teza.ui.toast('Nhóm đã khóa chốt sổ tăng ca', 'warn');
      return;
    }
    var date = el.otDate.value;
    var hours = Number(el.otHours.value);
    var reason = el.otReason.value.trim();
    if (!date) {
      await Teza.ui.toast('Vui lòng chọn ngày tăng ca', 'warn');
      return;
    }
    if (!Number.isFinite(hours) || hours < 0.5 || hours > 16) {
      await Teza.ui.toast('Số giờ tăng ca phải từ 0.5 đến 16 giờ', 'warn');
      return;
    }
    if (!reason) {
      await Teza.ui.toast('Vui lòng nhập nội dung công việc / lý do', 'warn');
      return;
    }
    var recordId = date + '_' + state.groupInfo.myUid;
    var payload = {
      date: date,
      uid: state.groupInfo.myUid,
      employeeName: state.groupInfo.myName || state.groupInfo.myUid,
      shift: el.otShift.value,
      hours: hours,
      reason: reason,
      status: 'pending',
      reviewedBy: '',
      submittedAt: Date.now()
    };
    await Teza.groupDb.put('entries', recordId, payload);
    el.otReason.value = '';
    await Teza.ui.toast('Đã gửi đăng ký tăng ca ngày ' + date, 'success');
    await refreshData();
  });

  el.toggleLockBtn.addEventListener('click', async function () {
    if (!isAdmin()) return;
    var nextLocked = !(state.cutoff && state.cutoff.locked);
    await Teza.groupDb.put('settings', 'cutoff', {
      locked: nextLocked,
      note: el.cutoffNoteInput.value.trim(),
      updatedBy: state.groupInfo.myName || state.groupInfo.myUid,
      updatedAt: Date.now()
    });
    await Teza.ui.toast(nextLocked ? 'Đã khóa chốt sổ đăng ký' : 'Đã mở lại đăng ký tăng ca', 'info');
    await refreshData();
  });

  el.filterMode.addEventListener('change', function () {
    var mode = el.filterMode.value;
    el.filterMonth.hidden = mode !== 'month';
    el.filterDay.hidden = mode !== 'day';
    renderTable();
  });
  el.filterMonth.addEventListener('change', renderTable);
  el.filterDay.addEventListener('change', renderTable);
  el.filterStatus.addEventListener('change', renderTable);

  el.exportCsvBtn.addEventListener('click', async function () {
    var rows = filteredEntries();
    if (rows.length === 0) {
      await Teza.ui.toast('Không có dữ liệu để xuất CSV', 'warn');
      return;
    }
    var headers = ['STT', 'Ngày', 'Mã NV', 'Họ tên', 'Ca', 'Số giờ', 'Lý do', 'Trạng thái', 'Người duyệt'];
    var csvRows = rows.map(function (rec, idx) {
      var p = rec.payload || {};
      return [
        idx + 1,
        p.date || '',
        p.uid || '',
        p.employeeName || '',
        p.shift || '',
        Number(p.hours) || 0,
        p.reason || '',
        statusLabel(p.status),
        p.reviewedBy || ''
      ];
    });
    var period = el.filterMode.value === 'day'
      ? (el.filterDay.value || todayIso())
      : (el.filterMonth.value || todayIso().slice(0, 7));
    await Teza.ui.exportCsv('tang-ca-' + period + '.csv', headers, csvRows);
    await Teza.ui.toast('Đã xuất tệp CSV Excel (UTF-8 BOM)', 'success');
  });

  el.postSummaryBtn.addEventListener('click', async function () {
    var rows = filteredEntries();
    if (rows.length === 0) {
      await Teza.ui.toast('Chưa có dữ liệu để tổng hợp', 'warn');
      return;
    }
    var periodLabel = el.filterMode.value === 'day'
      ? ('ngày ' + (el.filterDay.value || todayIso()))
      : el.filterMode.value === 'month'
        ? ('tháng ' + (el.filterMonth.value || todayIso().slice(0, 7)))
        : 'toàn bộ';
    var lines = ['TỔNG HỢP TĂNG CA (' + periodLabel + ') - ' + (state.groupInfo.name || 'Nhóm')];
    var totalApprovedHours = 0;
    rows.forEach(function (rec, idx) {
      var p = rec.payload || {};
      if (p.status === 'approved') totalApprovedHours += Number(p.hours) || 0;
      lines.push(
        (idx + 1) + '. ' + (p.date || '') + ' | ' + (p.employeeName || p.uid) +
        ' - ' + (Number(p.hours) || 0) + 'h (' + (p.shift || '') + ') [' + statusLabel(p.status) + '] ' +
        (p.reason || '')
      );
    });
    lines.push('Tổng cộng: ' + rows.length + ' đơn • ' + (Math.round(totalApprovedHours * 10) / 10) + ' giờ đã duyệt.');
    await Teza.chat.postSummary(lines.join('\n'));
  });

  Teza.groupDb.onChange(function () {
    refreshData();
  });

  async function init() {
    var today = todayIso();
    el.otDate.value = today;
    el.filterDay.value = today;
    el.filterMonth.value = today.slice(0, 7);
    try {
      var info = await Teza.group.getInfo();
      if (info && typeof info === 'object') {
        state.groupInfo = Object.assign(state.groupInfo, info);
      }
    } catch (_) {}
    await refreshData();
  }

  init();
})();
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::manifest::{MiniAppPermission, MiniAppScope};

    #[test]
    fn all_four_builtin_miniapps_have_valid_manifests_and_pack_cleanly() {
        let list = list_builtin_miniapps();
        assert_eq!(list.len(), 4);

        let expected = [
            (BUILTIN_ID_THREAD_NOTES, MiniAppScope::Personal),
            (BUILTIN_ID_QUICK_QUOTE, MiniAppScope::Personal),
            (BUILTIN_ID_BILL_SPLIT, MiniAppScope::Personal),
            (BUILTIN_ID_OVERTIME_REGISTER, MiniAppScope::Group),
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

        // Overtime app specifically declares group:info, group:db, chat:post_summary, ui:export_csv
        let ot = get_builtin_miniapp(BUILTIN_ID_OVERTIME_REGISTER)
            .unwrap()
            .manifest()
            .unwrap();
        assert!(ot.has_permission(MiniAppPermission::GroupInfo));
        assert!(ot.has_permission(MiniAppPermission::GroupDb));
        assert!(ot.has_permission(MiniAppPermission::ChatPostSummary));
        assert!(ot.has_permission(MiniAppPermission::UiExportCsv));
    }
}
