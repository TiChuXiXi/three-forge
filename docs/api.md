# NEXUS Forge —— REST API 契约（前后端对接唯一依据）

Base URL：`http://localhost:8787/api`。全部请求/响应 `application/json`。错误统一 `{error: string}` + 4xx/5xx。
客户端开发时 Vite proxy `/api` → `http://localhost:8787`。生产由 server 静态托管 client/dist。

## 1. 模型 CRUD

| 方法 | 路径 | 请求体 | 响应 |
|---|---|---|---|
| GET | /api/models | — | `[{id,name,description,thumbnail,current_version_id,created_at,updated_at,version_count,message_count}]`（按 updated_at 倒序） |
| POST | /api/models | `{name, description?}` | 完整 model + 自动创建根版本（空场景） |
| PATCH | /api/models/:id | `{name?, description?}` | 更新后 model |
| DELETE | /api/models/:id | — | `{ok:true}`（级联删版本/会话/消息/记忆） |
| POST | /api/models/:id/thumbnail | `{thumbnail: "data:image/png;base64,..."}` | `{ok:true}` |
| GET | /api/models/:id/export | — | 完整 JSON `{model, versions, sessions}`（下载/备份） |

model 对象：`{id,name,description,thumbnail,current_version_id,created_at,updated_at}`

## 2. 版本与分支

| 方法 | 路径 | 请求体 | 响应 |
|---|---|---|---|
| GET | /api/models/:id/versions | — | `[{id,model_id,parent_id,label,action,created_at}]`（含根；不含 snapshot 全量，列表专用） |
| GET | /api/models/:id/versions/:vid | — | `{id,parent_id,snapshot,label,action,created_at}` |
| POST | /api/models/:id/versions/branch | `{from_version_id, label?}` | 新版本对象：快照=from 快照等值拷贝，parent=from；模型 current_version_id 更新为新节点 |
| PATCH | /api/models/:id/current-version | `{version_id}` | `{ok:true, current_version_id}`（回滚；校验版本属于该模型） |

快照对象：见 design.md 第 3 节（scene+objects）。根版本 snapshot = `{"scene":{...默认},"objects":[]}`。

## 2.1 资产与模板（GLB/GLTF/OBJ 导入 + 参数化品类模板）

| 方法 | 路径 | 请求体 | 响应 |
|---|---|---|---|
| POST | /api/models/:id/assets | 原始二进制 body（Content-Type: `model/gltf-binary`/`application/octet-stream`→glb；`model/gltf+json`→gltf；`text/plain`→obj；`image/png`/`image/jpeg`/`image/webp`→texture；其余 415；`?name=` 可指定资产名；`?sessionId=` 可选，GLB/GLTF/OBJ 落版本时同步推进该会话 active_version_id） | GLB/GLTF/OBJ：`201 {asset, version}`（上传即落版本，导入即动作；带合法 `sessionId` 时该会话 active_version_id 同步推进）；texture：`201 {asset}`（贴图非场景物体，**不自动落版本**，由调用方经 `/actions` 应用）。asset 含 id/model_id/kind/name/ext/mime/size |
| GET | /api/assets/:id | — | 资产字节流（glb→`model/gltf-binary`，gltf→`model/gltf+json`，obj→`text/plain`，texture→`asset.mime`（缺省 image/*）），`Cache-Control: private, max-age=3600` |
| GET | /api/templates | — | `[{id,name,description,paramsSchema}]`（不含 actions 数组） |
| POST | /api/models/:id/templates/:templateId/apply | `{overrides?, sessionId?}`（overrides 对象，值为字符串/数字/数组，占位替换用 `String(value)`；sessionId 可选，逐次落版本时同步推进该会话 active_version_id，缺失/非法即忽略） | `{finalVersionId, versions:[...]}`；参数缺失/动作失败返回 400（失败时已落版本保留在 DAG，可回滚） |

- 上传逻辑：校验模型存在(404)、body 非空(400)、Content-Type 可推断(415)；GLTF(`model/gltf+json`) 额外校验为**内嵌 data URI 单文件**（递归扫描解析后 JSON 的 `uri` 属性，凡非 `data:` 前缀即 400「GLTF 仅支持内嵌 data URI 的单文件（外部引用 .bin/贴图不受支持），请导出为内嵌格式」，JSON 解析失败亦 400「不是合法 GLTF JSON」，先校验后写盘）；写入 `server/data/assets/<shortId('a_')>.<ext>`；`db.createAsset`；随后读当前快照 `apply(scene.import_asset)`，成功则 `db.advanceVersion(modelId, sessionId, ...)`，失败则回滚已写文件+已插行并返回 400。`sessionId` 从 query 取（`?sessionId=xxx`），仅 GLB/GLTF/OBJ 落版本时生效（texture 不落版本无会话更新）；缺失/不存在/不属于该模型时静默忽略（等同 sessionId=null）。
- 模板应用：`paramsSchema` 每键带 `type: number|string|hex`；动作 params 中 `{{key}}` 取 `overrides[key]` 或 `paramsSchema[key].default`，缺失返回 `缺少模板参数 xxx`；type=number 用 `Number()`，hex/string 原样。逐条 `apply(snapshotCopy, action)`，**失败即中止**，返回 `{message, appliedVersionCount, errorAction}`；每次 `advanceVersion` 都传可选 `sessionId`（body 内，缺失/非法即忽略）。

## 2.1b 预设材质贴图库（内置索引 + 运行时按需下载）

| 方法 | 路径 | 请求体 | 响应 |
|---|---|---|---|
| GET | /api/preset-textures?category=wood | — | `{category, textures:[{assetId,name,previewUrl}]}`；未知 category 返回 400 `{error}` |
| POST | /api/models/:id/preset-textures/:assetId | — | `201 {asset}`（kind=texture，不落版本）；模型不存在 404；assetId 非最近列表中出现过 400；下载失败（ambientCG 不可达等）400 `{error}` |

- **数据源**：ambientCG（CC0 免署名，公开 API 无需 key）。仓库内只内置「分类 + 资产名 + 来源」索引，贴图二进制不在仓库，**首次点击时按需下载**为本地 texture 资产，之后离线复用。
- **列表接口**（服务端封装在 `server/src/preset-textures.mjs`，全部外网 URL/字段集中在此，index.mjs 不散落硬编码）：
  - `GET https://ambientcg.com/api/v2/full_json?category=<category>&limit=<n>` → `{numberOfResults, foundAssets:[{assetId, displayName, displayCategory, dataTypeName, previewImage}]}`，只保留 `dataTypeName==='Material'`。
  - 缓存：内存 Map 按分类缓存，TTL 6h，命中后不再打外网。
- **下载接口**：取 `previewImage['1024-PNG']`（免 zip 的 albedo/color 单通道 PNG 直链），`fetch` 跟随重定向下载字节，校验 content-type 含 `image/png` 且非空。
- **分类映射**（逻辑分类 → ambientCG 实际分类）：`wood→Wood, metal→Metal, stone→Rock, concrete→Concrete, brick→Bricks, ground→Ground, fabric→Fabric, organic→Foliage`。ambientCG 无 `stone/brick/organic` 同名分类，已映射到实际存在的分类。
- **安全**：`POST` 前用 `isKnownAsset(assetId)` 校验 assetId 必须是**最近一次缓存列表中出现过的**，避免任意 slug 触发下载。
- **不落版本**：贴图非场景物体，与现有 texture 上传语义一致；应用由前端 `obj.modify`（`material.map={assetId}`）完成，走 §2.2 通用动作通道。

## 2.2 通用动作执行（实时属性编辑落版本通道）

| 方法 | 路径 | 请求体 | 响应 |
|---|---|---|---|
| POST | /api/models/:id/actions | `{action:{op, params, message?}, sessionId?}`（sessionId 可选，落版本时同步推进该会话 active_version_id，缺失/非法即忽略） | `201 {version}`；失败 `400 {message}` |

- 用途：前端「实时属性编辑」的确定性落版本通道（非对话路径，默认 sessionId=null，同资产上传一致）；调用方可选传 `sessionId` 同步推进会话 active_version_id（缺失/不存在/不属于该模型时静默忽略）。
- 校验模型存在(404)；`action` 结构（op/params/message）交由 `apply` 自身校验。
- **仅允许变更类动作**：`apply` 后 `meta.kind === 'change'` 才落版本（拒绝查询/纯文本/终态动作）；`model.*` 一律拒绝（db 写入不走该通道）；`scene.import_asset` 允许但需经 `db.getAsset` 校验 assetId 归属该模型（与上传/DSH 工具一致）。
- 成功：`db.advanceVersion(modelId, sessionId, {parentId: model.current_version_id, snapshot, action, label})` → `201 {version}`；失败：`400 {message: r.message}`。

## 3. 会话与消息

| 方法 | 路径 | 请求体 | 响应 |
|---|---|---|---|
| GET | /api/models/:id/sessions | — | `[{id,model_id,title,summary,active_version_id,created_at,updated_at,message_count}]` 倒序 |
| POST | /api/sessions | `{model_id, title?}` | session（active_version_id=模型 current_version_id；无参数 title 默认「新会话」） |
| PATCH | /api/sessions/:id | `{title?}` | 更新后 session |
| DELETE | /api/sessions/:id | — | `{ok:true}`（级联消息） |
| GET | /api/sessions/:id/messages | — | `[{id,role,content,version_id,meta,created_at}]` 正序 |
| POST | /api/sessions/:id/chat | `{content}` | 见下方 Agent 单轮响应 |
| POST | /api/sessions/:id/attach-version | `{version_id}` | `{ok:true}`（会话 active_version_id 指向指定版本，前端用于"从某版本继续对话"） |

### Agent 单轮响应（POST chat）

```json
{
  "steps": [
    { "op": "obj.add", "params": {"kind":"box","name":"主体","params":{...},"material":{...},"transform":{...}},
      "versionId": "v_xxx", "label": "添加立方体「主体」", "touchedId": "o1", "ok": true }
  ],
  "final": { "role": "assistant", "content": "已完成：在场景中创建了一个 2x2x2 的品红色立方体……" },
  "session": { "id": "s_xxx", "summary": "...", "active_version_id": "v_yyy" },
  "model": { "id": "m_xxx", "name": "...", "current_version_id": "v_yyy" },
  "error": null
}
```

- steps：本回合模型执行的每个动作（含查询/纯文本，此类 op 无 versionId）。前端依次播放动画（高亮 → 步骤横幅），间隔 ~500ms。
- final：终态助手消息（done/ask/error 的 message；纯文本回复 action 的 message 也可能）。
- error：LLM 调用失败等系统错误（!=null 时 final 为空），前端提示。HTTP 200。
- 状态推进规则：变更动作 → 新版本（parent=会话 active_version_id 链上最近产生的版本）；会话与模型的 current 一并更新。

## 4. Agent 动作协议（LLM 单 JSON 输出）

动作 JSON：`{"op":"...","params":{...},"message":"中文说明"}`（message 必填）。枚举：

| op | params | 类型 | 说明 |
|---|---|---|---|
| message | `{text}` | 纯文本 | 文本回复（不产生版本） |
| snapshot | `{}` | 查询 | 向模型回显完整快照（帮助其确认状态，不产生版本） |
| list | `{target:"objects"|"models"}` | 查询 | 列出物体/模型（不产生版本） |
| scene.set_bg | `{color}` | 变更 | 背景色 |
| scene.set_ground | `{visible?, grid?, color?, size?}` | 变更 | 地面/网格 |
| scene.clear | `{}` | 变更 | 清空全部物体 |
| scene.import_asset | `{assetId,kind,name?,transform?,parent?}` | 变更 | 把已上传的 GLB/GLTF/OBJ 资产放入场景；assetId 必填（已上传资产 id，不能自造），kind∈glb/gltf/obj，材质由源文件决定（obj.modify 只能改 name/transform） |
| obj.add | `{kind,name,params?,material?,transform?,parent?}` | 变更 | 新增物体；kind∈box/sphere/cylinder/cone/torus/plane/text/group/ambient-light/directional-light/point-light；自动分配 id（o1,o2…全局自增） |
| obj.modify | `{id, name?, params?, material?, transform?}` | 变更 | 部分更新 |
| obj.duplicate | `{id}` | 变更 | 复制（含子树，新 id，位置偏移 +0.5,0,0.5） |
| obj.delete | `{id}` | 变更 | 删除物体（含子树） |
| obj.set_visible | `{id, visible}` | 变更 | 显隐 |
| obj.select | `{id}` | 查询 | 前端高亮该物体（不产生版本；前端 touchedId 反馈） |
| model.create | `{name, description?}` | 变更 | 新建模型（响应 steps 里附新模型 id；系统自动切上下文） |
| model.rename | `{name}` | 变更 | 重命名当前模型 |
| model.delete | `{}` | 危险 | **必须**先 return ask 类终态 `{"op":"ask","params":{},"message":"确认删除当前模型？"}`，前端确认后用户手动调 REST DELETE；绝不直接执行 |
| model.list | `{}` | 查询 | 列出模型 |
| done | `{message}` | 终态 | 任务完成 |
| ask | `{message}` | 终态 | 向用户提问/请求确认 |
| error | `{message}` | 终态 | 无法继续 |

- 一次只输出一个动作；只能引用当前快照中存在的 id；不确定时用 snapshot/list 确认；对象命名遵循用户语言（中文优先）。
- text 类 kind 的 params：`{text, size?, depth?, color?}`；material 规则：三类灯忽略 material；group 忽略 material/params。
- material 字段：`{color?, emissive?, metalness?, roughness?, emissiveIntensity?, opacity?, wireframe?, map?}`；`map` 为贴图引用——`null`=清贴图，`{assetId}`=指向已上传 texture 资产（assetId 必须已存在且属于该模型，否则 400）；其余值（字符串/数字/数组/其它对象）拒绝。
- 数值约定：位置/旋转(弧度)/缩放/尺寸单位均为米；旋转弧度 [-π,π]。
- 审美引导（写进 system prompt）：对称与比例、低饱和背景 + 高亮主题色、一次改动聚焦一个物体、命名有意义。

## 5. 设置

| 方法 | 路径 | 请求体 | 响应 |
|---|---|---|---|
| GET | /api/settings | — | `{llm_base_url, llm_api_key, llm_model, llm_provider}`（key 打码 `sk-***abcd`，empty 则空串） |
| PATCH | /api/settings | 同字段（key 为空串=清除） | `{ok:true}` |
| POST | /api/settings/test | — | `{ok:true, model, latency_ms}` 或 4xx `{error}`（真实调用一次最小请求） |

默认值：`llm_base_url=https://api.deepseek.com`，`llm_model=deepseek-v4-flash`，key 空（首启引导设置）。

## 6. 错误码约定

- 400 参数错误 / 404 资源不存在 / 409 状态冲突（如删除非叶版本不允许）。
- 401 + `{error:"api_key_invalid"}`；429 + `{error:"rate_limited"}`；502 + `{error:"llm_upstream_error"}`（chat/test）。