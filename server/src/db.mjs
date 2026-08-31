// db.mjs —— NEXUS Forge 数据访问层
// 单文件 SQLite（server/data/three-forge.db），建表 + DAO，全部写入事务化。
// 表结构严格按 docs/design.md 第 2 节 schema 逐字段实现；版本插入用事务推进指针；
// 模型删除级联清空版本/会话/消息/记忆。

import Database from 'better-sqlite3'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

// ---------- 路径与单例 ----------
const __dirname = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = join(__dirname, '..', 'data')
mkdirSync(DATA_DIR, { recursive: true })
const DB_PATH = join(DATA_DIR, 'three-forge.db')
// 资产二进制目录（GLB/OBJ 源文件），与数据库同置于 DATA_DIR 下
export const ASSETS_DIR = join(DATA_DIR, 'assets')
mkdirSync(ASSETS_DIR, { recursive: true })

// ---------- 常量 ----------
// 根版本空场景快照（api.md 第 2 节 / 任务规格固定值）
export const ROOT_SNAPSHOT = {
  scene: { background: '#07090d', ground: { visible: true, grid: true, size: 20, color: '#0e2f38' } },
  objects: [],
}

/** 短 uuid：前缀 + 12 位十六进制（design.md 第 2 节"短 uuid"） */
export function shortId(prefix = '') {
  return prefix + randomUUID().replace(/-/g, '').slice(0, 12)
}

/** INTEGER 毫秒时间戳 */
function now() {
  return Date.now()
}

// ---------- 打开数据库 ----------
// 跨进程写竞争：主进程与 DSH worker 子进程各自维护独立 SQLite 连接（WAL 支持多连接同文件）。
// 配置 busy_timeout=10s，避免并发写（SQLITE_BUSY）在跨进程写入时直接抛错。
const db = new Database(DB_PATH, { timeout: 10000 })
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

// ---------- 建表 ----------
db.exec(`
CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  thumbnail TEXT DEFAULT '',
  current_version_id TEXT,
  created_at INTEGER,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  parent_id TEXT,
  snapshot TEXT NOT NULL,
  action TEXT,
  label TEXT DEFAULT '',
  created_at INTEGER,
  UNIQUE(model_id, id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  title TEXT DEFAULT '新会话',
  summary TEXT DEFAULT '',
  active_version_id TEXT,
  created_at INTEGER,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  version_id TEXT,
  meta TEXT DEFAULT '{}',
  created_at INTEGER
);

CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  noted_at TEXT,
  UNIQUE(model_id, kind)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('glb','obj','texture','gltf')),
  name TEXT NOT NULL,
  ext TEXT NOT NULL,
  mime TEXT,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
`)

// ---------- assets.kind 幂等迁移（SQLite 无法 ALTER 修改 CHECK） ----------
// 旧库 assets.kind CHECK 仅含 ('glb','obj') 或 ('glb','obj','texture')；SQLite 不改 CHECK，
// 故检测建表 SQL 是否已含 'gltf'，不含则事务内：旧表改名 → 建新表（含 gltf）→ 拷贝数据 → 删旧表。
// 已含 gltf 则幂等跳过。迁移失败必须抛错中止（不吞异常），避免库表结构不一致导致后续写入脏数据。
function migrateAssetsKind() {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'assets'").get()
  const sql = row && row.sql ? row.sql : ''
  if (sql.includes('gltf')) return // 已含 gltf（新库或已迁移），幂等跳过
  const tx = db.transaction(() => {
    db.exec('ALTER TABLE assets RENAME TO assets_old')
    db.exec(`
      CREATE TABLE assets (
        id TEXT PRIMARY KEY,
        model_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('glb','obj','texture','gltf')),
        name TEXT NOT NULL,
        ext TEXT NOT NULL,
        mime TEXT,
        size INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )
    `)
    db.exec(`
      INSERT INTO assets (id, model_id, kind, name, ext, mime, size, created_at)
      SELECT id, model_id, kind, name, ext, mime, size, created_at FROM assets_old
    `)
    db.exec('DROP TABLE assets_old')
  })
  tx()
  console.log('[db] assets.kind 已迁移，支持 gltf 类型')
}
migrateAssetsKind()

// ---------- settings 默认值初始化（环境变量可覆盖内置默认） ----------
const SETTING_DEFAULTS = {
  llm_base_url: process.env.LLM_BASE_URL || 'https://api.deepseek.com',
  llm_api_key: process.env.LLM_API_KEY || '',
  llm_model: process.env.LLM_MODEL || 'deepseek-v4-flash',
  llm_provider: process.env.LLM_PROVIDER || '',
  // Agent 编排模式：'llm' = 现有 actions 节奏器（默认，回退基准）；'dsh' = DSH 工具循环旁路。
  // 也可由环境变量 DSH_AGENT=1 快捷开启（见 agent.mjs 的 useDsh()）。
  agent_mode: process.env.AGENT_MODE || 'llm',
  // 可插拔 MCP 联网检索服务器列表（JSON 字符串；由 settings 面板写入，DSH boot 时解析动态挂载）。
  // 默认空数组；value 一律以 JSON 字符串存储（调用方负责 JSON.stringify）。
  mcp_servers: '[]',
}
{
  const stmt = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
  const seed = db.transaction(() => {
    for (const [k, v] of Object.entries(SETTING_DEFAULTS)) stmt.run(k, String(v))
  })
  seed()
}

// ---------- 小工具 ----------
function parseJson(text, fallback = null) {
  if (text == null || text === '') return fallback
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

function messageRow(row) {
  if (!row) return null
  return { ...row, meta: parseJson(row.meta, {}) }
}

// ============================================================
// 模型 DAO
// ============================================================
function countVersions(modelId) {
  return db.prepare('SELECT COUNT(*) AS c FROM versions WHERE model_id = ?').get(modelId).c
}

function countModelMessages(modelId) {
  return db
    .prepare(
      `SELECT COUNT(*) AS c FROM messages m JOIN sessions s ON m.session_id = s.id WHERE s.model_id = ?`
    )
    .get(modelId).c
}

function countSessionMessages(sessionId) {
  return db.prepare('SELECT COUNT(*) AS c FROM messages WHERE session_id = ?').get(sessionId).c
}

/** 供列表/详情返回的模型对象（附加 version_count / message_count） */
function modelView(row) {
  if (!row) return null
  return {
    ...row,
    description: row.description || '',
    thumbnail: row.thumbnail || '',
    version_count: countVersions(row.id),
    message_count: countModelMessages(row.id),
  }
}

/** 创建模型：模型 + 根版本（空场景）同一事务，自动推进 current_version_id */
export function createModel(name, description = '') {
  const modelId = shortId('m_')
  const versionId = shortId('v_')
  const t = Date.now()
  const insert = db.transaction(() => {
    db.prepare('INSERT INTO models (id, name, description, current_version_id, created_at, updated_at) VALUES (?,?,?,?,?,?)').run(
      modelId, name, description, versionId, t, t
    )
    db.prepare('INSERT INTO versions (id, model_id, parent_id, snapshot, action, label, created_at) VALUES (?,?,?,?,?,?,?)').run(
      versionId, modelId, null, JSON.stringify(ROOT_SNAPSHOT), null, '初始空场景', t
    )
  })
  insert()
  return getModel(modelId)
}

export function getModel(id) {
  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id)
  return modelView(row)
}

/** 模型列表（按 updated_at 倒序，带统计） */
export function listModels() {
  const rows = db.prepare('SELECT * FROM models ORDER BY updated_at DESC').all()
  return rows.map(modelView)
}

/** 部分更新（name / description），并刷新 updated_at */
export function updateModel(id, patch) {
  const fields = []
  const values = []
  for (const key of ['name', 'description']) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      fields.push(`${key} = ?`)
      values.push(String(patch[key]))
    }
  }
  if (fields.length === 0) return getModel(id)
  values.push(now(), id)
  db.prepare(`UPDATE models SET ${fields.join(', ')}, updated_at = ? WHERE id = ?`).run(...values)
  return getModel(id)
}

/** 级联删除模型（版本/会话/消息/记忆） */
export function deleteModel(id) {
  const del = db.transaction(() => {
    db.prepare('DELETE FROM messages WHERE session_id IN (SELECT id FROM sessions WHERE model_id = ?)').run(id)
    db.prepare('DELETE FROM sessions WHERE model_id = ?').run(id)
    db.prepare('DELETE FROM versions WHERE model_id = ?').run(id)
    db.prepare('DELETE FROM memories WHERE model_id = ?').run(id)
    db.prepare('DELETE FROM assets WHERE model_id = ?').run(id)
    db.prepare('DELETE FROM models WHERE id = ?').run(id)
  })
  del()
  return true
}

export function setModelThumbnail(id, thumbnail) {
  db.prepare('UPDATE models SET thumbnail = ?, updated_at = ? WHERE id = ?').run(thumbnail, now(), id)
  return true
}

// ============================================================
// 资产 DAO（GLB/OBJ 源文件元数据；文件本体存于 ASSETS_DIR）
// ============================================================
/** 新增资产行（字符串化字段做合法性兜底），id 由调用方生成（shortId('a_')） */
export function createAsset({ id, model_id, kind, name, ext, mime, size }) {
  db.prepare(
    'INSERT INTO assets (id, model_id, kind, name, ext, mime, size, created_at) VALUES (?,?,?,?,?,?,?,?)'
  ).run(id, model_id, kind, name, ext, mime ?? null, size, now())
  return getAsset(id)
}

export function getAsset(assetId) {
  return db.prepare('SELECT * FROM assets WHERE id = ?').get(assetId) || null
}

/** 列出一个模型下全部资产（按 created_at 倒序） */
export function listAssets(modelId) {
  return db.prepare('SELECT * FROM assets WHERE model_id = ? ORDER BY created_at DESC').all(modelId)
}

/** 资产文件绝对路径（供读写文件/清理用），禁止本层直接拼字符串 */
export function assetFilePath(assetId, ext) {
  return join(ASSETS_DIR, `${assetId}.${ext}`)
}

/**
 * 删除某模型全部资产行，并返回每个被删资产的 [{id, ext}]（文件 unlink 由调用方做，db 不碰 fs）。
 */
export function deleteModelAssets(modelId) {
  const rows = db.prepare('SELECT id, ext FROM assets WHERE model_id = ?').all(modelId)
  db.prepare('DELETE FROM assets WHERE model_id = ?').run(modelId)
  return rows.map((r) => ({ id: r.id, ext: r.ext }))
}

/** 删除单个资产行（文件清理由调用方做） */
export function deleteAsset(assetId) {
  db.prepare('DELETE FROM assets WHERE id = ?').run(assetId)
  return true
}

/** 回滚：切换模型 current_version_id（校验版本归属调用方负责） */
export function setCurrentVersion(id, versionId) {
  db.prepare('UPDATE models SET current_version_id = ?, updated_at = ? WHERE id = ?').run(versionId, now(), id)
  return true
}

/** 触碰 updated_at（会话有活动时刷新排序） */
export function touchModel(id) {
  db.prepare('UPDATE models SET updated_at = ? WHERE id = ?').run(now(), id)
}

/** 导出完整数据：{model, versions, sessions}（api.md §1） */
export function exportModel(id) {
  const model = getModel(id)
  if (!model) return null
  const versions = db.prepare('SELECT * FROM versions WHERE model_id = ? ORDER BY created_at ASC').all(id).map((r) => ({
    ...r,
    snapshot: parseJson(r.snapshot, {}),
    action: parseJson(r.action, null),
  }))
  const sessions = db.prepare('SELECT * FROM sessions WHERE model_id = ? ORDER BY created_at ASC').all(id)
  return { model, versions, sessions }
}

// ============================================================
// 版本 DAO
// ============================================================
export function getVersion(modelId, versionId) {
  const row = db
    .prepare('SELECT * FROM versions WHERE model_id = ? AND id = ?')
    .get(modelId, versionId)
  if (!row) return null
  return { ...row, snapshot: parseJson(row.snapshot, {}), action: parseJson(row.action, null) }
}

/** 版本列表（不含全量 snapshot，列表专用；含根，正序） */
export function listVersions(modelId) {
  return db
    .prepare('SELECT id, model_id, parent_id, label, action, created_at FROM versions WHERE model_id = ? ORDER BY created_at ASC')
    .all(modelId)
    .map((r) => ({ ...r, action: parseJson(r.action, null) }))
}

/**
 * 版本推进事务：插入新版本 + 更新模型 current_version_id；sessionId 可空（不传会话时不更新 sessions，
 * 用于导入资产 / 模板应用等非对话驱动的批量落版本）。
 * 用于 agent 回合内的每次变更动作（parent = 会话 active 或上一步产生的版本）。
 */
export function advanceVersion(modelId, sessionId, { parentId, snapshot, action, label = '' }) {
  const versionId = shortId('v_')
  const t = now()
  const tx = db.transaction(() => {
    db.prepare('INSERT INTO versions (id, model_id, parent_id, snapshot, action, label, created_at) VALUES (?,?,?,?,?,?,?)').run(
      versionId, modelId, parentId, JSON.stringify(snapshot), JSON.stringify(action), label, t
    )
    if (sessionId) {
      db.prepare('UPDATE sessions SET active_version_id = ?, updated_at = ? WHERE id = ?').run(versionId, t, sessionId)
    }
    db.prepare('UPDATE models SET current_version_id = ?, updated_at = ? WHERE id = ?').run(versionId, t, modelId)
  })
  tx()
  return getVersion(modelId, versionId)
}

/** 分支：快照等值拷贝新节点（parent=from），模型 current 指向新节点（api.md §2） */
export function branchVersion(modelId, fromVersionId, label = '') {
  const from = getVersion(modelId, fromVersionId)
  if (!from) return null
  const versionId = shortId('v_')
  const t = now()
  const finalLabel = label || `分支自 ${from.label || '版本'}`
  const tx = db.transaction(() => {
    db.prepare('INSERT INTO versions (id, model_id, parent_id, snapshot, action, label, created_at) VALUES (?,?,?,?,?,?,?)').run(
      versionId, modelId, fromVersionId, JSON.stringify(from.snapshot), null, finalLabel, t
    )
    db.prepare('UPDATE models SET current_version_id = ?, updated_at = ? WHERE id = ?').run(versionId, t, modelId)
  })
  tx()
  return getVersion(modelId, versionId)
}

/** 校验版本是否属于该模型 */
export function versionBelongsToModel(versionId, modelId) {
  return !!db.prepare('SELECT 1 FROM versions WHERE id = ? AND model_id = ?').get(versionId, modelId)
}

// ============================================================
// 会话 DAO
// ============================================================
/** 创建会话：active_version_id = 模型 current_version_id（api.md §3） */
export function createSession(modelId, title = '新会话') {
  const model = getModel(modelId)
  if (!model) return null
  const sessionId = shortId('s_')
  const t = now()
  db.prepare('INSERT INTO sessions (id, model_id, title, active_version_id, created_at, updated_at) VALUES (?,?,?,?,?,?)').run(
    sessionId, modelId, title, model.current_version_id, t, t
  )
  return getSession(sessionId)
}

function sessionView(row) {
  if (!row) return null
  return { ...row, message_count: countSessionMessages(row.id) }
}

export function getSession(id) {
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id)
  return sessionView(row)
}

/** 会话列表（按 updated_at 倒序，带 message_count） */
export function listSessions(modelId) {
  return db
    .prepare('SELECT * FROM sessions WHERE model_id = ? ORDER BY updated_at DESC')
    .all(modelId)
    .map(sessionView)
}

export function updateSession(id, patch) {
  const fields = []
  const values = []
  for (const key of ['title']) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      fields.push(`${key} = ?`)
      values.push(String(patch[key]))
    }
  }
  if (fields.length === 0) return getSession(id)
  values.push(now(), id)
  db.prepare(`UPDATE sessions SET ${fields.join(', ')}, updated_at = ? WHERE id = ?`).run(...values)
  return getSession(id)
}

/** 更新会话摘要（短期记忆压缩） */
export function setSessionSummary(id, summary) {
  db.prepare('UPDATE sessions SET summary = ?, updated_at = ? WHERE id = ?').run(summary, now(), id)
}

/** 会话 active_version_id 指向指定版本（attach-version） */
export function attachVersion(id, versionId) {
  db.prepare('UPDATE sessions SET active_version_id = ?, updated_at = ? WHERE id = ?').run(versionId, now(), id)
  return true
}

/** 删除会话（级联消息由 FK 处理） */
export function deleteSession(id) {
  db.prepare('DELETE FROM messages WHERE session_id = ?').run(id)
  db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
  return true
}

// ============================================================
// 消息 DAO
// ============================================================
/** 插入一条消息；metaJson 若非空则原样存储（调用方已 JSON.stringify） */
export function addMessage(sessionId, role, content, options = {}) {
  const { versionId = null, metaJson = '{}' } = options
  const info = db
    .prepare('INSERT INTO messages (session_id, role, content, version_id, meta, created_at) VALUES (?,?,?,?,?,?)')
    .run(sessionId, role, content, versionId, metaJson, now())
  return info.lastInsertRowid
}

/** 消息列表（正序），meta 解析为对象 */
export function listMessages(sessionId) {
  return db
    .prepare('SELECT id, role, content, version_id, meta, created_at FROM messages WHERE session_id = ? ORDER BY id ASC')
    .all(sessionId)
    .map(messageRow)
}

export function countMessages(sessionId) {
  return countSessionMessages(sessionId)
}

// ============================================================
// 记忆 DAO（模型级长期记忆：UNIQUE(model_id, kind)，同类型覆盖）
// ============================================================
export function upsertMemory(modelId, kind, content) {
  db.prepare(
    `INSERT INTO memories (model_id, kind, content, noted_at) VALUES (?,?,?,?)
     ON CONFLICT(model_id, kind) DO UPDATE SET content = excluded.content, noted_at = excluded.noted_at`
  ).run(modelId, kind, content, new Date().toISOString())
}

export function listMemories(modelId) {
  return db.prepare('SELECT kind, content, noted_at FROM memories WHERE model_id = ?').all(modelId)
}

// ============================================================
// 设置 DAO
// ============================================================
export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all()
  const out = {}
  for (const r of rows) out[r.key] = r.value ?? ''
  return out
}

/** 部分更新；value 为空串 = 清除该键（api.md §5） */
export function patchSettings(patch) {
  const allowed = ['llm_base_url', 'llm_api_key', 'llm_model', 'llm_provider', 'agent_mode', 'mcp_servers']
  const stmt = db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  )
  const tx = db.transaction(() => {
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        stmt.run(key, String(patch[key] ?? ''))
      }
    }
  })
  tx()
  return true
}

/** 读单个设置键；无记录时返回默认值（SETTING_DEFAULTS），无默认则回退空串 */
export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  if (row) return row.value ?? ''
  const dflt = SETTING_DEFAULTS[key]
  return dflt !== undefined ? String(dflt) : ''
}

/** 事务 upsert 单个设置键（value 为 null/undefined 时按空串存储，即清除该键） */
export function setSetting(key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, String(value ?? ''))
  return true
}

export default db