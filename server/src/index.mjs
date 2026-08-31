// index.mjs —— NEXUS Forge 后端入口
// Express 路由严格按 docs/api.md 契约实现；JSON 中间件、统一错误处理、CORS 放开（开发用）、
// 生产模式静态托管 ../client/dist；监听 8787（可用 PORT 环境变量覆盖）；网络错误信息中文化友好。

import express from 'express'
import { existsSync, readdirSync, statSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import * as db from './db.mjs'
import { apply } from './actions.mjs'
import { TEMPLATES } from './templates.mjs'
import { chat, useDsh, AgentError } from './agent.mjs'
import { chatDsh } from './agent-dsh.mjs'
import * as dshWorker from './dsh-worker-client.mjs'
import { testLlm, LlmError } from './llm.mjs'
import * as presetTexture from './preset-textures.mjs'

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

/**
 * 解析可选 sessionId：非空字符串、且对应会话存在、且该会话属于当前模型时返回原值；
 * 缺失/不存在/不属于该模型一律返回 null（静默忽略，保持 sessionId=null 行为，不报错）。
 * 用于非对话操作（资产上传 / 模板应用 / 通用动作）同步推进会话 active_version_id。
 */
function resolveSessionId(modelId, raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null
  const session = db.getSession(raw)
  if (!session || session.model_id !== modelId) return null
  return raw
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
  // 先取资产行列表（同时已删行），再逐个清理实体文件，最后级联删除模型记录
  const files = db.deleteModelAssets(model.id)
  for (const f of files) {
    try { unlinkSync(db.assetFilePath(f.id, f.ext)) } catch { /* 文件可能已缺失，忽略 */ }
  }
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
// §4 资产上传/下载 + 参数化品类模板
// ============================================================
// ---------- 模板占位替换 ----------
// 把 action.params 里形如 {{key}} 的字符串占位替换为 overrides[key] 或 paramsSchema[key].default，
// 并按 paramsSchema[key].type 转换：'number' → Number()，'string'/'hex' → 原样字符串。
function fillTemplateValue(value, schema, overrides) {
  if (typeof value === 'string') {
    const keys = [...value.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1])
    if (keys.length === 0) return value
    // 纯占位符：整个值恰为 {{key}}，按 type 转换后直接返回
    if (keys.length === 1 && value.trim() === `{{${keys[0]}}}`) {
      return resolveTemplateOne(keys[0], schema, overrides)
    }
    // 混合文本：逐段替换，保持字符串
    let s = value
    for (const key of keys) {
      const raw = resolveTemplateRaw(key, schema, overrides)
      s = s.replace(new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`, 'g'), String(raw))
    }
    return s
  }
  if (Array.isArray(value)) return value.map((it) => fillTemplateValue(it, schema, overrides))
  if (value && typeof value === 'object') return fillTemplateParams(value, schema, overrides)
  return value
}

function fillTemplateParams(params, schema, overrides) {
  const out = {}
  for (const [k, v] of Object.entries(params || {})) {
    out[k] = fillTemplateValue(v, schema, overrides)
  }
  return out
}

function resolveTemplateRaw(key, schema, overrides) {
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, key)) return overrides[key]
  const d = schema[key]
  if (d && Object.prototype.hasOwnProperty.call(d, 'default')) return d.default
  throw biz(`缺少模板参数 ${key}`, 400)
}

function resolveTemplateOne(key, schema, overrides) {
  const raw = resolveTemplateRaw(key, schema, overrides)
  const type = schema[key]?.type
  if (type === 'number') return Number(raw)
  return raw // string / hex（及数组等）原样返回
}

/** 根据上传 Content-Type 推断资产类型；不识别返回 null（image/* → texture，供材质贴图） */
function inferAssetKind(contentType) {
  const ct = (contentType || '').toLowerCase()
  if (/model\/gltf-binary|application\/octet-stream/.test(ct)) return 'glb'
  if (/model\/gltf\+json/.test(ct)) return 'gltf'
  if (/text\/plain/.test(ct)) return 'obj'
  if (/image\/png/.test(ct)) return 'texture'
  if (/image\/jpeg/.test(ct)) return 'texture'
  if (/image\/webp/.test(ct)) return 'texture'
  return null
}

/** 按 kind + Content-Type 派生资产扩展名（glb/obj/gltf 用 kind；texture 按 image 子类型） */
function assetExt(kind, contentType) {
  if (kind === 'glb') return 'glb'
  if (kind === 'gltf') return 'gltf'
  if (kind === 'obj') return 'obj'
  const ct = (contentType || '').toLowerCase()
  if (/jpeg/.test(ct)) return 'jpg'
  if (/webp/.test(ct)) return 'webp'
  return 'png'
}

/**
 * 校验 GLTF 为纯内嵌 data URI 的单文件：递归遍历解析后的 gltf JSON，
 * 凡对象的 uri 属性（buffers / images / shaders 等顶层数组元素由属性携带）非 `data:` 前缀
 * 即视为外部引用（.bin / 贴图相对路径 / 绝对 URL），抛出 400。先校验后写盘，失败不落任何文件与版本行。
 */
function assertGltfEmbedded(gltf) {
  let external = null
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const it of v) walk(it)
      return
    }
    if (v && typeof v === 'object') {
      if (typeof v.uri === 'string' && !v.uri.startsWith('data:')) {
        external = external || v.uri
        return
      }
      for (const k of Object.keys(v)) walk(v[k])
    }
  }
  walk(gltf)
  if (external !== null) {
    throw biz('GLTF 仅支持内嵌 data URI 的单文件（外部引用 .bin/贴图不受支持），请导出为内嵌格式', 400)
  }
}

// 上传资产：原始二进制 body（必须路由级 express.raw，绕过全局 2mb JSON 限制）
app.post('/api/models/:id/assets', express.raw({ type: () => true, limit: '50mb' }), (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  const body = req.body
  if (!Buffer.isBuffer(body) || body.length === 0) throw biz('上传内容为空', 400)
  const kind = inferAssetKind(req.headers['content-type'])
  if (!kind) throw biz('不支持的 Content-Type，仅支持 GLB(model/gltf-binary/octet-stream)、GLTF(model/gltf+json)、OBJ(text/plain) 或 贴图(image/png|image/jpeg|image/webp)', 415)
  const ext = assetExt(kind, req.headers['content-type'])
  const assetId = db.shortId('a_')
  // name 优先取 query 的 name，缺省「导入资产」
  const name = (typeof req.query.name === 'string' && req.query.name.trim() !== '') ? req.query.name.trim() : '导入资产'

  // GLTF：仅接受内嵌 data URI 的单文件。先校验（合法 JSON + 无外部引用）再写盘，失败不落任何文件与版本行
  if (kind === 'gltf') {
    let gltf
    try {
      gltf = JSON.parse(body.toString('utf8'))
    } catch {
      throw biz('不是合法 GLTF JSON', 400)
    }
    assertGltfEmbedded(gltf)
  }

  // 写入文件（用 db.assetFilePath 规避手工拼字符串）+ 插行
  const filePath = db.assetFilePath(assetId, ext)
  writeFileSync(filePath, body)
  const asset = db.createAsset({ id: assetId, model_id: model.id, kind, name, ext, mime: req.headers['content-type'], size: body.length })

  // 贴图：非场景物体，上传后不自动落版本（由调用方决定何时经 /actions 应用到材质）
  if (kind === 'texture') {
    return res.status(201).json({ asset })
  }

  // GLB/OBJ 导入即动作：读当前快照 → apply → 若成功则 advanceVersion 落版本；失败则回滚文件+行
  const cur = db.getVersion(model.id, model.current_version_id)
  const r = apply(cur.snapshot, { op: 'scene.import_asset', params: { assetId, kind, name }, message: `导入资产 ${name}` })
  if (!r.ok) {
    try { unlinkSync(filePath) } catch { /* ignore */ }
    db.deleteAsset(assetId)
    throw biz(`导入资产失败：${r.message}`, 400)
  }
  const version = db.advanceVersion(model.id, resolveSessionId(model.id, req.query.sessionId), {
    parentId: model.current_version_id,
    snapshot: r.snapshot,
    action: { op: 'scene.import_asset', params: { assetId, kind, name }, result: { ok: true, touchedId: r.touchedId } },
    label: `导入资产 ${name}`,
  })
  res.status(201).json({ asset, version })
})

// 下载资产：按 kind 回字节流，短缓存
app.get('/api/assets/:id', (req, res) => {
  const asset = db.getAsset(req.params.id)
  if (!asset) throw biz('资产不存在', 404)
  const filePath = db.assetFilePath(asset.id, asset.ext)
  if (!existsSync(filePath)) throw biz('资产文件缺失', 404)
  // 贴图用上传时记录的 mime（兜底 image/*）；glb/obj/gltf 按类型回字节流
  let ct
  if (asset.kind === 'glb') ct = 'model/gltf-binary'
  else if (asset.kind === 'obj') ct = 'text/plain'
  else if (asset.kind === 'gltf') ct = 'model/gltf+json'
  else ct = asset.mime || 'image/*'
  res.setHeader('Content-Type', ct)
  res.setHeader('Cache-Control', 'private, max-age=3600')
  res.sendFile(filePath)
})

// 模板列表（不含 actions 数组，省 token）
app.get('/api/templates', (_req, res) => {
  res.json(TEMPLATES.map((t) => ({ id: t.id, name: t.name, description: t.description, paramsSchema: t.paramsSchema })))
})

// 模板应用：逐条替换占位 → apply → advanceVersion（失败即中止，已落版本保留在 DAG）
app.post('/api/models/:id/templates/:templateId/apply', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  const template = TEMPLATES.find((t) => t.id === req.params.templateId)
  if (!template) throw biz('模板不存在', 404)
  const overrides = (req.body && req.body.overrides && typeof req.body.overrides === 'object' && !Array.isArray(req.body.overrides)) ? req.body.overrides : {}
  // 可选会话指针：同步推进该会话 active_version_id（缺失/非法即忽略）
  const sessionId = resolveSessionId(model.id, req.body && req.body.sessionId)

  let currentSnapshot = db.getVersion(model.id, model.current_version_id).snapshot
  let lastVersionId = model.current_version_id
  const versions = []
  for (const action of template.actions) {
    let params
    try {
      params = fillTemplateParams(action.params, template.paramsSchema, overrides)
    } catch (err) {
      throw err instanceof AgentError ? err : biz(err.message, 400)
    }
    const filled = { op: action.op, params, message: action.message }
    const r = apply(currentSnapshot, filled)
    if (!r.ok) {
      throw biz(`模板动作「${action.op}」执行失败：${r.message}`, 400, {
        appliedVersionCount: versions.length,
        errorAction: action,
      })
    }
    const nv = db.advanceVersion(model.id, sessionId, { parentId: lastVersionId, snapshot: r.snapshot, action: filled, label: action.message })
    versions.push(nv.id)
    currentSnapshot = r.snapshot
    lastVersionId = nv.id
  }
  res.json({ finalVersionId: lastVersionId, versions })
})

// ============================================================
// §2.1b 预设材质贴图库（内置索引 + 运行时从 ambientCG 按需下载）
// ============================================================
// 列表：校验 category 合法（否则 400）→ 返回 {category, textures:[{assetId,name,previewUrl}]}
// 来自 preset-textures 的缓存/API；命中缓存不打外网。
app.get('/api/preset-textures', ah(async (req, res) => {
  const category = typeof req.query.category === 'string' ? req.query.category.trim() : ''
  if (!presetTexture.isValidCategory(category)) {
    throw biz('未知分类，可选: ' + Object.keys(presetTexture.CATEGORIES).join('/'), 400)
  }
  const textures = await presetTexture.listByCategory(category)
  // 暴露给前端的字段：assetId/name/previewUrl（pngUrl 是下载直链，仅供服务端用，不外泄）
  res.json({ category, textures: textures.map((t) => ({ assetId: t.assetId, name: t.name, previewUrl: t.previewUrl })) })
}))

// 下载并落库：校验模型存在(404)、assetId 必须是最近一次缓存列表中出现过的（防任意 slug 触发下载）；
// 调 downloadPng 取 PNG 直链 → 写 server/data/assets/<shortId('a_')>.png → db.createAsset(kind='texture')
// → 201 {asset}。不落版本（贴图非场景物体，与现有 texture 上传语义一致，应用由前端 obj.modify 完成）。
app.post('/api/models/:id/preset-textures/:assetId', ah(async (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)
  const assetId = req.params.assetId
  if (!presetTexture.isKnownAsset(assetId)) throw biz('未知预设贴图资产，请先刷新对应分类', 400)

  // 下载 PNG 单文件（免 zip；失败抛中文错误，连不上 ambientCG 归一为 400）
  let downloaded
  try {
    downloaded = await presetTexture.downloadPng(assetId)
  } catch (err) {
    throw biz(err.message || '预设贴图下载失败', 400)
  }

  const name = (() => {
    const known = presetTexture.getKnownAsset(assetId)
    return (known && known.name) || assetId
  })()

  const assetId2 = db.shortId('a_')
  const ext = 'png'
  const filePath = db.assetFilePath(assetId2, ext)
  writeFileSync(filePath, downloaded.buffer)
  const asset = db.createAsset({
    id: assetId2,
    model_id: model.id,
    kind: 'texture',
    name,
    ext,
    mime: downloaded.mime || 'image/png',
    size: downloaded.buffer.length,
  })
  res.status(201).json({ asset })
}))

// ============================================================
// §2.2 通用动作执行（实时属性编辑的落版本通道；非对话路径，sessionId=null）
// ============================================================
// body: {action: {op, params, message?}}；仅允许「变更类」动作（apply 后 meta.kind==='change'）
// 落版本。查询/纯文本/终态/model.* 拒绝；scene.import_asset 允许但校验 assetId 归属（与上传/DSH 工具一致）。
// 成功 201 {version}；失败 400 {message: r.message}。
app.post('/api/models/:id/actions', (req, res) => {
  const model = db.getModel(req.params.id)
  if (!model) throw biz('模型不存在', 404)

  const action = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body.action : null
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    return res.status(400).json({ message: 'action 必须是对象 {op, params, message?}，body 形如 {action:{...}}' })
  }
  // 可选会话指针：同步推进该会话 active_version_id（缺失/非法即忽略）
  const sessionId = resolveSessionId(model.id, req.body && req.body.sessionId)
  const op = action.op
  // 模型动作走对话/REST 接口，db 写入不经过该通用通道
  if (typeof op === 'string' && op.startsWith('model.')) {
    return res.status(400).json({ message: 'model.* 动作不通过该通道执行，请走对话或对应 REST 接口' })
  }

  // scene.import_asset：先校验 assetId 归属（保持与上传/DSH 工具一致性），再执行
  if (op === 'scene.import_asset') {
    const assetId = (action.params && action.params.assetId) || null
    if (typeof assetId !== 'string' || assetId.trim() === '') {
      return res.status(400).json({ message: 'scene.import_asset 需要非空 assetId' })
    }
    const asset = db.getAsset(assetId)
    if (!asset || asset.model_id !== model.id) {
      return res.status(400).json({ message: '资产不存在或不属于该模型' })
    }
  }

  // 动作结构校验交由 apply 自身处理
  const cur = db.getVersion(model.id, model.current_version_id)
  const r = apply(cur.snapshot, { op, params: action.params, message: action.message })
  if (!r.ok) return res.status(400).json({ message: r.message })

  // 仅允许变更类动作落版本（查询/纯文本/终态/模型动作被拒）
  if (!r.meta || r.meta.kind !== 'change') {
    return res.status(400).json({ message: '仅允许变更类动作（meta.kind=change），该动作不落版本' })
  }

  const label =
    (typeof action.message === 'string' && action.message.trim() !== '')
      ? action.message
      : (r.label || '实时编辑')
  const version = db.advanceVersion(model.id, sessionId, {
    parentId: model.current_version_id,
    snapshot: r.snapshot,
    action: { op, params: action.params, result: { ok: true, touchedId: r.touchedId } },
    label,
  })
  res.status(201).json({ version })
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
  } else if (err instanceof AgentError && err.code && typeof err.code === 'object') {
    // 附加业务数据（如模板应用失败的 appliedVersionCount / errorAction）
    body = { ...err.code, message: err.message }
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