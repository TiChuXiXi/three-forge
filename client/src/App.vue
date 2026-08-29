<!--
  NEXUS Forge 应用外壳：顶部命令条（logo + 产品名 + 设置入口 + LLM 未配置角标）、扫描线、
  视图切换（models/editor/settings，响应式状态而非 vue-router）、全局轻提示
-->
<script setup>
import { computed, onMounted } from 'vue'
import { store, notify } from './stores'
import { api } from './api'
import Icon from './components/Icon.vue'
import ModelsView from './views/ModelsView.vue'
import EditorView from './views/EditorView.vue'
import SettingsView from './views/SettingsView.vue'

const llmBadge = computed(() => store.llmConfigured === false)

function goSettings() {
  store.view = 'settings'
}
function goModels() {
  store.view = 'models'
}

async function loadSettings() {
  try {
    const s = await api.settings.get()
    store.llmConfigured = Boolean(s.llm_api_key && s.llm_model)
  } catch (e) {
    // 后端不可达：不阻断进入，但角标保守显示「未配置」
    store.llmConfigured = false
    notify('error', e.message)
  }
}

onMounted(loadSettings)
</script>

<template>
  <div class="app">
    <header class="cmdbar">
      <div class="cmdbar-left">
        <!-- 非模型视图时提供返回入口，避免用户不知如何回首页 -->
        <button v-if="store.view !== 'models'" class="btn btn-ghost back-btn" @click="goModels">
          <Icon name="back" :size="16" />
          返回模型库
        </button>
        <div class="brand" @click="goModels">
          <span class="logo">
            <Icon name="logo" :size="24" />
          </span>
          <span class="brand-name">NEXUS FORGE</span>
          <span class="brand-sub">AI 3D 建模工坊</span>
        </div>
      </div>

      <div class="cmdbar-right">
        <button v-if="llmBadge" class="warn-badge" @click="goSettings">
          <Icon name="warning" :size="14" />
          <span>未配置 LLM，点击设置</span>
        </button>
        <button class="btn btn-ghost" @click="goSettings">
          <Icon name="settings" :size="16" />
          设置
        </button>
      </div>
    </header>
    <div class="scan-line" aria-hidden="true"></div>

    <main class="app-main">
      <ModelsView v-if="store.view === 'models'" />
      <EditorView v-else-if="store.view === 'editor'" />
      <SettingsView v-else @close="goModels" />
    </main>

    <Teleport to="body">
      <Transition name="toast">
        <div v-if="store.notify" class="toast" :class="'toast-' + store.notify.kind">
          <Icon :name="store.notify.kind === 'error' ? 'warning' : store.notify.kind === 'success' ? 'check' : 'info'" :size="16" />
          <span>{{ store.notify.text }}</span>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.app {
  height: 100%;
  display: flex;
  flex-direction: column;
}

/* 顶部命令条：64px 高，面板底 + 下边框 */
.cmdbar {
  height: 64px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 var(--sp-4);
  background: var(--bg-panel);
  border-bottom: 1px solid var(--border-default);
  gap: var(--sp-3);
}

.cmdbar-left {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  min-width: 0;
}
.back-btn {
  flex: none;
}

.brand {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  cursor: pointer;
  user-select: none;
  min-width: 0;
}
.logo {
  display: inline-flex;
  color: var(--accent);
  filter: drop-shadow(0 0 6px var(--alpha-cyan-6d));
}
.brand-name {
  font-family: var(--font-title);
  font-size: var(--fs-20);
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--text-primary);
  white-space: nowrap;
}
.brand-sub {
  font-size: var(--fs-12);
  color: var(--text-muted);
  letter-spacing: 0.18em;
  white-space: nowrap;
}

.cmdbar-right {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
}

/* LLM 未配置角标：黄色警告 */
.warn-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  height: 28px;
  padding: 0 var(--sp-2);
  border-radius: var(--r-full);
  border: 1px solid var(--alpha-amber-5);
  background: var(--alpha-amber-1);
  color: var(--sem-warning);
  font-size: var(--fs-12);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: var(--tr-hover);
}
.warn-badge:hover {
  background: var(--alpha-amber-2);
  box-shadow: 0 0 12px var(--alpha-amber-25);
}

.app-main {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
}

/* 全局轻提示 */
.toast {
  position: fixed;
  z-index: 2000;
  top: var(--sp-4);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  max-width: min(560px, calc(100vw - var(--sp-8)));
  padding: var(--sp-2) var(--sp-4);
  border-radius: var(--radius-card);
  background: var(--bg-panel);
  border: 1px solid var(--border-active);
  box-shadow: var(--shadow-panel);
  font-size: var(--fs-13);
  color: var(--text-primary);
}
.toast-error {
  border-color: var(--alpha-red-6);
  color: var(--sem-danger);
}
.toast-success {
  border-color: var(--alpha-green-5);
  color: var(--sem-success);
}
.toast-warning {
  border-color: var(--alpha-amber-5);
  color: var(--sem-warning);
}
.toast span {
  min-width: 0;
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity var(--t-base) var(--ease), transform var(--t-base) var(--ease);
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translate(-50%, -8px);
}
</style>