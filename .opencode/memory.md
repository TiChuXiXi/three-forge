# 项目级长期记忆

> 跨任务的通用决策、已知问题、技术债务。每次打开任何任务前可选读取。
> 保持精简，详细内容引导到对应任务文件夹或 CONTEXT.md。

## 项目架构要点

- 前后端分离单体仓库；后端 Express + better-sqlite3（端口 8787，托管 `client/dist`），前端 Vite + Vue 3 + Three.js（开发端口 5173）。
- 核心范式：**快照 → 动作 → 版本**。LLM 只输出确定性动作 JSON，服务端 `actions.mjs` 对不可变快照深拷贝后按白名单执行，生成版本节点构成 DAG。AI 不生成不可控代码。
- 会话记忆双层：短期（8 轮窗口 + 摘要压缩）、长期（模型级结构化事实库，按类型覆盖更新）。

## 跨任务技术决策

| 日期 | 决策 | 原因 |
|------|------|------|
| 2026-08-29 | 不启用 `.opencode/commands/save.md`，归档职责并入 AGENTS.md 协议 | 用户选择；保存进度时通过 AGENTS.md"LESSONS 教训库强制使用协议"第 4 条整理并写入 LESSONS |
| 2026-08-29 | DSH 接入采用「方案③混合/旁路」：DSH 做 agent 大脑，场景状态/版本 DAG 仍由 SQLite 独占；lean 最小底座替代完整 dsh-base | 见 task-dsh/context.md；DSH 是主线，agent.mjs 仅作回退兜底 |

## 已知全局问题

- 本机未安装 `codebase-memory-mcp`，代码检索降级为 grep/glob（见 AGENTS.md 第 5 条）。
- DeepSeek V4 系列必须在服务端关闭 thinking（`thinking:{type:'disabled'}`），否则 reasoning 耗尽 token 导致 response 为空。
- DSH 依赖从系统 DSH 安装根 file-URL 加载（`DSH_ROOT`，默认指向 `@deepseek-ai/dsh` 安装路径，可用 env 覆盖），**未 npm i 进 server**；换机/分发需配 `DSH_ROOT`。
- DSH 运行时与 vite/esbuild 子进程在默认沙箱下会 `spawn EPERM`，需 `danger-full-access` 权限；DSH 无跨会话事实记忆表，需保留 SQLite memories + `systemPrompt.context()` 注入。
- PowerShell `Invoke-RestMethod` 发中文会变 `?`，需 UTF-8 字节构造 body 或 curl `--data-binary` UTF-8 文件。

## 常用命令

```bash
# 后端（端口 8787）
cd server && npm install && npm start

# 前端（开发端口 5173）
cd client && npm install && npm run dev

# 前端生产构建（后端自动托管 client/dist）
cd client && npm run build

# 动作解释器全动作集断言（22 项，不需 LLM）
node scripts/verify-actions.mjs

# 后端 API 冒烟（服务需在 8787 运行）
pwsh scripts/smoke.ps1

# 截图评审（需 Chrome CDP）
node scripts/cdp-shot.mjs <debugPort> <output.png> <clickSelector>
```
