// spike.mjs —— 验证「把 DeepSeek Harness (DSH) 接入本项目做场景建模」的可编程链路是否跑得通。
// 这是临时 SPIKE 脚本，可随 server/spike/ 一起删除，不改动 server/src、actions.mjs、前端。
//
// 思路（方案 B：file URL 显式加载 DSH 各包，脚本放工作区）：
//   1) 用 dsh-app-boot 的 boot() 加载 dsh-base 的 cordis.patch.yml（完整底座，含 llm/session/agent/agent-loop/tools/system-prompt）。
//   2) 全局注册场景工具 scene_obj_add（defineTool），其 execute 调本项目 actions.mjs 的 apply()。
//   3) 通过 systemPrompt.context() 注入固定快照；在 create 的 setup 里 restrict 工具白名单到只留 scene_obj_add。
//   4) followup → whenIdle，再从 agent.session.events 读出工具调用与最终文本。
//
// 运行（Node ≥22）：
//   node server/spike/spike.mjs
// 沙箱说明：boot 会起子进程/工具，若被沙箱拦截，用 sandbox_permissions 放宽单次运行。

import { pathToFileURL } from 'node:url'
import crypto from 'node:crypto'
import fs from 'node:fs'

// ---------- DSH 路径（本机安装根） ----------
const DSH_ROOT = 'C:/Users/zdz20/AppData/Local/nvm/v22.23.2/node_modules/@deepseek-ai/dsh'
const dshPkgUrl = (name) => pathToFileURL(`${DSH_ROOT}/node_modules/@deepseek-ai/${name}/lib/index.js`).href
const basePatchPath = `${DSH_ROOT}/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml`
// 裸包名解析基址：loader 从这里往上找 node_modules，从而 resolve 到 DSH 自带的全部 @deepseek-ai/*。
const bareModuleBaseUrl = pathToFileURL(`${DSH_ROOT}/`).href

// ---------- 本项目 actions.mjs（复用，不改动） ----------
import { apply } from '../src/actions.mjs'

// ---------- 固定初始快照 ----------
const INITIAL_SNAPSHOT = {
  scene: { background: '#101020', ground: { visible: true, grid: true, color: '#333355', size: 20 } },
  objects: [],
}

// spike 进程内的「当前快照」状态；scene_obj_add 的 execute 对它执行 apply 并写回。
const state = { snapshot: structuredClone(INITIAL_SNAPSHOT) }

const log = (...a) => console.log('[spike]', ...a)

async function main() {
  let ctx
  let handle
  try {
    log('=== step 0: 加载 DSH 包 ===')
    const { boot, loadOverlayPatches } = await import(dshPkgUrl('dsh-app-boot'))
    const { defineTool } = await import(dshPkgUrl('dsh-tools'))
    const { createUserMessage } = await import(dshPkgUrl('dsh-llm'))

    // 沙箱内写工作区外会被 EPERM：把会话持久化 root 定向到工作区内的临时目录
    const spikeSessionsDir = new URL('.sessions', import.meta.url).pathname.replace(/^\//, '')
    fs.mkdirSync(spikeSessionsDir, { recursive: true })
    log(`  spike persistence root = ${spikeSessionsDir}`)

    log('=== step 1: boot() 加载 dsh-base 底座 ===')
    const patches = loadOverlayPatches('dsh-spike', basePatchPath)
    log(`  base patch rows: ${patches.length}`)
    const configPath = pathToFileURL(new URL('./cordis.yml', import.meta.url).pathname).href.replace(/^file:\/\/\//, 'file:///')
    // 兼容 Windows 盘符：pathToFileURL 直接可用
    const absConfig = new URL('./cordis.yml', import.meta.url)
    // 追加自定义 patch：把会话持久化 root 改到工作区内（沙箱可写），避免 .dsh/sessions 写入被 EPERM
    const persistenceOverride = { id: 'session-persistence-jsonl', config: { root: spikeSessionsDir } }
    ctx = await boot('dsh-spike', absConfig.pathname.replace(/^\//, ''), [...patches, persistenceOverride], undefined, bareModuleBaseUrl)
    log('  boot() OK, ctx services:')
    for (const s of ['llm', 'session', 'agent', 'agents', 'tools', 'systemPrompt', 'agentLoop']) {
      log(`    ctx.${s} = ${ctx.get(s) ? 'present' : 'MISSING'}`)
    }

    log('=== step 2: 定义并全局注册 scene_obj_add ===')
    const sceneObjAdd = defineTool({
      name: 'scene_obj_add',
      description: '在场景中新增一个物体（确定性地改写场景快照）。参数 kind 传物体类型（如 box/sphere/cylinder），name 传物体的中文名。',
      parameters: {
        kind: { type: 'string', enum: ['box', 'sphere', 'cylinder', 'cone', 'torus', 'plane', 'text', 'group', 'ambient-light', 'directional-light', 'point-light'], required: true },
        name: { type: 'string' },
      },
      output: {
        schema: { type: 'json' },
        render(args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      execute(args) {
        // 调本项目 actions.mjs 的 apply()，执确定性动作 obj.add
        const result = apply(state.snapshot, {
          op: 'obj.add',
          params: { kind: args.kind, name: args.name },
          message: '添加一个物体',
        })
        if (result.ok && result.snapshot) {
          state.snapshot = result.snapshot // 写回新快照，形成闭环
        }
        log(`  scene_obj_add.execute => ok=${result.ok} touchedId=${result.touchedId} msg=${result.message}`)
        return {
          ok: result.ok,
          message: result.message,
          touchedId: result.touchedId,
          objectCount: state.snapshot.objects.length,
          snapshot: state.snapshot,
        }
      },
    })
    ctx.tools.register(sceneObjAdd)
    log('  scene_obj_add registered globally')

    log('=== step 3: 通过 create 的 setup 注入快照 context + restrict 白名单 ===')
    const sessionId = 'spike-' + crypto.randomUUID()
    // 监听 agent 生命周期 / 会话事件，便于诊断 turn 是否真的驱动
    const onAgentStatus = (agent, status) => log(`  [agent-evt] status=${status}`)
    const onAgentError = (payload) => log(`  [agent-evt] error=${JSON.stringify(payload)}`)
    const onSessionEvent = (session, event) => {
      const brief = typeof event?.type === 'string' ? event.type : '??'
      log(`  [session-evt] type=${brief}`)
    }
    // 注意：agent 事件是 scope-filtered，这里挂到 boot ctx 上全局订阅会话事件以观察
    ctx.on('session/event', onSessionEvent)

    handle = await ctx.agents.create({
      sessionId,
      meta: { cwd: process.cwd(), origin: 'subagent', delegationDepth: 1 },
      agentOptions: { provider: 'deepseek-official', model: 'deepseek-v4-flash-vision-exp', maxTokens: 1024 },
      setup: (agentCtx) => {
        // 注入固定快照（一段用户角色动态上下文，模型可见）
        agentCtx.systemPrompt.context({
          name: 'spike:snapshot',
          order: 10,
          text: `当前场景快照(JSON)：\n${JSON.stringify(state.snapshot)}`,
        })
        // 指明唯一可用工具是 scene_obj_add，引导模型调用
        agentCtx.systemPrompt.section({
          name: 'spike:persona',
          order: 0,
          text: '你是场景建模助手。当前唯一能用的工具是 scene_obj_add。用户要求“添加一个立方体盒子”之类指令时，调用 scene_obj_add(kind=box)。',
        })
      },
    })
    log(`  agent created, id=${handle.agent.id}, status=${handle.agent.status}`)
    log(`  agent.options = ${JSON.stringify(handle.agent.options)}`)
    log(`  session cwd = ${handle.agent.session.header.cwd}`)

    // 在创建后于 agent.ctx（已正确 scope）上做 restrict，规避 setup 阶段 scope 尚未绑定
    log('=== restrict on agent.ctx ===')
    handle.agent.ctx.tools.restrict({ allow: ['scene_obj_add'] })
    const visible = handle.agent.ctx.tools.schemas().map((t) => t.name)
    log(`  visible tools after restrict = ${JSON.stringify(visible)}`)

    log('=== step 4: followup 跑一次 turn ===')
    log('  agent.status before followup =', handle.agent.status)
    const userMsg = createUserMessage({
      content: [{ type: 'text', text: '添加一个立方体盒子' }],
      source: { kind: 'user' },
    })
    handle.agent.followup(userMsg)
    log('  agent.status right after followup =', handle.agent.status)
    await handle.agent.whenIdle()
    log('  agent.status after whenIdle =', handle.agent.status)

    log('=== step 5: 读取 session 事件（工具调用 / 最终文本） ===')
    const events = handle.agent.session.events
    log(`  total session events = ${events.length}`)
    const toolCalls = events.filter((e) => e.type === 'tool/call')
    const toolResults = events.filter((e) => e.type === 'tool/result')
    const assistantMsgs = events.filter((e) => e.type === 'assistant/message')
    const turnEnds = events.filter((e) => e.type === 'turn/end')
    const reqHeaders = events.filter((e) => e.type === 'request/header')
    log(`  tool/call count = ${toolCalls.length}, tool/result count = ${toolResults.length}, assistant/message count = ${assistantMsgs.length}`)
    log(`  request/header count = ${reqHeaders.length}`)
    for (const tc of toolCalls) {
      log(`  TOOL_CALL name=${tc.data.name} args=${tc.data.arguments}`)
    }
    if (reqHeaders.length) {
      const hdr = reqHeaders.at(-1).data.header
      log(`  last request/header: provider=${hdr.config.provider} model=${hdr.config.model} tools=${(hdr.tools || []).map((t) => t.name)}`)
      log(`  system prompt head = ${(hdr.system || '').slice(0, 80)}`)
    }
    for (const am of assistantMsgs) {
      const text = (am.data.message?.content || [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('')
      if (text) log(`  ASSISTANT[${am.data.turn}.${am.data.step}] text=${text}`)
    }
    for (const te of turnEnds) {
      log(`  TURN_END turn=${te.data.turn} reason=${JSON.stringify(te.data.reason)}`)
    }

    // step 6（可选）：打印 apply 返回的新快照状态
    log('=== step 6: apply 结果确认 ===')
    log(`  final state.snapshot.objects.length = ${state.snapshot.objects.length}`)
    if (state.snapshot.objects.length > 0) {
      const obj = state.snapshot.objects[0]
      log(`  object[0] = ${JSON.stringify({ id: obj.id, kind: obj.kind, name: obj.name })}`)
    }

    log('=== SPIKE DONE ===')
  } catch (err) {
    console.error('[spike] FAILED:', err && err.stack ? err.stack : err)
    process.exitCode = 1
  } finally {
    try { await handle?.dispose?.() } catch (e) { console.error('[spike] dispose agent err', e) }
    try { await ctx?.fiber?.dispose?.() } catch (e) { console.error('[spike] dispose ctx err', e) }
  }
}

main()
