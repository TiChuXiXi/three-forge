# 任务进度：模型导入 & 材质增强（task-imports）

## 当前状态

- **状态**: 待开始（规划中，2026-08-31 由 task-dsh 完结后登记）
- **最后操作日期**: 2026-08-31

## 任务清单

- [ ] explorer 调研：GLB/OBJ 二进制与快照 JSON 范式承载方案（资源表 vs 引用 vs 模板 replay）+ three.js 加载 API 现状
- [ ] 设计评审：产出 ADR 级决策写入 context.md
- [ ] 后端：导入/材质动作 + 资源承载 + 接口
- [ ] 前端：导入 UI + rebuild 新 kind + 贴图上传/实时属性编辑
- [ ] 验证：verify-actions 增补 + smoke + 生产构建 + 截图评审

## 本次会话摘要

### 2026-08-31
- 登记任务：规划草案与拆分写入 `context.md`；来源为 README Roadmap 未勾选项（GLB/OBJ 导入 & 参数化品类模板、材质贴图上传 & 实时属性编辑）。
- 未开始执行；下一会话从「explorer 调研」起步。

## 后续建议
- 调研时重点关注：快照 JSON 序列化（prompts.mjs）对二进制引用的表示、DSH 工具回调能否传递文件路径/资源 id、three.js GLTFLoader 与现有 rebuild 的整合方式。