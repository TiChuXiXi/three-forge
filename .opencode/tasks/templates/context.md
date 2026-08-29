# 任务上下文模板

> 新会话时 Agent 优先读本文件，了解任务全貌后直接开始工作。

## 基本信息

- **任务ID**: [task-xxx]
- **任务名称**: [一句话描述]
- **关联模块**: [模块名]
- **关联分支**: [分支名]
- **创建日期**: [YYYY-MM-DD]

## 涉及的关键文件和代码路径

### 后端
- 路由: `server/src/index.mjs`
- DAO: `server/src/db.mjs`
- 动作解释器: `server/src/actions.mjs`
- Agent 编排: `server/src/agent.mjs`
- LLM 客户端: `server/src/llm.mjs`
- Prompt/记忆/摘要: `server/src/prompts.mjs`

### 前端
- 页面: `client/src/views/`
- 组件: `client/src/components/`
- 场景重建: `client/src/three/rebuild.js`
- API: `client/src/api.js`
- Store: `client/src/stores.js`

### 数据库
- `server/data/*.db`（运行时生成，gitignore）

## 核心逻辑摘要

<!-- 3-5 句话概括关键业务逻辑和调用链 -->

## 已知坑点/注意事项

1. LLM 需关闭 thinking（`thinking:{type:'disabled'}`）。
2. 危险动作必须转 `ask` 请求用户确认。
3. 动作仅按白名单执行，禁止越权。

## 技术决策记录

| 日期 | 决策 | 原因 |
|------|------|------|
