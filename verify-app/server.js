const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { URL } = require("node:url");

const PORT = Number(process.env.PORT || 3080);
const HOST = process.env.HOST || "0.0.0.0";
const APP_ROOT = __dirname;
const PUBLIC_DIR = path.join(APP_ROOT, "public");
const CORPUS_DIR = process.env.CORPUS_DIR || path.resolve(APP_ROOT, "..", "校验初始版_作品层_md");
const REVIEWERS_FILE = process.env.REVIEWERS_FILE || path.join(APP_ROOT, "data", "reviewers.json");
const rawLockTtlMs = Number(process.env.LOCK_TTL_MS);
const LOCK_TTL_MS = Number.isFinite(rawLockTtlMs) ? Math.max(rawLockTtlMs, 60 * 1000) : 15 * 60 * 1000;

const DEFAULT_STATUS_OPTIONS = ["未校对", "已校对", "待补译"];
const REVIEW_METADATA_KEYS = new Set(["校对状态", "校对人", "校对时间", "备注"]);
const FINAL_ENTRY_METADATA_KEYS = ["作品标题", "作品类别", "卷/分组", "来源书", "备注"];
const DEPRECATED_ENTRY_METADATA_KEYS = new Set([
  "来源文件",
  "来源页面",
  "来源行",
  "原始序号",
  "原文校验",
  "白话校验",
  "书名",
  "章节目录",
  "条目名称",
  "来源卷/分组",
  "标题来源行",
]);
const STATIC_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

let corpus = loadCorpus();
const fileLocks = new Map();

function walkMarkdownFiles(rootDir) {
  const files = [];
  const items = fs.readdirSync(rootDir, { withFileTypes: true });

  for (const item of items) {
    if (item.name.startsWith(".")) {
      continue;
    }

    const absolutePath = path.join(rootDir, item.name);

    if (item.isDirectory()) {
      files.push(...walkMarkdownFiles(absolutePath));
      continue;
    }

    if (item.isFile() && item.name.endsWith(".md")) {
      files.push(absolutePath);
    }
  }

  return files.sort((left, right) => left.localeCompare(right, "zh-Hans-CN"));
}

function parseMetadataLine(line) {
  const match = line.match(/^- ([^：]+)：(.*)$/);
  if (!match) {
    return null;
  }

  return {
    key: match[1].trim(),
    value: match[2].trim(),
  };
}

function stripFence(text) {
  return text.replace(/`/g, "").trim();
}

function extractDocumentTitle(content, fallback) {
  const match = content.match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : fallback;
}

function firstMeaningfulLine(text) {
  return (
    text
      .split("\n")
      .map((line) => line.replace(/\s+/g, "").trim())
      .find(Boolean) || ""
  );
}

function inferStatus(metadata, translationText) {
  if (metadata["校对状态"]) {
    return metadata["校对状态"];
  }

  if (!translationText.trim() && metadata["白话校验"] === "待补译") {
    return "待补译";
  }

  if (metadata["原文校验"] === "已核对" && (!translationText.trim() || metadata["白话校验"] === "已核对")) {
    return "已校对";
  }

  return translationText.trim() ? "未校对" : "待补译";
}

function parseMarkdownFile(filePath, indexOffset) {
  const relativePath = path.relative(CORPUS_DIR, filePath);
  const content = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  const lines = content.split("\n");
  const documentTitle = extractDocumentTitle(content, path.basename(filePath, ".md"));
  const entries = [];

  let currentSection = "";
  const entryIndexes = [];

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (trimmed.startsWith("## ")) {
      currentSection = trimmed.slice(3).trim();
    }
    if (trimmed.startsWith("### ")) {
      entryIndexes.push({
        lineIndex: index,
        sectionTitle: currentSection,
      });
    }
  }

  for (let entryOrder = 0; entryOrder < entryIndexes.length; entryOrder += 1) {
    const start = entryIndexes[entryOrder].lineIndex;
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index += 1) {
      const trimmed = lines[index].trim();
      if (trimmed.startsWith("## ") || trimmed.startsWith("### ")) {
        end = index;
        break;
      }
    }
    const blockLines = lines.slice(start, end);
    const headerText = blockLines[0].trim().slice(4).trim();
    const entryId = headerText.split("|")[0].trim();

    if (!entryId) {
      continue;
    }

    const metadata = {};
    const metadataOrder = [];
    let originalText = "";
    let translationText = "";

    const originalMarker = blockLines.findIndex((line) => line.trim() === "**原文**");
    const translationMarker = blockLines.findIndex((line) => line.trim() === "**白话**");

    const metadataLimit = originalMarker >= 0 ? originalMarker : blockLines.length;
    for (let index = 1; index < metadataLimit; index += 1) {
      const parsed = parseMetadataLine(blockLines[index].trim());
      if (parsed) {
        metadata[parsed.key] = parsed.value;
        metadataOrder.push(parsed.key);
      }
    }

    if (originalMarker >= 0) {
      const originalEnd = translationMarker >= 0 ? translationMarker : blockLines.length;
      originalText = blockLines.slice(originalMarker + 1, originalEnd).join("\n").trim();
    }

    if (translationMarker >= 0) {
      translationText = blockLines.slice(translationMarker + 1).join("\n").trim();
    }

    const sectionTitle = entryIndexes[entryOrder].sectionTitle || metadata["卷/分组"] || metadata["作品标题"] || "";
    const titleHint = firstMeaningfulLine(originalText).slice(0, 20);
    const baseTitle = metadata["作品标题"] || sectionTitle || documentTitle;
    const primaryTitle = titleHint && !baseTitle.includes(titleHint) ? `${baseTitle} · ${titleHint}` : baseTitle;
    const status = inferStatus(metadata, translationText);
    const sanitized = normalizeEntryMetadata({
      metadata,
      metadataOrder,
      relativePath,
      documentTitle,
      sectionTitle,
    });

    entries.push({
      id: entryId,
      order: indexOffset + entries.length,
      filePath,
      relativePath,
      documentTitle,
      sectionTitle,
      primaryTitle,
      headerText,
      metadata: sanitized.metadata,
      metadataOrder: sanitized.metadataOrder,
      originalText,
      translationText,
      searchableText: [
        entryId,
        relativePath,
        documentTitle,
        sectionTitle,
        primaryTitle,
        Object.values(metadata).map(stripFence).join(" "),
        originalText,
        translationText,
      ]
        .join("\n")
        .toLowerCase(),
      review: {
        status,
        reviewer: metadata["校对人"] || "",
        reviewedAt: metadata["校对时间"] || "",
        note: metadata["备注"] || "",
      },
    });
  }

  return {
    relativePath,
    documentTitle,
    entries,
  };
}

function loadCorpus() {
  const markdownFiles = walkMarkdownFiles(CORPUS_DIR);
  const files = [];
  const entryMap = new Map();
  const allEntries = [];
  let orderCursor = 0;

  for (const filePath of markdownFiles) {
    const parsed = parseMarkdownFile(filePath, orderCursor);
    orderCursor += parsed.entries.length;

    if (parsed.entries.length === 0) {
      continue;
    }

    files.push({
      relativePath: parsed.relativePath,
      documentTitle: parsed.documentTitle,
      entryCount: parsed.entries.length,
    });

    for (const entry of parsed.entries) {
      allEntries.push(entry);
      entryMap.set(entry.id, entry);
    }
  }

  return {
    files,
    allEntries,
    entryMap,
  };
}

function loadReviewerOptions() {
  try {
    const raw = fs.readFileSync(REVIEWERS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.reviewers)) {
      return parsed.reviewers.map((item) => String(item).trim()).filter(Boolean);
    }
    return [];
  } catch (error) {
    return [];
  }
}

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value || "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function defaultWorkCategory(relativePath) {
  if (relativePath.startsWith("02_诗/")) {
    return "诗";
  }
  if (relativePath.startsWith("03_散文杂著/")) {
    return "文";
  }
  if (relativePath.startsWith("04_书信/")) {
    return "书信";
  }
  if (relativePath.startsWith("05_序跋杂著/")) {
    return "序跋杂著";
  }
  if (relativePath.startsWith("06_参考注释/")) {
    return "参考注释";
  }
  if (relativePath.startsWith("01_专著/")) {
    return "专著";
  }
  return "";
}

function isRizhiluZhiYu(relativePath, documentTitle) {
  return relativePath.includes("日知录之馀") || documentTitle.includes("日知录之馀");
}

function splitStructureSegments(value) {
  return String(value || "")
    .replace(/\r\n/g, "\n")
    .split(/\s*>\s*|\/+/)
    .map((segment) => stripFence(segment).replace(/^[·●•]+/, "").trim())
    .filter(Boolean);
}

function composeStructurePath(...values) {
  const segments = [];
  for (const value of values) {
    for (const segment of splitStructureSegments(value)) {
      if (segments[segments.length - 1] !== segment) {
        segments.push(segment);
      }
    }
  }
  return segments.join(" > ");
}

function normalizeEntryMetadata(entryContext) {
  const { metadata, relativePath, documentTitle, sectionTitle } = entryContext;
  const workTitle = stripFence(metadata["作品标题"] || metadata["书名"] || documentTitle);
  const workCategory = stripFence(metadata["作品类别"] || defaultWorkCategory(relativePath));
  const sourceBook = stripFence(metadata["来源书"] || metadata["书名"] || workTitle || documentTitle);
  const fallbackSectionPath =
    !metadata["卷/分组"] &&
    !metadata["章节目录"] &&
    !metadata["条目名称"] &&
    !metadata["来源卷/分组"] &&
    stripFence(sectionTitle) &&
    stripFence(sectionTitle) !== workTitle
      ? sectionTitle
      : "";
  const groupPath = isRizhiluZhiYu(relativePath, documentTitle)
    ? composeStructurePath(metadata["章节目录"] || metadata["卷/分组"] || metadata["条目名称"] || sectionTitle)
    : composeStructurePath(
        metadata["卷/分组"],
        metadata["章节目录"],
        metadata["条目名称"],
        metadata["来源卷/分组"],
        fallbackSectionPath,
      );

  const normalized = {
    作品标题: workTitle,
    作品类别: workCategory,
    "卷/分组": groupPath,
    来源书: sourceBook,
    备注: normalizeInlineField(metadata["备注"]),
  };

  return {
    metadata: normalized,
    metadataOrder: [...FINAL_ENTRY_METADATA_KEYS],
  };
}

function nowMs() {
  return Date.now();
}

function hasCorpusFile(relativePath) {
  return corpus.files.some((file) => file.relativePath === relativePath);
}

function readActiveLock(relativePath) {
  const lock = fileLocks.get(relativePath);
  if (!lock) {
    return null;
  }

  if (lock.expiresAt <= nowMs()) {
    fileLocks.delete(relativePath);
    return null;
  }

  return lock;
}

function toLockInfo(relativePath) {
  const lock = readActiveLock(relativePath);
  if (!lock) {
    return {
      relativePath,
      owner: "",
      acquiredAt: "",
      expiresAt: "",
    };
  }

  return {
    relativePath,
    owner: lock.owner,
    acquiredAt: formatTimestamp(new Date(lock.acquiredAt)),
    expiresAt: formatTimestamp(new Date(lock.expiresAt)),
  };
}

function acquireFileLock(relativePath, owner) {
  const normalizedOwner = normalizeInlineField(owner);
  if (!relativePath) {
    throw new Error("relativePath is required");
  }
  if (!normalizedOwner) {
    throw new Error("Reviewer is required");
  }

  const existing = readActiveLock(relativePath);
  if (existing && existing.owner !== normalizedOwner) {
    return {
      ok: false,
      lock: toLockInfo(relativePath),
    };
  }

  const timestamp = nowMs();
  fileLocks.set(relativePath, {
    relativePath,
    owner: normalizedOwner,
    acquiredAt: existing ? existing.acquiredAt : timestamp,
    expiresAt: timestamp + LOCK_TTL_MS,
  });

  return {
    ok: true,
    lock: toLockInfo(relativePath),
  };
}

function releaseFileLock(relativePath, owner) {
  const normalizedOwner = normalizeInlineField(owner);
  if (!relativePath) {
    throw new Error("relativePath is required");
  }

  const existing = readActiveLock(relativePath);
  if (!existing) {
    return {
      ok: true,
      released: false,
      lock: toLockInfo(relativePath),
    };
  }

  if (!normalizedOwner || existing.owner !== normalizedOwner) {
    return {
      ok: false,
      released: false,
      lock: toLockInfo(relativePath),
    };
  }

  fileLocks.delete(relativePath);
  return {
    ok: true,
    released: true,
    lock: toLockInfo(relativePath),
  };
}

function requireFileLock(relativePath, owner) {
  const normalizedOwner = normalizeInlineField(owner);
  const lock = readActiveLock(relativePath);
  if (lock && lock.owner === normalizedOwner) {
    return;
  }

  const error = new Error(
    lock
      ? `当前 Markdown 文件正由 ${lock.owner} 占用，请稍后再保存。`
      : "当前 Markdown 文件尚未占用，请先选择校对人并占用后再保存。",
  );
  error.statusCode = 409;
  error.lock = toLockInfo(relativePath);
  throw error;
}

function formatTimestamp(date = new Date()) {
  const formatter = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

function normalizeInlineField(value) {
  return String(value || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n+/g, " ")
    .trim();
}

function normalizeBlockField(value) {
  return String(value || "").replace(/\r\n/g, "\n").trim();
}

function normalizeMetadataFields(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const fields = {};
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = normalizeInlineField(rawKey);
    if (!key) {
      continue;
    }
    fields[key] = normalizeInlineField(rawValue);
  }
  return fields;
}

function normalizeEntryId(value) {
  const entryId = normalizeInlineField(value);
  if (!entryId) {
    throw new Error("Entry ID is required");
  }
  if (entryId.includes("|")) {
    throw new Error('Entry ID cannot contain "|"');
  }
  return entryId;
}

function normalizeHeaderSuffix(value) {
  return normalizeInlineField(value).replace(/\|+/g, " ").trim();
}

function computeStats(entries) {
  const totals = {
    total: entries.length,
    reviewed: 0,
    pendingTranslation: 0,
  };

  for (const entry of entries) {
    if (entry.review.status === "已校对") {
      totals.reviewed += 1;
    }
    if (entry.review.status === "待补译") {
      totals.pendingTranslation += 1;
    }
  }

  return totals;
}

function filterEntries(searchParams) {
  const query = (searchParams.get("q") || "").trim().toLowerCase();
  const file = searchParams.get("file") || "";
  const status = searchParams.get("status") || "";
  const reviewer = (searchParams.get("reviewer") || "").trim().toLowerCase();

  return corpus.allEntries.filter((entry) => {
    if (file && entry.relativePath !== file) {
      return false;
    }
    if (status && entry.review.status !== status) {
      return false;
    }
    if (reviewer && !entry.review.reviewer.toLowerCase().includes(reviewer)) {
      return false;
    }
    if (query && !entry.searchableText.includes(query)) {
      return false;
    }
    return true;
  });
}

function toSummary(entry) {
  return {
    id: entry.id,
    order: entry.order,
    relativePath: entry.relativePath,
    documentTitle: entry.documentTitle,
    sectionTitle: entry.sectionTitle,
    primaryTitle: entry.primaryTitle,
    status: entry.review.status,
    reviewer: entry.review.reviewer,
    reviewedAt: entry.review.reviewedAt,
  };
}

function toDetail(entry) {
  return {
    id: entry.id,
    order: entry.order,
    headerText: entry.headerText,
    relativePath: entry.relativePath,
    documentTitle: entry.documentTitle,
    sectionTitle: entry.sectionTitle,
    primaryTitle: entry.primaryTitle,
    metadata: entry.metadata,
    metadataOrder: entry.metadataOrder,
    originalText: entry.originalText,
    translationText: entry.translationText,
    review: entry.review,
    lock: toLockInfo(entry.relativePath),
  };
}

function orderedMetadataKeys(entry, metadata) {
  const keys = [];
  for (const key of FINAL_ENTRY_METADATA_KEYS) {
    if (Object.prototype.hasOwnProperty.call(metadata, key)) {
      keys.push(key);
    }
  }
  for (const key of ["校对状态", "校对人", "校对时间"]) {
    if (Object.prototype.hasOwnProperty.call(metadata, key)) {
      keys.push(key);
    }
  }
  return keys;
}

function findEntryBounds(lines, entry) {
  const targetIndex = lines.findIndex((line) => line.trim().startsWith("### ") && line.trim().slice(4).trim().startsWith(entry.id));

  if (targetIndex === -1) {
    throw new Error("Entry block not found in markdown file");
  }

  let endIndex = lines.length;
  for (let index = targetIndex + 1; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (trimmed.startsWith("## ") || trimmed.startsWith("### ")) {
      endIndex = index;
      break;
    }
  }

  return { targetIndex, endIndex };
}

function trimTrailingBlankLines(lines) {
  const trimmed = [...lines];
  while (trimmed.length && !trimmed[trimmed.length - 1].trim()) {
    trimmed.pop();
  }
  return trimmed;
}

function trimLeadingBlankLines(lines) {
  let start = 0;
  while (start < lines.length && !lines[start].trim()) {
    start += 1;
  }
  return lines.slice(start);
}

function stitchMarkdownSegments(prefixLines, middleLines, suffixLines) {
  const prefix = trimTrailingBlankLines(prefixLines);
  const middle = trimLeadingBlankLines(trimTrailingBlankLines(middleLines));
  const suffix = trimLeadingBlankLines(suffixLines);
  const stitched = [...prefix];

  if (stitched.length && (middle.length || suffix.length)) {
    stitched.push("");
  }

  if (middle.length) {
    stitched.push(...middle);
    if (suffix.length) {
      stitched.push("");
    }
  }

  stitched.push(...suffix);
  return stitched;
}

function buildEntryBlock(entry, updatedFields) {
  const metadata = {
    ...entry.metadata,
    ...updatedFields.metadata,
    校对状态: updatedFields.status,
    校对人: updatedFields.reviewer,
    校对时间: updatedFields.reviewedAt,
    备注: updatedFields.note,
  };
  const metadataLines = orderedMetadataKeys(entry, metadata)
    .filter((key) => Object.prototype.hasOwnProperty.call(metadata, key))
    .map((key) => `- ${key}：${metadata[key]}`);

  const blockLines = [
    `### ${entry.headerText}`,
    "",
    ...metadataLines,
    "",
    "**原文**",
    "",
    updatedFields.originalText,
    "",
    "**白话**",
    "",
    updatedFields.translationText,
  ];

  return blockLines.join("\n");
}

function createEntryTemplate(anchorEntry, payload) {
  const entryId = normalizeEntryId(payload.entryId);
  if (corpus.entryMap.has(entryId)) {
    const error = new Error(`条目 ID 已存在：${entryId}`);
    error.statusCode = 409;
    throw error;
  }

  const headerSuffix = normalizeHeaderSuffix(payload.headerSuffix || "手工新增");
  const baseMetadata = {
    ...anchorEntry.metadata,
    备注: "",
  };

  const metadataOverrides = normalizeMetadataFields(payload.metadata);
  const title = normalizeInlineField(payload.title);
  if (title) {
    baseMetadata["作品标题"] = title;
  }

  const normalized = normalizeEntryMetadata({
    metadata: {
      ...baseMetadata,
      ...metadataOverrides,
    },
    relativePath: anchorEntry.relativePath,
    documentTitle: anchorEntry.documentTitle,
    sectionTitle: anchorEntry.sectionTitle,
  });

  return {
    id: entryId,
    headerText: headerSuffix ? `${entryId} | ${headerSuffix}` : entryId,
    filePath: anchorEntry.filePath,
    relativePath: anchorEntry.relativePath,
    documentTitle: anchorEntry.documentTitle,
    sectionTitle: anchorEntry.sectionTitle,
    metadata: normalized.metadata,
    metadataOrder: normalized.metadataOrder,
    originalText: normalizeBlockField(payload.originalText),
    translationText: normalizeBlockField(payload.translationText),
    review: {
      status: "未校对",
      reviewer: "",
      reviewedAt: "",
      note: "",
    },
  };
}

function insertEntryAfter(anchorEntry, newEntry) {
  const content = fs.readFileSync(anchorEntry.filePath, "utf8").replace(/\r\n/g, "\n");
  const lines = content.split("\n");
  const { endIndex } = findEntryBounds(lines, anchorEntry);
  const insertedBlockLines = buildEntryBlock(newEntry, {
    originalText: newEntry.originalText,
    translationText: newEntry.translationText,
    metadata: {},
    status: newEntry.review.status,
    reviewer: newEntry.review.reviewer,
    reviewedAt: newEntry.review.reviewedAt,
    note: newEntry.review.note,
  }).split("\n");
  const newLines = stitchMarkdownSegments(lines.slice(0, endIndex), insertedBlockLines, lines.slice(endIndex));
  const newContent = `${newLines.join("\n").replace(/\s+$/, "")}\n`;
  fs.writeFileSync(anchorEntry.filePath, newContent, "utf8");
}

function deleteEntryFromMarkdown(entry) {
  const content = fs.readFileSync(entry.filePath, "utf8").replace(/\r\n/g, "\n");
  const lines = content.split("\n");
  const { targetIndex, endIndex } = findEntryBounds(lines, entry);
  const newLines = stitchMarkdownSegments(lines.slice(0, targetIndex), [], lines.slice(endIndex));
  const newContent = `${newLines.join("\n").replace(/\s+$/, "")}\n`;
  fs.writeFileSync(entry.filePath, newContent, "utf8");
}

function writeEntryToMarkdown(entry, payload) {
  const content = fs.readFileSync(entry.filePath, "utf8").replace(/\r\n/g, "\n");
  const lines = content.split("\n");
  const { targetIndex, endIndex } = findEntryBounds(lines, entry);

  const updatedFields = {
    originalText: payload.mode === "confirm" ? entry.originalText : normalizeBlockField(payload.originalText),
    translationText: payload.mode === "confirm" ? entry.translationText : normalizeBlockField(payload.translationText),
    metadata: normalizeMetadataFields(payload.metadata),
    status: "已校对",
    reviewer: normalizeInlineField(payload.reviewer),
    reviewedAt: formatTimestamp(),
    note: normalizeInlineField(payload.note),
  };

  const updatedBlockLines = buildEntryBlock(entry, updatedFields).split("\n");
  const newLines = [...lines.slice(0, targetIndex), ...updatedBlockLines, ...lines.slice(endIndex)];
  const newContent = `${newLines.join("\n").replace(/\s+$/, "")}\n`;
  fs.writeFileSync(entry.filePath, newContent, "utf8");
}

function writeEntryMetadataToMarkdown(entry, payload) {
  const updates = normalizeMetadataFields(payload.metadata);
  for (const key of REVIEW_METADATA_KEYS) {
    delete updates[key];
  }

  const content = fs.readFileSync(entry.filePath, "utf8").replace(/\r\n/g, "\n");
  const lines = content.split("\n");
  const { targetIndex, endIndex } = findEntryBounds(lines, entry);
  const updatedBlockLines = buildEntryBlock(entry, {
    originalText: entry.originalText,
    translationText: entry.translationText,
    metadata: updates,
    status: entry.review.status || "",
    reviewer: entry.review.reviewer || "",
    reviewedAt: entry.review.reviewedAt || "",
    note: entry.review.note || "",
  }).split("\n");
  const newLines = [...lines.slice(0, targetIndex), ...updatedBlockLines, ...lines.slice(endIndex)];
  const newContent = `${newLines.join("\n").replace(/\s+$/, "")}\n`;
  fs.writeFileSync(entry.filePath, newContent, "utf8");
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(data));
}

function sendText(response, statusCode, text, type = "text/plain; charset=utf-8") {
  response.writeHead(statusCode, {
    "Content-Type": type,
    "Cache-Control": "no-store",
  });
  response.end(text);
}

function serveStatic(requestPath, response) {
  const normalized = requestPath === "/" ? "index.html" : requestPath.replace(/^\/+/, "");
  const staticPath = path.normalize(path.join(PUBLIC_DIR, normalized));

  if (!staticPath.startsWith(PUBLIC_DIR)) {
    sendText(response, 403, "Forbidden");
    return;
  }

  try {
    const fileContent = fs.readFileSync(staticPath);
    const extension = path.extname(staticPath);
    sendText(response, 200, fileContent, STATIC_TYPES[extension] || "application/octet-stream");
  } catch (error) {
    sendText(response, 404, "Not Found");
  }
}

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error("Request body too large"));
      }
    });
    request.on("end", () => resolve(raw));
    request.on("error", reject);
  });
}

function handleApi(request, response, requestUrl) {
  if (request.method === "GET" && requestUrl.pathname === "/api/bootstrap") {
    sendJson(response, 200, {
      files: corpus.files,
      stats: computeStats(corpus.allEntries),
      statusOptions: DEFAULT_STATUS_OPTIONS,
      reviewers: loadReviewerOptions(),
    });
    return;
  }

  if (
    request.method === "POST" &&
    (requestUrl.pathname === "/api/locks/acquire" || requestUrl.pathname === "/api/locks/release")
  ) {
    readRequestBody(request)
      .then((body) => {
        const payload = JSON.parse(body || "{}");
        const relativePath = String(payload.relativePath || "").trim();
        const reviewer = normalizeInlineField(payload.reviewer);

        if (!hasCorpusFile(relativePath)) {
          sendJson(response, 404, { error: "Markdown file not found" });
          return;
        }

        const result =
          requestUrl.pathname === "/api/locks/acquire"
            ? acquireFileLock(relativePath, reviewer)
            : releaseFileLock(relativePath, reviewer);

        if (!result.ok) {
          sendJson(response, 409, {
            error:
              requestUrl.pathname === "/api/locks/acquire"
                ? `当前 Markdown 文件正由 ${result.lock.owner} 占用。`
                : `当前 Markdown 文件正由 ${result.lock.owner} 占用，无法代替对方释放。`,
            lock: result.lock,
          });
          return;
        }

        sendJson(response, 200, {
          ok: true,
          released: result.released || false,
          lock: result.lock,
        });
      })
      .catch((error) => {
        sendJson(response, 400, { error: error.message || "Invalid request body" });
      });
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/entries") {
    const filtered = filterEntries(requestUrl.searchParams);
    const pageSize = Math.min(parsePositiveInt(requestUrl.searchParams.get("pageSize"), 20), 200);
    const page = parsePositiveInt(requestUrl.searchParams.get("page"), 1);
    const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
    const safePage = Math.min(page, pageCount);
    const start = (safePage - 1) * pageSize;
    const pagedItems = filtered.slice(start, start + pageSize);

    sendJson(response, 200, {
      total: filtered.length,
      page: safePage,
      pageSize,
      pageCount,
      items: pagedItems.map(toSummary),
    });
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/entries") {
    readRequestBody(request)
      .then((body) => {
        const payload = JSON.parse(body || "{}");
        const afterEntryId = normalizeEntryId(payload.afterEntryId);
        const anchorEntry = corpus.entryMap.get(afterEntryId);

        if (!anchorEntry) {
          sendJson(response, 404, { error: "Anchor entry not found" });
          return;
        }

        const reviewer = normalizeInlineField(payload.reviewer);
        if (!reviewer) {
          throw new Error("Reviewer is required");
        }

        requireFileLock(anchorEntry.relativePath, reviewer);
        const newEntry = createEntryTemplate(anchorEntry, payload);
        insertEntryAfter(anchorEntry, newEntry);

        corpus = loadCorpus();
        const createdEntry = corpus.entryMap.get(newEntry.id);

        sendJson(response, 200, {
          ok: true,
          entry: toDetail(createdEntry),
          stats: computeStats(corpus.allEntries),
        });
      })
      .catch((error) => {
        sendJson(response, error.statusCode || 400, {
          error: error.message || "Invalid request body",
          lock: error.lock || null,
        });
      });
    return;
  }

  if (request.method === "GET" && requestUrl.pathname.startsWith("/api/entries/")) {
    const entryId = decodeURIComponent(requestUrl.pathname.slice("/api/entries/".length));
    const entry = corpus.entryMap.get(entryId);

    if (!entry) {
      sendJson(response, 404, { error: "Entry not found" });
      return;
    }

    sendJson(response, 200, toDetail(entry));
    return;
  }

  if (request.method === "PUT" && requestUrl.pathname.startsWith("/api/entries/")) {
    const entryId = decodeURIComponent(requestUrl.pathname.slice("/api/entries/".length));
    const entry = corpus.entryMap.get(entryId);

    if (!entry) {
      sendJson(response, 404, { error: "Entry not found" });
      return;
    }

    readRequestBody(request)
      .then((body) => {
        const payload = JSON.parse(body || "{}");
        const mode = payload.mode === "confirm" ? "confirm" : "save";
        const reviewer = normalizeInlineField(payload.reviewer);

        if (!reviewer) {
          throw new Error("Reviewer is required");
        }

        requireFileLock(entry.relativePath, reviewer);

        writeEntryToMarkdown(entry, {
          mode,
          reviewer,
          note: payload.note,
          originalText: payload.originalText,
          translationText: payload.translationText,
        });

        corpus = loadCorpus();
        const updatedEntry = corpus.entryMap.get(entryId);

        sendJson(response, 200, {
          ok: true,
          entry: toDetail(updatedEntry),
          stats: computeStats(corpus.allEntries),
        });
      })
      .catch((error) => {
        sendJson(response, error.statusCode || 400, {
          error: error.message || "Invalid request body",
          lock: error.lock || null,
        });
      });
    return;
  }

  if (request.method === "PATCH" && requestUrl.pathname.startsWith("/api/entries/") && requestUrl.pathname.endsWith("/metadata")) {
    const entryId = decodeURIComponent(
      requestUrl.pathname.slice("/api/entries/".length, -"/metadata".length),
    );
    const entry = corpus.entryMap.get(entryId);

    if (!entry) {
      sendJson(response, 404, { error: "Entry not found" });
      return;
    }

    readRequestBody(request)
      .then((body) => {
        const payload = JSON.parse(body || "{}");
        requireFileLock(entry.relativePath, payload.reviewer);
        writeEntryMetadataToMarkdown(entry, {
          metadata: payload.metadata,
        });

        corpus = loadCorpus();
        const updatedEntry = corpus.entryMap.get(entryId);

        sendJson(response, 200, {
          ok: true,
          entry: toDetail(updatedEntry),
          stats: computeStats(corpus.allEntries),
        });
      })
      .catch((error) => {
        sendJson(response, error.statusCode || 400, {
          error: error.message || "Invalid request body",
          lock: error.lock || null,
        });
      });
    return;
  }

  if (request.method === "DELETE" && requestUrl.pathname.startsWith("/api/entries/")) {
    const entryId = decodeURIComponent(requestUrl.pathname.slice("/api/entries/".length));
    const entry = corpus.entryMap.get(entryId);

    if (!entry) {
      sendJson(response, 404, { error: "Entry not found" });
      return;
    }

    readRequestBody(request)
      .then((body) => {
        const payload = JSON.parse(body || "{}");
        const reviewer = normalizeInlineField(payload.reviewer);

        if (!reviewer) {
          throw new Error("Reviewer is required");
        }

        requireFileLock(entry.relativePath, reviewer);
        const removedIndex = corpus.allEntries.findIndex((item) => item.id === entryId);
        deleteEntryFromMarkdown(entry);

        corpus = loadCorpus();
        const fallbackEntry = corpus.allEntries[Math.min(removedIndex, corpus.allEntries.length - 1)] || null;

        sendJson(response, 200, {
          ok: true,
          deletedId: entryId,
          nextEntryId: fallbackEntry ? fallbackEntry.id : "",
          stats: computeStats(corpus.allEntries),
        });
      })
      .catch((error) => {
        sendJson(response, error.statusCode || 400, {
          error: error.message || "Invalid request body",
          lock: error.lock || null,
        });
      });
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/export") {
    sendJson(response, 200, {
      generatedAt: formatTimestamp(),
      items: corpus.allEntries.map(toDetail),
    });
    return;
  }

  sendJson(response, 404, { error: "Not found" });
}

function createApp() {
  return http.createServer((request, response) => {
    const requestUrl = new URL(request.url, `http://${request.headers.host || `localhost:${PORT}`}`);

    if (requestUrl.pathname.startsWith("/api/")) {
      handleApi(request, response, requestUrl);
      return;
    }

    serveStatic(requestUrl.pathname, response);
  });
}

if (require.main === module) {
  const server = createApp();
  server.listen(PORT, HOST, () => {
    console.log(`顾炎武校验工具已启动: http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
    console.log(`语料目录: ${CORPUS_DIR}`);
    console.log(`校对人配置: ${REVIEWERS_FILE}`);
  });
}

module.exports = {
  DEFAULT_STATUS_OPTIONS,
  REVIEWERS_FILE,
  buildEntryBlock,
  computeStats,
  corpus,
  createApp,
  filterEntries,
  formatTimestamp,
  loadCorpus,
  loadReviewerOptions,
  acquireFileLock,
  releaseFileLock,
  requireFileLock,
  toDetail,
  toSummary,
  createEntryTemplate,
  insertEntryAfter,
  deleteEntryFromMarkdown,
  writeEntryMetadataToMarkdown,
  writeEntryToMarkdown,
};
