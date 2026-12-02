const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "../..");
const TARGET_FILE = path.resolve(
  REPO_ROOT,
  "校验初始版_作品层_md/01_专著/01_日知录相关/日知录之馀_原文待译.md",
);
const SOURCE_TXT = path.resolve(REPO_ROOT, "guyanwu-tim/sources/01_日知录/日知录之馀.txt");
const MAIN_URL = "https://ctext.org/wiki.pl?if=gb&res=864965&remap=gb";
const BOOK_NAME = "日知录之馀";
const WORK_CATEGORY = "专著 / 日知录相关";
const ID_PREFIX = "RZY-";
const ID_WIDTH = 6;
const REQUEST_DELAY_MS = 400;

function assertFetchSupport() {
  if (typeof fetch !== "function") {
    throw new Error("This script requires a Node.js runtime with global fetch support.");
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: {
      "user-agent": "Codex local verifier/1.0",
    },
    redirect: "follow",
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
  }

  return response.text();
}

function decodeHtml(text) {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(parseInt(num, 10)))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripTags(html) {
  return decodeHtml(String(html).replace(/<[^>]+>/g, ""));
}

function extractTitleText(html) {
  let text = stripTags(html).replace(/\s+/g, " ").trim();
  text = text.replace(/^《/, "").replace(/》$/, "").trim();
  text = text.replace(/\s+[A-Za-z][\s\S]*$/, "").trim();
  return text;
}

function cleanParagraphCell(html) {
  const chineseOnly = String(html).split(/<br\s*\/?>\s*<span class="etext"/i)[0];
  return stripTags(chineseOnly)
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeVariantChars(text) {
  const map = new Map([
    ["後", "后"],
    ["馀", "馀"],
    ["餘", "馀"],
    ["爲", "为"],
    ["於", "于"],
    ["裏", "里"],
    ["裏", "里"],
    ["爲", "为"],
    ["餘", "馀"],
    ["竝", "并"],
    ["衆", "众"],
    ["敍", "叙"],
    ["説", "说"],
    ["說", "说"],
    ["眞", "真"],
    ["爲", "为"],
    ["藪", "薮"],
    ["萬", "万"],
    ["與", "与"],
    ["術", "术"],
    ["學", "学"],
    ["藝", "艺"],
    ["體", "体"],
    ["點", "点"],
    ["劃", "划"],
    ["鄰", "邻"],
    ["竈", "灶"],
    ["歎", "叹"],
    ["鬭", "斗"],
    ["龜", "龟"],
    ["歷", "历"],
    ["厯", "历"],
    ["巻", "卷"],
    ["樂", "乐"],
  ]);

  return Array.from(String(text), (char) => map.get(char) || char).join("");
}

function normalizeForMatch(text) {
  return normalizeVariantChars(text)
    .replace(/\s+/g, "")
    .replace(/[「」『』“”‘’"'`]/g, "")
    .replace(/[，。；：？！、,.!?;:]/g, "")
    .replace(/[《》〈〉（）()\[\]【】]/g, "")
    .replace(/…+/g, "")
    .trim();
}

function formatRange(start, end) {
  return start === end ? String(start) : `${start}-${end}`;
}

function findLineAhead(sourceLines, startIndex, targetText, maxDistance = 400) {
  const normalizedTarget = normalizeForMatch(targetText);
  const searchLimit = Math.min(sourceLines.length, startIndex + maxDistance);

  for (let index = startIndex; index < searchLimit; index += 1) {
    if (normalizeForMatch(sourceLines[index]) === normalizedTarget) {
      return index;
    }
  }

  return -1;
}

function assignSourceLinesByContext(sourceLines, entries) {
  const groups = [];

  for (const entry of entries) {
    const lastGroup = groups[groups.length - 1];
    if (
      lastGroup &&
      lastGroup.chapterTitle === entry.chapterTitle &&
      lastGroup.itemName === entry.itemName
    ) {
      lastGroup.entries.push(entry);
    } else {
      groups.push({
        chapterTitle: entry.chapterTitle,
        itemName: entry.itemName,
        entries: [entry],
      });
    }
  }

  let cursor = 0;
  let currentChapter = "";

  for (const group of groups) {
    if (group.chapterTitle !== currentChapter) {
      const chapterIndex = findLineAhead(sourceLines, cursor, group.chapterTitle);
      if (chapterIndex < 0) {
        throw new Error(`Unable to locate chapter title in source: ${group.chapterTitle}`);
      }
      cursor = chapterIndex + 1;
      currentChapter = group.chapterTitle;
    }

    if (group.itemName && group.itemName !== group.chapterTitle) {
      const itemIndex = findLineAhead(sourceLines, cursor, group.itemName, 120);
      if (itemIndex >= 0) {
        cursor = itemIndex + 1;
      }
    }

    for (const entry of group.entries) {
      while (cursor < sourceLines.length && !sourceLines[cursor].trim()) {
        cursor += 1;
      }

      if (cursor >= sourceLines.length) {
        throw new Error(`Source exhausted while assigning lines for ${entry.chapterTitle}/${entry.itemName}`);
      }

      entry.sourceLine = cursor + 1;
      cursor += 1;
    }
  }
}

function prefixOriginalText(chapterTitle, itemName, paragraphText) {
  if (itemName && itemName !== chapterTitle) {
    return `《${BOOK_NAME}》·《${chapterTitle}》·《${itemName}》：${paragraphText}`;
  }
  return `《${BOOK_NAME}》·《${chapterTitle}》：${paragraphText}`;
}

function buildEntryId(index) {
  return `${ID_PREFIX}${String(index + 1).padStart(ID_WIDTH, "0")}`;
}

function getOriginKey(entry) {
  return `ctext:${entry.chapterId}-${entry.sequence}`;
}

function getChapterUrl(entry) {
  return `https://ctext.org/wiki.pl?if=gb&chapter=${entry.chapterId}&remap=gb`;
}

function getChapterDirectory(entry) {
  return entry.itemName && entry.itemName !== entry.chapterTitle
    ? `${entry.chapterTitle} > ${entry.itemName}`
    : entry.chapterTitle;
}

function buildEntryBlock(entry, entryId) {
  return [
    `### ${entryId}`,
    "",
    `- 书名：${BOOK_NAME}`,
    `- 作品标题：${BOOK_NAME}`,
    `- 作品类别：${WORK_CATEGORY}`,
    `- 卷/分组：${entry.chapterTitle}`,
    `- 章节目录：${getChapterDirectory(entry)}`,
    `- 条目名称：${entry.itemName || entry.chapterTitle}`,
    `- 来源书：ctext《${BOOK_NAME}》`,
    `- 来源页面：\`${getChapterUrl(entry)}\``,
    "- 备注：按 ctext 简体页核对；每段一条；章节信息保留在元数据。",
    "",
    "**原文**",
    "",
    entry.rawText,
    "",
    "**白话**",
    "",
    "",
  ].join("\n");
}

function parseMainPage(html) {
  const chapters = [];
  const seen = new Set();
  const anchorRegex = /<a href="([^"]*chapter=\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/g;
  let match = anchorRegex.exec(html);

  while (match) {
    const href = decodeHtml(match[1]);
    const inner = match[2];

    if (!href.includes("chapter=") || href.includes("#")) {
      match = anchorRegex.exec(html);
      continue;
    }

    const idMatch = href.match(/chapter=(\d+)/);
    const title = extractTitleText(inner);

    if (!idMatch || !title || seen.has(idMatch[1])) {
      match = anchorRegex.exec(html);
      continue;
    }

    seen.add(idMatch[1]);
    chapters.push({
      chapterId: idMatch[1],
      chapterTitle: title,
      url: href.startsWith("http") ? href : `https://ctext.org/${href.replace(/^\//, "")}`,
    });

    match = anchorRegex.exec(html);
  }

  return chapters;
}

function parseChapterRows(html, chapterTitle) {
  const tableMatch = html.match(/<table style="width: 100%;">([\s\S]*?)<\/table><style>/);
  if (!tableMatch) {
    throw new Error(`Unable to locate result table for chapter ${chapterTitle}`);
  }

  const tableHtml = tableMatch[1];
  const rows = tableHtml.match(/<tr class="result"[\s\S]*?<\/tr>/g) || [];
  const elements = [];

  for (const row of rows) {
    if (row.includes("wikisubsectiontitle")) {
      const titleMatch = row.match(/<h2[^>]*class="wikisubsectiontitle"[^>]*>([\s\S]*?)<\/h2>/);
      const heading = titleMatch ? extractTitleText(titleMatch[1]) : "";
      if (heading) {
        elements.push({ type: "heading", text: heading });
      }
      continue;
    }

    const cells = Array.from(row.matchAll(/<td class="ctext"[^>]*>([\s\S]*?)<\/td>/g));
    if (cells.length < 2) {
      continue;
    }

    const text = cleanParagraphCell(cells[cells.length - 1][1]);
    if (!text) {
      continue;
    }

    elements.push({ type: "paragraph", text });
  }

  const entries = [];
  let currentItem = "";

  for (let index = 0; index < elements.length; index += 1) {
    const current = elements[index];
    const next = elements[index + 1];

    if (current.type === "heading") {
      if (next?.type === "paragraph") {
        currentItem = current.text;
      } else {
        entries.push({
          chapterTitle,
          itemName: currentItem || chapterTitle,
          rawText: current.text,
        });
      }
      continue;
    }

    entries.push({
      chapterTitle,
      itemName: currentItem || chapterTitle,
      rawText: current.text,
    });
  }

  return entries;
}

function buildMarkdown(entries) {
  const lines = [
    "# 日知录之馀 原文待译",
    "",
    `- 作品类别：${WORK_CATEGORY}`,
    `- 核对底本：\`${MAIN_URL}\``,
    "- 处理说明：按 ctext 简体页重建；每段一条；章节信息保留在元数据。",
    "- 说明：本文件仅放原文，白话区留空，等待后续人工补译/校验。",
    "",
  ];

  let currentSection = "";

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry.chapterTitle !== currentSection) {
      currentSection = entry.chapterTitle;
      lines.push(`## ${currentSection}`, "");
    }

    lines.push(buildEntryBlock(entry, buildEntryId(index)));
  }

  return `${lines.join("\n").replace(/\s+$/, "")}\n`;
}

function parseExistingMarkdown(content) {
  const originKeys = new Set();
  const normalizedOriginals = new Set();
  let maxEntryNumber = 0;
  let lastSection = "";

  for (const match of content.matchAll(/^- 原始序号：(ctext:\d+-\d+)\s*$/gm)) {
    originKeys.add(match[1]);
  }

  for (const match of content.matchAll(/^###\s+RZY-(\d+)/gm)) {
    maxEntryNumber = Math.max(maxEntryNumber, Number(match[1]));
  }

  for (const match of content.matchAll(/^##\s+(.+)$/gm)) {
    lastSection = match[1].trim();
  }

  const entryHeaders = Array.from(content.matchAll(/^###\s+[^\n]+$/gm));
  for (let index = 0; index < entryHeaders.length; index += 1) {
    const start = entryHeaders[index].index;
    const end = index + 1 < entryHeaders.length ? entryHeaders[index + 1].index : content.length;
    const block = content.slice(start, end);
    const originalMatch = block.match(/\*\*原文\*\*\s*\n([\s\S]*?)\n\s*\*\*白话\*\*/);
    const originalText = originalMatch ? originalMatch[1].trim() : "";

    if (originalText) {
      normalizedOriginals.add(normalizeForMatch(originalText));
    }
  }

  return {
    entryCount: entryHeaders.length,
    lastSection,
    maxEntryNumber,
    normalizedOriginals,
    originKeys,
  };
}

function entryExistsInMarkdown(entry, existing) {
  if (existing.originKeys.has(getOriginKey(entry))) {
    return true;
  }

  const rawText = normalizeForMatch(entry.rawText);
  const prefixedText = normalizeForMatch(prefixOriginalText(entry.chapterTitle, entry.itemName, entry.rawText));
  return existing.normalizedOriginals.has(rawText) || existing.normalizedOriginals.has(prefixedText);
}

function summarizeByChapter(entries) {
  const summary = [];
  for (const entry of entries) {
    const found = summary.find((item) => item.chapterTitle === entry.chapterTitle);
    if (found) {
      found.count += 1;
    } else {
      summary.push({ chapterTitle: entry.chapterTitle, count: 1 });
    }
  }
  return summary;
}

function parseArgs(argv) {
  const options = {
    appendMissing: false,
    dryRun: false,
    targetFile: TARGET_FILE,
  };

  for (const arg of argv) {
    if (arg === "--append-missing") {
      options.appendMissing = true;
      continue;
    }

    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }

    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }

    options.targetFile = path.resolve(arg);
  }

  return options;
}

function printHelp() {
  console.log("Usage:");
  console.log("  node scripts/rebuild-rzy-from-ctext.js [target-file]");
  console.log("  node scripts/rebuild-rzy-from-ctext.js --append-missing [--dry-run] [target-file]");
}

async function fetchCtextEntries() {
  const sourceLines = fs
    .readFileSync(SOURCE_TXT, "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^\s+/, ""));

  const mainHtml = await fetchText(MAIN_URL);
  const chapters = parseMainPage(mainHtml);
  if (!chapters.length) {
    throw new Error("No chapter links found on the ctext main page.");
  }

  const allEntries = [];
  for (let chapterIndex = 0; chapterIndex < chapters.length; chapterIndex += 1) {
    const chapter = chapters[chapterIndex];
    const chapterHtml = await fetchText(chapter.url.includes("remap=gb") ? chapter.url : `${chapter.url}&remap=gb`);
    const entries = parseChapterRows(chapterHtml, chapter.chapterTitle);

    for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
      const entry = entries[entryIndex];

      allEntries.push({
        ...entry,
        chapterId: chapter.chapterId,
        sequence: entryIndex + 1,
        sourceLine: -1,
      });
    }

    if (chapterIndex < chapters.length - 1) {
      await sleep(REQUEST_DELAY_MS);
    }
  }

  assignSourceLinesByContext(sourceLines, allEntries);
  return allEntries;
}

function appendMissingEntries(targetFile, allEntries, options) {
  const currentContent = fs.readFileSync(targetFile, "utf8").replace(/\r\n/g, "\n");
  const existing = parseExistingMarkdown(currentContent);
  const checkedEntries = allEntries.map((entry, index) => ({
    entry,
    index,
    exists: entryExistsInMarkdown(entry, existing),
  }));
  const missing = checkedEntries.filter((item) => !item.exists);
  const matchedIndexes = checkedEntries.filter((item) => item.exists).map((item) => item.index);
  const lastMatchedIndex = matchedIndexes.length ? Math.max(...matchedIndexes) : -1;
  const middleMissing = missing.filter((item) => item.index < lastMatchedIndex);

  console.log(`ctext entries: ${allEntries.length}`);
  console.log(`local entries: ${existing.entryCount}`);
  console.log(`missing entries: ${missing.length}`);

  if (!missing.length) {
    console.log("No missing ctext entries found. Nothing to append.");
    return;
  }

  console.log("Missing by chapter:");
  for (const item of summarizeByChapter(missing.map((missingItem) => missingItem.entry))) {
    console.log(`- ${item.chapterTitle}: ${item.count}`);
  }

  if (middleMissing.length) {
    console.log("First non-tail missing entries:");
    for (const item of middleMissing.slice(0, 5)) {
      console.log(`- ${getOriginKey(item.entry)} ${item.entry.chapterTitle} / ${item.entry.itemName}`);
    }
    throw new Error("Missing entries are not tail-only. Refusing to append out of order.");
  }

  if (options.dryRun) {
    const first = missing[0].entry;
    const last = missing[missing.length - 1].entry;
    console.log(`Dry run only. First missing: ${getOriginKey(first)} ${first.chapterTitle} / ${first.itemName}`);
    console.log(`Dry run only. Last missing: ${getOriginKey(last)} ${last.chapterTitle} / ${last.itemName}`);
    return;
  }

  const appendLines = [];
  let currentSection = existing.lastSection;

  for (let index = 0; index < missing.length; index += 1) {
    const entry = missing[index].entry;
    if (entry.chapterTitle !== currentSection) {
      appendLines.push(`## ${entry.chapterTitle}`, "");
      currentSection = entry.chapterTitle;
    }

    appendLines.push(buildEntryBlock(entry, buildEntryId(existing.maxEntryNumber + index)));
  }

  const normalizedBase = `${currentContent.replace(/\s+$/, "")}\n\n`;
  const addition = `${appendLines.join("\n").replace(/\s+$/, "")}\n`;
  fs.writeFileSync(targetFile, `${normalizedBase}${addition}`, "utf8");
  console.log(`Appended ${missing.length} entries to ${targetFile}`);
}

async function main() {
  assertFetchSupport();

  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const allEntries = await fetchCtextEntries();

  if (options.appendMissing) {
    appendMissingEntries(options.targetFile, allEntries, options);
    return;
  }

  const targetFile = options.targetFile;
  fs.writeFileSync(targetFile, buildMarkdown(allEntries), "utf8");

  console.log(`Rebuilt ${targetFile}`);
  console.log(`Entries: ${allEntries.length}`);
  for (const item of summarizeByChapter(allEntries)) {
    console.log(`- ${item.chapterTitle}: ${item.count}`);
  }
}

main().catch((error) => {
  console.error(error.message || String(error));
  process.exit(1);
});
