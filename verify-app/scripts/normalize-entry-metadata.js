const fs = require("node:fs");
const path = require("node:path");
const { buildEntryBlock, loadCorpus } = require("../server.js");

function extractEntryId(line) {
  if (!line.trim().startsWith("### ")) {
    return "";
  }
  return line.trim().slice(4).trim().split("|")[0].trim();
}

function normalizedBlock(entry) {
  return buildEntryBlock(entry, {
    originalText: entry.originalText,
    translationText: entry.translationText,
    metadata: entry.metadata,
    status: entry.review.status || "",
    reviewer: entry.review.reviewer || "",
    reviewedAt: entry.review.reviewedAt || "",
    note: entry.review.note || "",
  }).split("\n");
}

function rewriteFile(filePath, entries) {
  const entryMap = new Map(entries.map((entry) => [entry.id, entry]));
  const content = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  const lines = content.split("\n");
  const output = [];

  for (let index = 0; index < lines.length; ) {
    const line = lines[index];
    const entryId = extractEntryId(line);

    if (!entryId || !entryMap.has(entryId)) {
      output.push(line);
      index += 1;
      continue;
    }

    output.push(...normalizedBlock(entryMap.get(entryId)));
    index += 1;
    while (index < lines.length) {
      const trimmed = lines[index].trim();
      if (trimmed.startsWith("## ") || trimmed.startsWith("### ")) {
        break;
      }
      index += 1;
    }
  }

  const nextContent = `${output.join("\n").replace(/\s+$/, "")}\n`;
  if (nextContent !== content) {
    fs.writeFileSync(filePath, nextContent, "utf8");
  }
}

function main() {
  const corpus = loadCorpus();
  const entriesByFile = new Map();

  for (const entry of corpus.allEntries) {
    const current = entriesByFile.get(entry.filePath) || [];
    current.push(entry);
    entriesByFile.set(entry.filePath, current);
  }

  const files = [...entriesByFile.entries()].sort((left, right) => left[0].localeCompare(right[0], "zh-Hans-CN"));
  for (const [filePath, entries] of files) {
    rewriteFile(filePath, entries);
    console.log(`normalized ${path.relative(process.cwd(), filePath)} (${entries.length})`);
  }
}

main();
