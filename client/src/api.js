// NEXUS Forge 前端 API 封装：严格按 docs/api.md 契约对齐（端点/字段/响应逐字一致）
// base 恒定 '/api'（dev 阶段由 vite proxy 转到 8787，生产由后端同源托管 dist）

const BASE = '/api'
const TIMEOUT_MS = 60000

// 已知错误码 → 中英文友好文案（契约第 6 节；未知错误回退原文）
const ERROR_TEXT = {
  api_key_invalid: 'API Key 无效或未配置（api_key_invalid / invalid API key）—— 请到设置面板检查并保存正确的 API Key。',
  rate_limited: '请求过于频繁，已触发限流（rate_limited / rate limited）—— 请稍候片刻后重试。',
  llm_upstream_error: 'LLM 上游服务异常（llm_upstream_error / upstream error 502）—— 请确认 BaseURL 与网络后重试。',
}

/**
 * 统一 fetch 封装
 * @param {string} path   以 / 开头的接口路径（挂在 /api 下）
 * @param {{method?:string, body?:object}} opts
 * @returns {Promise<any>} 解析后的 JSON 响应
 * @throws {Error} 网络错误与 HTTP 错误均抛带友好 message 的 Error
 */
async function request(path, { method = 'GET', body } = {}) {
  let res
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      res = await fetch(BASE + path, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  } catch (e) {
    const err = new Error(
      '无法连接后端服务（' + BASE + path + '）。请确认后端已在 8787 端口启动，并检查网络后重试。'
    )
    err.kind = 'network'
    err.cause = e
    throw err
  }

  let data = null
  try {
    data = await res.json()
  } catch (e) {
    /* 空响应或非 JSON */
  }

  if (!res.ok) {
    const code = data && data.error
    // 优先用后端返回的 message（如模板应用失败附带 appliedVersionCount/errorAction 的友好文案）；
    // 次选 code 的错误码映射；最后回退 HTTP 状态文案。
    const msg = data && data.message
      ? String(data.message)
      : code
        ? ERROR_TEXT[code] || String(code)
        : '请求失败（HTTP ' + res.status + '）。' + (res.status === 404 ? '目标资源不存在，可能已被删除。' : '')
    const err = new Error(msg)
    err.status = res.status
    err.code = code
    err.data = data // 暴露原始响应体，供调用方读取 appliedVersionCount/errorAction 等附加业务数据
    throw err
  }
  return data
}

/* ---------- 模型 CRUD（契约 §1） ---------- */
const models = {
  list: () => request('/models'),
  get: (id) => request(`/models/${id}`),
  create: (name, description = '') => request('/models', { method: 'POST', body: { name, description } }),
  update: (id, patch) => request(`/models/${id}`, { method: 'PATCH', body: patch }),
  remove: (id) => request(`/models/${id}`, { method: 'DELETE' }),
  uploadThumbnail: (id, thumbnail) =>
    request(`/models/${id}/thumbnail`, { method: 'POST', body: { thumbnail } }),
  export: (id) => request(`/models/${id}/export`),
}

/* ---------- 版本与分支（契约 §2） ---------- */
const versions = {
  list: (modelId) => request(`/models/${modelId}/versions`),
  get: (modelId, vid) => request(`/models/${modelId}/versions/${vid}`),
  branch: (modelId, fromVersionId, label = '') =>
    request(`/models/${modelId}/versions/branch`, { method: 'POST', body: { from_version_id: fromVersionId, label } }),
  setCurrent: (modelId, versionId) =>
    request(`/models/${modelId}/current-version`, { method: 'PATCH', body: { version_id: versionId } }),
}

/* ---------- 会话与消息（契约 §3） ---------- */
const sessions = {
  list: (modelId) => request(`/models/${modelId}/sessions`),
  create: (modelId, title) => request('/sessions', { method: 'POST', body: { model_id: modelId, title } }),
  update: (id, patch) => request(`/sessions/${id}`, { method: 'PATCH', body: patch }),
  remove: (id) => request(`/sessions/${id}`, { method: 'DELETE' }),
  chat: (sessionId, content) => request(`/sessions/${sessionId}/chat`, { method: 'POST', body: { content } }),
  attachVersion: (sessionId, versionId) =>
    request(`/sessions/${sessionId}/attach-version`, { method: 'POST', body: { version_id: versionId } }),
}

const messages = {
  list: (sessionId) => request(`/sessions/${sessionId}/messages`),
}

/* ---------- 设置（契约 §5） ---------- */
const settings = {
  get: () => request('/settings'),
  update: (patch) => request('/settings', { method: 'PATCH', body: patch }),
  test: () => request('/settings/test', { method: 'POST' }),
}

/* ---------- 资产（GLB/GLTF/OBJ）与品类模板（契约 §4） ---------- */
// 资产上传：body 为原始二进制，不走 JSON request()（request 仅发 JSON body）。
// 上传后后端已自动 apply(scene.import_asset) 并落版本，返回 { asset, version }。
const assets = {
  /**
   * 上传资产文件为原始二进制
   * @param {string} modelId 模型 id
   * @param {File} file      用户选择的 .glb/.gltf/.obj 文件
   * @param {string} [name]  资产名（缺省后端用「导入资产」）
   * @param {string} [sessionId] 可选：GLB/GLTF/OBJ 落版本时同步推进该会话 active_version_id
   * @returns {Promise<{asset, version}>}
   */
  async upload(modelId, file, name, sessionId) {
    const params = new URLSearchParams()
    if (name) params.set('name', name)
    if (sessionId) params.set('sessionId', sessionId)
    const qs = params.toString()
    const path = BASE + `/models/${modelId}/assets${qs ? '?' + qs : ''}`
    let res
    try {
      res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      })
    } catch (e) {
      const err = new Error(
        '无法连接后端服务（' + path + '）。请确认后端已在 8787 端口启动，并检查网络后重试。'
      )
      err.kind = 'network'
      err.cause = e
      throw err
    }
    let data = null
    try {
      data = await res.json()
    } catch (e) {
      /* 空响应或非 JSON */
    }
    if (!res.ok) {
      const err = new Error(
        (data && (data.message || data.error)) || '请求失败（HTTP ' + res.status + '）。'
      )
      err.status = res.status
      err.data = data
      throw err
    }
    return data
  },
  /** 资产下载地址（供 three 按 assetId fetch 原始字节流） */
  url(assetId) {
    return BASE + '/assets/' + assetId
  },
}

const templates = {
  list: () => request('/templates'),
  apply: (modelId, templateId, overrides, sessionId) =>
    request(`/models/${modelId}/templates/${templateId}/apply`, {
      method: 'POST',
      body: sessionId ? { overrides, sessionId } : { overrides },
    }),
}

/* ---------- 预设材质贴图库（内置索引 + 运行时按需下载，契约 §2.1b） ---------- */
const presets = {
  /**
   * 拉取指定分类的预设贴图列表（含缩略图预览 url）。
   * @param {string} category 逻辑分类（wood/metal/stone/concrete/brick/ground/fabric/organic）
   * @returns {Promise<{category, textures:[{assetId,name,previewUrl}]}>}
   */
  list: (category) => request(`/preset-textures?category=${encodeURIComponent(category)}`),
  /**
   * 从 preset 库下载某贴图为本地 texture 资产（后端落库，不落版本）。
   * @param {string} modelId 模型 id
   * @param {string} assetId 预设资产 id（须为最近一次列表中出现过的）
   * @returns {Promise<{asset}>}
   */
  download: (modelId, assetId) =>
    request(`/models/${modelId}/preset-textures/${assetId}`, { method: 'POST' }),
}

/* ---------- 通用动作执行（实时属性编辑落版本通道，契约 §2.2） ---------- */
const actions = {
  /**
   * 执行单个变更类动作，成功返回 {version}。
   * @param {string} modelId 模型 id
   * @param {{op:string, params?:object, message?:string}} action 动作 JSON
   * @param {string} [sessionId] 可选：落版本时同步推进该会话 active_version_id
   */
  execute: (modelId, action, sessionId) =>
    request(`/models/${modelId}/actions`, {
      method: 'POST',
      body: sessionId ? { action, sessionId } : { action },
    }),
}

// 现有 api 导出风格：models/sessions/messages/settings/versions + 新增 assets/templates/presets
export const api = { models, sessions, messages, settings, versions, assets, templates, actions, presets }

export default api