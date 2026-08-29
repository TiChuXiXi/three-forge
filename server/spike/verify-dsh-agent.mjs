// verify-dsh-agent.mjs —— 最小复现：验证 DSH 旁路跑通真实闭环。
// 流程：建临时模型/会话 → chatDsh（DSH 路径）→ 校验 a)走 DSH b)真实调场景工具 c)apply 生效
//       d)SQLite 版本节点增加 e)返回 steps/final 契约字段。跑完清理临时模型。
// 运行：node server/spike/verify-dsh-agent.mjs
// 需要项目 settings 表已配置 llm_api_key / llm_base_url / llm_model（DSH 复用该配置）。

import * as db from '../src/db.mjs'
import { chatDsh } from '../src/agent-dsh.mjs'

process.env.DSH_AGENT = '1' // 开启 DSH 旁路

async function main() {
  const model = db.createModel('__dsh_verify__', 'DSH 链路验证临时模型')
  const session = db.createSession(model.id, '__dsh_verify__ 会话')
  const versionsBefore = db.listVersions(model.id).length
  console.log('[verify] model=', model.id, 'session=', session.id, 'versionsBefore=', versionsBefore)

  const userInput = '新建一个蓝色的立方体盒子，放在地面上'
  console.log('\n[verify] chatDsh 输入 =', userInput)

  const res = await chatDsh(session.id, userInput)

  const versionsAfter = db.listVersions(model.id).length
  console.log('\n[verify] === 结果 ===')
  console.log('[verify] steps =', JSON.stringify(res && res.steps, null, 2))
  console.log('[verify] final =', JSON.stringify(res && res.final, null, 2))
  console.log('[verify] session.active_version_id =', res && res.session && res.session.active_version_id)
  console.log('[verify] model.current_version_id =', res && res.model && res.model.current_version_id)
  console.log('[verify] error =', JSON.stringify(res && res.error, null, 2))

  // 校验：版本数是否增加（apply 是否落版本 DAG）
  console.log('\n[verify] === 版本校验 ===')
  console.log('[verify] versionsBefore=', versionsBefore, 'versionsAfter=', versionsAfter, 'delta=', versionsAfter - versionsBefore)

  // 读最终快照确认 apply 生效
  const latest = res && res.model && res.model.current_version_id ? db.getVersion(model.id, res.model.current_version_id) : null
  console.log('\n[verify] === 当前版本快照 ===')
  if (latest && latest.snapshot) {
    console.log('[verify] snapshot.scene.background =', latest.snapshot.scene && latest.snapshot.scene.background)
    console.log('[verify] snapshot.objects =', JSON.stringify((latest.snapshot.objects || []).map((o) => ({ id: o.id, kind: o.kind, name: o.name, color: o.material && o.material.color, pos: o.transform && o.transform.position })), null, 2))
  } else {
    console.log('[verify] 无最新版本（DSH 未产生变更动作？）')
  }

  // 清理
  db.deleteModel(model.id)
  console.log('\n[verify] 已删除临时模型')
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('[verify] FAILED:', err && err.stack ? err.stack : err)
  process.exit(1)
})
