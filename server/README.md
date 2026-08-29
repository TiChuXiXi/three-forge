# NEXUS Forge 后端服务（server/）

AI 对话式 Three.js 建模工坊的后端：Express + better-sqlite3，提供 `docs/api.md` 全量 REST 端点，
含场景动作解释器（确定性快照变更）、Agent 多轮编排与 OpenAI-compatible LLM 客户端。
全量真实数据落 SQLite（零 mock）。

## 快速启动

```bash
cd server
npm install
npm start
```

服务监听 `http://localhost:8787`（契约默认端口，可用环境变量 `PORT` 覆盖），API Base 为 `http://localhost:8787/api`。
首次启动自动创建空库 `server/data/three-forge.db`（已 gitignore），通过 `POST /api/models` 创建真实数据。

## 配置

设置项存于 `settings` 表（接口 `GET/PATCH /api/settings`）。首次启动时默认值可由环境变量覆盖
（复制 `.env.example` 为 `.env` 或直接设置环境变量）：

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `LLM_BASE_URL` | `https://api.deepseek.com` | LLM 服务地址（OpenAI-compatible） |
| `LLM_API_KEY` | 空（首启引导到设置面板填写） | LLM API Key |
| `LLM_MODEL` | `deepseek-v4-flash` | 模型名（匹配 `/v4/i` 时自动关闭 thinking） |
| `PORT` | `8787` | 服务端口 |

注意：`settings` 表在库初始化时取环境变量作为默认值；之后以设置面板（PATCH）的修改为准。
未配置 API Key 时 `POST /api/sessions/:id/chat` 返回 `error.code = "api_key_missing"` 的友好提示。

## 目录结构

```
server/
├── package.json          # type:module，依赖仅 express + better-sqlite3
├── .env.example          # 环境变量模板
├── .gitignore            # 忽略 node_modules / data（three-forge.db）
├── README.md
├── SMOKE.md              # 真实启动后的 curl 自测报告
├── data/                 # SQLite 数据库（运行时生成，已忽略）
└── src/
    ├── index.mjs         # Express 入口：路由/CORS/统一错误处理/托管 client/dist（若存在）
    ├── db.mjs            # 建表 + DAO：models/versions/sessions/messages/memories/settings
    ├── actions.mjs       # 场景动作解释器：快照 → 确定性变更（api.md §4 动作全集）
    ├── prompts.mjs       # System Prompt、快照序列化（6000 字符截断）、记忆抽取/摘要 Prompt
    ├── llm.mjs           # OpenAI-compatible 客户端（60s 超时、错误分级、V4 关闭 thinking）
    └── agent.mjs         # POST chat 编排：多轮循环/版本链/记忆抽取/摘要压缩
```

## 关键实现说明

- **快照不可变 + 版本树**：每次变更动作深拷贝快照并插入新版本（`parent` 构成 DAG），
  会话 `active_version_id` 与模型 `current_version_id` 同事务推进；回滚/分支按 `docs/api.md` §2 契约。
- **动作白名单**：`actions.mjs` 对非法 op/参数一律返回 `{ok:false, message}` 不抛异常；
  查询类（snapshot/list/select/model.list/message）不产生版本；`model.delete` 为危险动作，解释器返回
  `needConfirm` 标记，编排层转为 `ask` 终态，绝不直接删除。
- **Agent 编排**：LLM 循环 ≤15 步；动作 JSON 解析失败回传纠错重试一次；变更动作 → 版本 + action 消息
  （meta 含 op/touchedId/actionText）；终态后 LLM 抽取 设计意图/偏好/约定/进度 覆盖式写入 memories；
  消息 >24 条时用 LLM 压缩早期消息至 ≤400 字摘要（失败保留旧摘要）。
- **错误码**：`400 参数` / `404 资源` / `409 冲突`；LLM 调用错误映射
  `401 api_key_invalid` / `429 rate_limited` / `502 llm_upstream_error`（`docs/api.md` §6）。

## 冒烟验证

已提供真实执行记录 `SMOKE.md`；可在服务启动后手动复跑：

```bash
# 便捷脚本（PowerShell 7，遍历模型CRUD/版本/会话/设置/chat无Key路径）
pwsh ../scripts/smoke.ps1 -BaseUrl http://localhost:8787
```