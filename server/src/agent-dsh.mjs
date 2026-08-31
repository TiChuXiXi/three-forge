// agent-dsh.mjs —— DSH 驱动对话建模旁路（POST /api/sessions/:id/chat 的 DSH 路径）。
// 与 agent.mjs 的 chat() 保持同一契约：入参 (sessionId, content)，出参 {steps, final, session, model, error}。
// 启用开关见 agent.mjs 的 useDsh()（env DSH_AGENT=1 或 settings.agent_mode='dsh'）；index.mjs 依据开关选择路径。
//
// 说明：自「DSH worker 隔离」改造起，本文件仅做「转发」——不对地执行 DSH 编排，而是把请求交给
// dsh-worker-client（主进程侧 worker 客户端），由常驻子进程 dsh-worker.mjs 内真正调用 dsh-chat.mjs 的
// runDshChat 完成建模。原编排逻辑已整体挪到 dsh-chat.mjs；原 errorResponse 私有辅助一并挪走。
// 契约保持不变：成功返回 {steps,final,session,model,error}；校验失败或 worker 不可用时抛 AgentError，
// 由 index.mjs 的 ah 包装 + 错误中间件映射为 HTTP 错误。

import { chat as dshWorkerChat } from './dsh-worker-client.mjs'

/**
 * DSH 单轮对话编排（worker 代理版）。
 * @param {string} sessionId
 * @param {string} content 用户输入
 * @returns {Promise<object>} 契约响应体 {steps, final, session, model, error}
 */
export async function chatDsh(sessionId, content) {
  return dshWorkerChat(sessionId, content)
}
