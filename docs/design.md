# NEXUS Forge · AI 对话式 Three.js 建模工坊 —— 架构设计

> 目标：用户与 LLM 对话，AI 直接操作网页实时构建/修改 Three.js 3D 模型；多轮对话、新会话延续；模型 CRUD 管理；每次操作生成版本快照，支持溯源、回滚、从任意快照分支；全量真实数据（SQLite），零 mock；赛博朋克科技风 UI。

## 1. 总体架构

```
┌────────────────────────────────────────────────────────────┐
│  Client（Vite + Vue 3 + Three.js）                           │
│  ├─ 模型管理视图（CRUD、缩略图、搜索）                        │
│  ├─ 3D 编辑器视图（Three.js 渲染场景快照 + 场景树 + 属性）      │
│  ├─ 会话面板（多会话切换/新建，聊天消息流，动作步骤动画回放）    │
│  ├─ 版本分支图（SVG DAG：点节点=回滚/分支）                   │
│  └─ 设置面板（API Key / BaseURL / 模型名，存服务端）           │
└────────────────────────┬───────────────────────────────────┘
                         │ REST (JSON)
┌────────────────────────▼───────────────────────────────────┐
│  Server（Node + Express + better-sqlite3，单端口 8787）       │
│  ├─ db.mjs        SQLite：models/versions/sessions/messages/ │
│  │                 memories/settings 表                      │
│  ├─ actions.mjs   场景动作解释器：确定性快照变更（可回放）      │
│  ├─ agent.mjs     Agent 编排：短期记忆(窗口+摘要压缩)/长期    │
│  │                 记忆(事实库召回)/多轮执行循环               │
│  ├─ llm.mjs       OpenAI-compatible LLM 客户端(DeepSeek/     │
│  │                 Kimi/千问)，V4 系列关闭 thinking           │
│  └─ index.mjs     Express 路由 + 托管 client/dist            │
└─────────────────────────────────────────────────────────────┘
```

核心思想（承接 ui-agent-demo 调研结论）：
- **3D 场景快照即"Agent 可操作的页面"**：LLM 不生成代码、不直接操作 DOM，而是读取结构化场景快照（语义化的物体/材质/变换列表），输出结构化动作指令。前端对快照做确定性渲染——这正是 KiKi/InterfaceMode 调研中"能调接口就不猜页面"的 3D 版落地，代码不可控、难版本化的问题被根除。
- **快照不可变 + 版本树**：每次变更动作产生一个新版本节点（parent 指针构成 DAG）。回滚 = 切换 current_version；分支 = 从任意祖先版本继续编辑。每步操作可追溯（版本记录 action 与前后快照）。
- **会话记忆双层**：短期记忆（本会话消息，滑动窗口 + 摘要压缩合并）；长期记忆（模型级事实库，结构化 kind+content，同类型覆盖更新，新会话按需召回拼入 System Prompt）——采用阿里云 Agent 记忆机制/LangGraph checkpointer 的成熟范式。

## 2. 数据模型（SQLite）

```sql
models(
  id TEXT PK,                 -- 短 uuid
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  thumbnail TEXT DEFAULT '',  -- dataURL，前端 canvas 截图上传（真实数据）
  current_version_id TEXT,    -- 当前指向的版本（回滚/分支后更新）
  created_at INTEGER, updated_at INTEGER)

versions(
  id TEXT PK,                 -- 短 uuid
  model_id TEXT NOT NULL REFERENCES models(id),
  parent_id TEXT,             -- NULL=根版本（空场景）；前驱节点
  snapshot TEXT NOT NULL,     -- 完整场景快照 JSON（不可变）
  action TEXT,                -- 产生本版本的动作 JSON {op, params, result}（根为 null）
  label TEXT DEFAULT '',      -- 模型生成的描述
  created_at INTEGER,
  UNIQUE(model_id, id))

sessions(
  id TEXT PK,
  model_id TEXT NOT NULL,
  title TEXT DEFAULT '新会话',
  summary TEXT DEFAULT '',    -- 短期记忆压缩摘要（跨轮存活）
  active_version_id TEXT,     -- 会话当前操作版本（切模型/新会话时=模型 current_version）
  created_at INTEGER, updated_at INTEGER)

messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,         -- user | assistant | action | system
  content TEXT NOT NULL,
  version_id TEXT,            -- action 消息关联的版本
  meta TEXT DEFAULT '{}',     -- {op, ref, actionText, error}
  created_at INTEGER)

memories(                     -- 模型级长期记忆（跨会话）
  id INTEGER PK AUTOINCREMENT,
  model_id TEXT NOT NULL,
  kind TEXT NOT NULL,         -- 设计意图 / 偏好 / 约定 / 进度
  content TEXT NOT NULL,
  noted_at TEXT,
  UNIQUE(model_id, kind))     -- 同类型覆盖更新

settings(key TEXT PK, value TEXT)  -- llm_base_url / llm_api_key / llm_model / llm_provider
```

- 版本删除：不允许删除非叶版本（破坏 DAG 溯源）；仅允许删除整模型（级联）。
- 根版本：模型创建时自动生成空场景快照版本。
- 时间戳统一 INTEGER ms。

## 3. 场景快照协议（LLM 与渲染共用的真相源）

```json
{
  "scene": { "background": "#0b0e13", "ground": { "visible": true, "grid": true, "size": 20, "color": "#1a202b" } },
  "objects": [
    {
      "id": "o1", "type": "object", "kind": "box",
      "name": "主体",
      "params": { "width": 2, "height": 2, "depth": 2, "widthSegments": 1, "heightSegments": 1, "depthSegments": 1 },
      "material": { "color": "#ff2e88", "metalness": 0.3, "roughness": 0.4,
                    "emissive": "#000000", "emissiveIntensity": 0,
                    "opacity": 1, "transparent": false, "wireframe": false },
      "transform": { "position": [0,1,0], "rotation": [0,0,0], "scale": [1,1,1], "visible": true }
    }
  ]
}
```

kind 枚举（type=object）：`box/sphere/cylinder/cone/torus/plane/text/group/light/ambient-light/directional-light/point-light`
- text 额外 params：`{ text, size, depth, font: 'helvetiker' }`（客户端用 three 内置字体 json）
- light 类：忽略 material，transform.position 为光源位置，params 含 color/intensity/distance
- group：无 params，含 children（objects 递归）
- 每个 object 的完整语义约束写进 System Prompt 与 actions.mjs（见 api.md 动作表）

## 4. 版本分支语义

- `versions.parent_id` 链构成 DAG（每个节点至多一个父 → 森林中的树，分支 = 多子节点）。
- **回滚（rollback）**：`PATCH /api/models/:id/current-version {version_id}` → 更新模型 current_version_id；前端重新加载该快照渲染。后续 AI 操作在会话的 active_version_id 上继续，产生新子节点挂在回滚版本下。
- **分支（branch）**：`POST /api/models/:id/versions/branch {from_version_id, label}` → 等值快照新节点（父=from），模型 current 指向它，返回新节点。分支后继续对话 = 在分支上迭代。
- 版本图 = 展平 model 全部 versions，按 parent 画边。

## 5. Agent 编排（server/src/agent.mjs）

单轮对话 `POST /api/sessions/:id/chat {content}`：

1. 落库 user 消息；检查模型 current_version / 会话 active_version（会话可指向特定版本）。
2. 组装 messages：
   - system：角色（NEXUS Forge 场景建模 Agent）、动作协议（api.md 第 4 节动作表）、输出约束（单 JSON）、危险操作规则（model.delete 先问用户）、审美建议（面向中文用户，参数化建模审美：色彩搭配、对称、比例）。
   - 【模型状态摘要 + 完整场景快照 JSON（截断 ~6000 字符）】作为一条 system 或 user 注入。
   - 长期记忆召回：`memory recall` → 拼接 `【长期记忆】kind: content...`。
   - 短期记忆窗口：最近 8 轮消息原文；更早的折叠进会话 summary（摘要合并，见下）。
3. LLM 返回单动作 JSON → `actions.mjs` 解释器执行：
   - 变更类动作：深拷贝快照 → 变更 → 插入新 version 节点（parent=会话 active_version 或最后产生的版本）→ 更新会话 active_version_id / 模型 current_version_id → 插 action 消息。
   - 查询/纯文本类（snapshot/list/help/message）：不产生版本。
   - `done/ask/error`：终态。
4. 结果回传模型 → 循环（MAX_STEPS=15 兜底），每步把上一步结果拼入下轮 user。
5. 终态后：将本轮对话执行 `extractMemories`（LLM 结构化抽取：设计意图/偏好/约定/进度，无则空）upsert 进 memories（覆盖式）；若会话消息数超窗口，压缩早期消息进 summary（带旧摘要合并，≤400 字）。
6. 响应体：`{steps:[{action, versionId, message, snapshot?}], final:{content}, session:{summary}, model:{id,name,current_version_id}}`，前端按 steps 播放高亮动画。

LLM 调用要点（llm.mjs）：
- OpenAI-compatible `POST {base_url}/chat/completions`，Bearer key。
- `temperature: 0.0`，`response_format:{type:'json_object'}`，`max_tokens: 4096`。
- 模型名匹配 `/v4/i` 时显式 `thinking:{type:'disabled'}`（防 reasoning 耗尽 token）。
- 错误分级：401（Key 无效）/429（限流）/网络（提示检查 base_url 与网络）。

## 6. 安全与兜底

- `model.delete` 动作 → 返回 ask 终态要求用户确认，前端弹确认后调用 REST 执行；AI 不静默删模型。
- 动作白名单校验：未知 op / 非法 id / 非法参数一律返回 error 动作（不崩溃）。
- 所有写入事务化（better-sqlite3 transaction）。

## 7. 前端视图与交互（见 ui-spec.md 视觉规范）

- 模型管理视图：左列表（卡片+缩略图+搜索+新建/重命名/删除）+ 统计。
- 编辑器视图：中央 Three.js 视口（OrbitControls、网格地面、雾、自动旋转开关、重置视角、截图下载）；左侧场景树（物体列表，选中高亮 + 属性编辑 + 删除/复制）；右侧会话面板（会话下拉/新建会话、消息流、动作步骤动画、输入框、推荐指令 chips）；底部折叠版本图面板（SVG DAG，节点 hover 显示 label/时间，点击=回滚或从此分支）。
- 设置面板：LLM BaseURL / API Key / 模型名 + 连接测试。
- 视口底部一键"回到当前版本"（从分支探索回到 active）。