const state = {
  files: [],
  statusOptions: [],
  reviewers: [],
  entries: [],
  currentEntryId: "",
  currentDetail: null,
  stats: null,
  totalEntries: 0,
  page: 1,
  pageCount: 1,
  pageSize: 20,
  activeReviewer: "",
  currentLock: null,
  heldLock: null,
};

const READONLY_METADATA_KEYS = new Set(["校对状态", "校对人", "校对时间", "备注"]);

const elements = {
  stats: document.getElementById("stats"),
  fileFilter: document.getElementById("fileFilter"),
  statusFilter: document.getElementById("statusFilter"),
  reviewerFilter: document.getElementById("reviewerFilter"),
  queryFilter: document.getElementById("queryFilter"),
  listCount: document.getElementById("listCount"),
  entryList: document.getElementById("entryList"),
  entryPath: document.getElementById("entryPath"),
  entryTitle: document.getElementById("entryTitle"),
  entryMeta: document.getElementById("entryMeta"),
  createEntryButton: document.getElementById("createEntryButton"),
  deleteEntryButton: document.getElementById("deleteEntryButton"),
  metaGrid: document.getElementById("metaGrid"),
  originalText: document.getElementById("originalText"),
  translationText: document.getElementById("translationText"),
  statusDisplay: document.getElementById("statusDisplay"),
  lockDisplay: document.getElementById("lockDisplay"),
  lockHint: document.getElementById("lockHint"),
  savedAt: document.getElementById("savedAt"),
  reviewForm: document.getElementById("reviewForm"),
  reviewerInput: document.getElementById("reviewerInput"),
  noteInput: document.getElementById("noteInput"),
  resetOriginalButton: document.getElementById("resetOriginalButton"),
  resetTranslationButton: document.getElementById("resetTranslationButton"),
  confirmButton: document.getElementById("confirmButton"),
  saveChangesButton: document.getElementById("saveChangesButton"),
  saveMetadataButton: document.getElementById("saveMetadataButton"),
  exportButton: document.getElementById("exportButton"),
  resetButton: document.getElementById("resetButton"),
  prevButton: document.getElementById("prevButton"),
  nextButton: document.getElementById("nextButton"),
  prevPageButton: document.getElementById("prevPageButton"),
  nextPageButton: document.getElementById("nextPageButton"),
  pageLabel: document.getElementById("pageLabel"),
};

const LOCK_HEARTBEAT_MS = 4 * 60 * 1000;
let lockHeartbeatTimer = null;

function maybeScrollToDetail() {
  if (window.matchMedia("(max-width: 980px)").matches) {
    elements.entryTitle.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function chipClass(status) {
  if (status === "已校对") {
    return "done";
  }
  if (status === "待补译") {
    return "warn";
  }
  if (status === "未校对") {
    return "pending";
  }
  return "pending";
}

function applyStatusTheme(status) {
  const theme = chipClass(status || "未校对");
  ["done", "pending", "warn"].forEach((className) => {
    elements.originalText.classList.remove(`status-${className}`);
    elements.translationText.classList.remove(`status-${className}`);
  });
  elements.originalText.classList.add(`status-${theme}`);
  elements.translationText.classList.add(`status-${theme}`);
}

function debounce(fn, delay) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();
  let payload = null;

  if (text) {
    try {
      payload = JSON.parse(text);
    } catch (error) {
      payload = null;
    }
  }

  if (!response.ok) {
    const requestError = new Error((payload && payload.error) || text || `Request failed: ${response.status}`);
    requestError.status = response.status;
    requestError.data = payload;
    throw requestError;
  }
  return payload;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function activeReviewer() {
  return (state.activeReviewer || "").trim();
}

function updateLockHeartbeat() {
  if (lockHeartbeatTimer) {
    window.clearInterval(lockHeartbeatTimer);
    lockHeartbeatTimer = null;
  }

  if (!state.heldLock) {
    return;
  }

  lockHeartbeatTimer = window.setInterval(() => {
    refreshHeldLock().catch(() => {});
  }, LOCK_HEARTBEAT_MS);
}

async function refreshHeldLock() {
  if (!state.heldLock) {
    return false;
  }

  const heldLock = state.heldLock;

  try {
    const result = await fetchJson("/api/locks/acquire", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        relativePath: heldLock.relativePath,
        reviewer: heldLock.owner,
      }),
    });

    if (state.currentDetail && state.currentDetail.relativePath === heldLock.relativePath) {
      state.currentLock = result.lock;
      renderLockStatus();
    }

    return true;
  } catch (error) {
    if (error.status === 409) {
      state.heldLock = null;
      updateLockHeartbeat();
      if (state.currentDetail && error.data && error.data.lock && state.currentDetail.relativePath === heldLock.relativePath) {
        state.currentLock = error.data.lock;
        renderLockStatus();
      }
      return false;
    }
    throw error;
  }
}

async function releaseHeldLock() {
  if (!state.heldLock) {
    return;
  }

  const heldLock = state.heldLock;
  state.heldLock = null;
  updateLockHeartbeat();

  try {
    const result = await fetchJson("/api/locks/release", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        relativePath: heldLock.relativePath,
        reviewer: heldLock.owner,
      }),
    });

    if (state.currentDetail && state.currentDetail.relativePath === heldLock.relativePath) {
      state.currentLock = result.lock;
      renderLockStatus();
    }
  } catch (error) {
    if (state.currentDetail && error.data && error.data.lock && state.currentDetail.relativePath === heldLock.relativePath) {
      state.currentLock = error.data.lock;
      renderLockStatus();
      return;
    }
    throw error;
  }
}

async function syncCurrentLock(options = {}) {
  const { silent = false, force = false } = options;

  if (!state.currentDetail) {
    state.currentLock = null;
    renderLockStatus();
    return false;
  }

  const reviewer = activeReviewer();
  if (!reviewer) {
    if (state.heldLock) {
      await releaseHeldLock();
    } else {
      renderLockStatus();
    }
    return false;
  }

  const relativePath = state.currentDetail.relativePath;
  const alreadyHeld =
    state.heldLock &&
    state.heldLock.relativePath === relativePath &&
    state.heldLock.owner === reviewer;

  if (!force && alreadyHeld) {
    state.currentLock = {
      relativePath,
      owner: reviewer,
      acquiredAt: state.currentLock ? state.currentLock.acquiredAt : "",
      expiresAt: state.currentLock ? state.currentLock.expiresAt : "",
    };
    renderLockStatus();
    return true;
  }

  if (state.heldLock && !alreadyHeld) {
    await releaseHeldLock();
  }

  try {
    const result = await fetchJson("/api/locks/acquire", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        relativePath,
        reviewer,
      }),
    });

    state.heldLock = {
      relativePath,
      owner: reviewer,
    };
    state.currentLock = result.lock;
    updateLockHeartbeat();
    renderLockStatus();
    return true;
  } catch (error) {
    if (error.status === 409 && error.data && error.data.lock) {
      state.currentLock = error.data.lock;
      if (
        state.heldLock &&
        state.heldLock.relativePath === relativePath &&
        state.heldLock.owner === reviewer
      ) {
        state.heldLock = null;
        updateLockHeartbeat();
      }
      renderLockStatus();
      if (!silent) {
        window.alert(error.message);
      }
      return false;
    }
    throw error;
  }
}

function renderLockStatus() {
  const reviewer = activeReviewer();
  const currentLock = state.currentLock;
  let text = "-";
  let hint = "请选择条目后查看占用状态。";
  let theme = "pending";

  if (state.currentDetail) {
    if (currentLock && currentLock.owner) {
      if (reviewer && currentLock.owner === reviewer) {
        text = "你正在占用当前 Markdown 文件";
        hint = "同一个 Markdown 文件在你释放前，会阻止其他人保存。";
        theme = "done";
      } else {
        text = `当前由 ${currentLock.owner} 占用`;
        hint = "请等对方释放，或切换到别的 Markdown 文件。";
        theme = "danger";
      }
    } else {
      text = "当前无人占用";
      hint = reviewer ? "已选择校对人，保存前会自动续占这个 Markdown 文件。" : "先选择校对人，再进入当前文件开始校对。";
      theme = reviewer ? "pending" : "warn";
    }
  }

  elements.lockDisplay.textContent = text;
  elements.lockDisplay.className = `read-only-box ${theme}`;
  elements.lockHint.textContent = hint;

  const hasCurrentDetail = Boolean(state.currentDetail);
  const hasReviewer = Boolean(reviewer);
  const canEditCurrent = hasCurrentDetail && hasReviewer;
  elements.confirmButton.disabled = !canEditCurrent;
  elements.saveChangesButton.disabled = !canEditCurrent;
  elements.saveMetadataButton.disabled = !canEditCurrent;
  elements.createEntryButton.disabled = !canEditCurrent;
  elements.deleteEntryButton.disabled = !canEditCurrent;
}

function releaseHeldLockOnUnload() {
  if (!state.heldLock || !navigator.sendBeacon) {
    return;
  }

  const payload = JSON.stringify({
    relativePath: state.heldLock.relativePath,
    reviewer: state.heldLock.owner,
  });
  const blob = new Blob([payload], { type: "application/json" });
  navigator.sendBeacon("/api/locks/release", blob);
}

function renderStats() {
  if (!state.stats) {
    return;
  }

  const unreviewed = Math.max(0, state.stats.total - state.stats.reviewed - state.stats.pendingTranslation);
  const cards = [
    ["总条目", state.stats.total],
    ["已校对", state.stats.reviewed],
    ["未校对", unreviewed],
    ["待补译", state.stats.pendingTranslation],
  ];

  elements.stats.innerHTML = cards
    .map(
      ([label, value]) => `
        <div class="stat-card">
          <strong>${value}</strong>
          <span>${label}</span>
        </div>
      `,
    )
    .join("");
}

function fillSelect(select, options, firstLabel) {
  const current = select.value;
  const entries = firstLabel ? [`<option value="">${firstLabel}</option>`] : [];
  entries.push(...options.map((item) => `<option value="${item}">${item}</option>`));
  select.innerHTML = entries.join("");
  if (options.includes(current) || (!current && firstLabel)) {
    select.value = current;
  }
}

function ensureSelectHasOption(select, value) {
  if (!value) {
    return;
  }

  const exists = Array.from(select.options).some((option) => option.value === value);
  if (!exists) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    select.append(option);
  }
}

function renderBootstrap(data) {
  state.files = data.files;
  state.stats = data.stats;
  state.statusOptions = data.statusOptions;
  state.reviewers = data.reviewers;

  elements.fileFilter.innerHTML = ['<option value="">全部文件</option>']
    .concat(
      state.files.map(
        (file) =>
          `<option value="${file.relativePath}">${file.documentTitle} (${file.entryCount})</option>`,
      ),
    )
    .join("");

  fillSelect(elements.statusFilter, state.statusOptions, "全部状态");
  fillSelect(elements.reviewerFilter, state.reviewers, "全部校对人");
  fillSelect(elements.reviewerInput, state.reviewers, state.reviewers.length ? "请选择校对人" : "请先配置校对人");

  renderStats();
}

function listItemMarkup(entry) {
  const statusClass = chipClass(entry.status);
  const active = entry.id === state.currentEntryId ? "active" : "";

  return `
    <button class="entry-card ${active}" type="button" data-entry-id="${entry.id}">
      <h3>${entry.primaryTitle}</h3>
      <p>${entry.id} · ${entry.sectionTitle || entry.documentTitle}</p>
      <div class="chips">
        <span class="chip ${statusClass}">状态：${entry.status}</span>
        ${entry.reviewer ? `<span class="chip">校对人：${entry.reviewer}</span>` : ""}
      </div>
    </button>
  `;
}

function renderEntryList() {
  elements.listCount.textContent = `共 ${state.totalEntries} 条`;
  elements.pageLabel.textContent = `第 ${state.page} / ${state.pageCount} 页`;
  elements.prevPageButton.disabled = state.page <= 1;
  elements.nextPageButton.disabled = state.page >= state.pageCount;
  elements.entryList.innerHTML = state.entries.map(listItemMarkup).join("");
}

function detailMetadataKeys(detail) {
  const keys = [];
  const seen = new Set();
  const addKey = (key) => {
    if (!key || seen.has(key)) {
      return;
    }
    seen.add(key);
    keys.push(key);
  };

  (detail.metadataOrder || []).forEach(addKey);
  Object.keys(detail.metadata || {}).forEach(addKey);
  return keys;
}

function detailMetaRows(detail) {
  const keys = detailMetadataKeys(detail);
  if (!keys.length) {
    return '<p class="meta-empty">当前条目没有 metadata。</p>';
  }

  return keys
    .map((key) => {
      const value = detail.metadata[key] || "";
      const readOnly = READONLY_METADATA_KEYS.has(key);
      return `
        <label class="meta-item">
          <strong>${escapeHtml(key)}</strong>
          <input
            class="meta-input${readOnly ? " readonly" : ""}"
            type="text"
            data-meta-key="${escapeHtml(key)}"
            value="${escapeHtml(value)}"
            ${readOnly ? "readonly aria-readonly=\"true\" title=\"此字段由右侧校对操作面板管理\"" : ""}
          />
        </label>
      `;
    })
    .join("");
}

function collectMetadata() {
  const metadata = {};
  elements.metaGrid.querySelectorAll("[data-meta-key]").forEach((field) => {
    if (field.readOnly) {
      return;
    }
    metadata[field.dataset.metaKey] = field.value;
  });
  return metadata;
}

function syncMetadataInput(key, value) {
  elements.metaGrid.querySelectorAll("[data-meta-key]").forEach((field) => {
    if (field.dataset.metaKey === key && field.value !== value) {
      field.value = value || "";
    }
  });
}

function renderDetail(detail) {
  state.currentDetail = detail;
  state.currentEntryId = detail.id;
  state.currentLock = detail.lock || null;

  elements.entryPath.textContent = detail.relativePath;
  elements.entryTitle.textContent = detail.primaryTitle;
  elements.entryMeta.textContent = [detail.id, detail.sectionTitle || detail.documentTitle].filter(Boolean).join(" · ");
  elements.metaGrid.innerHTML = detailMetaRows(detail);
  elements.originalText.value = detail.originalText || "";
  elements.translationText.value = detail.translationText || "";
  elements.originalText.placeholder = "无原文内容";
  elements.translationText.placeholder = "白话暂空（当前条目还没有白话，可直接在这里补写）";
  elements.originalText.classList.toggle("empty-text", !detail.originalText);
  elements.translationText.classList.toggle("empty-text", !detail.translationText);
  elements.originalText.scrollTop = 0;
  elements.translationText.scrollTop = 0;
  elements.statusDisplay.textContent = detail.review.status || "未校对";
  elements.statusDisplay.className = `read-only-box ${chipClass(detail.review.status || "未校对")}`;
  applyStatusTheme(detail.review.status || "未校对");
  elements.savedAt.textContent = detail.review.reviewedAt ? `最近校对：${detail.review.reviewedAt}` : "未校对";
  ensureSelectHasOption(elements.reviewerInput, activeReviewer());
  elements.reviewerInput.value = activeReviewer();
  elements.noteInput.value = detail.review.note || "";
  syncMetadataInput("校对状态", detail.review.status || "未校对");
  syncMetadataInput("校对人", detail.review.reviewer || "");
  syncMetadataInput("校对时间", detail.review.reviewedAt || "");
  syncMetadataInput("备注", elements.noteInput.value);

  renderLockStatus();
  renderEntryList();
  syncNavButtons();
  maybeScrollToDetail();
}

async function loadEntryDetail(entryId) {
  const previousPath = state.currentDetail ? state.currentDetail.relativePath : "";
  const detail = await fetchJson(`/api/entries/${encodeURIComponent(entryId)}`);

  if (previousPath && previousPath !== detail.relativePath) {
    await releaseHeldLock();
  }

  renderDetail(detail);
  await syncCurrentLock({ silent: true });
}

function currentFilterParams() {
  const params = new URLSearchParams();
  if (elements.fileFilter.value) {
    params.set("file", elements.fileFilter.value);
  }
  if (elements.statusFilter.value) {
    params.set("status", elements.statusFilter.value);
  }
  if (elements.reviewerFilter.value) {
    params.set("reviewer", elements.reviewerFilter.value);
  }
  if (elements.queryFilter.value.trim()) {
    params.set("q", elements.queryFilter.value.trim());
  }
  params.set("page", String(state.page));
  params.set("pageSize", String(state.pageSize));
  return params;
}

async function refreshEntries() {
  const params = currentFilterParams();
  const payload = await fetchJson(`/api/entries?${params.toString()}`);
  state.entries = payload.items;
  state.totalEntries = payload.total;
  state.page = payload.page;
  state.pageCount = payload.pageCount;
  renderEntryList();

  if (!state.entries.length) {
    await releaseHeldLock();
    state.currentEntryId = "";
    state.currentDetail = null;
    state.currentLock = null;
    elements.entryTitle.textContent = "没有匹配条目";
    elements.entryPath.textContent = "请调整筛选条件";
    elements.entryMeta.textContent = "";
    elements.metaGrid.innerHTML = "";
    elements.originalText.value = "";
    elements.translationText.value = "";
    elements.originalText.placeholder = "没有匹配条目。";
    elements.translationText.placeholder = "没有匹配条目。";
    elements.originalText.classList.add("empty-text");
    elements.translationText.classList.add("empty-text");
    elements.statusDisplay.textContent = "-";
    elements.statusDisplay.className = "read-only-box";
    applyStatusTheme("未校对");
    elements.savedAt.textContent = "未保存";
    elements.reviewerInput.value = activeReviewer();
    elements.noteInput.value = "";
    renderLockStatus();
    syncNavButtons();
    return;
  }

  const hasCurrent = state.currentEntryId && state.entries.some((entry) => entry.id === state.currentEntryId);
  const targetId = hasCurrent ? state.currentEntryId : state.entries[0].id;
  await loadEntryDetail(targetId);
}

function editorsChanged() {
  if (!state.currentDetail) {
    return false;
  }

  return (
    elements.originalText.value !== state.currentDetail.originalText ||
    elements.translationText.value !== state.currentDetail.translationText
  );
}

function suggestNextEntryId(currentId) {
  const match = String(currentId || "").match(/^(.*?)(\d+)$/);
  if (!match) {
    return currentId ? `${currentId}-NEW` : "NEW-000001";
  }

  const prefix = match[1];
  const digits = match[2];
  return `${prefix}${String(Number(digits) + 1).padStart(digits.length, "0")}`;
}

function detailMatchesCurrentFilters(detail) {
  if (elements.fileFilter.value && detail.relativePath !== elements.fileFilter.value) {
    return false;
  }
  if (elements.statusFilter.value && detail.review.status !== elements.statusFilter.value) {
    return false;
  }
  if (elements.reviewerFilter.value) {
    const reviewer = (detail.review.reviewer || "").toLowerCase();
    if (!reviewer.includes(elements.reviewerFilter.value.toLowerCase())) {
      return false;
    }
  }

  const query = elements.queryFilter.value.trim().toLowerCase();
  if (!query) {
    return true;
  }

  const searchable = [
    detail.id,
    detail.headerText,
    detail.relativePath,
    detail.documentTitle,
    detail.sectionTitle,
    detail.primaryTitle,
    Object.values(detail.metadata || {}).join(" "),
    detail.originalText,
    detail.translationText,
  ]
    .join("\n")
    .toLowerCase();

  return searchable.includes(query);
}

async function createEntry() {
  if (!state.currentEntryId || !state.currentDetail) {
    return;
  }

  if (!activeReviewer()) {
    window.alert("请先选择校对人。");
    return;
  }

  const suggestedId = suggestNextEntryId(state.currentDetail.id);
  const entryId = window.prompt("请输入新条目 ID。建议沿用当前文件的编号前缀。", suggestedId);
  if (entryId === null) {
    return;
  }

  const titleDefault =
    state.currentDetail.metadata["作品标题"] || state.currentDetail.sectionTitle || state.currentDetail.documentTitle || "";
  const title = window.prompt("新条目的作品标题默认沿用当前条目，稍后也可以在元数据里再改。", titleDefault);
  if (title === null) {
    return;
  }

  const headerSuffix = window.prompt('可选：填写显示在“|”后的说明。留空则使用“手工新增”。', "手工新增");
  if (headerSuffix === null) {
    return;
  }

  const confirmed = window.confirm(`确认在当前条目后新增一个空白条目吗？\n\n新条目 ID：${entryId.trim() || suggestedId}`);
  if (!confirmed) {
    return;
  }

  const lockReady = await syncCurrentLock({ force: true });
  if (!lockReady) {
    return;
  }

  let result;
  try {
    result = await fetchJson("/api/entries", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        afterEntryId: state.currentEntryId,
        reviewer: activeReviewer(),
        entryId,
        title,
        headerSuffix,
      }),
    });
  } catch (error) {
    if (error.data && error.data.lock) {
      state.currentLock = error.data.lock;
      renderLockStatus();
    }
    throw error;
  }

  state.stats = result.stats;
  renderStats();

  if (!detailMatchesCurrentFilters(result.entry)) {
    elements.fileFilter.value = result.entry.relativePath;
    elements.statusFilter.value = "";
    elements.reviewerFilter.value = "";
    elements.queryFilter.value = "";
    state.page = 1;
  }

  state.currentEntryId = result.entry.id;
  await refreshEntries();
  window.alert("新条目已创建。请继续填写原文、白话或元数据。");
}

async function deleteCurrentEntry() {
  if (!state.currentEntryId || !state.currentDetail) {
    return;
  }

  if (!activeReviewer()) {
    window.alert("请先选择校对人。");
    return;
  }

  const confirmed = window.confirm(
    `确认删除当前条目吗？\n\n${state.currentDetail.id} · ${state.currentDetail.primaryTitle}\n\n这个操作会直接写回 Markdown 文件。`,
  );
  if (!confirmed) {
    return;
  }

  const lockReady = await syncCurrentLock({ force: true });
  if (!lockReady) {
    return;
  }

  let result;
  try {
    result = await fetchJson(`/api/entries/${encodeURIComponent(state.currentEntryId)}`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        reviewer: activeReviewer(),
      }),
    });
  } catch (error) {
    if (error.data && error.data.lock) {
      state.currentLock = error.data.lock;
      renderLockStatus();
    }
    throw error;
  }

  state.stats = result.stats;
  renderStats();
  state.currentEntryId = result.nextEntryId || "";
  await refreshEntries();
  window.alert("当前条目已删除。");
}

async function saveEntry(mode) {
  if (!state.currentEntryId || !state.currentDetail) {
    return;
  }

  if (!activeReviewer()) {
    window.alert("请先选择校对人。");
    return;
  }

  if (mode === "confirm" && editorsChanged()) {
    const confirmed = window.confirm("当前编辑框里有未保存改动。继续“确认无误”会忽略这些改动，是否继续？");
    if (!confirmed) {
      return;
    }
  }

  if (mode === "confirm") {
    const confirmed = window.confirm("确认将当前条目标记为“已校对”且不保存正文改动吗？");
    if (!confirmed) {
      return;
    }
  }

  if (mode === "save") {
    const confirmed = window.confirm("确认保存当前对原文或白话的修改，并写回 Markdown 吗？");
    if (!confirmed) {
      return;
    }
  }

  const lockReady = await syncCurrentLock({ force: true });
  if (!lockReady) {
    return;
  }

  const payload = {
    mode,
    reviewer: activeReviewer(),
    note: elements.noteInput.value,
    originalText: elements.originalText.value,
    translationText: elements.translationText.value,
  };

  let result;
  try {
    result = await fetchJson(`/api/entries/${encodeURIComponent(state.currentEntryId)}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    if (error.data && error.data.lock) {
      state.currentLock = error.data.lock;
      renderLockStatus();
    }
    throw error;
  }

  state.stats = result.stats;
  renderStats();
  await refreshEntries();
  window.alert(mode === "confirm" ? "已标记为“已校对”。" : "修改已保存并写回 Markdown。");
}

async function saveMetadata() {
  if (!state.currentEntryId || !state.currentDetail) {
    return;
  }

  if (!activeReviewer()) {
    window.alert("请先选择校对人。");
    return;
  }

  const confirmed = window.confirm("确认保存当前元数据修改，并写回 Markdown 吗？");
  if (!confirmed) {
    return;
  }

  const lockReady = await syncCurrentLock({ force: true });
  if (!lockReady) {
    return;
  }

  let result;
  try {
    result = await fetchJson(`/api/entries/${encodeURIComponent(state.currentEntryId)}/metadata`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        reviewer: activeReviewer(),
        metadata: collectMetadata(),
      }),
    });
  } catch (error) {
    if (error.data && error.data.lock) {
      state.currentLock = error.data.lock;
      renderLockStatus();
    }
    throw error;
  }

  state.stats = result.stats;
  renderStats();
  await refreshEntries();
  window.alert("元数据已保存并写回 Markdown。");
}

function syncNavButtons() {
  const currentIndex = state.entries.findIndex((entry) => entry.id === state.currentEntryId);
  elements.prevButton.disabled = currentIndex <= 0;
  elements.nextButton.disabled = currentIndex === -1 || currentIndex >= state.entries.length - 1;
}

function moveSelection(direction) {
  const currentIndex = state.entries.findIndex((entry) => entry.id === state.currentEntryId);
  if (currentIndex === -1) {
    return;
  }
  const targetIndex = currentIndex + direction;
  if (targetIndex < 0 || targetIndex >= state.entries.length) {
    return;
  }
  loadEntryDetail(state.entries[targetIndex].id);
}

async function exportState() {
  const payload = await fetchJson("/api/export");
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `guyanwu-review-export-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function bindEvents() {
  elements.entryList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-entry-id]");
    if (!button) {
      return;
    }
    loadEntryDetail(button.dataset.entryId);
  });

  elements.reviewForm.addEventListener("submit", (event) => {
    event.preventDefault();
  });

  elements.resetButton.addEventListener("click", () => {
    if (state.currentDetail) {
      renderDetail(state.currentDetail);
    }
  });

  elements.resetOriginalButton.addEventListener("click", () => {
    if (state.currentDetail) {
      elements.originalText.value = state.currentDetail.originalText || "";
      elements.originalText.classList.toggle("empty-text", !elements.originalText.value);
    }
  });

  elements.resetTranslationButton.addEventListener("click", () => {
    if (state.currentDetail) {
      elements.translationText.value = state.currentDetail.translationText || "";
      elements.translationText.classList.toggle("empty-text", !elements.translationText.value);
    }
  });

  elements.confirmButton.addEventListener("click", () => {
    saveEntry("confirm").catch((error) => {
      window.alert(`保存失败：${error.message}`);
    });
  });

  elements.saveChangesButton.addEventListener("click", () => {
    saveEntry("save").catch((error) => {
      window.alert(`保存失败：${error.message}`);
    });
  });

  elements.saveMetadataButton.addEventListener("click", () => {
    saveMetadata().catch((error) => {
      window.alert(`保存元数据失败：${error.message}`);
    });
  });

  elements.createEntryButton.addEventListener("click", () => {
    createEntry().catch((error) => {
      window.alert(`新增条目失败：${error.message}`);
    });
  });

  elements.deleteEntryButton.addEventListener("click", () => {
    deleteCurrentEntry().catch((error) => {
      window.alert(`删除条目失败：${error.message}`);
    });
  });

  elements.prevButton.addEventListener("click", () => moveSelection(-1));
  elements.nextButton.addEventListener("click", () => moveSelection(1));

  elements.prevPageButton.addEventListener("click", () => {
    if (state.page > 1) {
      state.page -= 1;
      refreshEntries().catch((error) => window.alert(`翻页失败：${error.message}`));
    }
  });

  elements.nextPageButton.addEventListener("click", () => {
    if (state.page < state.pageCount) {
      state.page += 1;
      refreshEntries().catch((error) => window.alert(`翻页失败：${error.message}`));
    }
  });

  elements.exportButton.addEventListener("click", () => {
    exportState().catch((error) => window.alert(`导出失败：${error.message}`));
  });

  const debouncedRefresh = debounce(() => {
    state.page = 1;
    refreshEntries().catch((error) => {
      window.alert(`加载失败：${error.message}`);
    });
  }, 180);

  [elements.fileFilter, elements.statusFilter, elements.reviewerFilter].forEach((element) => {
    element.addEventListener("change", debouncedRefresh);
  });

  elements.queryFilter.addEventListener("input", debouncedRefresh);

  elements.reviewerInput.addEventListener("change", () => {
    state.activeReviewer = elements.reviewerInput.value.trim();
    syncMetadataInput("校对人", state.activeReviewer || (state.currentDetail ? state.currentDetail.review.reviewer : ""));
    syncCurrentLock().catch((error) => {
      window.alert(`占用文件失败：${error.message}`);
    });
  });

  elements.noteInput.addEventListener("input", () => {
    syncMetadataInput("备注", elements.noteInput.value);
  });

  [elements.originalText, elements.translationText].forEach((element) => {
    element.addEventListener("input", () => {
      element.classList.toggle("empty-text", !element.value);
    });
  });

  window.addEventListener("pagehide", releaseHeldLockOnUnload);
  window.addEventListener("beforeunload", releaseHeldLockOnUnload);
}

async function init() {
  bindEvents();
  renderLockStatus();
  const bootstrap = await fetchJson("/api/bootstrap");
  renderBootstrap(bootstrap);
  const preferredFile = state.files.find((file) => file.relativePath.includes("原文白话对照"));
  if (preferredFile) {
    elements.fileFilter.value = preferredFile.relativePath;
  }
  await refreshEntries();
}

init().catch((error) => {
  window.alert(`初始化失败：${error.message}`);
});
