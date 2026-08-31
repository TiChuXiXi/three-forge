# 任务进度：DSH Agent Harness 接入（task-dsh）

## 当前状态

- **状态**: 进行中（第一+二阶段已完成：DSH 接入全链路 + 可插拔 MCP 联网检索；worker 隔离遗留）
- **最后操作日期**: 2026-08-29

## 任务清单

- [x] 调研 DSH(deepseek-harness) 接入可行性（能力矩阵 / 编程嵌入 / 自定义工具 / 三方案对比）
- [x] SPIKE 验证：boot→create→followup→whenIdle + 注册 scene_obj_add 工具 + restrict 白名单 + 真实 LLM 调用 apply()
- [x] 第一阶段落地：dsh-runtime / dsh-scene-tools / agent-dsh + agent_mode 开关(index 路由, db settings) + 认证复用项目 settings + 版本回写
- [x] lean 底座精简（dsh-boot.lean.patch.yml + runtime 兜底回退）
- [x] DSH steps 携 snapshot（多版本前端播放适配，前端确认无需改）
- [x] 真实 HTTP /chat 全链路验证（复杂场景多步、自我纠错、记忆增强）
- [x] 前端四项交互修复（返回按钮/操作指引、版本图横向时间线+双击预览、输入框美化、对话后工作区刷新）
- [x] MCP 联网检索接入（痛点③；可插拔：settings 存 mcp_servers JSON + boot 时按 enabled 动态挂 dsh-mcp-client + restrict 白名单动态并入 mcp__ 工具 + 前端管理面板；enabled 上线/下线均实测通过）
- [ ] worker 隔离（DSH boot/agent 放独立子进程/workflow-worker，降内存泄漏）
- [ ] 前端多版本播放进一步打磨（版本图实时插节点，当前回合后统一刷新）

## 本次会话摘要

### 2026-08-29（二）：可插拔 MCP 联网检索接入
- 完成: MCP 联网检索可插拔接入全链路（调研 → 方案 → 后端实现 → 前端面板 → 真实 DSH 全链路验证）。
- 覆盖文件: 后端 `server/src/db.mjs`（settings 新增 `mcp_servers` + `getSetting`/`setSetting`）、`server/src/index.mjs`（`/api/settings` 读写 mcp_servers + env/headers 打码还原 + 校验）、`server/src/dsh-runtime.mjs`（boot 按 enabled 动态挂 dsh-mcp-client patch + restrict 动态并入 mcp__ 名）；前端 `client/src/views/SettingsView.vue`（MCP 服务器管理面板）。
- 验证: API 层（写配置/打码还原/400 校验）+ 真实 DSH 全链路（lean boot 挂 mcp-client、`mcp__web-search-doubao__web_search` 注册、restrict 白名单含 mcp__；enabled=false 后工具下线）。
- 注意/待办: 用户真机需真实 DOUBAO_API_KEY + command 用 node 本地入口（Windows 不能用 npx）；真实 web_search 联网调用已实测成功（真实 key，latency ~1.2s，返回火山引擎结果）；worker 隔离仍遗留。

### 2026-08-29
- 完成: DSH 接入全链路（调研→spike→第一阶段→lean→snapshot→HTTP验证）；前端四项交互修复。用户确认 DSH 记忆能力较原始 LLM 明显提升。
- 未完成/阻断: MCP 检索、worker 隔离、前端版本图实时插入（遗留）；DSH 依赖随项目分发需配 DSH_ROOT。
- 修改的关键文件:
  - 后端 `server/src/dsh-runtime.mjs`、`dsh-scene-tools.mjs`、`agent-dsh.mjs`、`dsh-boot.cordis.yml`、`dsh-boot.lean.patch.yml`；改 `agent.mjs`(useDsh)、`db.mjs`(agent_mode)、`index.mjs`(路由)。
  - 前端 `App.vue`、`ChatPanel.vue`、`Icon.vue`、`VersionGraph.vue`、`EditorView.vue`、`SettingsView.vue`。
  - 临时验证脚本 `server/spike/`（spike.mjs / verify-dsh-agent.mjs / verify-lean-multi.mjs，依赖系统 DSH 路径，未入库）。
- Git commit: 见本次提交信息（DSH 接入 + 前端交互修复）。

## 后续建议
- 先做 MCP 检索（痛点③，AI 主动联网扩展知识），再 worker 隔离。
- DSH 单步耗时 3-20s，可做预热优化（进程启动时 ensureRuntime）与 lean 进一步精简。
