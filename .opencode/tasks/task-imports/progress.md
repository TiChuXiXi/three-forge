# 任务进度：模型导入 & 材质增强（task-imports）

## 当前状态

- **状态**: 进行中 —— GLB/OBJ 导入、参数化品类模板、材质贴图上传 & 实时属性编辑、预设材质库 **均已完成并通过自动化全链路测试**（A-G 七组矩阵全 PASS）。剩余：真实文件人工验收（可选）、远期多模型供应商路由/向量检索（另立任务）。
- **最后操作日期**: 2026-08-31

## 任务清单

- [x] explorer 调研：GLB/OBJ 二进制与快照 JSON 范式承载方案 + three.js 加载 API 现状
- [x] 设计评审：ADR 级决策（方案A 文件承载 + 独立动作 scene.import_asset + 模板动作序列）
- [x] 后端：`assets` 表 + `scene.import_asset` 动作 + 上传/下载/模板接口 + prompts 裁剪 + dsh-tools 工具 + verify 断言（含删除模型清文件修复）
- [x] 前端：导入/模板入口 + `rebuild.js` GLTF/OBJLoader 异步占位加载 + ObjectProps 兼容
- [x] **材质贴图上传 & 实时属性编辑**：assets.kind 幂等迁移支持 texture（image/* 上传不落版本）、`material.map={assetId}` 引用（mergeMaterial 校验 + rebuild TextureLoader 共享缓存）、通用动作接口 `POST /api/models/:id/actions`（非对话落版本通道）、ObjectProps 材质/参数实时编辑（@change 动作化 + @updated 刷新链路）
- [x] **预设材质贴图库（ambientCG CC0 运行时一键下载）**：仓库内置索引（8 分类→ambientCG 映射 + TTL 6h 内存缓存 + isKnownAsset 白名单），`GET /api/preset-textures` + `POST /api/models/:id/preset-textures/:assetId`（下载 1024-PNG 免 zip 单文件落 texture 资产，不落版本）；前端 ObjectProps 贴图卡新增「从预设库选择…」Modal（分类 tabs + 缩略图网格 + 点击下载即 modify 应用）
- [x] 验证：`verify-actions` PASS=40/40（无回归）；`client` 构建通过（43 modules）；ambientCG API 实测（v2 实际端点 /full_json，previewImage['1024-PNG'] 直链）+ 列表/下载/400 拒绝/缓存命中 curl 实测通过
- [x] **全链路联调测试（2026-08-31 自动化）**：A-G 七组矩阵全 PASS——A 基线（verify 40/40；smoke 15/18，3 FAIL 为 PowerShell 中文编码伪影非服务端缺陷，UTF-8 字节复核服务端正确）；B 资产上传四通道（glb/obj 落版本、png 不落版本、415/400 拒绝、下载字节一致）；C 动作接口（modify 改名 201、资产材质拒绝 400、查询/model.* 拒绝 400、跨模型 assetId 400）；D 品类模板（10 动作版本链 parent 连续、应用失败 appliedVersionCount=1 可回滚、404）；E 预设材质库（wood 列表 12 项、下载 201 1.27MB PNG 落盘、白名单 400、缓存命中 1029ms→0ms）；F 删除模型资产行/文件零残留；G 构建通过 + 无头 Chrome CDP 验证编辑器页（导入/模板按钮、属性面板存在，无 JS 异常，仅无 WebGL 环境限制）
- [ ] 完整联调验收（真实 GLB + 贴图 + 浏览器/CDP 截图评审）——自动化已覆盖主要链路；真实文件人工验收可选
- [ ] ~~材质贴图上传 & 实时属性编辑~~（已完成，见上）

## 本次会话摘要

### 2026-08-31：GLTF（.gltf 文本格式）导入支持（task-imports 扩展）
- 需求：用户要求增加 gltf 格式建模文件的导入与解析。
- 决策：上传形态经用户确认采用**仅单文件 .gltf（data URI 内嵌）**——零新依赖、完全复用现有单文件资产管线；外部引用（.bin/.png）400 拒绝（服务端 assertGltfEmbedded 递归校验 uri 字段，非 data: 前缀即拒，先校验后写盘）。
- 处置：快速通道派 fullstack-dev 实现（11 文件：db 迁移加 gltf、actions 白名单/材质拒绝、index inferAssetKind+assertGltfEmbedded+下载 CT、prompts 裁剪、dsh 工具 enum、前端 rebuild/ObjectProps/EditorView、verify+6 断言、api.md）。
- 验证结果：verify-actions **PASS=50/50**（原 44+新增 6，零删减）；client 构建通过（44 modules，需 danger-full-access 因 esbuild spawn EPERM）；HTTP 冒烟 6 项全过（内嵌 gltf 上传 201+落版本、下载 200+model/gltf+json+字节一致、外部引用 400、非法 JSON 400、modify 材质 400、清理零残留）。开发库已随 verify 幂等迁移 assets.kind 含 gltf。
- 注意：8787 端口存在旧代码开发服务实例（无 gltf 支持），需重启才能加载新能力；冒烟走 8790 临时端口已回收。

### 2026-08-31（二）：质量收尾 + URL 路由化（task-imports 收尾批次）
- 后端三项收尾：① `actions.mjs` obj.modify 材质「真·部分更新」（base 改为 `{...DEFAULT_MATERIAL, ...(node.material||{})}`，不重置未带字段）；② 会话版本指针——上传/模板 apply//actions 三接口可选接收 `sessionId`（`resolveSessionId` 校验归属，合法则同步推进该会话 active_version_id，非法静默忽略）；③ `smoke.ps1` JPost/JPatch 改 UTF-8 字节 body（中文断言不再变 `?`）。
- 前端路由化：新增 `client/src/router.js` 轻量 hash 路由（零依赖）——`#/` 模型库 / `#/model/:id` 编辑器（模型唯一 id）/ `#/settings` 设置；`App.vue` 成为路由协调者（`handleRoute` + `openModel` 从 ModelsView 迁移，`api.models.get` 支持刷新直达，无效 id 404 → 回列表）；`ModelsView` 卡片/新建改 `navigate('#/model/'+id)`；上传/模板/5 处实时编辑联动传 `store.currentSession?.id`（会话指针前端侧）。
- 验证：verify **43/43**（+3 材质断言）；smoke **18/18**（原 15/18 编码修复）；build **44 modules**；CDP 实测 `#/model/<id>` 直达渲染编辑器、无效 id 重定向回列表；会话指针 7 项实测（合法推进/缺失与跨模型静默忽略）。
- 修改文件：后端 `actions.mjs`/`index.mjs`；脚本 `verify-actions.mjs`/`smoke.ps1`；前端 `router.js`(新)/`App.vue`/`ModelsView.vue`/`EditorView.vue`/`ObjectProps.vue`/`api.js`；文档 `api.md`。

### 2026-08-31：材质贴图上传 & 实时属性编辑（完成）
- 后端（3 文件）：`db.mjs`（assets.kind 加 texture + `migrateAssetsKind()` 幂等迁移）、`actions.mjs`（DEFAULT_MATERIAL.map:null + mergeMaterial map 分支）、`index.mjs`（image/* 上传推断 texture 不落版本、texture 下载用 asset.mime、新增 `POST /api/models/:id/actions` 通用动作通道——仅 change 类落版本、model.* 拒绝、import_asset 校验归属）。
- 前端（4 文件）：`api.js`（actions.execute）、`rebuild.js`（textureCache + whenTextureReady + makeMaterial map 同步/异步回填 + dispose 跳过共享贴图）、`ObjectProps.vue`（材质实时编辑 color/emissive/roughness/metalness/emissiveIntensity/opacity/wireframe + 贴图上传/移除 + kind 参数数值编辑，@change 构造 obj.modify + emit('updated')）、`EditorView.vue`（监听 @updated → refreshVersionsAndSnapshot）。
- 验证：verify 40/40；构建 43 modules；curl：png 上传 201 kind=texture、/actions modify/map 201、message/model.create 400、迁移幂等（重启两次）、跨模型 assetId 拒绝。
- 遗留/待决策：
  1. `obj.modify` 材质以 DEFAULT_MATERIAL 为基浅合并，未带字段会被重置（既有行为；前端已用全量材质规避；后续可改 mergeMaterial 基为 node.material 实现真·部分更新）；
  2. 经 /actions 的 scene.import_asset 只校验归属不校验 kind（无实际影响）；
  3. 自测在开发库遗留测试模型 m_8d188add9570 + 2 texture 资产（开发数据）；
  4. 真实 GLB/贴图 + 浏览器验收未做。

## 后续建议
- task-imports 代码层面完成；下一步：真实文件联调验收（用户提供 .glb/.png 或接受测试文件跑浏览器流程）→ 收尾提交后任务可转「已完成验收待办」。
- Roadmap 剩余远期项：多模型供应商路由 / 向量检索长期记忆（规模化后），届时另立任务。