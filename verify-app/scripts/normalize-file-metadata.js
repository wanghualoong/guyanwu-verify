const fs = require("node:fs");
const path = require("node:path");

const WORK_ROOT = path.resolve(__dirname, "..", "..", "校验初始版_作品层_md");
const TARGET_PREFIXES = ["01_专著", "02_诗", "03_散文杂著", "04_书信", "05_序跋杂著", "06_参考注释"];
const FILE_METADATA_KEYS = ["作品标题", "作者", "成书时间", "作品类别", "来源书", "底本/版本", "文件说明", "处理说明"];

function walkMarkdownFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const absolutePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkMarkdownFiles(absolutePath));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(absolutePath);
    }
  }
  return files.sort((left, right) => left.localeCompare(right, "zh-Hans-CN"));
}

function isTargetFile(filePath) {
  const relativePath = path.relative(WORK_ROOT, filePath);
  return TARGET_PREFIXES.some((prefix) => relativePath === prefix || relativePath.startsWith(`${prefix}${path.sep}`));
}

function deriveWorkTitle(titleLine) {
  return titleLine
    .replace(/^#\s*/, "")
    .replace(/\s+(原文白话对照|原文待译)$/, "")
    .trim();
}

function parseHeaderKeyValue(line) {
  const listMatch = line.match(/^- ([^：]+)：(.*)$/);
  if (listMatch) {
    return {
      key: listMatch[1].trim(),
      value: listMatch[2].trim(),
    };
  }

  const inlineMatch = line.match(/^(?:>\s*)?([^：\s][^：]*?)：\s*(.*)$/);
  if (inlineMatch) {
    return {
      key: inlineMatch[1].trim(),
      value: inlineMatch[2].trim(),
    };
  }

  return null;
}

function appendValue(current, next) {
  const cleanNext = String(next || "").trim();
  if (!cleanNext) {
    return current || "";
  }
  if (!current) {
    return cleanNext;
  }
  if (current.includes(cleanNext)) {
    return current;
  }
  return `${current}；${cleanNext}`;
}

function buildMetadata(titleLine, headerLines) {
  const metadata = Object.fromEntries(FILE_METADATA_KEYS.map((key) => [key, ""]));
  metadata["作品标题"] = deriveWorkTitle(titleLine);

  for (const line of headerLines) {
    const parsed = parseHeaderKeyValue(line.trim());
    if (!parsed) {
      continue;
    }

    const { key, value } = parsed;
    if (FILE_METADATA_KEYS.includes(key)) {
      metadata[key] = value;
      continue;
    }

    if (key === "说明" || key === "用途") {
      metadata["文件说明"] = appendValue(metadata["文件说明"], value);
      continue;
    }

    if (key === "处理说明") {
      metadata["处理说明"] = appendValue(metadata["处理说明"], value);
      continue;
    }

    if (key === "底本" || key === "版本" || key === "核对底本") {
      metadata["底本/版本"] = appendValue(metadata["底本/版本"], value);
      continue;
    }

    if (key === "已排除") {
      metadata["处理说明"] = appendValue(metadata["处理说明"], `已排除：${value}`);
    }
  }

  return metadata;
}

function rewriteHeader(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  const lines = raw.split("\n");
  const titleLine = lines[0] || "";

  if (!titleLine.startsWith("# ")) {
    return false;
  }

  const firstSectionIndex = lines.findIndex((line, index) => index > 0 && (line.startsWith("## ") || line.startsWith("### ")));
  if (firstSectionIndex === -1) {
    return false;
  }

  const metadata = buildMetadata(titleLine, lines.slice(1, firstSectionIndex));
  const nextLines = [
    titleLine,
    "",
    ...FILE_METADATA_KEYS.map((key) => `- ${key}：${metadata[key] || ""}`),
    "",
    ...lines.slice(firstSectionIndex),
  ];
  const nextRaw = `${nextLines.join("\n").replace(/\s+$/, "")}\n`;

  if (nextRaw === raw) {
    return false;
  }

  fs.writeFileSync(filePath, nextRaw, "utf8");
  return true;
}

function main() {
  const files = walkMarkdownFiles(WORK_ROOT).filter(isTargetFile);
  for (const filePath of files) {
    rewriteHeader(filePath);
    console.log(`normalized header ${path.relative(process.cwd(), filePath)}`);
  }
}

main();
