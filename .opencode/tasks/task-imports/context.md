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

### 后端
- 动作解释器: `server/src/actions.mjs`（新增 import/材质类动作，需先 review 动作注册表/白名单）
- 快照协议: `docs/design.md`（快照为纯 JSON 场景图，二进制资源需设计承载方式）
- DB: `server/src/db.mjs`（如需新增资源/附件表）
- Agent 工具: `server/src/dsh-scene-tools.mjs`（新动作映射 `scene_*` 工具）

### 前端
- 场景重建: `client/src/three/rebuild.js`（新 kind / 贴图加载 / 材质属性实时编辑）
- 属性面板: `client/src/components/ObjectProps.vue`
- API: `client/src/api.js`

## 核心逻辑摘要（规划草案，待调研确认）

基于「快照 → 动作 → 版本」范式扩展：
1. **GLB/OBJ 导入**：核心矛盾——快照是纯 JSON 参数化场景图，GLB 是二进制网格。候选方向（调研后定）：(a) 二进制存附件资源表 + 快照内仅存资源引用与变换参数（保持可版本化）；(b) 导入动作 `obj.import` 将网格解析为参数化基元近似（丢失细节）；(c) 混合：GLB 走资源引用，导出/重建时反序列化。
2. **参数化品类模板**：预置「机甲/建筑/抽象」等模板，本质是动作 JSON 序列 → 一键 replay 生成版本链（与现有 DAG 契合）。
3. **材质贴图上传 & 实时属性编辑**：贴图为二进制资源（同上承载问题）；实时属性编辑 = 现有 `obj.modify` 动作的加速路径（拖拽滑块→批量 modify 动作，可回滚可版本化）。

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