# NEXUS FORGE · AI 对话式 Three.js 建模工坊

> 与 LLM 直接对话，AI 实时操作网页构建 / 修改 Three.js 3D 模型。多轮对话修改、新会话延续、模型增删改查、每一步操作快照溯源、一键回滚、从任意版本分支继续迭代——每个模型一张历史进度分支图。赛博朋克科技风界面。

**技术栈**：Vue 3 + Three.js（前端）· Node + Express + better-sqlite3（后端，单文件数据库）· DeepSeek（OpenAI-compatible，可无缝换 Kimi / 千问）。**全量真实数据，零 mock。**

---

## ✨ 特性

| 能力 | 说明 |
|---|---|
| 💬 对话建模 | AI 读取 3D 场景快照（结构化场景图），输出动作指令，服务端**确定性执行**并即时渲染——「能调接口就不猜页面」范式（承接 KiKi 界面模式调研）。AI 不生成不可控代码，而是操作可版本化的参数化场景图 |
| 🤖 Agent 智能体(DSH) | 接入 DeepSeek Harness 作为 Agent 主干：模型通过**工具调用循环**驱动场景动作，能自我纠错（参数被拒自动修正）、感知当前场景（快照注入）、一次对话分多步构建复杂场景；会话记忆与上下文理解较直连 LLM 明显更强，可扩展 MCP 联网检索。**播放时空版本图实时插节点**：每执行一步即时落新版本节点并高亮，时间线随回合生长 |
| 🔁 多轮修改 | 同一会话持续对话迭代；新开会话继续修改同一模型 |
| 🧠 会话记忆（双层） | 短期记忆：最近 8 轮滑动窗口 + 早期会话摘要压缩（合并式，不丢关键约束）；长期记忆：模型级结构化事实库（设计意图 / 偏好 / 约定 / 进度），跨会话按需召回拼入 Prompt，同类型覆盖更新 |
| 🗂 模型管理 | 增删改查、缩略图（canvas 实时截图）、导出 JSON 备份、搜索 |
| 🕘 快照溯源 | 每次变更动作 = 一个新版本节点，记录动作与前后完整快照，全程可追溯 |
| ↩️ 回滚 / 分支 | 版本分支图（DAG）一键回滚到任意版本、从任意快照分支继续修改 |
| 🖥 赛博朋克 UI | 完整 design token 体系（深空黑底 + 霓虹青 + 品红 + 网格线），反 AI slop 禁令约束，图标全部 inline SVG |
| 🎨 预设材质库 | 内置 ambientCG（CC0 免署名）材质索引，8 大分类一键下载即用（运行时拉取，离线复用），实时应用到选中物体 |
| 🔗 URL 路由 | 轻量 hash 路由：`/#/` 模型库、`/#/model/:id` 按模型唯一 id 直达编辑器、`/#/settings` 设置；可分享/刷新保持，无效 id 自动回列表 |

---

## 🚀 快速启动

### 方式一：一键启动（Windows）

双击根目录 `start.bat`（并行启动前后端；依赖未安装时请先完成下方 `npm install`）。

### 方式二：手动分步

```bash
# 后端（端口 8787）
cd server
npm install
npm start

# 前端（端口 5173，开发模式；生产由后端同源托管 client/dist）
cd client
npm install
npm run dev
# 浏览器打开 http://localhost:5173
```

生产模式：`cd client && npm run build` 生成 `client/dist`，后端会自动托管，直接访问 `http://localhost:8787`。

### 首次使用

1. 点击右上角「设置」。
2. 填入 DeepSeek API Key（默认模型 `deepseek-v4-flash`，BaseURL `https://api.deepseek.com`，均可修改）。
3. 点「连接测试」验证通过后，即可对话建模。

> 兼容任意 OpenAI-compatible 接口：修改 BaseURL / 模型名即可对接 Kimi、千问等（多供应商适配）。
> **Agent 模式（可选）**：默认走轻量的单动作规划（`agent.mjs`）；将设置项 `agent_mode` 设为 `dsh`（或后端启动环境变量 `DSH_AGENT=1`）即切换为 DeepSeek Harness 驱动的工具循环 Agent（更强记忆 / 纠错 / 场景理解，单步稍慢）。回退路径始终保留。
> ⚠️ DeepSeek V4 系列已默认在服务端关闭 thinking（`thinking:{type:'disabled'}`），防止 reasoning 耗尽 token 导致 response 为空——切换模型时注意保持该配置或相应调整。

---

## 🧩 工作原理：快照 → 动作 → 版本

```
用户自然语言
   ↓
① 上下文组装  System Prompt(角色/动作协议) + 当前场景快照 + 长期记忆 + 最近8轮窗口
   ↓
② LLM 规划    输出单个动作 JSON {op, params, message}
   ↓
③ 确定性执行  actions.mjs 对快照深拷贝 → 按动作白名单变更 → 生成新版本节点
   ↓
④ 反馈闭环    新快照/执行结果回传模型 → 继续规划（≤15 步）→ done/ask/error 终态
   ↓
⑤ 记忆沉淀    抽取 设计意图/偏好/约定/进度 → upsert 长期记忆；旧轮次折叠进摘要
```

> **Agent 引擎说明**：默认模式为「单动作 JSON 规划」；切换 `agent_mode='dsh'` 后，模型改为通过 DSH 的**工具循环**驱动场景动作——可一次对话连续多次调用 `scene_*` 工具（多版本成链）、对非法参数自我纠错、感知已有场景后精准修改，并支持 `done / ask / error` 终态与危险动作转人工确认。

- **场景快照即「Agent 可操作的页面」**：LLM 不写代码、不直接操作 DOM，而是对结构化场景图（物体/材质/变换/层级）下发指令。这带来可控、可版本化、可回放三大优势，彻底规避 LLM 生成代码不可控的问题。
- **不可变快照 + 版本树**：每次变更产生一个带 `parent_id` 的新版本节点（构成 DAG）。回滚 = 切换 `current_version`；分支 = 从任意祖先版本继续。
- **动作协议**：`obj.add / obj.modify / obj.duplicate / obj.delete / obj.set_visible / scene.* / model.*` + 查询类（`snapshot/list`）+ 终态（`done/ask/error`）。危险操作（如 `model.delete`）强制转 `ask` 请求用户确认，AI 绝不静默删除。

---

## 📁 目录结构

```
three-forge/
├─ server/                     # 后端（Express + better-sqlite3）
│  ├─ src/index.mjs            # 路由 + 生产托管 dist + 统一错误处理
│  ├─ src/db.mjs               # SQLite 建表 + DAO（五表 + 事务）
│  ├─ src/actions.mjs          # 场景动作解释器（确定性快照变更）
│  ├─ src/agent.mjs            # Agent 多轮编排（记忆/摘要/版本链，回退基准）
│  ├─ src/agent-dsh.mjs        # DSH Agent 旁路（chatDsh，同契约）
│  ├─ src/dsh-chat.mjs         # DSH 会话编排（runDshChat）
│  ├─ src/dsh-runtime.mjs      # DSH(DeepSeek Harness) 运行时封装
│  ├─ src/dsh-scene-tools.mjs  # OPS 映射为 DSH 场景工具 + 版本回写
│  ├─ src/dsh-worker.mjs       # DSH 运行隔离子进程入口
│  ├─ src/dsh-worker-client.mjs# 主进程 worker 客户端（IPC multiplexing）
│  ├─ src/dsh-boot.cordis.yml  # DSH 底座配置（空根占位 / lean 最小底座）
│  ├─ src/templates.mjs        # 参数化品类模板（动作序列 + 占位）
│  ├─ src/preset-textures.mjs  # 预设材质库（ambientCG CC0 运行时下载）
│  ├─ src/llm.mjs              # OpenAI-compatible 客户端（V4 关 thinking）
│  ├─ src/prompts.mjs          # System Prompt / 快照序列化 / 记忆抽取 / 摘要压缩
│  ├─ data/                    # SQLite 数据库 + assets/ 资产文件（gitignore，运行时生成）
│  └─ README.md / SMOKE.md
├─ client/                     # 前端（Vite + Vue3 + Three.js）
│  ├─ src/views/               # ModelsView / EditorView / SettingsView
│  ├─ src/components/          # ChatPanel / ThreeSceneView / SceneTree /
│  │                           # ObjectProps / VersionGraph / Modal / Icon
│  ├─ src/three/rebuild.js     # 快照 → Three.js 场景重建（全部 kind）
│  ├─ src/styles/tokens.css    # 赛博朋克 design token 体系
│  ├─ src/api.js               # 按契约对齐的 REST 封装
│  └─ src/stores.js            # 轻量响应式 store
├─ scripts/                    # smoke.ps1 / verify-actions.mjs / cdp-shot.mjs
└─ docs/                       # design / api / ui-spec / VERIFICATION / screenshots
```

---

## 🧬 数据模型（SQLite）

`models`（模型，含 `current_version_id`）、`versions`（快照节点，`parent_id` 构成版本树）、`sessions`（会话，含 `summary` 短期记忆摘要、`active_version_id`）、`messages`（消息 + 动作）、`memories`（模型级长期记忆）、`settings`（LLM 配置）、`assets`（GLB/OBJ/贴图资产元数据，文件本体在 `server/data/assets/`）。

---

## 📚 文档

- [`docs/design.md`](docs/design.md) — 架构设计与数据模型 / 快照协议 / 版本分支语义 / Agent 编排
- [`docs/api.md`](docs/api.md) — REST API 契约（前后端对接唯一依据）
- [`docs/ui-spec.md`](docs/ui-spec.md) — 赛博朋克 UI 规范（Design Tokens + 反 AI slop 禁令）
- [`docs/VERIFICATION.md`](docs/VERIFICATION.md) — 联调验证报告（真实执行结论 + 修复记录）
- [`docs/screenshots/`](docs/screenshots/) — 界面评审截图

### 界面预览

| 模型库 | 3D 编辑器 |
|---|---|
| ![models](docs/screenshots/models-view.png) | ![editor](docs/screenshots/editor-view.png) |

---

## 🧪 测试与验证

```bash
# 动作解释器全动作集断言（43 项，不需 LLM）
node scripts/verify-actions.mjs

# 后端 API 冒烟（服务需在 8787 运行）
pwsh scripts/smoke.ps1

# 截图评审脚本（需 Chrome CDP）
node scripts/cdp-shot.mjs <debugPort> <output.png> <clickSelector>
```

具体验证过程与结论见 [`docs/VERIFICATION.md`](docs/VERIFICATION.md)。最近一次全链路联调测试（2026-08-31）覆盖资产上传/下载、动作通道、品类模板、预设材质库与前端构建/渲染，A-G 矩阵全部通过。

---

## 🗺 Roadmap

- [x] 对话建模 / 多轮修改 / 新会话延续
- [x] 模型 CRUD / 缩略图 / 导出备份
- [x] 快照溯源 / 回滚 / 版本分支图 / 分支续改
- [x] 双层会话记忆 + 赛博朋克 UI
- [x] DeepSeek Harness (DSH) Agent 接入（工具循环 / 自我纠错 / 场景理解增强）
- [x] MCP 联网检索 & 知识扩展（AI 主动联网；可插拔：设置面板管理 mcp_servers，enabled 动态上线/下线，实测真实调用通过）
- [x] GLB/OBJ 导入 & 参数化品类模板（上传二进制资产即成为可版本化动作；一键套用品类模板生成版本链；AI 可摆放已导入资产）
- [x] 材质贴图上传 & 实时属性编辑（上传贴图引用到材质；属性面板滑杆/取色器实时编辑材质与形状参数，每步落版本可回滚）
- [ ] 多模型供应商路由 / 向量检索长期记忆（规模化后）

---

## ⚙️ 环境要求

Node.js ≥ 22；现代浏览器（支持 WebGL 的 Chrome / Edge / Firefox）。

## 📄 License

MIT
