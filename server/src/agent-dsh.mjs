// agent-dsh.mjs —— DSH 驱动对话建模旁路（POST /api/sessions/:id/chat 的 DSH 路径）。
// 与 agent.mjs 的 chat() 保持同一契约：入参 (sessionId, content)，出参 {steps, final, session, model, error}。
// 启用开关见 agent.mjs 的 useDsh()（env DSH_AGENT=1 或 settings.agent_mode='dsh'）；index.mjs 依据开关选择路径。
// agent.mjs 的 chat() 原样保留为回退基准，此处仅新增 DSH 实现，不改动旧逻辑。

import * as db from './db.mjs'
import { AgentError, extractMemoriesIfPossible, compressSummaryIfPossible } from './agent.mjs'
import { createSceneAgent, runTurn, releaseSceneAgent } from './dsh-runtime.mjs'

/**
 * DSH 单轮对话编排（与 agent.mjs 的 chat() 同契约）。
 * @param {string} sessionId
 * @param {string} content 用户输入
 * @returns {Promise<object>} 契约响应体 {steps, final, session, model, error}
 */
export async function chatDsh(sessionId, content) {
  const session = db.getSession(sessionId)
  if (!session) throw new AgentError('会话不存在', 404)
  if (typeof content !== 'string' || content.trim() === '') {
    throw new AgentError('content 不能为空', 400)
  }
  const model = db.getModel(session.model_id)
  if (!model) throw new AgentError('会话所属模型不存在', 404)

  // 1. 落库 user 消息（与现有契约一致）
  db.addMessage(sessionId, 'user', content)

  // 基准版本 + 初始快照 + 长期记忆
  const baseVersionId = session.active_version_id || model.current_version_id
  const baseVersion = baseVersionId ? db.getVersion(model.id, baseVersionId) : null
  const currentSnapshot = baseVersion ? baseVersion.snapshot : db.ROOT_SNAPSHOT
  const memories = db.listMemories(model.id)

  // 2. 创建 DSH agent 并跑一轮（LLM 工具循环）
  let result
  let dshSessionId = null
  try {
    const { handle, dshSessionId: dshSid, state } = await createSceneAgent({
      sessionId,
      modelId: model.id,
      currentSnapshot,
      memories,
      baseVersionId,
    })
    dshSessionId = dshSid
    result = await runTurn(handle, content, state)
  } catch (err) {
    // DSH 底座未就绪 / agent 创建失败等系统级异常
    if (dshSessionId) await releaseSceneAgent(dshSessionId)
    return errorResponse(session, model, { code: err?.code || 'llm_upstream_error', message: err?.message || String(err) })
  } finally {
    // 单轮结束即 dispose 该 agent 并清理状态，避免长驻服务器内存泄漏
    if (dshSessionId) await releaseSceneAgent(dshSessionId)
  }

  // 系统级错误（LLM 认证/上游失败等）：final 置空
  if (result.error) return errorResponse(session, model, result.error)

  // 3. 终态消息落库
  const finalContent = result.finalText || ''
  const terminalType = result.terminal?.type
  if (terminalType === 'done' || terminalType === 'ask') {
    db.addMessage(sessionId, 'assistant', finalContent)
  } else if (terminalType === 'error') {
    db.addMessage(sessionId, 'error', finalContent, { metaJson: JSON.stringify({ op: 'error', error: finalContent }) })
  } else {
    // DSH 未显式给终态（极少见）：仍以 done 处理
    db.addMessage(sessionId, 'assistant', finalContent)
  }

  // 4. 终态后处理：记忆抽取 + 摘要滚动压缩（复用 agent.mjs；LLM 失败静默跳过）
  await extractMemoriesIfPossible(model.id, sessionId)
  await compressSummaryIfPossible(sessionId)

  const freshSession = db.getSession(sessionId)
  const freshModel = db.getModel(model.id)
  return {
    steps: result.steps || [],
    final: { role: 'assistant', content: finalContent },
    session: {
      id: freshSession.id,
      summary: freshSession.summary,
      active_version_id: freshSession.active_version_id,
    },
    model: {
      id: freshModel.id,
      name: freshModel.name,
      current_version_id: freshModel.current_version_id,
    },
    error: null,
  }
}

/** 系统级错误响应（error != null 时 final 置空） */
function errorResponse(session, model, error) {
  const freshSession = db.getSession(session.id)
  return {
    steps: [],
    final: null,
    session: { id: freshSession.id, summary: freshSession.summary, active_version_id: freshSession.active_version_id },
    model: { id: model.id, name: model.name, current_version_id: model.current_version_id },
    error,
  }
}
