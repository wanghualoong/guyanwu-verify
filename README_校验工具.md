# 顾炎武文本校验工具

这是一个本地优先的人工校验小程序，直接读取并回写 `校验初始版_作品层_md` 里的 Markdown 条目。学生工在页面中修改原文/白话、选择校对人后，保存会直接写回对应 Markdown，并由 Git 记录历史。

## 本地运行

```bash
cd verify-app
npm start
```

默认地址：

```text
http://localhost:3080
```

## 重分段

针对“条目过长”或“标题孤块”这类不利于翻译和校验的问题，当前仓库增加了一个重分段脚本。

```bash
cd verify-app
npm run resegment -- ../校验初始版_作品层_md/01_专著/01_日知录相关/日知录之馀_原文待译.md
```

```bash
cd verify-app
npm run resegment -- ../校验初始版_作品层_md/01_专著/02_音学五书/易音_原文待译.md
```

如需按 `来源文件 + 来源行` 回填原始 txt 内容，再做重分段，可加：

```bash
cd verify-app
npm run resegment -- --use-source ../校验初始版_作品层_md/01_专著/04_史地金石/金石文字记_原文待译.md
```

注意：

- 脚本只适合还没有白话、也没有人工校对记录的待译文件。
- 已有白话或已标记校对的条目，脚本会直接拒绝处理，避免覆盖人工工作。
- `日知录之馀` 会按内部小标题重拆条目。
- `易音` 这类文件会清理独立成条的分页卷标题，例如 `易音卷一`。
- `--use-source` 会优先按源 txt 恢复当前条目对应的原始行，再处理卷标题、四库页眉和目录残片，适合修复这类页眉缺失或错并问题。

## 增量补抓《日知录之馀》

`日知录之馀_原文待译.md` 可以从 ctext 入口页增量检查缺失条目。增量模式只追加当前 Markdown 中不存在的 ctext 条目，不覆盖已有条目、白话、校对状态和备注。

先预览：

```bash
cd verify-app
npm run rzy:append -- --dry-run
```

确认有缺失后再写入：

```bash
cd verify-app
npm run rzy:append
```

注意：

- 脚本会用既有 `原始序号：ctext:<chapterId>-<sequence>` 判断旧格式条目；当前清理后的《日知录之馀》主要按规范化原文判断是否已存在。
- 默认只允许追加缺在文件尾部的条目；如果发现中间缺条，会拒绝写入，避免把条目顺序打乱。
- 如需整文件重建，可运行 `npm run rzy:rebuild`，但这会覆盖整个 Markdown 文件，不适合已有人工补译或校对记录的文件。

## 能做什么

- 左右对照查看原文与白话。
- 可直接在页面中修改原文和白话。
- 支持“确认无误”与“保存修改”两种校对操作。
- 按文件、总状态、校对人、关键词筛选。
- 校对人从参数文件 `verify-app/data/reviewers.json` 读取为下拉选项。
- 保存时直接回写对应 Markdown 条目，并写入校对状态、校对人、校对时间、备注。
- 可导出当前全部条目 JSON 快照。

## 文件结构

- `verify-app/server.js`：后端与 Markdown 解析器。
- `verify-app/public/`：前端页面。
- `verify-app/data/reviewers.json`：校对人下拉参数文件。

## Google Cloud 部署

当前版本已经带了 `Dockerfile`，可以直接做 Cloud Run 镜像。

```bash
docker build -t guyanwu-verify .
docker run -p 8080:8080 guyanwu-verify
```

Cloud Run 演示版可以直接用这个镜像，但要注意：

- 现在的保存方式是直接回写容器内 Markdown 文件。
- 这适合本地单机，或者临时演示。
- 如果要让多名学生长期在线协作，下一步应把 Markdown 存储迁到持久卷、数据库，或配套 Git 工作流。

## 本地 Linux 服务器部署

推荐直接用仓库根目录的 `docker-compose.yml`。它和演示用 `docker run` 的差别是：

- 宿主机的 `校验初始版_作品层_md` 会挂载进容器，页面保存后会直接改宿主机文件，不会因为容器重建而丢失。
- `verify-app/data/reviewers.json` 也会挂载进去，方便直接在服务器上改校对人列表。
- 容器默认监听 `8080`，宿主机默认暴露 `3080`，可通过环境变量改。

部署步骤：

```bash
git clone <你的仓库地址> guyanwu-verify
cd guyanwu-verify
docker compose up -d --build
```

默认访问地址：

```text
http://<服务器IP>:3080
```

常用命令：

```bash
docker compose logs -f
docker compose ps
docker compose restart
docker compose down
```

如果想改端口，例如对外暴露 `13080`：

```bash
VERIFY_PORT=13080 docker compose up -d --build
```

如果 Linux 服务器前面还有 Nginx，可把 Nginx 反代到：

```text
127.0.0.1:3080
```

注意：

- 现在的文件锁在进程内存里，只适合单实例部署，所以这套配置不要横向起多个容器副本。
- 如果你希望保留 Markdown 修改历史，建议直接把仓库部署成一个正常 Git 工作目录，并在宿主机定期 `git add/commit/push`。
- 首次部署前请确认宿主机已安装 Docker Engine 和 Docker Compose 插件。

## 本地 Linux 服务器部署（Node + systemd）

如果服务器不方便拉 Docker 基础镜像，也可以直接用 Node 运行。当前 `verify-app` 不依赖第三方 npm 包，只要有较新的 Node 即可。

先确认 Node 可用：

```bash
node -v
```

临时启动：

```bash
cd verify-app
PORT=3080 HOST=0.0.0.0 node server.js
```

如需改成常驻服务并每天自动备份，可用仓库里的安装脚本：

```bash
cd /opt/guyanwu-verify
sudo bash deploy/install-systemd.sh \
  --app-root /opt/guyanwu-verify \
  --user appuser \
  --port 3080 \
  --backup-dir /var/backups/guyanwu-verify
```

脚本会安装：

- `guyanwu-verify.service`：常驻启动 `verify-app/server.js`
- `guyanwu-verify-backup.service`：执行一次 tar 备份
- `guyanwu-verify-backup.timer`：每天定时触发备份，默认 `03:15`

常用命令：

```bash
sudo systemctl status guyanwu-verify
sudo journalctl -u guyanwu-verify -f
sudo systemctl list-timers | grep guyanwu-verify
sudo systemctl start guyanwu-verify-backup.service
```

备份脚本位于 `deploy/guyanwu-verify-backup.sh`，默认会把整个项目目录打成 `tar.gz`，排除 `.git`、`tmp/` 和日志文件，并自动清理 14 天前的旧备份。

## 可继续扩展

- 接 Firestore 做多人协作和账号区分。
- 增加“仅看待处理”“仅看存疑”快捷筛选。
- 增加引用原始来源全文或权威数据库链接面板。
