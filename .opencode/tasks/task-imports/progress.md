# 任务进度：模型导入 & 材质增强（task-imports）

## 当前状态

- **状态**: 进行中 —— GLB/OBJ 导入 & 参数化品类模板 **代码已完成并通过验证**（后端全链路 + 前端接入）；待最终验收/提交。材质贴图上传 & 实时属性编辑未开始。
- **最后操作日期**: 2026-08-31

## 任务清单

- [x] explorer 调研：GLB/OBJ 二进制与快照 JSON 范式承载方案（资源表 vs 引用 vs 模板 replay）+ three.js 加载 API 现状
- [x] 设计评审：产出 ADR 级决策写入 context.md（方案A 文件承载 + 独立动作 scene.import_asset + 模板动作序列）
- [x] 后端：`assets` 表 + `scene.import_asset` 动作 + 上传/下载/模板接口 + prompts 裁剪 + dsh-tools 工具 + verify 断言（含删除模型清文件修复）
- [x] 前端：导入/模板入口（EditorView）+ `api.js` 封装 + `rebuild.js` GLTF/OBJLoader 异步占位加载 + ObjectProps 兼容
- [x] 验证：`verify-actions` PASS=34/34；`client` 生产构建通过（43 modules，1.33s）；上传/模板/下载/删除清理 curl 实测通过
- [ ] 完整联调验收（真实 GLB 文件 + 浏览器/CDP 截图评审）——需用户侧配合（提供真实 GLB 或接受假文件验证）
- [ ] 材质贴图上传 & 实时属性编辑（下一个子任务，未开始）

## 本次会话摘要

### 2026-08-31：GLB/OBJ 导入 & 参数化品类模板（后端+前端完成）
- 后端（8 文件）：`db.mjs`（assets 表 + ASSETS_DIR + DAO + advanceVersion sessionId 可空化）、`actions.mjs`（OPS 加 scene.import_asset + obj.modify 对资产节点材质拒绝）、`prompts.mjs`（ACTION_TABLE + snapshotToText 递归序列化对 glb/obj 输出描述符）、`dsh-scene-tools.mjs`（scene_import_asset 工具 schema + execute 前置归属校验）、`index.mjs`（上传 express.raw 50mb/下载/模板列表/模板 apply 4 路由 + 模型删除清理资产文件）、`templates.mjs`（新，3 品类模板）、`verify-actions.mjs`（+14 断言）、`docs/api.md`。
- 前端（4 文件）：`api.js`（assets.upload/url + templates.list/apply + request 错误体增强）、`rebuild.js`（GLTFLoader/OBJLoader + assetCache + 占位组异步替换 + cloneAssetRoot + disposeTree 栈式跳过共享产物）、`EditorView.vue`（导入+模板入口 + refreshVersionsAndSnapshot）、`ObjectProps.vue`（isAsset 守卫）。
- 验证：verify 34/34；curl 上传 201/模板 apply 200（10 版本链）/apply 失败 400（appliedVersionCount=1）/下载 200/删除模型无残留文件；前端构建 43 modules 通过。
- 遗留/待决策：
  1. 上传/模板应用不更新会话 `active_version_id`（模型 current_version_id 已推进；后续对话起点版本语义待决策）；
  2. 资产缓存跨模型不清洗，大量导入时内存增长（后续可加 LRU）；
  3. 未做真实 GLB + 浏览器/CDP 验收。

## 后续建议
- 下一步：材质贴图上传 & 实时属性编辑（same 资产承载方案可复用）。
- 真实 GLB 验收：用户提供任意 .glb 文件（或网站下载测试模型）后跑一次浏览器流程即可闭环。