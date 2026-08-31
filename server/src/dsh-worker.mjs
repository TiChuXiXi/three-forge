// dsh-worker.mjs —— DSH 常驻子进程入口。
// 目标：把 DSH 的 boot + agent 运行隔离到独立子进程，主进程只经 IPC 收发结果，降低主进程内存压力。
// 主进程（dsh-worker-client）用 fork/spawn 启动本文件；本进程内维护独立的 ctx / sceneStates。
//
// 协议（主进程 ↔ 子进程，全部经 process.send/message）：
//   子进程 → 主进程：
//     { kind: 'ready' }                          启动成功（ensureRuntime boot 完成）
//     { kind: 'ready-error', message }           启动失败（随后进程退出）
//     { id, kind: 'result', result }             chat 正常完成（契约响应体）
//     { id, kind: 'error', error }               chat 抛错（{name,status,httpStatus,code,message}）
//     { id, kind: 'pong' }                       ping 响应
//   主进程 → 子进程：
//     { kind: 'chat', id, sessionId, content }   执行一轮 DSH 建模
//     { kind: 'ping', id }                       轻量 IPC 往返（验证用，不触达 LLM）
//
// 说明：进程退出时不主动删除 JSONL（由主进程周期清理），避免清理职责重复。

import { ensureRuntime } from './dsh-runtime.mjs'
import { runDshChat } from './dsh-chat.mjs'

/** 启动是否已就绪（ensureRuntime boot 是否完成） */
let booted = false

/** 启动：首次 import 后立刻 boot 一次，成功发 ready，失败发 ready-error 后退出，让主进程重建 */
async function init() {
  try {
    await ensureRuntime()
    booted = true
    if (process.send) process.send({ kind: 'ready' })
  } catch (err) {
    if (process.send) process.send({ kind: 'ready-error', message: err?.message || String(err) })
    process.exit(1)
  }
}

// ---------- IPC 消息处理 ----------
process.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return
  const { id, kind } = msg

  // ping：轻量 IPC 往返（验证用，不触达 LLM，不污染生产接口）
  if (kind === 'ping') {
    if (process.send) process.send({ id, kind: 'pong' })
    return
  }

  if (kind !== 'chat') return

  // 防御：若消息在 init 完成前到达（理论 init 已 await），先拒绝
  if (!booted) {
    if (process.send) {
      process.send({
        id,
        kind: 'error',
        error: { name: 'AgentError', status: 503, code: 'dsh_worker_not_ready', message: 'DSH worker 尚未就绪' },
      })
    }
    return
  }

  try {
    const result = await runDshChat(msg.sessionId, msg.content)
    if (process.send) process.send({ id, kind: 'result', result })
  } catch (err) {
    // 把错误的 status/code/httpStatus/name 一起传回，主进程据此还原成 AgentError / LlmError
    if (process.send) {
      process.send({
        id,
        kind: 'error',
        error: {
          name: err?.name || 'Error',
          status: err?.status || err?.httpStatus || 500,
          httpStatus: err?.httpStatus,
          code: err?.code || 'llm_upstream_error',
          message: err?.message || String(err),
        },
      })
    }
  }
})

init()
