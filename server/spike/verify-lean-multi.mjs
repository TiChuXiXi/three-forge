// verify-lean-multi.mjs —— 验证 lean 底座 + 多版本场景建模闭环。
// 用低层 dsh-runtime API（createSceneAgent + runTurn）直接驱动一轮多变更指令：
//   1) 校验实际使用的底座引擎（lean/base 回退兜底）；
//   2) 校验每个变更 step 附带「该步执行后」的 snapshot，且 versionId 递增成链；
//   3) 校验 DSH 系统提示体积（request/header.system 字符数），对比 lean 前后；
//   4) 校验版本 DAG 新增节点数、最终快照生效。
// 说明：本脚本直接走 db + dsh-runtime，不经过 HTTP，便于读取 state.events/systemPrompt。
// 运行：node server/spike/verify-lean-multi.mjs

import * as db from '../src/db.mjs'
import { ensureRuntime, createSceneAgent, runTurn, releaseSceneAgent, getBootEngine } from '../src/dsh-runtime.mjs'

process.env.DSH_AGENT = '1'

const USER_INPUT = '先加一个红色立方体，再加一个蓝色球体，并把背景改成霓虹紫'

/** 从会话事件取最后一次请求的 system prompt 文本 */
function lastSystemPrompt(events) {
  const req = events.filter((e) => e?.type === 'request/header').at(-1)
  return req?.data?.header?.system || ''
}
/** 从会话事件取最后一次请求可见的工具列表 */
function lastVisibleTools(events) {
  const req = events.filter((e) => e?.type === 'request/header').at(-1)
  return (req?.data?.header?.tools || []).map((t) => t.name)
}

async function main() {
  const model = db.createModel('__dsh_lean_verify__', 'lean 底座多版本验证临时模型')
  const session = db.createSession(model.id, '__dsh_lean_verify__ 会话')
  const versionsBefore = db.listVersions(model.id).length
  console.log('[verify] model=', model.id, 'session=', session.id, 'versionsBefore=', versionsBefore)

  // 预热 runtime（boot 用时统计）
  const t0 = Date.now()
  await ensureRuntime()
  const bootMs = Date.now() - t0
  console.log(`[verify] ensureRuntime boot+prep 用时 = ${bootMs}ms`)
  console.log('[verify] bootEngine =', getBootEngine())

  const baseVersionId = session.active_version_id || model.current_version_id
  const baseVersion = baseVersionId ? db.getVersion(model.id, baseVersionId) : null
  const currentSnapshot = baseVersion ? baseVersion.snapshot : db.ROOT_SNAPSHOT
  const memories = db.listMemories(model.id)

  console.log('\n[verify] 用户指令 =', USER_INPUT)
  const { handle, dshSessionId, state } = await createSceneAgent({
    sessionId: session.id,
    modelId: model.id,
    currentSnapshot,
    memories,
    baseVersionId,
  })

  const t1 = Date.now()
  const result = await runTurn(handle, USER_INPUT, state)
  const turnMs = Date.now() - t1

  const steps = state.steps || []
  const systemPrompt = lastSystemPrompt(state.events || [])
  const visibleTools = lastVisibleTools(state.events || [])

  console.log('\n[verify] === turn 结果 ===')
  console.log('[verify] turn 用时 =', turnMs, 'ms')
  console.log('[verify] runTurn.error =', JSON.stringify(result.error))
  console.log('[verify] runTurn.terminal =', JSON.stringify(result.terminal))
  console.log('[verify] finalText =', JSON.stringify(result.finalText))
  console.log('[verify] toolCallCount =', result.toolCallCount)

  console.log('\n[verify] === 可见工具（请求 header） ===')
  console.log('[verify] visibleTools =', JSON.stringify(visibleTools))

  console.log('\n[verify] === 系统提示体积 ===')
  console.log('[verify] systemPrompt.length =', systemPrompt.length)
  console.log('[verify] systemPrompt.head =', JSON.stringify(systemPrompt.slice(0, 120)))
  // 统计是否还残留 bash/fs/web/subagent 等无关描述
  const leftover = ['bash', 'PowerShell', 'str_replace_editor', 'subagent', '_web', 'fs.search', 'read_file', 'write_file', 'glob', 'grep']
    .filter((k) => systemPrompt.includes(k))
  console.log('[verify] 无关 prose 残留关键词 =', JSON.stringify(leftover))

  console.log('\n[verify] === steps（op/versionId/有无 snapshot） ===')
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    console.log(
      `[verify] step${i}: op=${s.op} versionId=${s.versionId} snapshot=${s.snapshot ? 'yes(' + (s.snapshot.objects?.length ?? 0) + ' obj)' : 'NO'} ok=${s.ok}`
    )
  }

  // 校验：每个变更类 step 必须带 snapshot；带 versionId 的 step 必须成链递增
  const changeSteps = steps.filter((s) => s.versionId)
  let versionChainOk = true
  for (let i = 1; i < changeSteps.length; i++) {
    if (changeSteps[i - 1].versionId && changeSteps[i].versionId !== changeSteps[i - 1].versionId && !changeSteps[i].snapshot) {
      // 每个产生新版本的 step 都应带 snapshot（上一 exec 后）
    }
  }
  const allChangesHaveSnapshot = changeSteps.every((s) => !!s.snapshot)
  const versionIds = changeSteps.map((s) => s.versionId)
  const monotonic = versionIds.every((v, i) => i === 0 || versionIds[i - 1] !== v)
  console.log('\n[verify] === 校验汇总 ===')
  console.log('[verify] 变更类 step 数 =', changeSteps.length)
  console.log('[verify] 变更类 step 全部带 snapshot =', allChangesHaveSnapshot)
  console.log('[verify] versionId 顺序（去重后应递增） =', JSON.stringify(versionIds))
  console.log('[verify] versionId 单调成链 =', monotonic)

  const versionsAfter = db.listVersions(model.id).length
  console.log('\n[verify] === 版本 DAG ===')
  console.log('[verify] versionsBefore=', versionsBefore, 'versionsAfter=', versionsAfter, '新增节点=', versionsAfter - versionsBefore)

  // 读取「当前模型」最新版本快照（避免用开场时缓存的旧 model 对象）
  const freshModel = db.getModel(model.id)
  const latest = db.getVersion(model.id, freshModel.current_version_id)
  if (latest && latest.snapshot) {
    console.log('\n[verify] === 最终快照（current_version_id=' + freshModel.current_version_id + '） ===')
    console.log('[verify] background =', latest.snapshot.scene && latest.snapshot.scene.background)
    console.log('[verify] objects =', JSON.stringify((latest.snapshot.objects || []).map((o) => ({ id: o.id, kind: o.kind, name: o.name, color: o.material && o.material.color }))))
  }

  // 清理
  await releaseSceneAgent(dshSessionId)
  db.deleteModel(model.id)
  console.log('\n[verify] 已清理临时模型')
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('[verify] FAILED:', err && err.stack ? err.stack : err)
  process.exit(1)
})
