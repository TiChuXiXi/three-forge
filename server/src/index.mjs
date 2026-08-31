// index.mjs —— NEXUS Forge 后端入口
// Express 路由严格按 docs/api.md 契约实现；JSON 中间件、统一错误处理、CORS 放开（开发用）、
// 生产模式静态托管 ../client/dist；监听 8787（可用 PORT 环境变量覆盖）；网络错误信息中文化友好。

import express from 'express'
import { existsSync, readdirSync, statSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import * as db from './db.mjs'
import { chat, useDsh, AgentError } from './agent.mjs'
import { chatDsh } from './agent-dsh.mjs'
import * as dshWorker from './dsh-worker-client.mjs'
import { testLlm, LlmError } from './llm.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT) || 8787
const app = express()

// ---------- 基础中间件 ----------
// CORS 放开（开发用；生产同源托管 dist 时不受影响）
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization')
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})

// JSON 解析（thumbnail 为 dataURL，放宽至 2MB）
app.use(express.json({ limit: '2mb' }))

// 简易请求日志
app.use((req, res, next) => {
  const start = Date.now()
  res.on('finish', () => {
    console.log(`${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - start}ms)`)
  })
  next()
})

/** async 路由包装：异常统一交给错误中间件 */
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)

/** 业务错误快捷构造 */
function biz(message, status = 400, code = null) {
  return new AgentError(message, status, code)
}

// ============================================================
// DSH worker 生命周期 + 会话 JSONL 清理
// ============================================================
// DSH worker 采用懒启动（首次 DSH chat 时由 dsh-worker-client 内建）；此处补：启用 DSH 时的预温、
// 服务退出时 dispose 兜底，以及 DSH 会话 JSONL 根的周期清理（DSH seam 无删除接口，旧 turn 目录
// 永不删除，由主进程周期回收，避免无界累积）。
const DSH_SESSIONS_DIR = join(__dirname, '..', 'data', 'dsh-sessions')
const DSH_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000 // 阈值：超过 24h 未更新的会话目录即删除
const DSH_SESSION_CLEAN_INTERVAL_MS = 6 * 60 * 60 * 1000 // 清理周期：每 6h 一次

/** 清理过期的 DSH 会话 JSONL 条目（只在 dsh-sessions 目录内操作，绝不触碰 dsh-cwd / 数据库） */
function cleanDshSessions() {
  if (!existsSync(DSH_SESSIONS_DIR)) return
  const now = Date.now()
  let removed = 0
  for (const entry of readdirSync(DSH_SESSIONS_DIR)) {
    const full = join(DSH_SESSIONS_DIR, entry)
    let mtimeMs
    try {
      mtimeMs = statSync(full).mtimeMs
    } catch {
      // 可能已被并发删除，跳过
      continue
    }
    if (now - mtimeMs <= DSH_SESSION_MAX_AGE_MS) continue
    try {
      rmSync(full, { recursive: true, force: true })
      removed++
    } catch (err) {
      console.warn(`[dsh] 清理过期会话目录失败: ${entry}`, err?.message || err)
    }
  }
  if (removed > 0) console.log(`[dsh] 已清理 ${removed} 个过期 DSH 会话条目`)
}

// ============================================================
// §1 模型 CRUD
// ============================================================
app.get('/api/models', (_req, res) => {
  res.json(db.listModels())
})

app.post('/api/models', (req, res) => {
  const { name, description } = req.body || {}
  if (typeof name !== 'string' || name.trim() === '') {
    throw biz('name 不能为空', 400)
  }
  const model = db.createModel(name.trim(), description || '')
  res.status(201).json(model)
})

// 单个模型（含统计；供列表/详情使用，与 GET /api/models 字段一致）
app.get('/api/models/:id', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  res.json(model)
})

app.patch('/api/models/:id', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  const patch = req.body || {}
  for (const key of ['name', 'description']) {
    if (Object.prototype.hasOwnProperty.call(patch, key) && typeof patch[key] !== 'string') {
      throw biz(`${key} 必须是字符串`, 400)
    }
  }
  res.json(db.updateModel(model.id, patch))
})

app.delete('/api/models/:id', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  db.deleteModel(model.id)
  res.json({ ok: true })
})

app.post('/api/models/:id/thumbnail', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  const { thumbnail } = req.body || {}
  if (typeof thumbnail !== 'string' || !thumbnail.startsWith('data:')) {
    throw biz('thumbnail 必须是 dataURL 字符串（data:image/...;base64,...）', 400)
  }
  db.setModelThumbnail(model.id, thumbnail)
  res.json({ ok: true })
})

app.get('/api/models/:id/export', (req, res) => {
  const exported = db.exportModel(req.params.id)
  if (!exported) throw biz('模型不存在', 404)
  res.json(exported)
})

// ============================================================
// §2 版本与分支
// ============================================================
app.get('/api/models/:id/versions', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  res.json(db.listVersions(model.id))
})

app.get('/api/models/:id/versions/:vid', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  const version = db.getVersion(model.id, req.params.vid)
  if (!version) throw biz('版本不存在', 404)
  res.json(version)
})

app.post('/api/models/:id/versions/branch', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  const { from_version_id, label } = req.body || {}
  if (typeof from_version_id !== 'string') throw biz('from_version_id 不能为空', 400)
  const version = db.branchVersion(model.id, from_version_id, typeof label === 'string' ? label : '')
  if (!version) throw biz('from_version_id 对应的版本不存在或不属于该模型', 404)
  res.status(201).json(version)
})

app.patch('/api/models/:id/current-version', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  const { version_id } = req.body || {}
  if (typeof version_id !== 'string') throw biz('version_id 不能为空', 400)
  if (!db.versionBelongsToModel(version_id, model.id)) {
    throw biz('版本不存在或不属于该模型', 404)
  }
  db.setCurrentVersion(model.id, version_id)
  res.json({ ok: true, current_version_id: version_id })
})

// ============================================================
// §3 会话与消息
// ============================================================
app.get('/api/models/:id/sessions', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  res.json(db.listSessions(model.id))
})

app.post('/api/sessions', (req, res) => {
  const { model_id, title } = req.body || {}
  if (typeof model_id !== 'string') throw biz('model_id 不能为空', 400)
  const session = db.createSession(model_id, title || '新会话')
  if (!session) throw biz('模型不存在，无法创建会话', 404)
  res.status(201).json(session)
})

app.patch('/api/sessions/:id', (req, res) => {
  const session = db.getSession(req.params.id)
  if (!session) throw biz('会话不存在', 404)
  const patch = req.body || {}
  if (Object.prototype.hasOwnProperty.call(patch, 'title') && typeof patch.title !== 'string') {
    throw biz('title 必须是字符串', 400)
  }
  res.json(db.updateSession(session.id, patch))
})

app.delete('/api/sessions/:id', (req, res) => {
  const session = db.getSession(req.params.id)
  if (!session) throw biz('会话不存在', 404)
  db.deleteSession(session.id)
  res.json({ ok: true })
})

app.get('/api/sessions/:id/messages', (req, res) => {
  const session = db.getSession(req.params.id)
  if (!session) throw biz('会话不存在', 404)
  res.json(db.listMessages(session.id))
})

app.post('/api/sessions/:id/chat', ah(async (req, res) => {
  const session = db.getSession(req.params.id)
  if (!session) throw biz('会话不存在', 404)
  const { content } = req.body || {}
  // DSH 旁路开关：useDsh() 为真时走 DSH 工具循环，否则回退 agent.mjs 原逻辑（行为不变）
  const result = useDsh() ? await chatDsh(session.id, content) : await chat(session.id, content)
  res.json(result)
}))

app.post('/api/sessions/:id/attach-version', (req, res) => {
  const session = db.getSession(req.params.id)
  if (!session) throw biz('会话不存在', 404)
  const { version_id } = req.body || {}
  if (typeof version_id !== 'string') throw biz('version_id 不能为空', 400)
  if (!db.versionBelongsToModel(version_id, session.model_id)) {
    throw biz('版本不存在或不属于该会话所属模型', 404)
  }
  db.attachVersion(session.id, version_id)
  res.json({ ok: true })
})

// ============================================================
// §5 设置
// ============================================================
/** API Key 打码：保留前 3 + *** + 后 4；空则空串（api.md §5） */
function maskKey(key) {
  if (!key) return ''
  if (key.length <= 7) return `${key.slice(0, 3)}***`
  return `${key.slice(0, 3)}***${key.slice(-4)}`
}

/** 安全解析 JSON；解析失败或非预期回退 fallback */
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

/** 读取响应时对 mcp_servers 深拷贝并对敏感值（env/headers）打码，避免回传真实 Key */
function maskMcpServers(rawJson) {
  const list = parseJsonSafe(rawJson, [])
  if (!Array.isArray(list)) return []
  return list.map((srv) => {
    const copy = structuredClone(srv)
    for (const container of [copy?.env, copy?.headers, copy?.config?.env, copy?.config?.headers]) {
      if (container && typeof container === 'object') {
        for (const k of Object.keys(container)) {
          if (typeof container[k] === 'string') container[k] = maskKey(container[k])
        }
      }
    }
    return copy
  })
}

/**
 * 校验并规范化写入的 mcp_servers（可传数组或 JSON 字符串），返回 JSON 字符串。
 * - 校验数组元素、serverName 格式、transport、command/url 非空、重复 serverName；
 * - 还原敏感值：env/headers 中带 '***' 的占位用当前已存的原值覆盖，无原值则清空（''）。
 */
function normalizeMcpServers(raw) {
  let list = raw
  if (typeof raw === 'string') {
    list = parseJsonSafe(raw || '[]', null)
    if (list === null) throw biz('mcp_servers 不是合法 JSON', 400)
  }
  if (!Array.isArray(list)) throw biz('mcp_servers 必须是数组', 400)

  // 读取当前未打码值，构建 serverName → {env, headers} 的还原表
  const curr = parseJsonSafe(db.getSettings().mcp_servers, [])
  const currMap = new Map()
  if (Array.isArray(curr)) {
    for (const c of curr) {
      if (c && typeof c === 'object' && typeof c.serverName === 'string') {
        currMap.set(c.serverName, {
          env: c.env && typeof c.env === 'object' ? c.env : {},
          headers: c.headers && typeof c.headers === 'object' ? c.headers : {},
        })
      }
    }
  }

  const FIELDS = ['serverName', 'transport', 'command', 'args', 'url', 'env', 'headers', 'enabled', 'cwd', 'toolCallTimeoutMs', 'failOnStartupError']
  const seen = new Set()
  const out = []
  for (const srv of list) {
    if (!srv || typeof srv !== 'object' || Array.isArray(srv)) {
      throw biz('mcp_servers 每个元素必须是对象', 400)
    }
    const serverName = srv.serverName
    if (typeof serverName !== 'string' || !SERVER_NAME_PATTERN.test(serverName)) {
      throw biz(`mcp_servers 的 serverName 非法（需匹配 /^[A-Za-z0-9_-]{1,32}$/）: ${String(serverName)}`, 400)
    }
    if (seen.has(serverName)) throw biz(`mcp_servers 存在重复 serverName: ${serverName}`, 400)
    seen.add(serverName)

    const transport = srv.transport
    if (transport !== 'stdio' && transport !== 'streamable-http') {
      throw biz(`mcp_servers[${serverName}] transport 必须为 stdio 或 streamable-http`, 400)
    }

    const clean = {}
    for (const k of FIELDS) {
      if (Object.prototype.hasOwnProperty.call(srv, k)) clean[k] = srv[k]
    }

    if (transport === 'stdio' && typeof clean.command !== 'string') {
      throw biz(`mcp_servers[${serverName}] stdio 需 command 非空`, 400)
    }
    if (transport === 'streamable-http' && typeof clean.url !== 'string') {
      throw biz(`mcp_servers[${serverName}] streamable-http 需 url 非空`, 400)
    }

    // 打码占位还原
    const base = currMap.get(serverName)
    for (const containerName of ['env', 'headers']) {
      const container = clean[containerName]
      if (container == null) continue
      if (typeof container !== 'object' || Array.isArray(container)) {
        throw biz(`mcp_servers[${serverName}] ${containerName} 必须是对象`, 400)
      }
      const prev = base ? (base[containerName] || {}) : {}
      const fixed = {}
      for (const k of Object.keys(container)) {
        const v = container[k]
        if (typeof v === 'string' && v.includes('***')) {
          fixed[k] = typeof prev[k] === 'string' ? prev[k] : ''
        } else {
          fixed[k] = v
        }
      }
      clean[containerName] = fixed
    }
    out.push(clean)
  }
  return JSON.stringify(out)
}

app.get('/api/settings', (_req, res) => {
  const s = db.getSettings()
  res.json({
    llm_base_url: s.llm_base_url || '',
    llm_api_key: maskKey(s.llm_api_key),
    llm_model: s.llm_model || '',
    llm_provider: s.llm_provider || '',
    mcp_servers: maskMcpServers(s.mcp_servers),
  })
})

app.patch('/api/settings', (req, res) => {
  const patch = req.body || {}
  if (typeof patch !== 'object' || Array.isArray(patch)) throw biz('请求体必须是对象', 400)
  const allowed = ['llm_base_url', 'llm_api_key', 'llm_model', 'llm_provider', 'mcp_servers']
  for (const key of Object.keys(patch)) {
    if (!allowed.includes(key)) {
      throw biz(`未知设置字段或类型错误: ${key}（允许字符串字段: ${allowed.join('/')}）`, 400)
    }
    // mcp_servers 允许数组或 JSON 字符串；其它字段必须字符串
    if (key !== 'mcp_servers' && typeof patch[key] !== 'string') {
      throw biz(`未知设置字段或类型错误: ${key}（允许字符串字段: ${allowed.filter((k) => k !== 'mcp_servers').join('/')}）`, 400)
    }
  }
  // mcp_servers 归一化：校验 + 敏感值还原 + 转为 JSON 字符串（避免对象被 String() 破坏）
  if (Object.prototype.hasOwnProperty.call(patch, 'mcp_servers')) {
    patch.mcp_servers = normalizeMcpServers(patch.mcp_servers)
  }
  db.patchSettings(patch)
  res.json({ ok: true })
})

// 连接测试：真实调用一次最小请求（api.md §5）
app.post('/api/settings/test', ah(async (_req, res) => {
  const result = await testLlm()
  res.json(result)
}))

// ============================================================
// 生产模式：静态托管 ../client/dist（若已构建；需在 404 兜底之前注册）
// ============================================================
const distDir = join(__dirname, '..', '..', 'client', 'dist')
if (existsSync(distDir)) {
  app.use(express.static(distDir))
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next()
    res.sendFile(join(distDir, 'index.html'))
  })
  console.log(`[server] 已托管前端构建产物: ${distDir}`)
}

// ============================================================
// 404 兜底 + 统一错误处理
// ============================================================
app.use((_req, res) => {
  res.status(404).json({ error: '接口不存在' })
})

app.use((err, _req, res, _next) => {
  if (res.headersSent) return
  let status = err.status || 500
  let body = { error: err.message || '服务器内部错误' }
  if (err instanceof LlmError) {
    status = err.httpStatus || 502
    body = { error: err.code }
  } else if (err instanceof SyntaxError && err.type === 'entity.parse.failed') {
    status = 400
    body = { error: '请求体不是合法 JSON' }
  }
  if (status >= 500) console.error('[server error]', err)
  res.status(status).json(body)
})

// ---------- 启动 ----------
app.listen(PORT, () => {
  console.log('=================================================')
  console.log('  NEXUS Forge 后端服务已启动')
  console.log(`  监听端口: ${PORT}`)
  console.log(`  API Base: http://localhost:${PORT}/api`)
  console.log('  数据库:   server/data/three-forge.db')
  console.log('=================================================')
})

// ---------- DSH worker + JSONL 清理生命周期 ----------
const enableDsh = useDsh()
if (enableDsh) {
  // 预温 worker（异步，不阻塞服务器启动；就绪后打印状态，利于首请求不慢）
  dshWorker.preheat().then(() => {
    console.log('[dsh] worker 已就绪（预温完成）')
  }).catch((err) => {
    console.warn(`[dsh] worker 预温失败：${err?.message || err}（首次请求时仍会尝试重建）`)
  })
}
// 启动时执行一次清理 + 周期清理（每 6h）
cleanDshSessions()
setInterval(cleanDshSessions, DSH_SESSION_CLEAN_INTERVAL_MS)
// 进程退出时释放 worker，避免子进程残留
const disposeDshWorker = () => {
  try { dshWorker.dispose() } catch { /* ignore */ }
}
process.on('exit', disposeDshWorker)