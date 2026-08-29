# NEXUS Forge 后端 —— 自测报告（SMOKE）

> 本报告为**真实启动服务后的实测记录**，所有响应均为实际运行输出摘录，非模拟/编造。
> 环境：Windows · Node v22.23.2 · npm 10.9.8 · better-sqlite3 11.10.0 · express 4.22.2
> 测试方式：`cd server && npm start` 启动（端口 8787）后，用 UTF-8 HTTP 客户端（node fetch，等价 curl 序列）执行；
> Windows PowerShell 控制台为 GBK 显示，中文会乱码，故直接以 UTF-8 客户端核验中文数据无损存取。

## 0. 启动

```
node src/index.mjs
=================================================
  NEXUS Forge 后端服务已启动
  监听端口: 8787
  API Base: http://localhost:8787/api
  数据库:   server/data/three-forge.db
=================================================
```

首启空库：`GET /api/models` → `[]`（零 mock，全部数据由 POST 真实创建）。

## 1. 创建模型 → 根版本自动生成

```
POST /api/models  {"name":"自测模型","description":"冒烟验证模型"}
→ {"id":"m_7ac2bf1aee6e","name":"自测模型","description":"冒烟验证模型","thumbnail":"",
   "current_version_id":"v_d8079e50decc","created_at":1787973772639,"updated_at":1787973772639,
   "version_count":1,"message_count":0}
```
✅ 创建成功，自动生成根版本并指向 current；中文无损。

## 2. 根版本存在（parent=null，空场景快照）

```
GET /api/models/m_7ac2bf1aee6e/versions
→ [{"id":"v_d8079e50decc","model_id":"m_7ac2bf1aee6e","parent_id":null,"label":"初始空场景","action":null,...}]

GET /api/models/m_7ac2bf1aee6e/versions/v_d8079e50decc
→ snapshot = {"scene":{"background":"#07090d","ground":{"visible":true,"grid":true,"size":20,"color":"#0e2f38"}},"objects":[]}
```
✅ 根版本 parent 为空、快照为契约约定的默认空场景。

## 3. 分支（branch）

```
POST /api/models/m_7ac2bf1aee6e/versions/branch  {"from_version_id":"v_d8079e50decc","label":"自测分支"}
→ {"id":"v_1bfd197f3ab8","model_id":"m_7ac2bf1aee6e","parent_id":"v_d8079e50decc",
   "snapshot":{...与根等值...},"action":null,"label":"自测分支",...}

GET /api/models/m_7ac2bf1aee6e  →  current_version_id = "v_1bfd197f3ab8"
```
✅ 分支节点 parent=根、快照等值拷贝、模型 current 指向新节点。

## 4. 回滚 current-version

```
PATCH /api/models/m_7ac2bf1aee6e/current-version  {"version_id":"v_d8079e50decc"}
→ {"ok":true,"current_version_id":"v_d8079e50decc"}
```
✅ 回滚到根版本，校验版本归属通过。

## 5. 会话：创建 / 重命名 / 删除 / attach-version

```
POST /api/sessions  {"model_id":"m_7ac2bf1aee6e","title":"自测会话"}
→ {"id":"s_73951b36fc61",...,"active_version_id":"v_d8079e50decc","message_count":0}
   （active_version_id = 模型 current_version_id  ✓）

PATCH /api/sessions/s_73951b36fc61  {"title":"自测会话·改名"}
→ {"id":"s_73951b36fc61","title":"自测会话·改名",...}

GET /api/models/m_7ac2bf1aee6e/sessions
→ [{"id":"s_73951b36fc61",...,"title":"自测会话·改名","summary":"","active_version_id":"v_d8079e50decc","message_count":0}]

POST /api/sessions/s_xxx/attach-version  {"version_id":"v_xxx(root)"}   → {"ok":true}
（会话 active 由分支 v_9a13d13874a6 迁移至根 v_d0b585bb0036，经列表端点核验 ✓）
POST /api/sessions/s_xxx/attach-version  {"version_id":"v_not_exist"}   → 404 {"error":"版本不存在或不属于该会话所属模型"}

DELETE /api/sessions/s_xxx  → {"ok":true}
```
✅ 会话创建 active 跟随模型 current；重命名/列表/删除/attach-version 及非法版本 404 校验均通过。

## 6. settings 存取（默认值 / 打码 / 清除）

```
GET /api/settings
→ {"llm_base_url":"https://api.deepseek.com","llm_api_key":"","llm_model":"deepseek-v4-flash","llm_provider":""}

PATCH /api/settings  {"llm_api_key":"sk-test-1234567890abcdef"}   → {"ok":true}
GET /api/settings
→ {"llm_base_url":"https://api.deepseek.com","llm_api_key":"sk-***cdef","llm_model":"deepseek-v4-flash","llm_provider":""}

PATCH /api/settings  {"llm_api_key":""}                          → {"ok":true}
GET /api/settings    →  llm_api_key = ""
```
✅ 默认值正确；key 打码 `sk-***cdef`；空串=清除。`POST /api/settings/test`（无 key）→ `400 {"error":"api_key_missing"}`。

## 7. chat 无 Key 错误路径（LLM 真实调用留待用户填 key）

```
POST /api/sessions/s_73951b36fc61/chat  {"content":"创建一个红色的球体"}
→ HTTP 200
{
  "steps": [],
  "final": null,
  "session": {"id":"s_73951b36fc61","summary":"","active_version_id":"v_d8079e50decc"},
  "model":   {"id":"m_7ac2bf1aee6e","name":"自测模型","current_version_id":"v_d8079e50decc"},
  "error":   {"code":"api_key_missing","message":"尚未配置 LLM API Key，请先在「设置」中填写 API Key 后重试。"}
}

GET /api/sessions/s_73951b36fc61/messages
→ [{"id":2,"role":"user","content":"创建一个红色的球体","version_id":null,"meta":{},"created_at":1787973772825}]
```
✅ 未配置 API Key 时 chat 返回结构化错误 `api_key_missing` + 中文友好文案（HTTP 200，符合契约
   error≠null 时 final 为空的约定）；user 消息已落库、可正常读取。

## 8. 导出与清理

```
GET /api/models/m_xxx/export
→ {"model":{...,"name":"补充测试模型"},"versions":[...2 条...],"sessions":[...1 条...]}

DELETE /api/models/m_xxx          → {"ok":true}   （级联删版本/会话/消息/记忆）
GET /api/models                   → []
```
✅ export 返回 {model, versions, sessions}；删除模型级联清理后列表为空。

## 结果

| 项 | 结果 |
|---|---|
| npm install / 服务启动 | ✅ 无异常（本沙箱环境须 `--ignore-scripts` + 手动补 better-sqlite3 预编译二进制；正常环境 `npm install` 即可） |
| 模型 CRUD / 根版本 | ✅ |
| 分支 / 回滚 current-version | ✅ |
| 会话（创建/重命名/删除/attach-version） | ✅ |
| settings 默认/打码/清除 | ✅ |
| chat 无 key 报错文案 | ✅ `api_key_missing` +“尚未配置 LLM API Key…” |
| 中文数据完整性 | ✅ 全链路 UTF-8 无损 |
| 汇总 | **全部端点 PASS**；LLM 真实调用未执行（无 key），待配置后验证多轮编排/版本链/记忆抽取 |