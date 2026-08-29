<!--
  ModelsView：模型管理视图
  左侧模型列表（缩略图 dataURL、名称、版本数/消息数、搜索过滤、新建/重命名/删除卡片）
  右侧欢迎/引导区（空状态引导文案 + 统计卡：模型数/版本总数/会话总数 从真实 API 汇总）
  删除需二次确认（自定义弹层）
-->
<script setup>
import { computed, onMounted, ref } from 'vue'
import { store, notify, syncVersionNo } from '../stores'
import { api } from '../api'
import Icon from '../components/Icon.vue'
import Modal from '../components/Modal.vue'

const search = ref('')
const createModal = ref(false)
const renameModal = ref(false)
const deleteModal = ref(false)
const newName = ref('')
const targetModel = ref(null)
const busy = ref(false)

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return store.models
  return store.models.filter(
    (m) => m.name.toLowerCase().includes(q) || (m.description || '').toLowerCase().includes(q)
  )
})

const stats = computed(() => {
  const versionTotal = store.models.reduce((s, m) => s + (m.version_count || 0), 0)
  const sessionTotal = store.models.reduce((s, m) => s + (m.session_count || 0), 0)
  return { models: store.models.length, versions: versionTotal, sessions: sessionTotal }
})

const hasThumb = (m) => Boolean(m.thumbnail && m.thumbnail.startsWith('data:image'))

/* ---------- 列表加载 ---------- */
async function reload() {
  try {
    store.models = await api.models.list()
  } catch (e) {
    notify('error', e.message)
  }
}

// 会话总数：逐模型请求 sessions 列表计数（真实数据，非 mock；模型量少可接受）
async function collectSessions() {
  try {
    await Promise.all(
      store.models.map(async (m) => {
        try {
          const list = await api.sessions.list(m.id)
          m.session_count = list.length
        } catch (e) {
          m.session_count = m.session_count || 0
        }
      })
    )
  } catch (e) {
    /* 聚合失败不阻塞主流程 */
  }
}

/* ---------- 新建 / 重命名 / 删除 ---------- */
function openCreate() {
  newName.value = ''
  createModal.value = true
}
async function doCreate() {
  createModal.value = false
  const name = newName.value.trim()
  if (!name) return
  if (busy.value) return
  busy.value = true
  try {
    const m = await api.models.create(name)
    notify('success', '模型「' + m.name + '」已创建，根版本已就绪')
    await reload()
    await openModel(m.id)
  } catch (e) {
    notify('error', e.message)
  } finally {
    busy.value = false
  }
}

function openRename(m) {
  targetModel.value = m
  newName.value = m.name
  renameModal.value = true
}
async function doRename() {
  renameModal.value = false
  const name = newName.value.trim()
  if (!name || !targetModel.value) return
  try {
    const updated = await api.models.update(targetModel.value.id, { name })
    Object.assign(targetModel.value, updated)
    notify('success', '模型已重命名')
  } catch (e) {
    notify('error', e.message)
  }
}

function openDelete(m) {
  targetModel.value = m
  deleteModal.value = true
}
async function doDelete() {
  deleteModal.value = false
  if (!targetModel.value) return
  const m = targetModel.value
  try {
    await api.models.remove(m.id)
    store.models = store.models.filter((x) => x.id !== m.id)
    notify('success', '模型「' + m.name + '」已删除')
  } catch (e) {
    notify('error', e.message)
  }
}

/* ---------- 进入编辑器 ---------- */
async function openModel(id) {
  if (busy.value) return
  const m = store.models.find((x) => x.id === id)
  if (!m) return
  busy.value = true
  store.loading = true
  try {
    const [versions, sessions] = await Promise.all([
      api.versions.list(m.id),
      api.sessions.list(m.id),
    ])
    store.currentModel = m
    store.versionList = versions
    syncVersionNo()
    store.sessions = sessions
    store.graphOpen = true
    store.selectedObjectId = null
    store.messages = []
    store.sceneSnapshot = null
    store.snapshotVersionId = null

    // 会话：优先最近会话，无则自动新建
    let session = sessions[0] || null
    if (!session) {
      session = await api.sessions.create(m.id)
      store.sessions = await api.sessions.list(m.id)
    }
    store.currentSession = session

    // 加载会话消息与对应版本快照
    const msgs = await api.messages.list(session.id)
    store.messages = msgs
    const vid = session.active_version_id || m.current_version_id
    if (vid) {
      const v = await api.versions.get(m.id, vid)
      store.sceneSnapshot = v.snapshot
      store.snapshotVersionId = vid
      store.activeVersionId = vid
    }

    store.view = 'editor'
  } catch (e) {
    notify('error', e.message)
  } finally {
    busy.value = false
    store.loading = false
  }
}

onMounted(async () => {
  await reload()
  if (store.models.length) await collectSessions()
})
</script>

<template>
  <div class="models-view">
    <!-- 左侧列表 -->
    <aside class="models-sidebar">
      <div class="sidebar-head">
        <span class="sidebar-title">模型库</span>
        <button class="btn btn-primary" @click="openCreate">
          <Icon name="plus" :size="16" />
          新建模型
        </button>
      </div>

      <div class="sidebar-search">
        <Icon name="search" :size="14" />
        <input v-model="search" class="field-input" placeholder="搜索模型名称 / 描述…" />
      </div>

      <div class="model-list">
        <div
          v-for="m in filtered"
          :key="m.id"
          class="model-card"
          role="button"
          tabindex="0"
          @click="openModel(m.id)"
          @keydown.enter="openModel(m.id)"
        >
          <div class="card-thumb">
            <img v-if="hasThumb(m)" :src="m.thumbnail" alt="" />
            <div v-else class="thumb-ph">
              <Icon name="box" :size="22" />
            </div>
          </div>
          <div class="card-info">
            <div class="elips card-name">{{ m.name }}</div>
            <div class="card-meta mono">
              {{ m.version_count ?? 0 }} 版本 · {{ m.message_count ?? 0 }} 消息
            </div>
          </div>
          <div class="card-actions" @click.stop>
            <button class="btn-icon" title="重命名" @click="openRename(m)">
              <Icon name="edit" :size="14" />
            </button>
            <button class="btn-icon danger-hover" title="删除" @click="openDelete(m)">
              <Icon name="trash" :size="14" />
            </button>
          </div>
        </div>

        <div v-if="!filtered.length" class="list-empty">
          <p v-if="store.models.length && search">未找到匹配「{{ search }}」的模型。</p>
          <p v-else class="muted">暂无模型 — 点击左上角创建，或对 AI 说「给我建一台机甲」。</p>
        </div>
      </div>
    </aside>

    <!-- 右侧欢迎 / 引导区 -->
    <section class="models-main grid-faint">
      <div class="welcome">
        <div class="welcome-icon">
          <Icon name="logo" :size="40" />
        </div>
        <h1 class="welcome-title">NEXUS FORGE</h1>
        <p class="welcome-sub">
          对话式 AI 3D 建模工坊：描述你的想法，AI 直接构建可版本化的三维场景；每一次操作都可追溯、可回滚、可分支。
        </p>

        <div class="stats">
          <div class="stat-card">
            <div class="stat-num mono">{{ stats.models }}</div>
            <div class="stat-label">模型</div>
          </div>
          <div class="stat-card">
            <div class="stat-num mono">{{ stats.versions }}</div>
            <div class="stat-label">版本总数</div>
          </div>
          <div class="stat-card">
            <div class="stat-num mono">{{ stats.sessions }}</div>
            <div class="stat-label">会话总数</div>
          </div>
        </div>

        <!-- 空状态引导（真实文案） -->
        <div v-if="!store.models.length" class="empty-guide">
          <h2>从这里开始</h2>
          <ul>
            <li>点击左上角「新建模型」创建第一个模型（自动生成空场景根版本）；</li>
            <li>创建后进入编辑器，直接在右侧对话框描述：例如「创建一个低多边形机甲」；</li>
            <li>或先到右上角「设置」配置你的 LLM API Key 与模型。所有数据均保存在本地服务端（端口 8787）。</li>
          </ul>
        </div>
        <div v-else class="empty-guide">
          <h2>继续创作</h2>
          <ul>
            <li>点击左侧任一模型卡片进入 3D 编辑器继续修改；</li>
            <li>编辑器左下角版本图支持回滚与从任意版本分支；</li>
            <li>右上角「设置」可随时测试 LLM 连接状态。</li>
          </ul>
        </div>
      </div>
    </section>

    <!-- 新建 -->
    <Modal :open="createModal" title="新建模型" @confirm="doCreate" @cancel="createModal = false">
      <label class="modal-label">模型名称</label>
      <input
        v-model="newName"
        class="field-input"
        placeholder="例如：低多边形机甲"
        autofocus
        @keydown.enter="doCreate"
      />
    </Modal>

    <!-- 重命名 -->
    <Modal :open="renameModal" title="重命名模型" @confirm="doRename" @cancel="renameModal = false">
      <label class="modal-label">模型名称</label>
      <input v-model="newName" class="field-input" placeholder="输入新名称" autofocus @keydown.enter="doRename" />
    </Modal>

    <!-- 删除确认（自定义弹层，非 window.confirm） -->
    <Modal :open="deleteModal" title="删除模型" danger confirm-text="删除" @confirm="doDelete" @cancel="deleteModal = false">
      <p>
        确定删除模型「{{ targetModel ? targetModel.name : '' }}」吗？该模型下的全部版本、
        会话与消息将一并级联删除，此操作不可恢复。
      </p>
    </Modal>
  </div>
</template>

<style scoped>
.models-view {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  gap: var(--sp-3);
  padding: var(--sp-3);
}

/* ---- 左栏 ---- */
.models-sidebar {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-panel);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  overflow: hidden;
}

.sidebar-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--sp-3);
  border-bottom: 1px solid var(--border-default);
}
.sidebar-title {
  font-size: var(--fs-16);
  font-weight: 600;
  color: var(--text-primary);
  font-family: var(--font-title);
  letter-spacing: 0.08em;
}

.sidebar-search {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-3) var(--sp-2);
  color: var(--text-muted);
}
.sidebar-search .field-input {
  flex: 1;
}

.model-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--sp-1) var(--sp-3) var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

.model-card {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-2);
  border-radius: var(--radius-card);
  border: 1px solid var(--border-default);
  background: var(--bg-card);
  cursor: pointer;
  transition: var(--tr-hover);
}
.model-card:hover {
  background: var(--bg-hover);
  border-color: var(--border-active);
}
.model-card:active {
  box-shadow: 0 0 12px var(--alpha-cyan-15);
}

.card-thumb {
  flex: none;
  width: 48px;
  height: 48px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border-default);
  background: var(--bg-input);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
}
.card-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.thumb-ph svg {
  opacity: 0.6;
}

.card-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
}
.card-name {
  font-size: var(--fs-14);
  font-weight: 600;
  color: var(--text-primary);
}
.card-meta {
  font-size: var(--fs-12);
  color: var(--text-muted);
}

.card-actions {
  flex: none;
  display: flex;
  gap: var(--sp-1);
  opacity: 0;
  transition: opacity var(--t-fast) var(--ease);
}
.model-card:hover .card-actions,
.model-card:focus-within .card-actions {
  opacity: 1;
}
.danger-hover:hover {
  color: var(--sem-danger);
  border-color: var(--alpha-red-5);
}

.list-empty {
  padding: var(--sp-8) var(--sp-4);
  text-align: center;
  color: var(--text-secondary);
  font-size: var(--fs-13);
}
.list-empty p {
  margin: 0;
}

/* ---- 右栏 ---- */
.models-main {
  min-height: 0;
  overflow-y: auto;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  background: var(--bg-panel);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--sp-8);
}

.welcome {
  max-width: 520px;
  width: 100%;
}
.welcome-icon {
  color: var(--accent);
  filter: drop-shadow(0 0 12px var(--alpha-cyan-5));
  margin-bottom: var(--sp-4);
}
.welcome-title {
  margin: 0 0 var(--sp-2);
  font-family: var(--font-title);
  font-size: var(--fs-32);
  font-weight: 700;
  letter-spacing: 0.1em;
  color: var(--text-primary);
}
.welcome-sub {
  margin: 0 0 var(--sp-6);
  font-size: var(--fs-13);
  color: var(--text-secondary);
  line-height: 1.8;
  text-align: left;
}

.stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--sp-3);
  margin-bottom: var(--sp-6);
}
.stat-card {
  background: var(--bg-card);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--sp-3);
  text-align: left;
}
.stat-num {
  font-size: var(--fs-24);
  font-weight: 600;
  color: var(--accent);
}
.stat-label {
  margin-top: var(--sp-1);
  font-size: var(--fs-12);
  color: var(--text-muted);
  letter-spacing: 0.1em;
}

.empty-guide {
  text-align: left;
  border-top: 1px solid var(--border-default);
  padding-top: var(--sp-4);
}
.empty-guide h2 {
  margin: 0 0 var(--sp-3);
  font-size: var(--fs-16);
  font-weight: 600;
  color: var(--text-primary);
  font-family: var(--font-title);
  letter-spacing: 0.06em;
}
.empty-guide ul {
  margin: 0;
  padding-left: var(--sp-4);
  color: var(--text-secondary);
  font-size: var(--fs-13);
  line-height: 2;
}

.modal-label {
  display: block;
  margin-bottom: var(--sp-2);
  font-size: var(--fs-12);
  color: var(--text-muted);
}
</style>