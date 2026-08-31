// NEXUS Forge 轻量响应式全局 store（reactive 单例，不引 Pinia）
import { reactive } from 'vue'

export const store = reactive({
  /* 视图：models | editor | settings */
  view: 'models',

  /* 全局轻提示 {kind:'info'|'success'|'warning'|'error', text} */
  notify: null,

  /* 模型 */
  models: [],
  currentModel: null,

  /* 会话 */
  sessions: [],
  currentSession: null,
  messages: [],

  /* 场景与版本（快照不可变：收到新快照整体替换） */
  sceneSnapshot: null, // 当前渲染的快照对象
  snapshotVersionId: null, // 当前渲染快照所属版本
  activeVersionId: null, // 会话/模型当前操作版本
  versionList: [], // [{id, parent_id, label, action, created_at}] 升序
  versionNoMap: {}, // versionId -> 序号 n（渲染 vN 用）
  playingVersionId: null, // 播放中正在落定的版本节点 id（版本图高亮；播放结束/异常统一置 null）
  selectedObjectId: null,
  touchedId: null, // AI 正在操作的目标物体 id（青色脉冲）

  /* 全局状态 */
  loading: false,
  chatRunning: false,
  chatStatus: '',
  graphOpen: true, // 底部版本图抽屉展开否
  llmConfigured: null, // null=尚未加载；true/false=配置是否齐全
})

/* ---------- 通用提示 ---------- */
let notifyTimer = null
export function notify(kind, text) {
  store.notify = { kind, text }
  if (notifyTimer) clearTimeout(notifyTimer)
  notifyTimer = setTimeout(() => {
    store.notify = null
  }, 3200)
}

/* ---------- 版本序号工具 ---------- */
// versionList 需已按 created_at 升序；同步 versionNoMap
export function syncVersionNo() {
  const map = {}
  store.versionList.forEach((v, i) => {
    map[v.id] = i + 1
  })
  store.versionNoMap = map
  return map
}

export function versionNo(vid) {
  if (!vid) return null
  const n = store.versionNoMap[vid]
  return n !== undefined ? 'v' + n : null
}

/* ---------- 时间格式化 ---------- */
export function fmtTime(ms) {
  if (!ms && ms !== 0) return ''
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/* ---------- 动作渲染 ---------- */
// 把后端 action JSON 或 chat step 转成简单展示文本
export function opLabel(step) {
  if (!step) return ''
  if (step.label) return step.label
  const op = step.op || (step.action && step.action.op)
  const params = step.params || (step.action && step.action.params)
  const names = []
  if (params) {
    if (params.name) names.push(`「${params.name}」`)
    if (params.id) names.push(`(${params.id})`)
  }
  return `${op || ''}${names.join(' ')}`
}