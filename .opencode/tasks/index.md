# 任务注册索引

> Agent 新会话第一件事：读本文件，通过"当前任务ID"快速定位到对应任务文件夹，只加载该任务的 context.md 和 progress.md。
> 不要遍历所有任务文件夹。不要读本文件以外的记忆。

## 任务索引

| 任务ID | 模块 | 状态 | 关联分支 | 最后更新 | 上下文入口 |
|--------|------|------|---------|---------|-----------|
| task-dsh | DSH Agent Harness 接入 | ✅ 已完成（9/9） | main | 2026-08-31 | tasks/task-dsh/context.md |
| task-imports | 模型导入 & 材质增强（GLB/OBJ 导入 → 材质贴图/实时属性） | 进行中（GLB/OBJ 导入 & 品类模板已实现待验收；材质贴图未开始） | main | 2026-08-31 | tasks/task-imports/context.md |

## 快速查找规则

1. **用户提到模块名** → 查"模块"列定位任务
2. **用户提到分支名** → 查"关联分支"列定位任务
3. **用户描述新需求** → 先从本索引判断是否属于已有任务范围，是→进入对应文件夹，否→创建新任务

## 模块 → 任务映射

| 业务模块 | 源码目录 | 已有分支 |
|---------|---------|---------|
| 后端服务 | `server/src/` | main |
| 前端应用 | `client/src/` | main |
| 动作解释器 | `server/src/actions.mjs` | main |
| 场景重建/导入 | `client/src/three/rebuild.js` | main |
| 验证脚本 | `scripts/` | main |
| 文档 | `docs/` | main |
