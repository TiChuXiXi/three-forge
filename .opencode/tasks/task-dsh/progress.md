# 任务进度：DSH Agent Harness 接入（task-dsh）

## 当前状态

- **状态**: 已完成（清单 9/9 全部完成；最后一遗留项「前端版本图实时插节点」已于 2026-08-31 落地）
- **最后操作日期**: 2026-08-31

## 任务清单

- [x] 调研 DSH(deepseek-harness) 接入可行性（能力矩阵 / 编程嵌入 / 自定义工具 / 三方案对比）
- [x] SPIKE 验证：boot→create→followup→whenIdle + 注册 scene_obj_add 工具 + restrict 白名单 + 真实 LLM 调用 apply()
- [x] 第一阶段落地：dsh-runtime / dsh-scene-tools / agent-dsh + agent_mode 开关(index 路由, db settings) + 认证复用项目 settings + 版本回写
- [x] lean 底座精简（dsh-boot.lean.patch.yml + runtime 兜底回退）
- [x] DSH steps 携 snapshot（多版本前端播放适配，前端确认无需改）
- [x] 真实 HTTP /chat 全链路验证（复杂场景多步、自我纠错、记忆增强）
- [x] 前端四项交互修复（返回按钮/操作指引、版本图横向时间线+双击预览、输入框美化、对话后工作区刷新）
- [x] MCP 联网检索接入（痛点③；可插拔：settings 存 mcp_servers JSON + boot 时按 enabled 动态挂 dsh-mcp-client + restrict 白名单动态并入 mcp__ 工具 + 前端管理面板；enabled 上线/下线均实测通过）
- [x] worker 隔离（常驻 fork 子进程跑 DSH boot+agent，主进程 IPC 收结果；含新增 dsh-chat/dsh-worker/dsh-worker-client 模块 + restrict 兑底修复 + DSH JSONL 周期清理 + db timeout；真实建模在子进程完成并落地版本 DAG）
- [x] 前端多版本播放进一步打磨（版本图实时插节点 + 播放中高亮 + 自动跟进滚动；不再回合后统一刷新）

## 本次会话摘要

### 2026-08-31：版本图实时插节点（遗留项收尾，任务完结）
- 完成: 版本时间线实时插节点——播放变更类 step（op≠snapshot 且有 versionId）时经 `api.versions.get` 取元数据，按 created_at 升序插入 `store.versionList` 并重建序号；序号统一改走 `stores.syncVersionNo()`（删除 ChatPanel 内联 `syncVersions()` 防漂移）。新增 `store.playingVersionId` 播放游标 + 节点「播放中」高亮（半透明青色呼吸脉冲，与 current 实心发光区分）；播放结束/停止/异常统一清理。VersionGraph 自动跟进滚动：仅当「新增最右端节点」且「用户插入前停留最右端」时 smooth 跟随，手动翻历史不打断，冷启动不跳。
- 修改的文件: `client/src/components/ChatPanel.vue`、`client/src/components/VersionGraph.vue`、`client/src/stores.js`。
- 验证: `npm run build` 构建通过（40 modules，dist 733KB JS / gzip 211KB，需 danger-full-access 放权跑）；后端 `listVersions` 已 `ORDER BY created_at ASC` 且 created_at 为 INTEGER，故 syncVersionNo（不自排序）无序号回归；BOM 抽查无 EF BB BF。
- Git commit: **未提交**（工作区 3 文件待 commit）。

## 后续建议
- task-dsh 已完结。下一任务（task-imports：GLB/OBJ 导入 & 参数化品类模板 → 材质贴图上传 & 实时属性编辑）见 `.opencode/tasks/task-imports/context.md`，为低确定性任务，开工前先派 explorer 调研二进制资源与「参数化场景图+快照 JSON」范式的落地方案。
- 遗留分发问题提醒：DSH 依赖从系统安装根 file-URL 加载（`DSH_ROOT`），未 npm i 进 server，换机/分发需配环境变量或改变加载策略。