# 任务上下文：DSH Agent Harness 接入（task-dsh）

> 新会话时优先读本文件，了解 DSH 接入全貌后直接工作。

## 基本信息

- **任务ID**: task-dsh
- **任务名称**: 接入 @deepseek-ai/dsh（DeepSeek Harness）作为场景建模 Agent 主干
- **关联模块**: 后端 `server/src/`（agent 编排 / LLM 客户端）
- **关联分支**: main
- **创建日期**: 2026-08-29

## 涉及的关键文件和代码路径

### 后端（DSH 旁路）
- `server/src/dsh-runtime.mjs` —— DSH 运行时单例：boot（lean 首选/dsh-base 兜底）、settings→环境注入、createSceneAgent/runTurn/releaseSceneAgent/dispose。
- `server/src/dsh-scene-tools.mjs` —— OPS→`scene_<op>` 工具；execute 调 `actions.mjs apply()`；变更类经 `db.advanceVersion` 落版本 DAG；变更 step 带 snapshot；终态/危险(model.delete→ask) 处理。
- `server/src/agent-dsh.mjs` —— `chatDsh()`，与 `agent.mjs chat()` 同契约 `{steps,final,session,model,error}`。
- `server/src/dsh-boot.cordis.yml`（boot 空根占位）、`server/src/dsh-boot.lean.patch.yml`（lean 最小底座）。
- 开关：`server/src/agent.mjs` 的 `useDsh()`（env `DSH_AGENT=1` 或 `settings.agent_mode='dsh'`）；`server/src/index.mjs` `/chat` 路由按开关分支。
- 设置持久化：`server/src/db.mjs` settings 白名单新增 `agent_mode`（默认 `llm`）。
- 认证：DSH 用项目 `settings`（`server/src/llm.mjs llmConfig()`）注入 `DEEPSEEK_API_KEY/BASE_URL`，不依赖 `~/.dsh` 凭据。

### 前端（DSH 相关的，2026-08-31 全部落地，任务完结）
- 交互修复：`client/src/App.vue` / `EditorView.vue` / `SettingsView.vue` / `ChatPanel.vue` / `VersionGraph.vue` / `Icon.vue`。
- `ChatPanel.vue` 支持 `if(step.snapshot)` 逐步更新场景 + **版本图实时插节点**（`insertVersionNodeForStep`：变更类 step 按 id 去重、`api.versions.get` 取元数据升序插入 versionList、统一走 `stores.syncVersionNo`）；`store.playingVersionId` 播放游标驱动 VersionGraph 节点「播放中」高亮与自动跟进滚动。`refreshAfterChat` 仍全量刷新兜底一致性。

## 核心逻辑摘要

用户与 LLM 对话，DSH 作为 agent 大脑（工具循环）驱动场景工具，工具回调 `actions.mjs apply()` 做确定性快照变更，变更类经 `db.advanceVersion` 落 SQLite 版本 DAG。`systemPrompt.context()` 注入当前快照 + `memories`（设计意图/偏好/约定/进度），补 DSH 缺的"模型级跨会话事实记忆"。`ctx.tools.restrict({allow: sceneToolNames()})` 只暴露场景工具（隐藏 bash/fs/web/subagent 等）。认证复用项目 settings。开关 `useDsh()` 控制走 DSH（新）或 agent.mjs（回退基准，原样保留）。

## 已知坑点/注意事项

1. `followup({content})` 需完整 `createUserMessage({content, source:{kind:'user'}})`，否则报 `reading 'kind'`。
2. DSH 会话持久化 root 必须指向可写目录（砂箱 EPERM），已 patch 到 `server/data/dsh-sessions/`。
3. session 事件数据在 `.data` 层（`e.data.turn` / `e.data.name`）。
4. `restrict({allow})` 只对**模型面**生效，各工具插件 prose 仍会进 system prompt → 用 lean 底座减膨胀；lean boot 失败自动回退 dsh-base。
5. PowerPoint/CLI 发中文会变 `?`，需 UTF-8 字节发送（见 LESSONS 工具链）。
6. DSH 依赖从系统安装根 file-URL 加载（`DSH_ROOT`，默认指向 @deepseek-ai/dsh 安装路径，可用 env 覆盖），**未 npm i 进 server**；换机/分发需配 `DSH_ROOT` 或改变加载策略。
7. lean 移除了 web/subagent/api-gateway 等，后续启用 MCP 检索/subagent 需把对应行加回 lean patch。

## 技术决策记录

| 日期 | 决策 | 原因 |
|------|------|------|
| 2026-08-29 | DSH 接入采用「方案③混合/旁路」：DSH 做 agent 大脑，场景状态/版本 DAG 仍由 SQLite 独占 | DSH 的 JSONL 会话与项目 DAG 是两个状态源；且 DSH 无跨会话事实记忆表，需保留 SQLite memories + context 注入 |
| 2026-08-29 | 先 spike 验证再 full commit | 排除 DSH 程序化启动/工具注册/restrict/真实 LLM 调用最大不确定性，避免一次承担全部风险 |
| 2026-08-29 | lean 最小底座替代完整 dsh-base（340ms vs 2038ms，system prompt 396 vs 4162 字符） | 减无关 prose 与启动/单步开销；boot 失败回退 dsh-base 兜底 |
| 2026-08-29 | 可插拔 MCP 联网检索：settings 表存 `mcp_servers` JSON + boot 时按 `enabled` 动态生成 dsh-mcp-client patch + restrict 白名单动态并入 `mcp__` 工具名；改配置重启后端生效（boot 单例，不做热插拔） | 满足"随时下线/更换上线新 MCP"；与 llm 配置/凭据同源、受 gitignore 保护；restrict 仅精确名命中，需 `ctx.tools.view()` 动态枚举已挂 mcp__ 名 |
| 2026-08-29 | DSH worker 隔离：常驻 `fork` 子进程（`dsh-worker.mjs`）跑 `ensureRuntime/createSceneAgent/runTurn`，主进程经 IPC（dsh-worker-client）收结果；`sceneStates` 归子进程私有；SQLite 各进程各开连接（WAL + timeout 抗写竞争）；JSONL 由主进程周期清理旧目录 | DSH 的 `boot()` 是纯函数可在任意 Node 上下文跑；把 ctx 常驻基线 + agent 运行移出主进程；DSH seam 无删除接口，旧 turn 目录靠外部清理。第一版保留 step 全量 snapshot 经 IPC（前端播放依赖），体积后续再裁剪 |
| 2026-08-31 | 版本图实时插节点采用纯前端方案：播放中变更类 step 经 `api.versions.get` 取元数据按 created_at 升序插入 versionList + `playingVersionId` 游标高亮 + VersionGraph 按「新增最右节点且用户在最右端」自动跟进滚动 | 不改后端 step 契约；后端 `listVersions` 已 `ORDER BY created_at ASC`（INTEGER），`syncVersionNo`（不自排序）无序号回归；播放结束统一清理游标保证与全量刷新一致 |
