<!--
  SettingsView：设置面板 —— LLM 配置（BaseURL / API Key 可显隐 / 模型名 / Provider）
  保存 PATCH /api/settings；连接测试 POST /api/settings/test 显示延迟或错误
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

async function load() {
  try {
    const s = await api.settings.get()
    Object.assign(form, s)
    store.llmConfigured = Boolean(s.llm_api_key && s.llm_model)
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
  </div>
</template>

<style scoped>
.settings-view {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  justify-content: center;
  align-items: flex-start;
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
</style>