// dsh-runtime.mjs —— 封装 DeepSeek Harness (DSH) 运行时，把本项目接入 DSH 做场景建模旁路。
// 目标：POST /chat 启用 DSH 时，由 DSH 的 agent（真实 LLM 工具循环）驱动场景工具，产出与
//      现有契约兼容的 {steps, final, session, model}；未启用时回退 agent.mjs 原逻辑。
//
// 关键机制：
//   - boot 一次（单例 token），用 dsh-base 完整底座 patch + 会话持久化 root 定向到工作区；
//   - LLM 配置复用项目 settings（llm.mjs 的 llmConfig()）：把 base_url/api_key/model 注入环境，
//     让 DSH 的 deepseek-official provider 解析到项目的端点与 Key（不依赖 ~/.dsh 凭据）；
//   - 工具循环由 dsh-scene-tools.mjs 提供的 scene_* 工具驱动，按 agent（dshSessionId）隔离状态；
//   - 每个 agent 通过 restrict 只暴露场景工具白名单（隐藏 bash/fs/web/subagent 等危险/无关工具）。

import { pathToFileURL } from 'node:url'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { llmConfig } from './llm.mjs'
import { snapshotToText, memoriesToText } from './prompts.mjs'
import { buildSceneTools, sceneToolNames } from './dsh-scene-tools.mjs'
import * as db from './db.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))

// ---------- DSH 安装根（取自 spike；可用 DSH_ROOT 环境变量覆盖） ----------
const DSH_ROOT = process.env.DSH_ROOT
  || 'C:/Users/zdz20/AppData/Local/nvm/v22.23.2/node_modules/@deepseek-ai/dsh'

// 按名字动态 import DSH 的某个包（file URL，不 npm i 进 server）
function dshPkgUrl(name) {
  return pathToFileURL(`${DSH_ROOT}/node_modules/@deepseek-ai/${name}/lib/index.js`).href
}

// ---------- 运行时单例 ----------
let ctx = null
let earlyError = null
let bootPromise = null
// 实际使用的底座引擎：'lean' = 最小底座；'base' = 完整 dsh-base（回退兜底）
let bootEngine = null
// 场景工具全局注册一次（工具 execute 通过 getState(dshSessionId) 按 agent 取状态）
let sceneToolsReady = false
// agent 执行状态注册表（dshSessionId → {modelId,sessionId,snapshot,lastVersionId,steps,terminal}）
const sceneStates = new Map()

// DSH 会话持久化 root（写在工作区内，避免沙箱 EPERM）
const DSH_SESSIONS_DIR = join(__dirname, '..', 'data', 'dsh-sessions')
// 中性 cwd：避免 agent-instructions 注入项目 AGENTS.md 等大段指令
const DSH_CWD_DIR = join(__dirname, '..', 'data', 'dsh-cwd')
// 会话持久化 root 覆盖（boot patch 之一；把 JSONL 会话 root 定向到工作区）
const persistenceOverride = { id: 'session-persistence-jsonl', config: { root: DSH_SESSIONS_DIR } }

/**
 * 把项目 settings（llm.mjs 的 llmConfig()）注入环境，供 DSH 的 deepseek-official provider
 * 解析 baseURL / apiKey。apiKey 每次 createSceneAgent 前刷新，保证「设置」修改后 DSH 也能用新值。
 */
function syncSettingsEnv() {
  const { baseUrl, apiKey, model } = llmConfig()
  if (apiKey) process.env.DEEPSEEK_API_KEY = apiKey
  if (baseUrl) process.env.DEEPSEEK_BASE_URL = baseUrl
  return { model }
}

/**
 * 安全解析 JSON；解析失败或非预期回退 fallback。
 */
function parseJsonSafe(text, fallback = null) {
  if (text == null || text === '') return fallback
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

/** mcp_servers 合法 serverName 名（与 dsh-mcp-client 的 SERVER_NAME_PATTERN 一致） */
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/**
 * 按 settings 中 mcp_servers 配置，生成 dsh-mcp-client 插件的 boot patch（{insert:[...]}）。
 * 仅对 enabled !== false 的条目生成插件 entry；serverName 重复、缺 command/url 的条目
 * 跳过并 console.warn。返回 null 表示无需注入任何 MCP 插件。
 */
function buildMcpPatch() {
  const list = parseJsonSafe(db.getSettings().mcp_servers, [])
  if (!Array.isArray(list)) return null
  const seen = new Set()
  const entries = []
  for (const srv of list) {
    if (!srv || typeof srv !== 'object' || Array.isArray(srv)) continue
    if (srv.enabled === false) continue
    const serverName = srv.serverName
    if (typeof serverName !== 'string' || !SERVER_NAME_PATTERN.test(serverName)) {
      console.warn(`[dsh-runtime] 跳过 MCP server：serverName 非法 ${String(serverName)}`)
      continue
    }
    if (seen.has(serverName)) {
      console.warn(`[dsh-runtime] 跳过重复 MCP serverName: ${serverName}`)
      continue
    }
    seen.add(serverName)
    const transport = srv.transport
    if (transport === 'stdio' && typeof srv.command !== 'string') {
      console.warn(`[dsh-runtime] 跳过 MCP server ${serverName}：stdio 缺 command`)
      continue
    }
    if (transport === 'streamable-http' && typeof srv.url !== 'string') {
      console.warn(`[dsh-runtime] 跳过 MCP server ${serverName}：streamable-http 缺 url`)
      continue
    }
    // 只保留插件 zod schema 认识且有值的字段（undefined/null/'' 丢弃；args 空数组保留）
    const config = {}
    for (const k of ['serverName', 'transport', 'command', 'args', 'cwd', 'env', 'url', 'headers', 'toolCallTimeoutMs', 'failOnStartupError']) {
      const v = srv[k]
      if (v === undefined || v === null || v === '') continue
      config[k] = v
    }
    entries.push({ id: 'mcp-' + serverName, name: '@deepseek-ai/dsh-mcp-client', config })
  }
  if (entries.length === 0) return null
  return { insert: entries }
}

/** 确保 boot 成功（幂等）；返回 { ctx, createUserMessage, defineTool, getState } */
export async function ensureRuntime() {
  const mcpPatch = buildMcpPatch()
  // 组装 bootstrap patches：overlay（lean/base）+ mcp 插件 + 持久化 root 覆盖
  const assemblePatches = (overlay) => {
    const arr = [...overlay]
    if (mcpPatch) arr.push(mcpPatch)
    arr.push(persistenceOverride)
    return arr
  }
  if (ctx) return runtimeApi()
  if (earlyError) throw earlyError
  if (bootPromise) {
    // 并发等待同一次 boot
    await bootPromise
    if (ctx) return runtimeApi()
    if (earlyError) throw earlyError
    throw new Error('DSH boot 未成功')
  }
  bootPromise = (async () => {
    // 目录准备（工作区内可写）
    fs.mkdirSync(DSH_SESSIONS_DIR, { recursive: true })
    fs.mkdirSync(DSH_CWD_DIR, { recursive: true })

    const { boot, loadOverlayPatches } = await import(dshPkgUrl('dsh-app-boot'))
    const { defineTool } = await import(dshPkgUrl('dsh-tools'))
    const { createUserMessage } = await import(dshPkgUrl('dsh-llm'))

    // 空根配置 + 底座 patch + 持久化 root 覆盖
    const basePatchPath = `${DSH_ROOT}/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml`
    const leanPatchPath = join(__dirname, 'dsh-boot.lean.patch.yml')
    const absConfig = new URL('./dsh-boot.cordis.yml', import.meta.url)
    const bareModuleBaseUrl = pathToFileURL(`${DSH_ROOT}/`).href

    // 先尝试 lean 最小底座，显著减小注入 system prompt 的无关 proxy/工具说明；
    // 若最小底座 boot 失败（缺行/依赖不满足），回退完整 dsh-base 兜底，保证可用。
    try {
      const leanPatches = loadOverlayPatches('dsh-three-forge', leanPatchPath)
      ctx = await boot('dsh-three-forge', absConfig.pathname.replace(/^\//, ''), assemblePatches(leanPatches), undefined, bareModuleBaseUrl)
      bootEngine = 'lean'
      console.log('[dsh-runtime] 使用 lean 最小底座启动成功')
    } catch (leanErr) {
      console.warn(`[dsh-runtime] lean 底座启动失败，回退完整 dsh-base 兜底：${leanErr?.message || leanErr}`)
      const basePatches = loadOverlayPatches('dsh-three-forge', basePatchPath)
      ctx = await boot('dsh-three-forge', absConfig.pathname.replace(/^\//, ''), assemblePatches(basePatches), undefined, bareModuleBaseUrl)
      bootEngine = 'base'
      console.warn('[dsh-runtime] 已回退到完整 dsh-base 兜底')
    }

    // 全局注册场景工具
    const toolsDefs = buildSceneTools({ defineTool, getState: (k) => sceneStates.get(k) })
    for (const t of toolsDefs) ctx.tools.register(t)
    sceneToolsReady = true
    // 供 dsh-scene-tools 反向校验白名单
    const names = sceneToolNames()
    if (names.length === 0) throw new Error('scene tool names 为空')
    return undefined
  })()

  try {
    await bootPromise
  } catch (err) {
    earlyError = err
    throw err
  }
  return runtimeApi()
}

/** 组装对外 API 引用 */
function runtimeApi() {
  return { ctx, sceneToolNames, syncSettingsEnv, getBootEngine }
}

/** 当前实际使用的底座引擎：'lean' | 'base' | null（未 boot） */
export function getBootEngine() {
  return bootEngine
}

/**
 * 创建场景 agent（真实 LLM 工具循环，串行单 agent）。
 * @param {object} opts
 * @param {string} opts.sessionId   项目会话 id（用于 db.advanceVersion / addMessage）
 * @param {string} opts.modelId     项目模型 id
 * @param {object} opts.currentSnapshot  本轮初始快照（会话 active 版本）
 * @param {Array}  opts.memories    项目长期记忆
 * @param {string|null} opts.baseVersionId 基准版本 id（parent 链头）
 * @returns {Promise<{handle, dshSessionId, state}>}
 */
export async function createSceneAgent({ sessionId, modelId, currentSnapshot, memories = [], baseVersionId = null }) {
  const api = await ensureRuntime()
  if (!api.ctx) throw new Error('DSH runtime 未就绪')
  const { model } = syncSettingsEnv() // 刷新 key + 读最新模型名

  const dshSessionId = 'dsh_' + crypto.randomUUID().replace(/-/g, '')
  const state = {
    modelId,
    sessionId,
    snapshot: structuredClone(currentSnapshot),
    lastVersionId: baseVersionId,
    steps: [],
    terminal: null,
  }
  sceneStates.set(dshSessionId, state)

  const snapshotText = [
    `【模型状态】模型 id=${modelId}，当前基准版本 ${baseVersionId || '（空）'}`,
    '【当前场景快照（操作真相源，物体 id 以此为准）】',
    snapshotToText(state.snapshot),
  ].join('\n')
  const memoryText = memoriesToText(memories)

  const setup = (agentCtx) => {
    agentCtx.systemPrompt.context({
      name: 'scene:snapshot',
      order: 100,
      text: snapshotText,
    })
    if (memoryText) {
      agentCtx.systemPrompt.context({
        name: 'scene:memories',
        order: 101,
        text: `【长期记忆】\n${memoryText || '（暂无）'}`,
      })
    }
    agentCtx.systemPrompt.section({
      name: 'scene:persona',
      order: 0,
      text: [
        '你是 NEXUS Forge 场景建模 Agent。你可以且只能调用 scene_* 开头的工具来操作 Three.js 3D 场景。',
        '每次只做一个动作，一次聚焦一个物体；不要批量改动。调用工具后，根据返回的最新快照决定下一步，直到完成用户要求。',
        '新增/修改/删除/显隐/背景/地面/清空都会生成新版本并推进场景状态；查询类（scene_snapshot / scene_list / scene_obj_select）不会产生版本。',
        '需要用户补充信息或确认危险操作时调用 scene_ask；遇到无法继续的错误调用 scene_error。',
        '任务完成后，用一句中文话向用户总结你做了什么、当前场景状态，不要再调用工具。',
        '颜色统一使用 #RRGGBB；位置单位为米；物体命名用有意义的中文名。',
      ].join('\n'),
    })
  }

  const handle = await api.ctx.agents.create({
    sessionId: dshSessionId,
    meta: { cwd: DSH_CWD_DIR, origin: 'subagent', delegationDepth: 1 },
    agentOptions: { provider: 'deepseek-official', model, maxTokens: 2048 },
    setup,
  }).catch((err) => {
    // agent 创建失败：清理已登记的执行状态，避免泄漏
    sceneStates.delete(dshSessionId)
    throw err
  })

  // 创建后于 agent 的 scoped ctx 上 restrict 白名单：只暴露场景工具 + 已挂载的 mcp__ 工具。
  // mcp__ 工具由 dsh-mcp-client 在 boot 时注册到全局工具层，需动态并入 allow，否则 agent 无法调用。
  // 整个 restrict 段兜底 try/catch：一旦 restrict（或取工具视图）抛错，必须清理已登记的 sceneStates
  // 并 dispose agent，否则会留下泄漏的内存条目。修复前 restrict 不在 catch 内，抛错会留下泄漏。
  try {
    state.handle = handle
    let mcpNames = []
    try {
      const tview = handle.agent.ctx.tools.view?.()
      const names = tview?.knownNames || tview?.restrictableNames || []
      mcpNames = [...names].filter((n) => n.startsWith('mcp__'))
    } catch {
      // 视图不可用时退回纯场景白名单（等价于未接入 MCP）
    }
    const allow = [...api.sceneToolNames(), ...mcpNames]
    handle.agent.ctx.tools.restrict({ allow })
  } catch (err) {
    // restrict 失败：清理已登记状态并 dispose agent，避免内存残留
    sceneStates.delete(dshSessionId)
    try { await handle.dispose?.() } catch { /* ignore */ }
    throw err
  }

  return { handle, dshSessionId, state }
}

/** 缓存 DSH 的 createUserMessage / defineTool 引用（与 ensureRuntime 共用一次 import） */
async function loadDshApi() {
  const { defineTool } = await import(dshPkgUrl('dsh-tools'))
  const { createUserMessage } = await import(dshPkgUrl('dsh-llm'))
  return { defineTool, createUserMessage }
}

/**
 * 跑一轮 turn：followup + whenIdle + 读会话结果。
 * @param {object} handle  createSceneAgent 返回的 handle
 * @param {string} userText 用户本轮指令
 * @param {object} state   该 agent 的执行状态
 * @returns {Promise<{steps, finalText, terminal, toolCallCount}>}
 */
export async function runTurn(handle, userText, state) {
  const { createUserMessage } = await loadDshApi()
  const userMsg = createUserMessage({
    content: [{ type: 'text', text: userText }],
    source: { kind: 'user' },
  })

  // followup 可能抛：内容非法等，捕获后转为 error 终态
  try {
    handle.agent.followup(userMsg)
  } catch (err) {
    state.terminal = { type: 'error', message: `DSH followup 失败：${err.message}` }
    state.steps.push({ op: 'error', params: {}, versionId: null, label: state.terminal.message, message: state.terminal.message, touchedId: null, ok: true })
    return { ...collectResult(state), toolCallCount: 0 }
  }

  // whenIdle 在 LLM 调用失败（无 key / key 无效 / 限流 / 上游异常）时会 throw（agent-loop throwError）：
  // 冒泡给上层作为系统级错误返回，避免伪装成正常完成。
  try {
    await handle.agent.whenIdle()
  } catch (err) {
    return {
      steps: state.steps || [],
      finalText: '',
      terminal: null,
      toolCallCount: 0,
      error: { message: err?.message || String(err), code: err?.code || 'llm_upstream_error' },
    }
  }

  attachEvents(state, handle.agent.session.events || [])
  return collectResult(state)
}

/** 从会话事件读最终助手文本 + 汇总步骤/终态 */
function collectResult(state) {
  const events = state.events || []
  const assistantText = lastAssistantText(events)
  const terminal = state.terminal || (assistantText ? { type: 'done', message: assistantText } : { type: 'done', message: '（本轮无动作）' })
  // done 且模型有更丰富总结文本时用之；ask/error 必须用工具回传的 message（提问/错误）
  const finalText = (terminal.type === 'ask' || terminal.type === 'error' || !assistantText) ? terminal.message : assistantText
  const toolCallCount = state.steps ? state.steps.filter((s) => s.ok).length : 0
  return { steps: state.steps, finalText, terminal, toolCallCount, error: null }
}

/** 从事件数组提取最后一条非空助手文本 */
function lastAssistantText(events) {
  let text = ''
  for (const e of events) {
    if (e?.type === 'assistant/message' && e.data?.message?.content) {
      const t = (Array.isArray(e.data.message.content) ? e.data.message.content : [])
        .filter((b) => b?.type === 'text')
        .map((b) => b.text || '')
        .join('')
      if (t.trim()) text = t
    }
  }
  return text
}

/** 事件读取要在 .data 层；把 session.events 附加到 state 后再 collectResult */
export function attachEvents(state, events) {
  state.events = events
}

/** 释放单个 agent（单轮对话结束调用，避免多轮累积态泄漏）；可安全重复调用 */
export async function releaseSceneAgent(dshSessionId) {
  const s = sceneStates.get(dshSessionId)
  if (!s) return
  sceneStates.delete(dshSessionId)
  try { await s.handle?.dispose?.() } catch { /* ignore */ }
}

/** 释放运行时（测试脚本用；生产服务器进程生命周期内不调用） */
export async function dispose() {
  for (const k of [...sceneStates.keys()]) await releaseSceneAgent(k)
  if (ctx) {
    try { await ctx?.fiber?.dispose?.() } catch { /* ignore */ }
    ctx = null
  }
  sceneToolsReady = false
  bootEngine = null
  bootPromise = null
  earlyError = null
}

export { sceneToolNames }
