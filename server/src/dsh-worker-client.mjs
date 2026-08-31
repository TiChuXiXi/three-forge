// dsh-worker-client.mjs —— 主进程侧的 DSH worker 客户端。
// 目标：主进程不直接跑 DSH，而是 fork/spawn 一个常驻子进程（dsh-worker.mjs），经 IPC 收发结果。
// 职责：
//   - 懒启动：首次 chat()/ping()/preheat() 才启动 worker，等 {kind:'ready'}（ready-error → 标记不可用）；
//   - IPC multiplexing：按自增 id 路由响应到 pending，支持并发请求 + 超时；
//   - 崩溃/超时恢复：worker exit 或请求超时 → 拒绝对应 pending + 置空，下次请求自动重建；
//   - 错误还原：把子进程回传的 {name,status,httpStatus,code,message} 还原成主进程可识别的
//     AgentError / LlmError，使 index.mjs 的 ah 包装 + 错误中间件能正确映射 HTTP 状态码与 body。
//
// 本模块只在主进程运行；dsh-runtime / dsh-chat 仅在子进程内 import（避免子进程连带主进程逻辑）。

import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { AgentError } from './agent.mjs'
import { LlmError } from './llm.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
// worker 入口：与同目录 dsh-worker.mjs 同路径
const WORKER_PATH = join(__dirname, 'dsh-worker.mjs')

/** 单次 DSH 请求超时（毫秒），可用环境变量覆盖 */
const WORKER_TIMEOUT_MS = Number(process.env.DSH_WORKER_TIMEOUT_MS) || 120_000
/** 用于 ping 的短超时（验证用） */
const PING_TIMEOUT_MS = 5_000
/** worker 启动（DSH boot）等待就绪的超时（毫秒），避免 boot 挂起导致 ensureWorker 永悬 */
const BOOT_TIMEOUT_MS = 60_000

// ---------- 单例状态 ----------
let worker = null
let ready = false
let booting = null
let nextId = 1
/** id → {resolve, reject, timer} */
const pending = new Map()

/**
 * 把子进程回传的错误信息还原成主进程可识别错误。
 * LlmError 走 index.mjs 错误中间件的 LlmError 分支（status=httpStatus/code）；
 * 其余按 AgentError 处理（status/body=message）。
 */
function buildError(errInfo) {
  if (!errInfo) return new AgentError('DSH worker 未知错误', 500, 'dsh_worker_error')
  if (errInfo.name === 'LlmError') {
    return new LlmError(errInfo.code || 'llm_upstream_error', errInfo.message || 'LLM 错误', errInfo.httpStatus || errInfo.status || 502)
  }
  return new AgentError(errInfo.message || 'DSH worker 错误', errInfo.status || 500, errInfo.code || null)
}

/** 拒绝所有 pending（超时/退出/释放时统一清理） */
function rejectAllPending(errInfo) {
  for (const { reject, timer } of pending.values()) {
    clearTimeout(timer)
    reject(buildError(errInfo))
  }
  pending.clear()
}

/** worker 就绪后挂常驻消息/退出监听 */
function attachResident(w) {
  w.on('message', handleMessage)
  w.on('exit', (_code, _signal) => {
    // 仅当退出的还是当前 worker 时才重置全局（防止旧 worker 的收尾事件误伤已重建的新 worker）
    if (worker === w) {
      ready = false
      worker = null
      booting = null
      rejectAllPending({ name: 'AgentError', status: 502, code: 'dsh_worker_down', message: 'DSH worker 已退出' })
      console.warn('[dsh-worker] worker 退出，等待下次请求自动重建')
    }
  })
}

/** 处理 worker 回发的 IPC 消息（result/error/pong） */
function handleMessage(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.id === 'undefined') return
  const entry = pending.get(msg.id)
  if (!entry) return
  pending.delete(msg.id)
  clearTimeout(entry.timer)
  if (msg.kind === 'result') entry.resolve(msg.result)
  else if (msg.kind === 'error') entry.reject(buildError(msg.error))
  else if (msg.kind === 'pong') entry.resolve(msg)
}

/** 确保 worker 已启动且就绪（幂等；并发等待同一次启动） */
function ensureWorker() {
  if (ready && worker) return Promise.resolve()
  if (booting) return booting
  booting = (async () => {
    const w = fork(WORKER_PATH, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    worker = w
    ready = false
    // 等待启动信令
    await new Promise((resolve, reject) => {
      const bootTimer = setTimeout(() => {
        cleanup()
        try { w.kill() } catch { /* ignore */ }
        reject(new AgentError(`DSH worker 启动超时（${BOOT_TIMEOUT_MS}ms）`, 502, 'dsh_worker_boot_timeout'))
      }, BOOT_TIMEOUT_MS)
      const onMessage = (msg) => {
        if (msg && msg.kind === 'ready') {
          cleanup()
          resolve(true)
        } else if (msg && msg.kind === 'ready-error') {
          cleanup()
          reject(new AgentError(`DSH worker 启动失败：${msg.message || ''}`, 502, 'dsh_worker_boot_failed'))
        }
      }
      const onExit = (code, signal) => {
        cleanup()
        reject(new AgentError(`DSH worker 提前退出(code=${code}, signal=${signal})`, 502, 'dsh_worker_exited'))
      }
      const cleanup = () => {
        clearTimeout(bootTimer)
        w.off('message', onMessage)
        w.off('exit', onExit)
      }
      w.on('message', onMessage)
      w.on('exit', onExit)
    })
    ready = true
    attachResident(w)
    booting = null
    return true
  })()
  return booting
}

/**
 * 执行一轮 DSH 对话（经 worker 子进程）。
 * @param {string} sessionId
 * @param {string} content
 * @returns {Promise<object>} 契约响应体 {steps, final, session, model, error}
 */
export async function chat(sessionId, content) {
  await ensureWorker()
  if (!worker || !ready) {
    throw buildError({ name: 'AgentError', status: 502, code: 'dsh_worker_down', message: 'DSH worker 不可用' })
  }
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      const dead = worker
      ready = false
      worker = null
      booting = null
      try { dead?.kill() } catch { /* ignore */ }
      reject(buildError({ name: 'AgentError', status: 504, code: 'dsh_worker_timeout', message: `DSH worker 请求超时（${WORKER_TIMEOUT_MS}ms）` }))
    }, WORKER_TIMEOUT_MS)
    pending.set(id, { resolve, reject, timer })
    try {
      worker.send({ id, kind: 'chat', sessionId, content })
    } catch (err) {
      pending.delete(id)
      clearTimeout(timer)
      ready = false
      worker = null
      booting = null
      reject(buildError({ name: 'AgentError', status: 502, code: 'dsh_worker_down', message: `DSH worker 发送失败：${err?.message || String(err)}` }))
    }
  })
}

/**
 * 轻量 IPC 往返（验证用）：启动 worker 并发送 ping 等 pong，不触达 LLM。
 * @returns {Promise<object>} pong 消息
 */
export async function ping() {
  await ensureWorker()
  if (!worker || !ready) {
    throw buildError({ name: 'AgentError', status: 502, code: 'dsh_worker_down', message: 'DSH worker 不可用' })
  }
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(buildError({ name: 'AgentError', status: 504, code: 'dsh_worker_timeout', message: 'DSH worker ping 超时' }))
    }, PING_TIMEOUT_MS)
    pending.set(id, { resolve, reject, timer })
    try {
      worker.send({ id, kind: 'ping' })
    } catch (err) {
      pending.delete(id)
      clearTimeout(timer)
      reject(buildError({ name: 'AgentError', status: 502, code: 'dsh_worker_down', message: `DSH worker 发送失败：${err?.message || String(err)}` }))
    }
  })
}

/** 预热：确保 worker 启动（服务启动时若启用 DSH 可调用，利于首请求不慢） */
export function preheat() {
  return ensureWorker()
}

/** 释放 worker（进程退出/测试结束时调用；同步 kill，不等待优雅退出） */
export function dispose() {
  const dead = worker
  worker = null
  ready = false
  booting = null
  rejectAllPending({ name: 'AgentError', status: 500, code: 'dsh_worker_disposed', message: 'DSH worker 已释放' })
  if (dead) {
    try { dead.kill() } catch { /* ignore */ }
  }
}
