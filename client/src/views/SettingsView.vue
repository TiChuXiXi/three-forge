<!--
  SettingsView：设置面板 —— LLM 配置（BaseURL / API Key 可显隐 / 模型名 / Provider）
  + 可插拔「MCP 联网检索服务器」管理（读写 PATCH /api/settings 的 mcp_servers）。
  保存 PATCH /api/settings；连接测试 POST /api/settings/test 显示延迟或错误。
  MCP 配置保存后需重启后端服务（8787）生效（boot 单例，不做热插拔）。
-->
<script setup>
import { onMounted, reactive, ref } from 'vue'
import { store, notify } from '../stores'
import { api } from '../api'
import Icon from '../components/Icon.vue'

const form = reactive({
  llm_base_url: '',
  llm_api_key: '',
  llm_model: '',
  llm_provider: '',
})
const showKey = ref(false)
const saving = ref(false)
const testing = ref(false)
const testResult = ref(null) // {kind:'ok'|'error', text}
const emit = defineEmits(['close'])

/* ---------- MCP 联网检索服务器 ---------- */
// 视图模型：{serverName,transport,command,argsText,url,envText,headersText,enabled}
const mcpServers = ref([])
const mcpSaving = ref(false)

// KV 对象 <-> 文本（每行 KEY=VALUE；打码值原样显示含 ***）
function kvToText(obj) {
  return Object.entries(obj || {}).map(([k, v]) => `${k}=${v}`).join('\n')
}
function textToKv(text) {
  const out = {}
  if (!text) return out
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t) continue
    const idx = t.indexOf('=')
    if (idx <= 0) continue
    out[t.slice(0, idx).trim()] = t.slice(idx + 1).trim()
  }
  return out
}
// args：空格或逗号分隔 → 数组
function textToArgs(text) {
  if (!text) return []
  return text.split(/[\s,]+/).filter(Boolean)
}

function toView(srv) {
  return {
    serverName: srv.serverName || '',
    transport: srv.transport || 'stdio',
    command: srv.command || '',
    argsText: Array.isArray(srv.args) ? srv.args.join(' ') : '',
    url: srv.url || '',
    envText: kvToText(srv.env),
    headersText: kvToText(srv.headers),
    enabled: srv.enabled !== false,
  }
}

async function load() {
  try {
    const s = await api.settings.get()
    Object.assign(form, s)
    store.llmConfigured = Boolean(s.llm_api_key && s.llm_model)
    mcpServers.value = Array.isArray(s.mcp_servers) ? s.mcp_servers.map(toView) : []
  } catch (e) {
    notify('error', e.message)
  }
}

async function save() {
  saving.value = true
  testResult.value = null
  try {
    await api.settings.update({
      llm_base_url: form.llm_base_url.trim(),
      llm_api_key: form.llm_api_key.trim(),
      llm_model: form.llm_model.trim(),
      llm_provider: form.llm_provider.trim(),
    })
    store.llmConfigured = Boolean(form.llm_api_key.trim() && form.llm_model.trim())
    notify('success', '设置已保存')
  } catch (e) {
    notify('error', e.message)
  } finally {
    saving.value = false
  }
}

async function saveMcp() {
  mcpSaving.value = true
  try {
    const payload = mcpServers.value.map((s) => ({
      serverName: s.serverName.trim(),
      transport: s.transport,
      command: s.command,
      args: textToArgs(s.argsText),
      url: s.url,
      env: textToKv(s.envText),
      headers: textToKv(s.headersText),
      enabled: s.enabled,
    }))
    await api.settings.update({ mcp_servers: payload })
    notify('success', 'MCP 配置已保存（重启后端 8787 生效）')
    await load() // 回读已被打码的持久值，展示占位
  } catch (e) {
    notify('error', e.message)
  } finally {
    mcpSaving.value = false
  }
}

function addMcp() {
  mcpServers.value.push({
    serverName: '',
    transport: 'stdio',
    command: '',
    argsText: '',
    url: '',
    envText: '',
    headersText: '',
    enabled: true,
  })
}
function removeMcp(i) {
  mcpServers.value.splice(i, 1)
}

async function test() {
  testing.value = true
  testResult.value = null
  try {
    const r = await api.settings.test()
    testResult.value = { kind: 'ok', text: `连接成功 · 模型 ${r.model || '未知'} · 延迟 ${r.latency_ms} ms` }
  } catch (e) {
    testResult.value = { kind: 'error', text: e.message }
  } finally {
    testing.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="settings-view grid-faint">
    <div class="settings-card">
      <div class="settings-head">
        <div class="settings-head-title">
          <Icon name="settings" :size="18" />
          <h1>LLM 连接设置</h1>
        </div>
        <button class="btn btn-ghost back-btn" @click="emit('close')">
          <Icon name="back" :size="14" />
          返回
        </button>
      </div>
      <p class="settings-desc">
        配置 OpenAI 兼容的对话模型接口。所有模型请求由后端代理调用（端口 8787）；Key 仅保存于本地服务端。
      </p>

      <div class="settings-tip">
        <Icon name="info" :size="14" />
        配置并保存后，回到模型库新建或打开一个模型即可开始对话建模；底部时间线支持查看版本 / 回滚 / 分支。
      </div>

      <div class="form-field">
        <label class="form-label">Base URL</label>
        <input
          v-model="form.llm_base_url"
          class="field-input"
          placeholder="https://api.deepseek.com"
          spellcheck="false"
        />
        <span class="form-hint">默认 https://api.deepseek.com；如使用 Kimi / 千问等兼容服务请填对应地址。</span>
      </div>

      <div class="form-field">
        <label class="form-label">API Key</label>
        <div class="key-wrap">
          <input
            v-model="form.llm_api_key"
            class="field-input"
            :type="showKey ? 'text' : 'password'"
            placeholder="sk-…"
            autocomplete="off"
            spellcheck="false"
          />
          <button class="btn-icon" :title="showKey ? '隐藏' : '显示'" @click="showKey = !showKey">
            <Icon :name="showKey ? 'eyeOff' : 'eye'" :size="16" />
          </button>
        </div>
        <span class="form-hint">留空保存表示清除 Key。已保存的 Key 在读取时会打码显示。</span>
      </div>

      <div class="form-row">
        <div class="form-field">
          <label class="form-label">模型名</label>
          <input v-model="form.llm_model" class="field-input" placeholder="deepseek-v4-flash" spellcheck="false" />
        </div>
        <div class="form-field">
          <label class="form-label">Provider</label>
          <input v-model="form.llm_provider" class="field-input" placeholder="deepseek / kimi / qwen…" spellcheck="false" />
        </div>
      </div>

      <div class="test-result" :class="testResult ? testResult.kind : ''" v-if="testResult">
        <Icon :name="testResult.kind === 'ok' ? 'check' : 'warning'" :size="16" />
        <span>{{ testResult.text }}</span>
      </div>

      <div class="settings-actions">
        <button class="btn btn-primary" :disabled="saving" @click="save">
          <Icon name="check" :size="16" />
          {{ saving ? '保存中…' : '保存设置' }}
        </button>
        <button class="btn btn-ghost" :disabled="testing || !form.llm_base_url || !form.llm_model" @click="test">
          <Icon name="send" :size="16" />
          {{ testing ? '测试中…' : '连接测试' }}
        </button>
      </div>

      <p class="settings-foot muted">
        提示：保存后回到模型页新建或打开模型，即可开始对话建模。若提示「未配置 LLM」，说明 Key 或模型名缺失。
      </p>
    </div>

    <!-- MCP 联网检索服务器（可插拔） -->
    <div class="settings-card">
      <div class="settings-head">
        <div class="settings-head-title">
          <Icon name="search" :size="18" />
          <h1>MCP 联网检索服务器</h1>
        </div>
      </div>
      <p class="settings-desc">
        为 DSH Agent 接入可插拔的联网搜索 MCP server。保存后需<strong>重启后端服务（端口 8787）</strong>生效。
      </p>

      <div class="settings-tip">
        <Icon name="info" :size="14" />
        联网搜索工具名 <code>mcp__web-search-doubao__web_search</code>。stdio 示例：
        <code>command=npx，args=-y @fuyouai/web-search-mcp --provider doubao</code>（Windows 下 npx 可替换为本地 node 入口），
        并在 env 中配置 <code>DOUBAO_API_KEY</code>。
      </div>

      <div v-for="(srv, i) in mcpServers" :key="i" class="mcp-server">
        <div class="mcp-server-head">
          <span class="mcp-server-name">{{ srv.serverName || '（未命名）' }}</span>
          <span class="mcp-server-transport">{{ srv.transport }}</span>
          <label class="mcp-toggle">
            <input type="checkbox" v-model="srv.enabled" />
            启用
          </label>
          <button class="btn btn-ghost btn-sm" @click="removeMcp(i)">
            <Icon name="trash" :size="14" />
            删除
          </button>
        </div>

        <div class="form-row">
          <div class="form-field">
            <label class="form-label">serverName（1~32 位字母/数字/_/-）</label>
            <input v-model="srv.serverName" class="field-input" placeholder="web-search-doubao" spellcheck="false" />
          </div>
          <div class="form-field">
            <label class="form-label">transport</label>
            <select v-model="srv.transport" class="field-select">
              <option value="stdio">stdio</option>
              <option value="streamable-http">streamable-http</option>
            </select>
          </div>
        </div>

        <div v-if="srv.transport === 'stdio'">
          <div class="form-row">
            <div class="form-field">
              <label class="form-label">command</label>
              <input v-model="srv.command" class="field-input" placeholder="npx 或本地 node 入口" spellcheck="false" />
            </div>
            <div class="form-field">
              <label class="form-label">args（空格/逗号分隔）</label>
              <input
                v-model="srv.argsText"
                class="field-input"
                placeholder="-y @fuyouai/web-search-mcp --provider doubao"
                spellcheck="false"
              />
            </div>
          </div>
        </div>

        <div class="form-field" v-else>
          <label class="form-label">url</label>
          <input v-model="srv.url" class="field-input" placeholder="https://…/mcp" spellcheck="false" />
        </div>

        <div class="form-row">
          <div class="form-field">
            <label class="form-label">env（每行 KEY=VALUE）</label>
            <textarea v-model="srv.envText" rows="3" class="field-textarea" placeholder="DOUBAO_API_KEY=sk-…" spellcheck="false"></textarea>
          </div>
          <div class="form-field">
            <label class="form-label">headers（每行 KEY=VALUE）</label>
            <textarea v-model="srv.headersText" rows="3" class="field-textarea" placeholder="Authorization=Bearer …" spellcheck="false"></textarea>
          </div>
        </div>
      </div>

      <div class="settings-actions">
        <button class="btn btn-ghost" @click="addMcp">
          <Icon name="plus" :size="14" />
          添加服务器
        </button>
        <button class="btn btn-primary" :disabled="mcpSaving" @click="saveMcp">
          <Icon name="check" :size="16" />
          {{ mcpSaving ? '保存中…' : '保存 MCP 配置' }}
        </button>
      </div>

      <p class="settings-foot muted">
        说明：改配置后重启后端即完成插拔；未启用的服务器（enabled 关闭）不会挂载，其工具不出现在 Agent 白名单。
      </p>
    </div>
  </div>
</template>

<style scoped>
.settings-view {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  align-items: center;
  gap: var(--sp-6);
  padding: var(--sp-12) var(--sp-4);
}

.settings-card {
  width: 100%;
  max-width: 560px;
  background: var(--bg-panel);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
  padding: var(--sp-6);
  text-align: left;
}

.settings-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  color: var(--accent);
}
.settings-head-title {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  color: var(--accent);
}
.settings-head h1 {
  margin: 0;
  font-size: var(--fs-20);
  font-weight: 600;
  color: var(--text-primary);
  font-family: var(--font-title);
  letter-spacing: 0.06em;
}
.back-btn {
  flex: none;
}

/* 配置操作指引条 */
.settings-tip {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  margin-bottom: var(--sp-4);
  border-radius: var(--r-sm);
  background: var(--alpha-cyan-6);
  border: 1px solid var(--border-default);
  color: var(--text-secondary);
  font-size: var(--fs-12);
  line-height: 1.6;
}
.settings-tip svg {
  color: var(--accent);
  flex: none;
  margin-top: 1px;
}
.settings-tip code {
  background: var(--bg-input);
  border-radius: var(--r-sm);
  padding: 0 var(--sp-1);
  color: var(--accent);
}

.settings-desc {
  margin: var(--sp-3) 0 var(--sp-6);
  font-size: var(--fs-13);
  color: var(--text-secondary);
  line-height: 1.8;
}

.form-field {
  margin-bottom: var(--sp-4);
}
.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--sp-3);
}
.form-label {
  display: block;
  margin-bottom: var(--sp-2);
  font-size: var(--fs-13);
  font-weight: 600;
  color: var(--text-secondary);
  font-family: var(--font-title);
  letter-spacing: 0.06em;
}
.form-hint {
  display: block;
  margin-top: var(--sp-1);
  font-size: var(--fs-12);
  color: var(--text-muted);
}

.key-wrap {
  display: flex;
  gap: var(--sp-1);
  align-items: center;
}
.key-wrap .field-input {
  flex: 1;
}

.test-result {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-sm);
  font-size: var(--fs-13);
  line-height: 1.6;
  margin-bottom: var(--sp-4);
  word-break: break-word;
}
.test-result.ok {
  background: var(--alpha-green-7);
  border: 1px solid var(--alpha-green-4);
  color: var(--sem-success);
}
.test-result.error {
  background: var(--alpha-red-8);
  border: 1px solid var(--alpha-red-45);
  color: var(--sem-danger);
}

.settings-actions {
  display: flex;
  gap: var(--sp-3);
}

.settings-foot {
  margin: var(--sp-6) 0 0;
  line-height: 1.7;
}

/* MCP 服务器条目卡片 */
.mcp-server {
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--sp-4);
  margin-bottom: var(--sp-4);
  background: var(--bg-panel);
}
.mcp-server-head {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  margin-bottom: var(--sp-4);
}
.mcp-server-name {
  font-weight: 600;
  color: var(--text-primary);
  font-family: var(--font-title);
  letter-spacing: 0.04em;
}
.mcp-server-transport {
  padding: 1px var(--sp-2);
  border-radius: var(--r-sm);
  background: var(--alpha-cyan-6);
  border: 1px solid var(--border-default);
  color: var(--accent);
  font-size: var(--fs-12);
}
.mcp-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-12);
  color: var(--text-secondary);
}
.mcp-server-head .btn-sm {
  margin-left: auto;
  padding: 2px var(--sp-2);
}
</style>
