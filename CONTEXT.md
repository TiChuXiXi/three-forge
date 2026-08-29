# 项目上下文（NEXUS FORGE · AI 对话式 Three.js 建模工坊）

> 本项目为纯技术项目，此处描述核心概念 / 模块关系 / 数据模型，供开发时统一术语。AI 严禁在代码中混用本文件标注为 `_避免_` 的同义词。

## 核心概念（领域语言）

- **场景快照（Snapshot）**：某一时刻 3D 场景的完整结构化描述（物体 / 材质 / 变换 / 层级），是 Agent 可操作的"页面"。LLM 不写代码、不直接操作 DOM，只对快照下发指令。_避免_：scene、scene graph、模型 JSON（易与"模型记录"混淆）。
- **动作（Action）**：LLM 规划出的单个确定性指令 JSON `{op, params, message}`。_避免_：command、instruction（与 System Prompt 混淆）。
- **动作协议（op 白名单）**：`obj.add / obj.modify / obj.duplicate / obj.delete / obj.set_visible / scene.* / model.*` + 查询类（`snapshot/list`）+ 终态（`done / ask / error`）。危险操作（如 `model.delete`）强制转 `ask` 请求用户确认。
- **版本节点（Version）**：每次动作执行后由快照深拷贝生成的新版本，带 `parent_id` 形成版本树（DAG）。回滚 = 切换 `current_version`；分支 = 从任意祖先版本继续修改。
- **会话记忆（双层）**：短期记忆 = 最近 8 轮滑动窗口 + 早期会话摘要压缩（合并式）；长期记忆 = 模型级结构化事实库（设计意图 / 偏好 / 约定 / 进度），跨会话按需召回，同类型覆盖更新。
- **模型记录（Model record）**：`models` 表中的一行，代表一个可反复编辑的 3D 模型，含 `current_version_id`。_避免_：project、scene（与场景快照混淆）。

## 数据模型（SQLite，五表）

- `models`（模型，含 `current_version_id`）
- `versions`（快照节点，`parent_id` 构成版本树 / DAG）
- `sessions`（会话，含 `summary` 短期记忆摘要、`active_version_id`）
- `messages`（消息 + 动作）
- `memories`（模型级长期记忆）
- `settings`（LLM 配置）

## 关系

- 一个 `model` 拥有多个 `version`（一个 `current_version`，通过 `current_version_id` 指向）。
- 一个 `version` 有且仅有一个 `parent_id`（根版本除外），构成版本树。
- 一个 `model` 拥有多个 `session`；一个 `session` 有一个 `active_version`。
- 一个 `session` 拥有多个 `message`；一个 `message` 可关联一个 `action`。
- 一个 `model` 拥有多个 `memory`（长期记忆，按类型覆盖更新）。

## 已解决的模糊点

- **"快照" vs "模型记录"**：快照 = 场景时刻的结构化描述（可版本化）；模型记录 = 持久化的可编辑资产。二者层级不同，禁止混用术语。
- **"AI 是否直接写代码/操作 DOM"**：明确为**否**。AI 只输出确定性动作 JSON，由服务端 `actions.mjs` 深拷贝快照后按白名单执行，规避 LLM 生成不可控代码。
- **LLM 关闭 thinking**：DeepSeek V4 系列在服务端默认 `thinking:{type:'disabled'}`，防止 reasoning 耗尽 token 导致 response 为空；切换模型时保持或相应调整。

---

> TODO（待用户补充/核对）：以上为初始化时根据 README / docs 提取的技术概念初稿。请逐节核对是否符合你对术语的定义，如有新增术语或需要调整关系的表述，在对应段落补充。
