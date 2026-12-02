const fs = require("node:fs");
const path = require("node:path");
const REPO_ROOT = path.resolve(__dirname, "../..");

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

function parseRange(value) {
  const match = String(value || "").trim().match(/^(\d+)(?:-(\d+))?$/);
  if (!match) {
    return null;
  }

  const start = Number(match[1]);
  const end = Number(match[2] || match[1]);
  return { start, end };
}

function formatRange(start, end) {
  return start === end ? String(start) : `${start}-${end}`;
}

function normalizeMetadataPath(value) {
  return String(value || "").trim().replace(/^`|`$/g, "");
}

function parseMarkdownFile(filePath) {
  const content = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  const lines = content.split("\n");
  const firstEntryIndex = lines.findIndex((line) => line.trim().startsWith("### "));

  if (firstEntryIndex === -1) {
    throw new Error(`No markdown entries found in ${filePath}`);
  }

  const preambleLines = lines.slice(0, firstEntryIndex);
  const entries = [];

  for (let index = firstEntryIndex; index < lines.length; ) {
    const trimmed = lines[index].trim();
    if (!trimmed.startsWith("### ")) {
      index += 1;
      continue;
    }

    const start = index;
    let end = lines.length;
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      if (lines[cursor].trim().startsWith("### ")) {
        end = cursor;
        break;
      }
    }

    const blockLines = lines.slice(start, end);
    const headerText = blockLines[0].trim().slice(4).trim();
    const entryId = headerText.split("|")[0].trim();
    const originalMarker = blockLines.findIndex((line) => line.trim() === "**原文**");
    const translationMarker = blockLines.findIndex((line) => line.trim() === "**白话**");
    const metadata = {};
    const metadataOrder = [];

    const metadataLimit = originalMarker >= 0 ? originalMarker : blockLines.length;
    for (let cursor = 1; cursor < metadataLimit; cursor += 1) {
      const parsed = parseMetadataLine(blockLines[cursor].trim());
      if (!parsed) {
        continue;
      }
      metadata[parsed.key] = parsed.value;
      metadataOrder.push(parsed.key);
    }

    const originalText =
      originalMarker >= 0
        ? blockLines.slice(originalMarker + 1, translationMarker >= 0 ? translationMarker : blockLines.length).join("\n").trim()
        : "";
    const translationText = translationMarker >= 0 ? blockLines.slice(translationMarker + 1).join("\n").trim() : "";

    entries.push({
      entryId,
      headerText,
      metadata,
      metadataOrder,
      originalText,
      translationText,
    });

    index = end;
  }

  return { preambleLines, entries };
}

function assertSafeToRewrite(filePath, entries) {
  for (const entry of entries) {
    if (entry.translationText.trim()) {
      throw new Error(`${filePath}: ${entry.entryId} already has translation text`);
    }
    if (
      entry.metadata["校对状态"] === "已校对" ||
      entry.metadata["原文校验"] === "已核对" ||
      entry.metadata["白话校验"] === "已核对"
    ) {
      throw new Error(`${filePath}: ${entry.entryId} already has reviewed content`);
    }
  }
}

function getIdFormat(entries) {
  const sample = entries.find((entry) => entry.entryId);
  const match = sample?.entryId.match(/^(.*?)(\d+)$/);
  if (!match) {
    throw new Error(`Cannot infer id format from ${sample?.entryId || "empty input"}`);
  }

  return {
    prefix: match[1],
    width: match[2].length,
  };
}

function getOriginalLines(entry, options = {}) {
  const currentLines = entry.originalText ? entry.originalText.split("\n") : [];
  if (!options.useSource) {
    return currentLines;
  }

  const range = parseRange(entry.metadata["来源行"]);
  const sourceRelativePath = normalizeMetadataPath(entry.metadata["来源文件"]);
  if (!range || !sourceRelativePath) {
    return currentLines;
  }

  const sourcePath = path.resolve(REPO_ROOT, sourceRelativePath);
  if (!fs.existsSync(sourcePath)) {
    return currentLines;
  }

  const sourceLines = fs.readFileSync(sourcePath, "utf8").replace(/\r\n/g, "\n").split("\n");
  const extractedLines = sourceLines.slice(range.start - 1, range.end).map((line) => (line.startsWith(" ") ? line.slice(1) : line));
  return extractedLines.length === currentLines.length ? extractedLines : currentLines;
}

function toLineRecords(entries, options = {}) {
  const records = [];

  for (const entry of entries) {
    const range = parseRange(entry.metadata["来源行"]);
    const originalLines = getOriginalLines(entry, options);

    if (!range) {
      throw new Error(`${entry.entryId}: invalid 来源行 "${entry.metadata["来源行"]}"`);
    }

    if (originalLines.length !== range.end - range.start + 1) {
      throw new Error(
        `${entry.entryId}: 来源行 ${entry.metadata["来源行"]} does not match ${originalLines.length} original lines`,
      );
    }

    for (let index = 0; index < originalLines.length; index += 1) {
      records.push({
        sourceLine: range.start + index,
        text: originalLines[index],
        entry,
      });
    }
  }

  return records;
}

function isStandaloneVolumeMarker(line, bookName) {
  const trimmed = normalizeTitleVariant(line.trim());
  const normalizedBookName = normalizeTitleVariant(bookName);
  if (!trimmed || !normalizedBookName) {
    return false;
  }
  return new RegExp(`^${escapeRegExp(normalizedBookName)}卷[一二三四五六七八九十百千]+$`).test(trimmed);
}

function normalizeTitleVariant(text) {
  return text.replaceAll("厯", "历").replaceAll("歴", "历").replaceAll("巻", "卷");
}

function isStandaloneCatalogMarker(line) {
  const trimmed = line.trim();
  return /^<[^<>\n]+>$/.test(trimmed);
}

function isTitleLikeLine(line) {
  const trimmed = line.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.length > 12) {
    return false;
  }
  if (/[，。；：？！“”‘’《》〈〉（）()\[\]【】]/.test(trimmed)) {
    return false;
  }
  if (/^[0-9]/.test(trimmed)) {
    return false;
  }
  return /[\u3400-\u9fff]/.test(trimmed);
}

function resegmentByTitleLines(entries, options = {}) {
  const records = toLineRecords(entries, options);
  const segments = [];
  let current = null;

  for (const record of records) {
    if (!current || isTitleLikeLine(record.text)) {
      if (current?.length) {
        segments.push(current);
      }
      current = [record];
      continue;
    }
    current.push(record);
  }

  if (current?.length) {
    segments.push(current);
  }

  return segments;
}

function splitPendingMarkers(pending, bookName) {
  const volumeIndexes = [];

  for (let index = 0; index < pending.length; index += 1) {
    if (isStandaloneVolumeMarker(pending[index].text, bookName)) {
      volumeIndexes.push(index);
    }
  }

  if (volumeIndexes.length < 2) {
    return {
      toPrevious: [],
      toCurrent: pending,
    };
  }

  const lastVolumeIndex = volumeIndexes[volumeIndexes.length - 1];
  const fourKuIndex = pending.findIndex((item) => item.text.trim() === "钦定四库全书");
  const splitIndex = fourKuIndex >= 0 && fourKuIndex < lastVolumeIndex ? fourKuIndex : lastVolumeIndex;

  return {
    toPrevious: pending.slice(0, splitIndex),
    toCurrent: pending.slice(splitIndex),
  };
}

function cleanupEntries(entries, options = {}) {
  const cleaned = [];
  let pending = [];

  for (const entry of entries) {
    const range = parseRange(entry.metadata["来源行"]);
    const originalLines = getOriginalLines(entry, options);
    const bookName = entry.metadata["书名"] || "";
    const kept = [];

    for (let index = 0; index < originalLines.length; index += 1) {
      const sourceLine = range.start + index;
      const text = originalLines[index];
      if (
        isStandaloneVolumeMarker(text, bookName) ||
        text.trim() === "钦定四库全书" ||
        isStandaloneCatalogMarker(text)
      ) {
        pending.push({
          sourceLine,
          text,
          entry,
        });
        continue;
      }
      if (pending.length) {
        const { toPrevious, toCurrent } = splitPendingMarkers(pending, bookName);
        if (toPrevious.length) {
          if (cleaned.length) {
            cleaned[cleaned.length - 1].push(...toPrevious);
          } else {
            kept.push(...toPrevious);
          }
        }
        kept.push(...toCurrent);
        pending = [];
      }
      kept.push({
        sourceLine,
        text,
        entry,
      });
    }

    if (kept.length) {
      cleaned.push(kept);
    }
  }

  if (pending.length && cleaned.length) {
    cleaned[cleaned.length - 1].push(...pending);
  }

  return cleaned;
}

function buildEntryText(segment, idFormat, index) {
  const templateEntry = segment[0].entry;
  const id = `${idFormat.prefix}${String(index + 1).padStart(idFormat.width, "0")}`;
  const startLine = segment[0].sourceLine;
  const endLine = segment[segment.length - 1].sourceLine;
  const rangeText = formatRange(startLine, endLine);
  const metadata = { ...templateEntry.metadata, 来源行: rangeText };
  const metadataLines = templateEntry.metadataOrder.map((key) => `- ${key}：${metadata[key] ?? ""}`);
  const originalText = segment.map((line) => line.text).join("\n").trim();

  return [
    `### ${id} | 来源行 ${rangeText}`,
    "",
    ...metadataLines,
    "",
    "**原文**",
    "",
    originalText,
    "",
    "**白话**",
    "",
    "",
  ].join("\n");
}

function rewriteFile(filePath, segments, entries) {
  const parsed = parseMarkdownFile(filePath);
  const idFormat = getIdFormat(entries);
  const preamble = parsed.preambleLines.join("\n").replace(/\s+$/, "");
  const body = segments.map((segment, index) => buildEntryText(segment, idFormat, index)).join("");
  const nextContent = `${preamble}\n\n${body}`.replace(/\s+$/, "") + "\n";
  fs.writeFileSync(filePath, nextContent, "utf8");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function processFile(filePath, options = {}) {
  const parsed = parseMarkdownFile(filePath);
  assertSafeToRewrite(filePath, parsed.entries);

  let segments = null;
  const basename = path.basename(filePath);

  if (basename === "日知录之馀_原文待译.md") {
    segments = resegmentByTitleLines(parsed.entries, options);
  } else {
    segments = cleanupEntries(parsed.entries, options);
  }

  if (!segments?.length) {
    throw new Error(`${filePath}: no output segments after resegmentation`);
  }

  rewriteFile(filePath, segments, parsed.entries);
  return {
    filePath,
    before: parsed.entries.length,
    after: segments.length,
  };
}

function main() {
  const args = process.argv.slice(2);
  const options = {
    useSource: args.includes("--use-source"),
  };
  const filePaths = args.filter((arg) => arg !== "--use-source");
  if (!filePaths.length) {
    console.error("Usage: node verify-app/scripts/resegment-markdown.js [--use-source] <file> [<file>...]");
    process.exit(1);
  }

  const summaries = filePaths.map((inputPath) => processFile(path.resolve(inputPath), options));
  for (const summary of summaries) {
    console.log(`${summary.filePath}: ${summary.before} -> ${summary.after}`);
  }
}

main();
