# paseo-plugins

自维护的 Paseo 插件 monorepo：每个子目录是一个上游插件的本地 fork（git subtree），
Paseo 通过 **目录源（directory source）** 直接加载这里的子目录。

## 子目录 / 上游

| 目录 | 插件 ID | 上游仓库 | remote |
|---|---|---|---|
| `genui/` | genui | https://github.com/anh-chu/paseo-plugin-genui | `upstream-genui` |
| `paseo-chat-polish/` | paseo-chat-polish | https://github.com/lthieu96/paseo-chat-polish | `upstream-paseo-chat-polish` |
| `agent-graph-tables/` | agent-graph-tables | https://github.com/zminds/paseo-plugin-graph-tables | `upstream-agent-graph-tables` |
| `better-paseo/` | better-paseo | https://github.com/RoundRedDot/better-paseo | `upstream-better-paseo` |
| `beautiful-chat/` | beautiful-chat | https://github.com/ABorakati/beautiful-chat | `upstream-beautiful-chat` |
| `better-paseo-antigravity/` | better-paseo-antigravity | https://github.com/robbin/paseo-antigravity | `upstream-better-paseo-antigravity` |

当前已合并的上游版本记录在 [UPSTREAM.md](UPSTREAM.md)，我们相对上游的本地改动记录在 [LOCAL-CHANGES.md](LOCAL-CHANGES.md)。

## 安装（每台机器一次）

Paseo daemon 把插件安装源指向本仓库的子目录（不是 `~/.paseo/plugins/.../checkout`）：

```bash
paseo plugin remove <id>        # 先备份 ~/.paseo/plugin-settings/<id>/（remove 会删它）
paseo plugin install /Users/seasong/workspace/config_0024_miniclaw/paseo/paseo-plugins/<id>
```

目录源插件的 `paseo plugin update` 会被跳过；代码更新后用 `paseo plugin reload <id>` 生效。
目录源安装/reload **不会**自动运行 manifest 的 `build`，首次或依赖变更后先执行 `./scripts/build_plugins.py`（会跑 `npm ci --ignore-scripts`，保留 devDependencies——目录源直接编译源码，需要 `@getpaseo/client` 等类型依赖；并跳过 `build-client.mjs --install`，它会生成遮蔽源码的 `index.client.ts`）。

## 日常流程

- 修复问题：直接改子目录代码 → commit → `scripts/build-plugins.sh` → `paseo plugin reload <id>`。
- 合并上游：

```bash
git fetch upstream-<name> main
git subtree pull --prefix=<subdir> upstream-<name> main --squash -m "merge upstream <name> <sha>"
```

冲突在对应子目录内解决；验证后 push 到 `origin`（git@github.com:seasongzhang/paseo-plugins.git），
另一台机器 `git pull` 后 build + reload。每次合并后更新 `UPSTREAM.md`。

## 纳入新的插件（把更多插件纳入本管理体系）

目前纳入 6 个：`genui`、`paseo-chat-polish`、`agent-graph-tables`、`better-paseo`、`beautiful-chat`（2026-12-21 纳入并主导聊天渲染）、`better-paseo-antigravity`（2026-12-25 纳入）。新插件按以下步骤纳入（子目录名 = 插件 ID）：

1. **确认上游与基准版本**：找到上游 Git 仓库；以当前两台机器已安装（或指定）的版本/commit 为起点。
2. **导入子目录**：
   ```bash
   git remote add upstream-<id> git@github.com:<owner>/<repo>.git
   git fetch upstream-<id> main
   git subtree add --prefix=<id> upstream-<id> <commit-sha> --squash
   ```
3. **登记**：更新 `README.md` 表格、`UPSTREAM.md`（版本 + 已合并上游 commit）、新建/更新 `LOCAL-CHANGES.md` 对应小节。
4. **依赖/构建**：若 manifest 有 `build`，执行 `./scripts/build_plugins.py <id>`（自动保留 devDependencies、跳过 `build-client.mjs --install`）；无 build 则跳过。按需跑 `npm ci --ignore-scripts`、`npm run typecheck` / 插件自带测试。
5. **切换 Paseo 安装源（先 miniclaw 基准端，再 SMEC23-0004）**：
   ```bash
   cp -Rp ~/.paseo/plugin-settings/<id> ~/.paseo/backups/<id>-settings-$(date +%Y%m%d)  # 没有则跳过
   paseo plugin remove <id>
   paseo plugin install /Users/seasong/workspace/config_0024_miniclaw/paseo/paseo-plugins/<id>
   # 还原 plugin-settings/<id>（remove 会删掉它）
   paseo plugin reload <id>
   paseo plugin ls --json   # status=running
   ```
6. **双机同步**：`git push origin main`；另一机 `git pull` + `git remote add upstream-<id> <上游仓库 URL>`（remote 是各自 clone 的本地配置，不会随 push/pull 传播；否则 `compare` 识别不到该插件是 fork）+ 同样 build + reload。确保 GitHub、本机、miniclaw 三处一致。
7. **巡检**：`check_paseo_plugins.py --mode compare` 会自动按目录名 `upstream-<id>` 识别 fork；如需比较该插件的关键设置，把 `<id>` 加入 `SETTINGS_COMPARED_IDS`。
8. **首次提交前**：给新 fork 的本地改动单独 commit，合并上游始终用 `git subtree pull --prefix=<id> upstream-<id> <ref> --squash`，不要直接 `paseo plugin update`（目录源会被跳过）。
