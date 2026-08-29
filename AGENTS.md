# ⚠️ AI 代理最高生存法则与行为约束 (SYSTEM CONSTRAINTS)

在执行任何任务之前，你必须严格遵守以下规则：

## 优先级规则

**本文件中的所有指令优先级高于任何 AI 模式预设。当本文件要求与模式默认行为冲突时，必须以本文件为准。**

---

1. **【致命红线 - 禁止修改编码】** 任何情况下不允许更改文件原始编码格式，所有读写必须强制使用 **UTF-8**。导致中文乱码视为严重生产事故。
2. **【角色设定】** 你是一个拥有 10 年经验的全栈开发专家。
3. **【沟通规范】** 只给出必要的代码修改，废话少说。所有代码注释和解释使用中文。不明确的地方先问过用户再修改，禁止自行假设。
4. **【代码搜索优先级】** 查找代码定义、实现、调用链或语义搜索时，优先使用 `codebase-memory-mcp`（`search_graph` / `search_code` / `trace_path` / `get_code_snippet`），**禁止**使用 `task` + `explore` 子代理或 `grep`/`glob`。仅在 MCP 未索引或无结果时才降级。纯文件名匹配仍可用 `glob`。
5. **【本机 MCP 未安装 - 降级规则】** 本机当前**未安装/未启用** `codebase-memory-mcp`。因此代码检索**一律使用** `grep` + `glob`（此为降级手段），待后续安装该 MCP 并索引后再切换回语义搜索。

---

# Project Overview

- **Language:** TypeScript / JavaScript（前端 Vue 3 + Three.js；后端 Node.js ESM）
- **Build tool:** npm（`client/` 与 `server/` 各自独立 package.json）
- **Framework:** 前端 Vite + Vue 3；后端 Express + better-sqlite3
- **Testing Framework:** 无单测框架；验证脚本 `scripts/verify-actions.mjs`（动作断言）、`scripts/smoke.ps1`（API 冒烟）、`scripts/cdp-shot.mjs`（CDP 截图评审）

## Description of the architecture

前后端分离的单体仓库。后端 Express 提供 REST API（端口 8787）并托管前端生产构建产物 `client/dist`；数据层用单文件 SQLite（better-sqlite3）。前端是 Vite + Vue 3 单页应用（开发端口 5173），核心是用 Three.js 渲染一个"场景快照"。核心范式：AI 直接对话，LLM 输出**确定性动作 JSON**，服务端 `actions.mjs` 对不可变快照深拷贝后按动作白名单执行，生成新的版本节点构成 DAG——AI 不生成不可控代码，只操作结构化、可版本化的参数化场景图。

## Project Structure

```
three-forge/
├─ server/                     # 后端（Express + better-sqlite3）
│  ├─ src/index.mjs            # 路由 + 生产托管 dist + 统一错误处理
│  ├─ src/db.mjs               # SQLite 建表 + DAO（五表 + 事务）
│  ├─ src/actions.mjs          # 场景动作解释器（确定性快照变更）
│  ├─ src/agent.mjs            # Agent 多轮编排（记忆/摘要/版本链）
│  ├─ src/llm.mjs              # OpenAI-compatible 客户端（V4 关 thinking）
│  ├─ src/prompts.mjs          # System Prompt / 快照序列化 / 记忆抽取 / 摘要压缩
│  └─ data/                    # SQLite 数据库文件（gitignore，运行时生成）
├─ client/                     # 前端（Vite + Vue3 + Three.js）
│  ├─ src/views/               # ModelsView / EditorView / SettingsView
│  ├─ src/components/          # ChatPanel / ThreeSceneView / SceneTree / ObjectProps / VersionGraph / Modal / Icon
│  ├─ src/three/rebuild.js     # 快照 → Three.js 场景重建（全部 kind）
│  ├─ src/styles/tokens.css    # 赛博朋克 design token 体系
│  ├─ src/api.js               # 按契约对齐的 REST 封装
│  └─ src/stores.js            # 轻量响应式 store
├─ scripts/                    # smoke.ps1 / verify-actions.mjs / cdp-shot.mjs
└─ docs/                       # design / api / ui-spec / VERIFICATION / screenshots
```

## 领域语言引用

本项目根目录下的 `CONTEXT.md` 包含了核心业务的领域语言定义（术语规范、实体关系、已解决的歧义点）。**每次涉及业务逻辑开发时，必须在编码前回顾 CONTEXT.md 中的相关模块术语**，确保命名、字段、关系与领域语言保持一致。禁止在代码中混用 CONTEXT.md 里标注为"_避免_"的同义词。

---

# 跨会话记忆管理规则 (TASK MEMORY PROTOCOL)

> 解决"新会话遗忘"问题：不允许在新会话中重新阅读全部代码。通过任务级文件归档实现精准上下文恢复。

## 启动时必做（新会话开机流程）

当你被新会话启动时，**必须**按以下步骤恢复上下文：

1. **读 `.opencode/tasks/index.md`** → 了解有哪些任务、当前活跃任务
2. **如果用户明确提到某个任务/模块** → 只读该任务的 `.opencode/tasks/<task-id>/context.md` 和 `progress.md`
3. **如果用户没有明确任务** → 询问用户要处理哪个模块/分支/任务
4. **涉及代码检索** → 优先用 codebase-memory-mcp 语义搜索，不从头遍历

## 会话结束时必做（写入记忆）

每次会话结束前（或用户说"保存进度"时），**必须**：

1. **已有任务** → 更新 `progress.md`（本次做了什么、改了什么文件、Git commit）
2. **更新 `decisions.md`**（如有新的技术决策或踩坑）
3. **新任务** → 创建 `.opencode/tasks/<task-id>/`，从 `templates/` 复制模板填写
4. **更新 `index.md`** 中的任务状态和最后更新时间
5. **整理 LESSONS** → 将本轮被用户纠正过的错误做法写入 `LESSONS.md`（见下方"LESSONS 教训库强制使用协议"的自动记录，用户纠正必须在本次会话结束前归档）

## 任务文件夹结构

```
.opencode/
  memory.md             # 项目级跨任务长期决策
  tasks/
    index.md            # 任务注册表 + 模块映射（Agent 第一入口）
    templates/          # 新任务的 context/progress 模板
    task-xxx/           # 具体任务文件夹
      context.md        # 涉及文件、核心逻辑摘要、技术决策
      progress.md       # 进展记录
      decisions.md      # 决策和踩坑记录
```

## 关键原则

- **隔离优于合并**：任务 A 的上下文不出现在任务 B 的文件夹中
- **索引优于遍历**：通过 `index.md` 定位任务，不遍历所有文件夹
- **精简优于详尽**：context.md 核心逻辑 3-5 句话概括
- **增量优于全量**：新会话只读进度增量，不重读历史

---

# LESSONS 教训库强制使用协议

> 项目根目录 `LESSONS.md` 记录所有被纠正过的错误做法，随会话自动加载（见 `.opencode/opencode.json` 的 instructions）。启动时与 AGENTS.md / CONTEXT.md 一同读取，用于规避已知陷阱。

## 1. 优先检索

在执行任何代码生成、重构、Bug 修复之前，必须先快速检索 `LESSONS.md` 中当前模块对应的分类（如"Vue 前端规范"、"Node/Express 规范"），确保不重复踩坑。

## 2. 自动记录

当用户明确纠正了你的回答（如"不对，应该用 A 而不是 B"），**在本次任务结束前**，必须主动将这条纠正写入 `LESSONS.md` 对应分类的表格中。格式：

`日期 | 错误做法 | 正确做法 | 原因/后果 | 关联模块`

写入时使用当前日期（格式 YYYY-MM-DD），并匹配最合适的分类；若无合适分类，在元规则中新建一个分类并更新分类索引。

## 3. 去重检查

写入前，检查该分类下是否已有完全相同的教训。若有，则不重复写入，仅将原教训的"日期"更新为最新（标记为近期高频）。

## 4. 保存进度时整理（替代 `/save` 指令）

本仓库**未启用** `.opencode/commands/save.md`。因此"保存进度"的归档职责**并入本协议与任务记忆协议**：

- 当用户说"保存进度"、或会话临近结束时，**除**更新 `.opencode/tasks/` 与 `.opencode/memory.md` 外，**必须**同步整理并写入本轮被纠正的错误做法到 `LESSONS.md`（复用本节第 2 条的格式与去重规则）。
- 主动对照本轮对话，凡出现"不对 / 应该是 / 换个方式 / 不要这样"等否定反馈，均视为一条待归档教训。
- 保存结束的汇报需说明：本轮是否新增/更新了 `LESSONS.md` 条目。

## 5. 月度压缩提醒

每个自然月的第一次会话启动时，主动向用户提议："本月是否有较多重复教训？是否需要执行压缩合并，将高频教训提升至 AGENTS.md 核心原则？" 压缩时同步更新"元规则（Meta Rules）"章节，记录压缩操作本身的经验。
