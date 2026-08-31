# 任务上下文：模型导入 & 材质增强（task-imports）

> 新会话时 Agent 优先读本文件，了解任务全貌后直接开始工作。
> 本任务为「规划中」：Roadmap 下一阶段（README 🗺 未勾选项），开工前需先派 explorer 调研，方案确认后再派 fullstack-dev。

## 基本信息

- **任务ID**: task-imports
- **任务名称**: GLB/OBJ 导入 & 参数化品类模板 → 材质贴图上传 & 实时属性编辑
- **关联模块**: 后端 `server/src/actions.mjs`（动作解释器）+ 前端 `client/src/three/rebuild.js`（场景重建）+ `client/src/components/ObjectProps.vue`（属性面板）
- **关联分支**: main
- **创建日期**: 2026-08-31

## 涉及的关键文件和代码路径

### 后端（2026-08-31 已完成）
- `server/src/actions.mjs` — OPS 加 `scene.import_asset`（applyChange 分支：结构校验 assetId/kind∈{glb,obj}/name/transform/parent；不走 buildObject 不挂默认材质）；`obj.modify` 对 glb/obj 节点材质编辑拒绝（仅 name/transform）；`DEFAULT_MATERIAL.map:null` + `mergeMaterial` map 分支（`{assetId}`/null 允许，其余拒绝）
- `server/src/db.mjs` — 新表 `assets(id, model_id, kind, name, ext, mime, size, created_at)`（kind∈glb/obj/texture，`migrateAssetsKind()` 幂等迁移）+ `ASSETS_DIR`（`server/data/assets/`）；DAO `createAsset/getAsset/listAssets/assetFilePath/deleteModelAssets/deleteAsset`；`deleteModel` 级联删行；`advanceVersion` sessionId 可空化
- `server/src/index.mjs` — `POST /api/models/:id/assets`（路由级 express.raw 50mb；Content-Type 推断 glb/obj→落版本、image/*→texture 不落版本）、`GET /api/assets/:id`、`GET /api/templates`、`POST /api/models/:id/templates/:templateId/apply`（占位替换逐条 apply→版本链，失败中止返回 appliedVersionCount/errorAction）、**`POST /api/models/:id/actions`（通用动作通道：仅 change 类落版本、model.* 拒绝、import_asset 校验归属）**；`DELETE /api/models/:id` 清理资产文件
- `server/src/templates.mjs`（新）— 3 品类模板（lowpoly-mech/neon-sculpture/cyber-building），动作 JSON 序列 + paramsSchema 占位
- `server/src/prompts.mjs` — ACTION_TABLE + `snapshotToText` 递归序列化，glb/obj 节点输出裁剪描述符（防 token 爆炸）
- `server/src/dsh-scene-tools.mjs` — `scene.import_asset` 工具（schema/description/label + execute 前 assetId 归属校验）

### 前端（2026-08-31 已完成）
- `client/src/api.js` — `assets.upload/url` + `templates.list/apply` + **`actions.execute`** + request 错误体增强（err.data）
- `client/src/three/rebuild.js` — GLTFLoader/OBJLoader + **TextureLoader/textureCache**（three addon 零新依赖）；assetCache（占位组同步先行 + 异步替换 + cloneAssetRoot）；makeMaterial 支持 map（命中同步/未命中异步回填、WeakSet 判材质有效性）；disposeTree 栈式跳过 isAssetRoot 子树与 shared 共享贴图
- `client/src/views/EditorView.vue` — 「导入」「模板」入口 + `refreshVersionsAndSnapshot(vid?)` + 监听 ObjectProps `@updated`
- `client/src/components/ObjectProps.vue` — isAsset 守卫 + **材质实时编辑（color/emissive/roughness/metalness/emissiveIntensity/opacity/wireframe）+ 贴图上传/移除 + kind 参数数值编辑（@change → actions.execute → emit('updated')）**

### 数据库
- `server/data/three-forge.db` + `server/data/assets/`（资产二进制，gitignore 由 data/ 覆盖）

## 核心逻辑摘要（2026-08-31 决策版，调研完成）

基于「快照 → 动作 → 版本」范式扩展，采用 explorer 调研推荐方案：
1. **二进制承载（方案A）**：`server/data/assets/<assetId>.<ext>` 文件 + 新表 `assets(id, model_id, kind('glb'|'obj'), name, ext, mime, size, created_at)`。asset 为**模型级只读共享资源**，快照仅存 `{kind:'glb'|'obj', assetId, name, transform, visible}` 引用节点（纯 JSON、不含网格），二进制不进 DB 不进 Prompt。删除模型级联清行+文件。
2. **独立动作 `scene.import_asset {assetId, kind, name?, transform?, parent?}`**（不塞入 obj.add/KINDS）：actions.mjs 纯校验结构（assetId 存在性由调用方/工具层验证）；obj.modify 对 asset 节点仅允许 name/transform（material 拒绝，材质由源文件决定）。
3. **上传**：`POST /api/models/:id/assets` 用路由级 `express.raw`（limit 50mb，零新增依赖），扩展名白名单 .glb/.obj；上传成功即服务端自动 `apply(scene.import_asset)` + `advanceVersion`（sessionId 可空化改造），导入即成为可版本化动作立即进场景/版本图；`GET /api/assets/:id` 回原始字节。
4. **参数化品类模板** = 动作 JSON 序列（含 `{{var}}` 占位），存 `server/src/templates.mjs` 常量（3 个品类）；`GET /api/templates` + `POST /api/models/:id/templates/:templateId/apply {overrides}` 逐动作 apply+advanceVersion 生成版本链（失败中止可回滚）；LLM 工具 scene_apply_template 首期不加。
5. **Prompt/token**：prompts.mjs 对 glb/obj 节点在快照序列化时裁剪为描述符；dsh-scene-tools.mjs 为 scene_import_asset 补 schema（LLM 可摆放已上传资产）。
6. **前端阶段**（后端完成后派发）：api.js 上传/模板封装、EditorView 导入+模板按钮、rebuild.js 引 GLTFLoader/OBJLoader（three 0.172 addon 零新依赖）+ assetCache 占位异步打补丁、dispose 共享去重。

## 已知坑点/注意事项

1. LLM 需关闭 thinking（`thinking:{type:'disabled'}`）——不改动。
2. 危险动作必须转 `ask` 请求用户确认——导入大文件/覆盖资源同理。
3. 快照 JSON 序列化（`server/src/prompts.mjs`）若引入二进制引用，需定义序列化表示，避免把 base64 塞进 Prompt 导致 token 爆炸。
4. 动作仅按白名单执行，禁止越权；新增动作必须同步补 `scripts/verify-actions.mjs` 断言。
5. 项目红线：UTF-8 无 BOM；中文注释；改动前读 CONTEXT.md 领域语言（.md 例外按项目惯例）。

## 任务拆分（建议顺序，开工时按此推进）

1. [ ] explorer 调研：GLB/OBJ 二进制与快照 JSON 范式的承载方案 + three.js 版本加载 API（GLTFLoader/OBJLoader）+ 现有 CODE 风格对齐路径；输出结构化调研报告
2. [ ] 设计评审：资源表 vs 快照引用 vs 模板 replay，产出 ADR 级决策（写入本文件技术决策表）
3. [ ] fullstack-dev：后端动作 + DB 资源表 + 导入接口
4. [ ] fullstack-dev：前端导入 UI + rebuild 新 kind + 贴图/实时属性编辑
5. [ ] 验证：verify-actions 增补 + smoke + 生产构建 + CDP 截图评审

## 技术决策记录

| 日期 | 决策 | 原因 |
|------|------|------|
| 2026-08-31 | 本任务为低确定性（二进制资源与现有「纯 JSON 参数化场景图」范式冲突点不明），开工先派 explorer 调研再落地 | 符合调度规则：影响面不明的任务先研究后执行；避免导入方案与版本化/序列化机制冲突返工 |
| 2026-08-31 | GLB/OBJ 承载采用「文件系统 + assets 元数据表」（方案A）：`server/data/assets/<id>.<ext>` + 新表 assets；asset 为**模型级只读**共享资源（不支持内容覆盖，防破坏旧版本外观）；快照仅存 `{kind:'glb'|'obj', assetId, name, transform, visible}` 引用；删模型级联清行+文件 | explorer 对比方案A/BLOB/快照内嵌 base64 后推荐 A：快照保持纯 JSON 可序列化、版本链只存引用不改体积、three 加载器天然吃 URL/blob；base64 超 2MB/6000 字符双限直接否决 |
| 2026-08-31 | 新增**独立动作 `scene.import_asset`**（不塞入 obj.add/KINDS，LLM 无 assetId 来源）；obj.modify 对 asset 节点仅允许 name/transform（material 拒绝，材质由源文件决定） | 避免污染 obj.add 参数白名单与 DSH kind 枚举（explorer 注意 8）；asset 材质语义与参数化材质冲突（注意 9） |
| 2026-08-31 | 上传走路由级 `express.raw`（限 50mb，零新增依赖，GLB/OBJ 单文件）；OBJ 首期仅单 .obj 不带 .mtl/贴图 | 2MB express.json 限制下 base64 不可行（注意 5）；multer/zip 打包复杂度留后续 |
| 2026-08-31 | 上传成功即服务端自动 `apply(scene.import_asset)` + `advanceVersion`（sessionId 参数可空化），导入即成为可版本化动作立即进场景/版本图 | 一切变更都走动作协议落版本链，回滚/分支语义不破坏；导入动作有确定性版本节点 |
| 2026-08-31 | 参数化品类模板 = **动作 JSON 序列**（含 `{{var}}` 占位），首期存 `server/src/templates.mjs` 常量（lowpoly-mech/neon-sculpture/cyber-building 三个品类）；`GET /api/templates` + `POST /api/models/:id/templates/:id/apply {overrides}` 逐动作 apply+advanceVersion 生成版本链（失败中止，已落版本可回滚）；LLM 工具 scene_apply_template 首期不加 | 与「确定性动作→版本 DAG」范式一致，replay 每步落版本天然可回溯；模板先静态常量后扩可编辑（explorer 二2.2） |
| 2026-08-31 | 前端 rebuild 用 three 0.172 自带 addon（GLTFLoader/OBJLoader，零新依赖）+ assetCache 占位异步打补丁；`snapshotToText` 对 glb/obj 节点裁剪为描述符防 token 爆炸 | three 包内 examples/jsm/loaders 已确认可用（调研 1.7）；异步加载与同步重建时序冲突需占位（注意 1）；严禁网格进 prompt（注意 4） |
| 2026-08-31 | 前端资产加载实现：模块级 `assetCache`（assetId 全局唯一所以跨模型不清洗）；占位 Group 同步先行 + 异步替换（`isAttached` parent 判定防迟到回调污染重建后树）；同 assetId 多节点用 `cloneAssetRoot`（Three 单父约束，克隆共享几何/材质）；`disposeTree` 栈式遍历跳过 `isAssetRoot` 子树不重复释放 | explorer 注意 1/2：异步 vs 同步时序 + 共享资源防重复 dispose |
| 2026-08-31 | 上传/模板应用后 `advanceVersion(sessionId=null)` **不更新会话 active_version_id**（模型 current_version_id 已推进），前端只渲染目标版本快照 | 会话语义既定：导入/模板非对话驱动不绑定会话；后续对话起点版本语义待决策（列入遗留） |
| 2026-08-31 | 材质贴图：复用 assets 承载（kind 幂等迁移加 `'texture'`，image/png\|jpeg\|webp→texture，上传**不落版本**）；材质贴图引用 `material.map = {assetId}` 或 `null`；新增通用动作接口 `POST /api/models/:id/actions`（仅 change 类落版本、model.* 拒绝）作为非对话动作通道 | 贴图非场景物体无需自动落版本；map 引用保持快照纯 JSON；实时编辑（滑块/color）经该接口动作化落版本，符合「一切变更走动作协议」 |
| 2026-08-31 | 实时属性编辑（ObjectProps）：材质/kind 参数控件 **@change（释放时）** 构造 obj.modify → /actions → 版本刷新（emit('updated') → EditorView.refreshVersionsAndSnapshot）；不做 input 实时预览；请求期间禁用控件 | 快照不可变范式下不搞本地预览；@change 粒度一次拖动一个版本点，避免版本爆炸 |
| 2026-08-31 | rebuild 贴图：`textureCache`（仿 assetCache）+ `whenTextureReady`；makeMaterial 命中同步挂载/未命中异步回填（WeakSet 判材质有效性）；`texture.userData.shared=true` 的共享贴图 dispose 跳过 | 贴图异步加载同资产模式；共享贴图不重复释放（explorer 注意 1/2 同源） |
| 2026-08-31 | 预设材质库：数据源 ambientCG（**CC0 免署名、公开 API 无需 key**，经调研确认 [docs.ambientcg.com/license](https://docs.ambientcg.com/license/)）；「运行时一键下载」——仓库只内置分类索引+映射，TTL 6h 进程内缓存列表，点击时下载 `previewImage['1024-PNG']`（实测 v2 端点 `/full_json`，`/textures` 已废弃 404）落 texture 资产不落版本；`isKnownAsset` 白名单防任意 slug 打外网 | ambientCG API 实测改造（任务假定的 /textures 与 1K-PNG 直链均 404）；零新增依赖（Node 原生 fetch + 免 zip 单文件 PNG） |