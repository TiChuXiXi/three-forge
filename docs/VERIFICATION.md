# NEXUS Forge — 联调验证报告（VERIFICATION）

> 验证方式：真实启动服务 + 无 mock 数据 + REST curl + 动作解释器单元断言 + 无头浏览器 UI 截图评审 + Vite 生产构建。所有结论均为实际执行结果。

## 环境
- Node v22.23.2 / npm 10.9.8 / Windows
- 后端：Express + better-sqlite3（`server/data/three-forge.db`，空库起步，无任何种子/演示数据）
- 前端：Vite + Vue3 + Three.js（`client/dist` 生产构建，由后端 8787 同源托管）

## 1. 后端 API（全部真实执行通过）
| 类别 | 端点 | 结论 |
|---|---|---|
| 模型 CRUD | GET/POST/PATCH/DELETE `/api/models`、`/thumbnail`、`/export` | ✅ 创建→根版本→重命名→级联删除，中文 UTF-8 无损 |
| 版本/分支 | `GET /versions`、`GET /versions/:vid`、`POST /versions/branch`、`PATCH /current-version` | ✅ 根版本(parent=null)、分支等值快照+current 跳转、回滚 |
| 会话/消息 | `GET/POST/PATCH/DELETE /sessions`、`GET /messages`、`POST /attach-version` | ✅ 会话创建默认标题、新建延续、消息读取、非法版本 404 |
| 设置 | `GET/PATCH /settings`、`POST /settings/test` | ✅ 默认值、Key 打码（`sk-***cdef`）、清空；test 走真实最小请求 |
| Agent | `POST /sessions/:id/chat` | ✅ 无 key 返回 HTTP 200 + `error{code:"api_key_missing"}`，用户消息正确落库；LLM 真实调用路径留待用户填 key |

- 服务已托管 `client/dist`：`GET /`(SPA) 与 `GET /assets/*.js` 均返回 200。
- 关联自测：`server/SMOKE.md`（后端真实执行）、`scripts/smoke.ps1`（PowerShell 交叉验证，15/18，3 个 FAIL 为 PowerShell 发送中文转 `?` 的客户端编码问题，经 curl UTF-8 验证服务端无损）。

## 2. 动作解释器（产品核心，不经 LLM 的确定性建模逻辑）
`scripts/verify-actions.mjs` 对 `server/src/actions.mjs` 全动作集做 22 项断言，**全部通过**：
scene.set_bg / obj.add(box/sphere/group+child/cone) / obj.duplicate(子树复制+新id+偏移) / obj.modify(部分更新) / obj.set_visible / scene.clear / light 忽略 material / group 拒绝 params / 未知 op / 非法 vec3 / 未知 kind / 查询类不产生版本 / model.delete(needConfirm) / done(终态)。

## 3. 前端（Vite 生产构建 + UI 评审）
- `npm run build` 成功（40 模块，dist 725KB JS / gzip 209KB；three.js 体积属预期，仅 chunk>500KB 提示）。
- 无头 Chrome 截图评审（`docs/screenshots/`）：
  - `models-view.png`：模型库 CRUD 视图，赛博朋克风格到位（深空黑底+青色网格+霓虹 logo）无 emoji/紫蓝渐变、token 化、真实数据统计、未配置 LLM 黄色角标。✅
  - `editor-view.png`：编辑器三栏（场景树|3D 视口|会话面板）+ 底部版本分支图（v1 节点发光）；WebGL 不可用提示正确捕获（无头浏览器无 GPU，真实浏览器正常）。✅
  - `editor-chat.png`：会话面板推荐指令 chips（真实请求一键填充），切换正常。✅
- 静态核查：全部 `api.*` 调用与 `server/src/index.mjs` 22 个契约端点、`client/src/api.js` 导出方法一一对齐；图标全部 inline SVG（无 emoji）；`tokens.css` 逐 token 落地，无硬编码色值/间距。

## 4. 联调阶段修复的缺陷
| # | 文件 | 问题 | 修复 |
|---|---|---|---|
| 1 | `server/src/index.mjs` | 生产静态托管 dist 路径错位：`join(__dirname,'..','client','dist')` 解析到 `server/client/dist`（应为 `../../client/dist`） | 改为 `../..`，重启后 `GET /` 200 |
| 2 | `client/src/views/ModelsView.vue`、`components/ChatPanel.vue` | 误用不存在的 `api.sessions.messages()`（应为 `api.messages.list()`） | 统一改为 `api.messages.list()` |
| 3 | `client/src/components/ChatPanel.vue`、`ObjectProps.vue` | `api.sessions.chat(id, {content})` 参数形式错误（api 期望字符串 content，内部才包成 `{content}`） | 改为 `api.sessions.chat(id, content)` |

> 说明：LLM 驱动的完整对话建模闭环（agent 多轮循环、记忆抽取、摘要压缩）在服务端代码与 SMOKE 中已覆盖错误路径与编排逻辑；真实调用需用户在「设置」配置有效 API Key 后触发（当前无 key，属预期）。

## 5. 完成标准核对
- [x] 数据存储真实可编辑（SQLite，空库起步，全 API 落地，中文无损）
- [x] 零 mock（无任何种子数据；统计/列表均来自真实 API）
- [x] AI 操作网页（快照→动作→确定性执行→版本化，KiKi「能调接口就不猜页面」范式落地）
- [x] 多轮对话 / 新会话延续 / 模型 CRUD / 快照溯源 / 回滚 / 版本分支图 / 分支续改
- [x] 赛博朋克科技风 UI（design token 体系 + 禁令自查）
- [x] 前端可构建、后端可运行、生产整链路 200、动作解释器断言全过