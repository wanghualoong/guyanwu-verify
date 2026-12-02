# 顾炎武文本校验工具 · Gu Yanwu Text Verification Tool

[中文](#中文) | [English](#english)

---

## 中文

一个本地优先、零依赖的 Node.js 人工校验平台，用于逐条核对顾炎武（1613—1682）著作的**文言原文**与**现代白话译文**。页面左侧显示原文，右侧显示白话，校对人可以直接在页面上修改、确认，保存后会写回 Markdown 语料，用 Git 记录修改历史。

### 仓库内容

| 路径 | 说明 |
|---|---|
| `verify-app/` | 校验平台：`server.js`（后端与 Markdown 解析器）、`public/`（前端）、`scripts/`（重分段、元数据规范化、《日知录之馀》增量补抓） |
| `校验初始版_作品层_md/` | 平台读写的作品层 Markdown 语料，共 7391 条 |
| `guyanwu-tim/sources/` | 18 部顾炎武著作的文言原文 txt，约 414 万字，见 `MANIFEST.md` |
| `Dockerfile`、`docker-compose.yml`、`deploy/` | Docker 部署、systemd 部署与每日备份脚本 |
| `README_校验工具.md` | 详细使用和部署说明 |

### 快速开始

```bash
cd verify-app
node server.js            # 默认 http://localhost:3080，需要 Node 18 或更高版本
# 或者
docker compose up -d --build
```

环境变量：`PORT`、`HOST`、`CORPUS_DIR`、`REVIEWERS_FILE`、`LOCK_TTL_MS`。

### 数据来源与公开范围

- **文言原文**：取自殆知阁（daizhige）古籍文本和 Kanripo（KR2k0037《天下郡国利病书》），《日知录之馀》参照 ctext.org 整理。顾炎武著作属于公有领域。
- **白话译文**：公开版只保留本项目自行翻译的部分，即《日知录之馀》、音学五书、经学、史地金石、《天下郡国利病书》部分条目、《日知录集释》部分条目。
- **已移除的内容**：《日知录》与《顾亭林诗文集》原有的白话译文、少量与之重合的《集释》译文、现代出版物摘录、原始 SFT 训练数据。这些内容来源于第三方，存在版权风险，所以没有放进公开仓库。对应条目的白话为空，状态标记为“待补译”，欢迎贡献新的译文。
- **隐私**：校对人姓名已匿名化，统一写作 `Reviewer-NN`。

### 许可

- 代码（`verify-app/`、`deploy/` 及部署文件）：MIT License，见 `LICENSE`。
- 文言原文：公有领域。
- 本项目自译的白话及整理、标注成果：CC BY 4.0。

---

## English

A local-first, zero-dependency Node.js web tool for human verification of the works of **Gu Yanwu (顾炎武, 1613–1682)**, a late-Ming/early-Qing scholar. It shows each passage in Classical Chinese on the left and its modern vernacular Chinese translation on the right. Reviewers can edit or confirm entries in the browser. Saving writes the changes straight back to the Markdown corpus, so Git keeps the full revision history.

### Contents

| Path | Description |
|---|---|
| `verify-app/` | The app: `server.js` (backend + Markdown parser), `public/` (frontend), `scripts/` (re-segmentation, metadata normalization, incremental fetch for *Rizhilu zhi yu*) |
| `校验初始版_作品层_md/` | Work-level Markdown corpus the app reads and writes (7,391 entries) |
| `guyanwu-tim/sources/` | Classical Chinese source texts of 18 works (~4.14M characters), see `MANIFEST.md` |
| `Dockerfile`, `docker-compose.yml`, `deploy/` | Docker deployment, a systemd service, and a daily backup timer |
| `README_校验工具.md` | Detailed usage & deployment guide (Chinese) |

### Quick start

```bash
cd verify-app
node server.js            # http://localhost:3080 by default, requires Node 18+
# or
docker compose up -d --build
```

Environment variables: `PORT`, `HOST`, `CORPUS_DIR`, `REVIEWERS_FILE`, `LOCK_TTL_MS`.

### Data provenance & scope

- **Classical texts** come from the Daizhige corpus and Kanripo (KR2k0037). *Rizhilu zhi yu* was collated against ctext.org. Gu Yanwu's works are in the public domain.
- **Vernacular translations**: this public release keeps only the translations produced by this project itself.
- **Removed from the public release**: the previous vernacular translations of *Rizhilu* and the *Collected Poems and Prose*, a small number of overlapping translations in *Rizhilu jishi*, excerpts from modern publications, and the raw SFT datasets. These came from third parties and carry copyright risk. The affected entries now have an empty vernacular field and the status `待补译` (translation needed). Contributions are welcome.
- **Privacy**: reviewer names have been replaced with `Reviewer-NN`.

### License

- Code (`verify-app/`, `deploy/` and the deployment files): MIT, see `LICENSE`.
- Classical source texts: public domain.
- Project-produced translations and annotations: CC BY 4.0.
