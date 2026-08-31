<!--
  ChatPanel：右栏会话面板
  - 顶部：会话下拉选择 / 新建 / 重命名 / 删除会话
  - 消息流：user 右 / assistant 左 / action 步骤卡（等宽 + 青色 [vN 操作] 前缀 + 下方小字 op）
  - 发送 POST chat：响应后依次播放 steps（更新场景快照 → touchedId 高亮 → 滚动）；
    运行期间输入禁用 + 顶部状态条（「正在分析场景…」/「执行中：{label}」）+ 停止按钮
  - 推荐指令 chips 一键填充；失败以 error 消息样式展示
-->
<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { store, notify, versionNo, opLabel, fmtTime, syncVersionNo } from '../stores'
import { api } from '../api'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const inputText = ref('')
const visual = ref([]) // 播放中的临时消息（完成后由服务端消息刷新替换）
const scrollRef = ref(null)

const stopFlag = ref(false)
const renameModal = ref(false)
const renameValue = ref('')
const deleteModal = ref(false)

const CHIPS = [
  '创建一个低多边形机甲',
  '加一个发光胶囊',
  '删除所有物体',
  '把背景换成霓虹紫',
]

const displayMessages = computed(() => [...store.messages, ...visual.value])

const disabled = computed(() => store.chatRunning)

/* ---------- 会话管理 ---------- */
async function loadSessions() {
  if (!store.currentModel) return
  try {
    store.sessions = await api.sessions.list(store.currentModel.id)
  } catch (e) {
    notify('error', e.message)
  }
}

function findVersionSnapshot(vid) {
  return api.versions.get(store.currentModel.id, vid).then((v) => v.snapshot)
}

async function loadSessionData(session) {
  store.currentSession = session
  store.messages = []
  visual.value = []
  try {
    const [msgs, versions] = await Promise.all([
      api.messages.list(session.id),
      api.versions.list(store.currentModel.id),
    ])
    store.messages = msgs
    store.versionList = versions
    syncVersionNo()

    // 会话指向版本 → 加载对应快照（回退：模型当前版本）
    let vid = session.active_version_id || store.currentModel.current_version_id
    if (!vid && versions.length) vid = versions[versions.length - 1].id
    if (vid) {
      const snap = await findVersionSnapshot(vid)
      store.sceneSnapshot = snap
      store.snapshotVersionId = vid
      store.activeVersionId = vid
    }
    scrollBottom()
  } catch (e) {
    notify('error', e.message)
  }
}

async function openSession(sessionId) {
  const s = store.sessions.find((x) => x.id === sessionId)
  if (s) await loadSessionData(s)
}

async function createSession() {
  if (!store.currentModel) return
  try {
    const s = await api.sessions.create(store.currentModel.id)
    await loadSessions()
    await loadSessionData(store.sessions.find((x) => x.id === s.id) || s)
    notify('success', '已创建新会话')
  } catch (e) {
    notify('error', e.message)
  }
}

function openRename() {
  if (!store.currentSession) return
  renameValue.value = store.currentSession.title || ''
  renameModal.value = true
}
async function doRename() {
  renameModal.value = false
  const title = renameValue.value.trim()
  if (!title || !store.currentSession) return
  try {
    await api.sessions.update(store.currentSession.id, { title })
    await loadSessions()
    store.currentSession.title = title
    notify('success', '会话已重命名')
  } catch (e) {
    notify('error', e.message)
  }
}

function openDelete() {
  if (!store.currentSession) return
  deleteModal.value = true
}
async function doDelete() {
  deleteModal.value = false
  const sess = store.currentSession
  if (!sess) return
  try {
    await api.sessions.remove(sess.id)
    await loadSessions()
    store.currentSession = null
    store.messages = []
    visual.value = []
    notify('success', '会话已删除')
    if (store.sessions.length) await openSession(store.sessions[0].id)
  } catch (e) {
    notify('error', e.message)
  }
}

function fillChip(text) {
  if (disabled.value) return
  inputText.value = text
}

/* ---------- 发送与步骤回放 ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function pushVisual(msg) {
  visual.value.push(msg)
  scrollBottom()
}

async function scrollBottom() {
  await nextTick()
  if (scrollRef.value) scrollRef.value.scrollTop = scrollRef.value.scrollHeight
}

async function sendMessage() {
  const content = inputText.value.trim()
  if (!content || disabled.value) return
  const sess = store.currentSession
  if (!sess) {
    notify('warning', '请先创建或选择一个会话')
    return
  }
  inputText.value = ''
  stopFlag.value = false
  pushVisual({ role: 'user', content, transient: true })

  store.chatRunning = true
  store.chatStatus = '正在分析场景…'
  try {
    const res = await api.sessions.chat(sess.id, content)

    if (res.error) {
      const errText = typeof res.error === 'string' ? res.error : 'AI 调用失败'
      pushVisual({ role: 'error', content: errText, transient: true })
      store.chatStatus = ''
      return
    }

    // 依次播放 steps
    if (res.steps && res.steps.length) {
      for (const step of res.steps) {
        if (stopFlag.value) break
        store.chatStatus = '执行中：' + (step.label || step.op || '…')

        if (step.ok === false) {
          pushVisual({ role: 'error', content: step.message || step.error || '动作执行失败', transient: true })
          await sleep(400)
          continue
        }
        // 快照更新（不可变整体替换）
        if (step.snapshot) {
          store.sceneSnapshot = step.snapshot
          store.snapshotVersionId = step.versionId || store.snapshotVersionId
        }
        // 版本图实时插节点 + 播放高亮：仅「产生了新版本」的变更类 step（op 存在且非 snapshot）才落节点；
        // 查询类 / 无 versionId 的 step 不插入，避免把非变更步骤误当新版本。
        if (step.op && step.op !== 'snapshot' && step.versionId) {
          store.playingVersionId = step.versionId
          await insertVersionNodeForStep(step.versionId)
        }
        // 生成变更/查询类可视化卡片（snapshot 回显类不重复展示）
        if (step.op && step.op !== 'snapshot') {
          pushVisual({
            role: 'action',
            content: step.label || opLabel(step),
            meta: { op: step.op, ref: step.touchedId, versionId: step.versionId },
            version_id: step.versionId,
            transient: true,
          })
        }
        // 高亮 AI 触摸目标 600ms
        if (step.touchedId) {
          store.touchedId = step.touchedId
          await sleep(620)
        } else {
          await sleep(500)
        }
        scrollBottom()
      }
    }

    if (res.final && res.final.content) {
      pushVisual({ role: 'assistant', content: res.final.content, transient: true })
    }
    if (stopFlag.value) {
      store.chatStatus = '已停止'
    } else {
      store.chatStatus = '完成'
    }

    // 刷新：版本列表 / 消息（服务端持久化 action+assistant）/ 模型状态 / 会话
    await refreshAfterChat(res)
  } catch (e) {
    pushVisual({ role: 'error', content: e.message, transient: true })
    store.chatStatus = ''
  } finally {
    store.playingVersionId = null // 覆盖所有退出路径（正常/停止/异常/res.error 提前返回）清理播放高亮
    store.chatRunning = false
    setTimeout(() => {
      if (store.chatStatus !== '') store.chatStatus = ''
    }, 1500)
    // 停顿后清空播放临时帧，改由服务端消息为准
    setTimeout(() => {
      visual.value = []
      scrollBottom()
    }, 1200)
  }
}

async function refreshAfterChat(res) {
  try {
    // 1) 同步模型与会话元信息（不触发场景重建）
    const model = res.model
    const sessInfo = res.session
    if (model && store.currentModel) {
      store.currentModel = { ...store.currentModel, ...model }
    }
    if (sessInfo && store.currentSession) {
      store.currentSession = { ...store.currentSession, ...sessInfo }
    }

    // 2) 并行：消息 / 版本列表 / 模型列表（缩略图、version_count、message_count 一并更新）
    const [msgs, versions, modelsList] = await Promise.all([
      api.messages.list(store.currentSession.id),
      api.versions.list(store.currentModel.id),
      api.models.list(),
    ])
    store.messages = msgs
    store.versionList = versions
    store.models = modelsList
    syncVersionNo()

    // 3) 重新拉取当前模型快照（不可变整体替换），确保 3D 视口 / 场景树 / 版本图同步
    //    目标版本：会话当前指向优先，回退到模型当前版本 / 会话内当前操作版本
    const targetVid =
      (store.currentSession && store.currentSession.active_version_id) ||
      store.currentModel.current_version_id ||
      store.activeVersionId
    if (targetVid) {
      const snap = await api.versions.get(store.currentModel.id, targetVid)
      store.sceneSnapshot = snap.snapshot
      store.snapshotVersionId = targetVid
      store.activeVersionId = targetVid
    }

    await loadSessions()
    scrollBottom()
  } catch (e) {
    /* 刷新失败不阻塞播放 */
  }
}

// 播放中对变更类 step 实时插入版本节点到版本时间线（不等回合末 refreshAfterChat 才统一刷新）。
// 去重：本回合若该版本已插入（或刷新后已存在）则跳过；只插入「产生了新版本」的变更 step。
// 取数用 api.versions.get 拿完整元数据，但仅投射版本图节点所需字段，保持与列表接口返回结构一致（不带全量 snapshot）。
// 序号映射复用 stores.syncVersionNo（与 loadSessionData / refreshAfterChat 同一实现，避免漂移）。
async function insertVersionNodeForStep(vid) {
  if (!vid || store.versionList.some((v) => v.id === vid)) return
  try {
    const v = await api.versions.get(store.currentModel.id, vid)
    if (!v || !v.id) return
    const node = {
      id: v.id,
      parent_id: v.parent_id,
      label: v.label || '',
      action: v.action,
      created_at: v.created_at,
    }
    // 按 created_at 升序插入（整体替换触发 store 响应）
    store.versionList = [...store.versionList, node].sort((a, b) => a.created_at - b.created_at)
    syncVersionNo()
  } catch (e) {
    // 拉取失败不阻塞播放；回合末 refreshAfterChat 会全量补齐
  }
}

function onStop() {
  stopFlag.value = true
}

/* 消息渲染辅助 */
function msgVersion(vid) {
  if (!vid) return null
  const hop = versionNo(vid)
  if (hop) return hop
  return null
}

function metaOp(msg) {
  try {
    if (typeof msg.meta === 'object' && msg.meta !== null && msg.meta.op) return msg.meta.op
    if (typeof msg.meta === 'string' && msg.meta) {
      const parsed = JSON.parse(msg.meta)
      return parsed.op || ''
    }
  } catch (e) {
    /* ignore */
  }
  return ''
}

function metaRef(msg) {
  try {
    if (typeof msg.meta === 'object' && msg.meta !== null && msg.meta.ref) return msg.meta.ref
    if (typeof msg.meta === 'string' && msg.meta) {
      const parsed = JSON.parse(msg.meta)
      return parsed.ref || ''
    }
  } catch (e) {
    /* ignore */
  }
  return ''
}

onMounted(() => {
  if (store.currentSession && !store.messages.length) {
    loadSessionData(store.currentSession)
  }
})

watch(
  () => store.currentSession && store.currentSession.id,
  (id) => {
    if (id) {
      loadSessions()
    }
  }
)
</script>

<template>
  <div class="chat-panel">
    <!-- 会话选择区 -->
    <div class="chat-head">
      <div class="chat-head-row">
        <select
          class="field-select session-select"
          :value="store.currentSession ? store.currentSession.id : ''"
          :disabled="disabled"
          @change="openSession($event.target.value)"
        >
          <option v-if="!store.sessions.length" value="">暂无会话</option>
          <option v-for="s in store.sessions" :key="s.id" :value="s.id" class="elips">
            {{ s.title || '新会话' }}（{{ s.message_count ?? 0 }}）
          </option>
        </select>
        <button class="btn-icon" title="新建会话" :disabled="disabled" @click="createSession">
          <Icon name="plus" :size="16" />
        </button>
        <button class="btn-icon" title="重命名会话" :disabled="disabled || !store.currentSession" @click="openRename">
          <Icon name="edit" :size="16" />
        </button>
        <button class="btn-icon" title="删除会话" :disabled="disabled || !store.currentSession" @click="openDelete">
          <Icon name="trash" :size="16" />
        </button>
      </div>
      <div v-if="store.currentSession" class="chat-title elips">
        {{ store.currentSession.title || '新会话' }}
        <span v-if="store.currentSession.active_version_id" class="chat-ver mono">
          {{ versionNo(store.currentSession.active_version_id) || '· 指向分支' }}
        </span>
      </div>
    </div>

    <!-- 状态条：运行中青色脉冲 -->
    <Transition name="fade">
      <div v-if="store.chatRunning || store.chatStatus" class="chat-status">
        <span class="status-dot" :class="{ pulsing: store.chatRunning }"></span>
        <span class="elips status-text">{{ store.chatStatus || '…' }}</span>
        <button v-if="store.chatRunning" class="btn btn-ghost stop-btn" @click="onStop">
          <Icon name="stop" :size="14" />
          停止
        </button>
      </div>
    </Transition>

    <!-- 消息流 -->
    <div ref="scrollRef" class="chat-stream">
      <div v-if="!displayMessages.length" class="chat-empty">
        <p>这是一个全新的会话。</p>
        <p class="muted">告诉 AI 你想创建的 3D 模型，或从下方推荐指令开始。</p>
      </div>

      <div
        v-for="(msg, i) in displayMessages"
        :key="msg.id != null ? msg.id : 't' + i"
        class="msg"
        :class="'msg-' + (msg.role === 'error' ? 'error' : msg.role)"
      >
        <!-- 用户：右侧 -->
        <template v-if="msg.role === 'user'">
          <div class="bubble bubble-user">
            <span class="pre">{{ msg.role === 'user' ? '您' : '' }}</span>
            <div class="bubble-text">{{ msg.content }}</div>
          </div>
        </template>

        <!-- 助手：左侧 -->
        <template v-else-if="msg.role === 'assistant'">
          <div class="bubble bubble-assistant">
            <span class="pre">AI</span>
            <div class="bubble-text">{{ msg.content }}</div>
            <div v-if="msg.created_at" class="msg-time mono">{{ fmtTime(msg.created_at) }}</div>
          </div>
        </template>

        <!-- 动作步骤卡：等宽 + 青色 [vN 操作] 前缀 -->
        <template v-else-if="msg.role === 'action'">
          <div class="action-card">
            <div class="action-line mono">
              <span class="action-v">[{{ msgVersion(msg.version_id) || '执行' }}]</span>
              <span class="action-op">{{ metaOp(msg) || 'op' }}</span>
            </div>
            <div class="action-label">{{ msg.content }}</div>
            <div v-if="metaRef(msg)" class="action-ref mono">→ {{ metaRef(msg) }}</div>
          </div>
        </template>

        <!-- 错误：品红样式 -->
        <template v-else-if="msg.role === 'error'">
          <div class="bubble bubble-error">
            <span class="pre">系统</span>
            <div class="bubble-text">{{ msg.content }}</div>
          </div>
        </template>

        <!-- system：弱化居中 -->
        <template v-else>
          <div class="sys-msg muted">{{ msg.content }}</div>
        </template>
      </div>
    </div>

    <!-- 推荐指令 chips -->
    <div class="chips">
      <button
        v-for="c in CHIPS"
        :key="c"
        class="chip"
        :disabled="disabled"
        @click="fillChip(c)"
      >
        {{ c }}
      </button>
    </div>

    <!-- 输入区：圆角容器 + 内部自动增高 textarea + 右下角发送按钮 -->
    <div class="chat-input">
      <form @submit.prevent="sendMessage">
        <div class="input-wrap">
          <textarea
            v-model="inputText"
            class="chat-textarea"
            rows="1"
            placeholder="输入你的修改指令…"
            :disabled="disabled"
            @keydown.enter.exact.prevent="sendMessage"
          ></textarea>
          <button
            type="submit"
            class="btn btn-primary send-btn"
            :disabled="disabled || !inputText.trim()"
            title="发送"
          >
            <Icon name="send" :size="16" />
          </button>
        </div>
      </form>
      <div class="chat-hint">Enter 发送 · Shift+Enter 换行</div>
    </div>

    <!-- 重命名弹层 -->
    <Modal :open="renameModal" title="重命名会话" @confirm="doRename" @cancel="renameModal = false">
      <input v-model="renameValue" class="field-input" placeholder="输入新会话名称" @keydown.enter="doRename" />
    </Modal>

    <!-- 删除确认弹层（自定义确认，非 window.confirm） -->
    <Modal :open="deleteModal" title="删除会话" danger confirm-text="删除" @confirm="doDelete" @cancel="deleteModal = false">
      <p>确定删除会话「{{ store.currentSession ? store.currentSession.title : '' }}」吗？其全部消息将一并删除，此操作不可恢复。</p>
    </Modal>
  </div>
</template>

<style scoped>
.chat-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg-panel);
}

.chat-head {
  flex: none;
  padding: var(--sp-3);
  border-bottom: 1px solid var(--border-default);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}
.chat-head-row {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
}
.session-select {
  flex: 1;
  min-width: 0;
}
.chat-title {
  font-size: var(--fs-13);
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.chat-ver {
  font-size: var(--fs-12);
  color: var(--accent);
  flex: none;
}

/* 状态条 */
.chat-status {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  background: var(--alpha-cyan-6);
  border-bottom: 1px solid var(--border-default);
  font-size: var(--fs-12);
  color: var(--accent);
}
.chat-status.error {
  color: var(--sem-danger);
}
.status-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--r-full);
  background: var(--accent);
  box-shadow: 0 0 6px var(--alpha-cyan-8d);
  flex: none;
}
.status-dot.pulsing {
  animation: status-pulse 1.2s var(--ease) infinite;
}
@keyframes status-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}
.status-text {
  flex: 1;
}
.stop-btn {
  height: 24px;
  padding: 0 var(--sp-2);
  font-size: var(--fs-12);
}

/* 消息流 */
.chat-stream {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}

.chat-empty {
  color: var(--text-secondary);
  font-size: var(--fs-13);
  text-align: center;
  padding: var(--sp-12) var(--sp-4);
}
.chat-empty p {
  margin: 0 0 var(--sp-2);
}

.msg {
  display: flex;
  flex-direction: column;
}
.msg-user {
  align-items: flex-end;
}
.msg-assistant,
.msg-error {
  align-items: flex-start;
}
.msg-action {
  align-items: flex-start;
}

.bubble {
  max-width: 86%;
  border-radius: var(--radius-card);
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-13);
  line-height: 1.65;
  position: relative;
}
.bubble-user {
  background: var(--bg-input);
  border: 1px solid var(--border-active);
  color: var(--text-primary);
}
.bubble-assistant {
  background: var(--bg-card);
  border: 1px solid var(--border-default);
  color: var(--text-primary);
}
.bubble-error {
  background: var(--alpha-red-8);
  border: 1px solid var(--alpha-red-5);
  color: var(--sem-danger);
}
.bubble-text {
  white-space: pre-wrap;
  word-break: break-word;
}
.pre {
  display: block;
  font-size: var(--fs-12);
  color: var(--text-muted);
  margin-bottom: var(--sp-1);
  font-family: var(--font-title);
  font-weight: 600;
  letter-spacing: 0.1em;
}
.msg-time {
  margin-top: var(--sp-1);
  font-size: var(--fs-12);
  color: var(--text-muted);
}

/* 动作步骤卡 */
.action-card {
  max-width: 92%;
  padding: var(--sp-2) var(--sp-3);
  border-left: 2px solid var(--accent);
  background: var(--bg-card);
  border-radius: var(--r-sm);
  font-size: var(--fs-13);
}
.action-line {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-12);
  color: var(--accent);
}
.action-v {
  font-weight: 600;
}
.action-op {
  color: var(--text-secondary);
}
.action-label {
  margin-top: var(--sp-1);
  color: var(--text-primary);
  line-height: 1.5;
}
.action-ref {
  margin-top: var(--sp-1);
  font-size: var(--fs-12);
  color: var(--text-muted);
}

.sys-msg {
  align-self: center;
  font-size: var(--fs-12);
  padding: var(--sp-1) var(--sp-2);
}

/* 推荐指令 */
.chips {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-1);
  padding: var(--sp-2) var(--sp-3);
  border-top: 1px solid var(--border-default);
}
.chip {
  height: 24px;
  padding: 0 var(--sp-2);
  border-radius: var(--r-full);
  border: 1px solid var(--border-default);
  background: transparent;
  color: var(--text-secondary);
  font-size: var(--fs-12);
  cursor: pointer;
  white-space: nowrap;
  transition: var(--tr-hover);
}
.chip:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border-active);
  color: var(--accent);
}
.chip:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 输入区 */
.chat-input {
  flex: none;
  padding: var(--sp-3);
  border-top: 1px solid var(--border-default);
}
/* 发送提示小字：右对齐、弱化，不喧宾夺主 */
.chat-hint {
  margin-top: var(--sp-1);
  text-align: right;
  font-size: var(--fs-12);
  color: var(--text-muted);
  user-select: none;
}
/* 圆角输入容器：边框由容器承担，textarea 透明填充，按钮绝对定位右下角 */
.input-wrap {
  position: relative;
  display: flex;
  align-items: flex-end;
  border-radius: var(--radius-input);
  border: 1px solid var(--border-default);
  background: var(--bg-input);
  transition: var(--tr-hover);
}
/* hover：轻微边框提亮，存在但不突兀 */
.input-wrap:hover {
  border-color: var(--c-line-hot);
}
/* 聚焦：柔和青光 + 边框变色，替代突兀的矩形 focus-visible 外框 */
.input-wrap:focus-within {
  border-color: var(--border-active);
  box-shadow: 0 0 0 1px var(--border-active), 0 0 14px var(--alpha-cyan-15);
}
/* 内部 textarea：自动增高，无默认滚动条 / 无 resize，避免白块 */
.chat-textarea {
  flex: 1;
  width: 100%;
  /* 初始即多行（约 4 行），内容增多时平滑增高至上限后再滚动 */
  min-height: 96px;
  max-height: 160px;
  padding: var(--sp-2) calc(var(--sp-8) + var(--sp-2)) var(--sp-2) var(--sp-3);
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: var(--fs-13);
  line-height: 1.5;
  resize: none;
  overflow-y: auto;
  scrollbar-width: none;
}
/* 去掉聚焦时的矩形外框：输入反馈由外层 .input-wrap 的发光提供 */
.chat-textarea:focus-visible {
  outline: none;
}
.chat-textarea::-webkit-scrollbar {
  display: none;
}
.chat-textarea::placeholder {
  color: var(--text-muted);
}
.chat-textarea:disabled {
  cursor: not-allowed;
}
.send-btn {
  position: absolute;
  right: var(--sp-2);
  bottom: var(--sp-1);
  height: 28px;
  min-width: 28px;
  padding: 0 var(--sp-2);
  flex: none;
}
.send-btn:disabled {
  cursor: not-allowed;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity var(--t-fast) var(--ease), transform var(--t-fast) var(--ease);
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>