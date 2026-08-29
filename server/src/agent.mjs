// agent.mjs —— Agent 多轮编排（POST /api/sessions/:id/chat）
// 按 docs/design.md 第 5 节逐步实现：
//   user 落库 → 上下文组装（system+状态快照+长期记忆+短期窗口）→ LLM 循环(≤15 步) →
//   变更动作落版本链 → done/ask/error 终态 → 记忆抽取 upsert → 摘要滚动压缩。

import * as db from './db.mjs'
import { apply } from './actions.mjs'
import { complete, parseLooseJson } from './llm.mjs'
import {
  systemPrompt,
  snapshotToText,
  extractMemoriesPrompt,
  summarizePrompt,
  memoriesToText,
} from './prompts.mjs'

export const MAX_STEPS = 15
const WINDOW_ROUNDS = 8 // 短期记忆窗口：最近 8 轮 user/assistant
const SUMMARY_TRIGGER = 24 // 会话消息总数超过该值时压缩摘要
const SUMMARY_MAX_CHARS = 400

/**
 * DSH 旁路开关：是否在 chat() 时走 DSH 工具循环而非现有动作节奏器。
 * 支持两种开启方式（任一为真则启用，默认关闭回退现有逻辑）：
 *   1. 环境变量 DSH_AGENT=1 / true / yes；
 *   2. settings 表 agent_mode = 'dsh'（可在「设置」中以 PATCH /api/settings 持久化）。
 * @returns {boolean}
 */
export function useDsh() {
  const envVal = String(process.env.DSH_AGENT || '').toLowerCase()
  if (envVal === '1' || envVal === 'true' || envVal === 'yes') return true
  const settings = db.getSettings()
  return String(settings.agent_mode || '').toLowerCase() === 'dsh'
}

/** 业务错误（index.mjs 统一转为 HTTP 响应） */
export class AgentError extends Error {
  constructor(message, status = 400, code = null) {
    super(message)
    this.name = 'AgentError'
    this.status = status
    this.code = code
  }
}

/** 截断摘要到上限字符 */
function clampSummary(text) {
  if (text.length <= SUMMARY_MAX_CHARS) return text
  return text.slice(0, SUMMARY_MAX_CHARS)
}

/**
 * 组装短期记忆窗口文本：最近 WINDOW_ROUNDS 轮 user/assistant 原文。
 * 更早的消息由 session.summary 折叠承载（见终态后的摘要压缩）。
 */
function shortWindowText(history) {
  const recent = history.filter((m) => m.role === 'user' || m.role === 'assistant').slice(-WINDOW_ROUNDS * 2)
  if (recent.length === 0) return '（暂无）'
  return recent.map((m) => `${m.role}: ${m.content}`).join('\n')
}

/**
 * 单轮对话编排。
 * @param {string} sessionId
 * @param {string} content 用户输入
 * @returns {Promise<object>} 契约响应体 {steps, final, session, model, error}
 */
export async function chat(sessionId, content) {
  const session = db.getSession(sessionId)
  if (!session) throw new AgentError('会话不存在', 404)
  if (typeof content !== 'string' || content.trim() === '') {
    throw new AgentError('content 不能为空', 400)
  }
  const model = db.getModel(session.model_id)
  if (!model) throw new AgentError('会话所属模型不存在', 404)

  // 1. 落库 user 消息
  db.addMessage(sessionId, 'user', content)

  // 基准版本：会话 active_version_id，为空则用模型 current_version_id（design.md 第 5 节）
  const baseVersionId = session.active_version_id || model.current_version_id
  const baseVersion = baseVersionId ? db.getVersion(model.id, baseVersionId) : null
  let currentSnapshot = baseVersion ? baseVersion.snapshot : db.ROOT_SNAPSHOT
  let lastVersionId = baseVersionId

  const memories = db.listMemories(model.id)
  const history = db.listMessages(sessionId)
  // 短期窗口取本轮 user 消息之前的历史，避免与【用户最新请求】重复
  const lastMessage = history[history.length - 1]
  const priorHistory = history.filter((m) => m.id !== (lastMessage ? lastMessage.id : null))

  const steps = [] // 每步动作（前端按序播放动画）
  const feedbacks = [] // 上一步执行反馈，回传模型
  let finalContent = null // 最终助手文案
  let terminal = null // {type: done|ask|error, message}
  let systemError = null // {code, message}（LLM 调用失败等系统错误）

  // 2+3. LLM 循环（MAX_STEPS 兜底）
  for (let stepIndex = 0; stepIndex < MAX_STEPS; stepIndex++) {
    // —— 组装本轮 messages：system + 最新场景状态 + 记忆 + 窗口 + 用户请求 + 历史反馈 ——
    const stateText = [
      `【模型状态】模型「${model.name}」(id=${model.id})，当前版本 ${lastVersionId || '（空）'}`,
      '【当前场景快照】',
      snapshotToText(currentSnapshot),
    ].join('\n')
    const memoryText = memoriesToText(memories)
    const llmMessages = [
      { role: 'system', content: systemPrompt() },
      { role: 'system', content: stateText },
      { role: 'system', content: `【长期记忆】\n${memoryText || '（暂无）'}` },
      { role: 'system', content: `【会话摘要】\n${session.summary || '（暂无）'}` },
      {
        role: 'user',
        content: `【最近对话（最近 ${WINDOW_ROUNDS} 轮）】\n${shortWindowText(priorHistory)}\n\n【用户最新请求】${content}`,
      },
      ...feedbacks.map((f) => ({ role: 'user', content: f })),
    ]

    // —— 请求 LLM 输出单个动作 JSON ——
    let action
    try {
      const first = await complete(llmMessages)
      action = parseLooseJson(first.content)
      // 解析失败：回传"仅输出合法 JSON"，重试一次
      if (!action || typeof action !== 'object' || !action.op) {
        const retry = await complete([
          ...llmMessages,
          { role: 'user', content: '你上一条输出不是合法 JSON。请严格只输出单个动作 JSON 对象：{"op":"动作名","params":{...},"message":"中文说明"}，不要包含任何其他文字、代码块或解释。' },
        ])
        action = parseLooseJson(retry.content)
        if (!action || typeof action !== 'object' || !action.op) {
          terminal = { type: 'error', message: '模型输出无法解析为动作 JSON，已中止本轮。请简化请求后重试。' }
          break
        }
      }
    } catch (err) {
      // LLM 调用失败（无 key / key 无效 / 限流 / 上游异常）
      systemError = { code: err.code || 'llm_upstream_error', message: err.message }
      break
    }

    // —— 动作解释器执行 ——
    const result = apply(currentSnapshot, action)
    const op = action.op
    const params = action.params || {}
    const message = action.message || ''

    // 2a. 终态动作（done / ask / error）
    if (result.meta && result.meta.kind === 'terminal') {
      terminal = { type: result.meta.terminal, message: result.message }
      steps.push({ op, params, versionId: null, label: result.label, message: result.message, touchedId: null, ok: true })
      if (result.meta.terminal === 'error') {
        db.addMessage(sessionId, 'error', result.message, { metaJson: JSON.stringify({ op: 'error', error: result.message }) })
      }
      break
    }

    // 2b. 危险动作（model.delete）：解释器请求确认 → 转 ask 终态，绝不执行
    if (result.needConfirm) {
      terminal = { type: 'ask', message: result.message }
      steps.push({ op, params, versionId: null, label: result.message, message: result.message, touchedId: null, ok: false })
      break
    }

    // 2c. 动作被白名单校验拒绝：步骤记录 ok:false，回传原因让模型修正后重试
    if (!result.ok) {
      steps.push({ op, params, versionId: null, label: message, message: message || result.message, touchedId: null, ok: false })
      feedbacks.push(`【执行反馈】动作「${op}」被拒绝：${result.message}。请修正动作参数后重新输出。`)
      continue
    }

    const kind = result.meta ? result.meta.kind : 'change'

    // 2d. 变更类动作：快照变更 + 新版本（parent=本回合基准链尾）+ 会话/模型指针推进 + action 消息
    if (kind === 'change') {
      const label = result.label || `${op} 场景变更`
      const actionRecord = { op, params, result: { ok: true, touchedId: result.touchedId } }
      const newVersion = db.advanceVersion(model.id, sessionId, {
        parentId: lastVersionId,
        snapshot: result.snapshot,
        action: actionRecord,
        label,
      })
      lastVersionId = newVersion.id
      currentSnapshot = result.snapshot
      steps.push({ op, params, versionId: newVersion.id, label, message, touchedId: result.touchedId, ok: true })
      db.addMessage(sessionId, 'action', message || label, {
        versionId: newVersion.id,
        metaJson: JSON.stringify({ op, touchedId: result.touchedId, actionText: message || label }),
      })
      feedbacks.push(`【执行反馈】动作「${op}」已执行（新版本 ${newVersion.id}）。如需继续请输出下一个动作，完成请输出 done。`)
      continue
    }

    // 2e. 查询 / 纯文本类：不产生版本
    if (kind === 'query' || kind === 'text') {
      steps.push({ op, params, versionId: null, label: message, message, touchedId: result.touchedId, ok: true })
      if (kind === 'text') finalContent = message // message 动作的文本作为候选 final
      // snapshot/list/select：快照已随下轮 system 状态段重发，无需额外反馈
      feedbacks.push(`【执行反馈】动作「${op}」已执行（未产生版本）。请根据最新场景状态继续，完成请输出 done。`)
      continue
    }

    // 2f. 模型级动作（db 写入，由 agent 处理）
    if (kind === 'query-models') {
      const items = db.listModels()
      const listText = items.length
        ? items.map((m) => `- ${m.name} (id=${m.id})`).join('\n')
        : '（暂无模型）'
      steps.push({ op, params, versionId: null, label: message, message, touchedId: null, ok: true })
      feedbacks.push(`【执行反馈】当前模型列表：\n${listText}\n请继续。`)
      continue
    }
    if (kind === 'model-create') {
      const created = db.createModel(result.meta.params.name, result.meta.params.description)
      steps.push({ op, params, versionId: null, label: message, message, touchedId: created.id, ok: true })
      finalContent = message || `已创建新模型「${created.name}」`
      feedbacks.push(`【执行反馈】已创建新模型「${created.name}」(id=${created.id})，系统将切换至该模型上下文。`)
      continue
    }
    if (kind === 'model-rename') {
      const updated = db.updateModel(model.id, { name: result.meta.params.name })
      steps.push({ op, params, versionId: null, label: message, message, touchedId: null, ok: true })
      finalContent = message || `模型已重命名为「${updated.name}」`
      feedbacks.push(`【执行反馈】当前场景模型已重命名为「${updated.name}」，请继续。`)
      continue
    }

    // 兜底
    steps.push({ op, params, versionId: null, label: message, message, touchedId: null, ok: false })
    feedbacks.push(`【执行反馈】无法识别的动作分类「${kind}」，请修正后重试。`)
  }

  // 循环耗尽兜底：无终态则视为 error（补写 error 消息）
  if (!terminal && !systemError) {
    terminal = { type: 'error', message: '已达到最大执行步数（15 步），本轮中止。请将请求拆分为更小的步骤后重试。' }
    db.addMessage(sessionId, 'error', terminal.message, { metaJson: JSON.stringify({ op: 'error', error: terminal.message }) })
  }

  // 4. 终态消息落库 + final 组装
  if (terminal) {
    if (terminal.type === 'done' || terminal.type === 'ask') {
      finalContent = terminal.message
      db.addMessage(sessionId, 'assistant', terminal.message)
    } else if (terminal.type === 'error') {
      // error 动作已在上面写 error 消息；此处仅设置 final 文案
      finalContent = terminal.message
    }
  }

  // 5. 终态后处理：记忆抽取 + 摘要滚动压缩（LLM 失败静默跳过）
  if (!systemError) {
    await extractMemoriesIfPossible(model.id, sessionId)
    await compressSummaryIfPossible(sessionId)
  }

  const freshSession = db.getSession(sessionId)
  const freshModel = db.getModel(model.id)
  return {
    steps,
    final: systemError
      ? null
      : { role: 'assistant', content: finalContent || '' },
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
    error: systemError,
  }
}

/** 终态后：LLM 结构化抽取 设计意图/偏好/约定/进度，覆盖式 upsert（失败静默跳过） */
export async function extractMemoriesIfPossible(modelId, sessionId) {
  try {
    const history = db.listMessages(sessionId)
    const recent = history.filter((m) => ['user', 'assistant', 'action'].includes(m.role)).slice(-12)
    if (recent.length === 0) return
    const conversationText = recent.map((m) => `${m.role}: ${m.content}`).join('\n')
    const existing = db.listMemories(modelId)
    const { content } = await complete([
      { role: 'user', content: extractMemoriesPrompt(conversationText, existing) },
    ])
    const parsed = parseLooseJson(content)
    if (!parsed || typeof parsed !== 'object') return
    for (const kind of ['设计意图', '偏好', '约定', '进度']) {
      const arr = Array.isArray(parsed[kind]) ? parsed[kind] : []
      const joined = arr.filter((x) => typeof x === 'string' && x.trim()).join('；')
      if (joined) db.upsertMemory(modelId, kind, joined)
    }
  } catch {
    /* LLM 失败静默跳过（任务规格） */
  }
}

/** 终态后：会话消息数 > 24 时，早期消息 + 旧摘要合并压缩为 ≤400 字新摘要（失败保留旧摘要） */
export async function compressSummaryIfPossible(sessionId) {
  try {
    const count = db.countMessages(sessionId)
    if (count <= SUMMARY_TRIGGER) return
    const history = db.listMessages(sessionId)
    const recentIds = new Set(
      history.filter((m) => m.role === 'user' || m.role === 'assistant').slice(-WINDOW_ROUNDS * 2).map((m) => m.id)
    )
    const early = history
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && !recentIds.has(m.id))
      .map((m) => `${m.role}: ${m.content}`)
      .join('\n')
    if (!early.trim()) return
    const session = db.getSession(sessionId)
    const { content } = await complete(
      [{ role: 'user', content: summarizePrompt(session.summary, early) }],
      { jsonObject: false }
    )
    db.setSessionSummary(sessionId, clampSummary(content.trim()))
  } catch {
    /* 失败保留旧摘要（任务规格） */
  }
}