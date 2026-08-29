// llm.mjs —— OpenAI-compatible LLM 客户端
// POST {base_url}/chat/completions，Bearer key；temperature 0.0；response_format json_object；
// max_tokens 4096；模型名匹配 /v4/i 时显式关闭 thinking；60s 超时（AbortController）。
// 错误分级映射为 docs/api.md 第 6 节错误码：401→api_key_invalid / 429→rate_limited / 其余→llm_upstream_error。

import { getSettings } from './db.mjs'

export const TIMEOUT_MS = 60_000

/** LLM 业务错误：code ∈ api_key_missing / api_key_invalid / rate_limited / llm_upstream_error */
export class LlmError extends Error {
  constructor(code, message, httpStatus = 502) {
    super(message)
    this.name = 'LlmError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

/** 读取当前 LLM 配置（settings 表，含环境变量初始化的默认值） */
export function llmConfig() {
  const s = getSettings()
  return {
    baseUrl: (s.llm_base_url || 'https://api.deepseek.com').replace(/\/+$/, ''),
    apiKey: s.llm_api_key || '',
    model: s.llm_model || 'deepseek-v4-flash',
  }
}

/** JSON content 容错解析：去掉可能的 ```json 围栏与前后空白 */
export function parseLooseJson(text) {
  if (typeof text !== 'string') return null
  let t = text.trim()
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)```$/)
  if (fence) t = fence[1].trim()
  try {
    return JSON.parse(t)
  } catch {
    return null
  }
}

/**
 * 单次 chat/completions 调用。
 * @param {Array<{role:string,content:string}>} messages
 * @param {{jsonObject?:boolean, maxTokens?:number, temperature?:number}} opts
 * @returns {Promise<{content:string, model:string, latencyMs:number}>}
 * @throws {LlmError}
 */
export async function complete(messages, opts = {}) {
  const { jsonObject = true, maxTokens = 4096, temperature = 0.0 } = opts
  const { baseUrl, apiKey, model } = llmConfig()
  if (!apiKey) {
    throw new LlmError('api_key_missing', '尚未配置 LLM API Key，请先在「设置」中填写 API Key 后重试。', 400)
  }
  if (!model) {
    throw new LlmError('llm_upstream_error', '尚未配置 LLM 模型名，请先在「设置」中填写模型名。')
  }

  const body = {
    model,
    messages,
    temperature,
    response_format: { type: 'json_object' },
    max_tokens: maxTokens,
  }
  // V4 系列关闭 thinking，防止 reasoning 耗尽 token（design.md 第 5 节）
  if (/v4/i.test(model)) body.thinking = { type: 'disabled' }
  if (!jsonObject) {
    // 非 JSON 输出场景（如连接测试）不要求 json_object 模式
    delete body.response_format
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  const startedAt = Date.now()
  let res
  try {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError'
    const msg = isTimeout
      ? `请求 LLM 服务超时（${TIMEOUT_MS / 1000} 秒），请检查网络或稍后重试。`
      : `无法连接 LLM 服务（${baseUrl}），请检查 BaseURL 与网络后重试。`
    throw new LlmError('llm_upstream_error', msg, 502)
  } finally {
    clearTimeout(timer)
  }

  const latencyMs = Date.now() - startedAt

  // 错误分级（api.md 第 6 节）
  if (res.status === 401) {
    throw new LlmError('api_key_invalid', 'API Key 无效，请到设置面板检查并保存正确的 API Key。', 401)
  }
  if (res.status === 429) {
    throw new LlmError('rate_limited', '请求过于频繁，已触发限流，请稍候片刻后重试。', 429)
  }
  if (!res.ok) {
    let detail = ''
    try {
      const errBody = await res.json()
      detail = errBody?.error?.message || errBody?.error || ''
    } catch { /* 忽略响应体解析失败 */ }
    throw new LlmError(
      'llm_upstream_error',
      `LLM 上游服务异常（HTTP ${res.status}）${detail ? '：' + detail : ''}，请确认 BaseURL 与网络后重试。`,
      502
    )
  }

  const data = await res.json()
  const content = (data?.choices?.[0]?.message?.content ?? '').trim()
  if (!content) {
    throw new LlmError('llm_upstream_error', 'LLM 返回空内容，请重试或检查模型配置。', 502)
  }
  return { content, model: data?.model || model, latencyMs }
}

/** 连接测试：真实调用一次最小请求（api.md §5 POST /api/settings/test） */
export async function testLlm() {
  const { content, model, latencyMs } = await complete(
    [{ role: 'user', content: '请回复“ok”' }],
    { jsonObject: false }
  )
  void content
  return { ok: true, model, latency_ms: latencyMs }
}