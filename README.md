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
