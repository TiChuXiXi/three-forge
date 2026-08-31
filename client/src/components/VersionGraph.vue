<!--
  VersionGraph：底部版本时间线抽屉（高 240px，可折叠）
  - 横向滚动列表：按 created_at 升序从左到右排列，父→子/时间序列用水平连接线
  - 隐藏滚动条，依靠左右两侧箭头按钮滚动（到边界时对应箭头禁用）
  - 节点：vN + label + 时间；当前版本青色发光、根版本空心、分支子节点带「分支 n」角标
  - 点击节点出现选中态，提供查看此版本 / 回滚到此 / 从此分支 三个动作
     · 查看此版本：加载该版本快照到 3D 视口，但不改动模型 current_version_id
     · 回滚：PATCH current-version + 刷新；分支：POST versions/branch + 刷新 + 提示
-->
<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { store, notify, syncVersionNo, versionNo, fmtTime } from '../stores'
import { api } from '../api'
import Icon from './Icon.vue'

const selectedVersion = ref(null)
const busy = ref(false)
const scrollRef = ref(null)
const canLeft = ref(false)
const canRight = ref(false)
const userAtEnd = ref(true) // 用户滚动位置是否停留在最右端（由滚动事件维护；供「播放跟进」判断插入前的停留位置）
const SCROLL_STEP = 240

// 版本节点（升序）+ 分支元数据
const nodes = computed(() => {
  const list = [...store.versionList].sort((a, b) => a.created_at - b.created_at)
  // 序号映射：给 branch 角标与父节点提示使用
  const noOf = {}
  list.forEach((v) => {
    noOf[v.id] = versionNo(v.id)
  })
  // 统计每个父节点的直接子节点（升序），第一个子节点视为主线延续，其余为分支
  const childIds = new Map() // parentId -> [child...]
  const branchIndex = new Map() // nodeId -> 兄弟中的序号（0=主线延续，不标注）
  list.forEach((v) => {
    if (v.parent_id) {
      if (!childIds.has(v.parent_id)) childIds.set(v.parent_id, [])
      childIds.get(v.parent_id).push(v)
    }
  })
  childIds.forEach((arr) => arr.sort((a, b) => a.created_at - b.created_at))
  childIds.forEach((arr) => arr.forEach((v, i) => branchIndex.set(v.id, i)))

  return list.map((v) => {
    const idx = branchIndex.get(v.id)
    return {
      ...v,
      no: noOf[v.id],
      parentNo: v.parent_id ? noOf[v.parent_id] : null,
      isRoot: !v.parent_id,
      isCurrent: store.currentModel && v.id === store.currentModel.current_version_id,
      isPlaying: !!store.playingVersionId && v.id === store.playingVersionId,
      branchNo: idx !== undefined && idx > 0 ? idx : null, // 0 主线延续不标；>0 为「分支 n」
    }
  })
})

function shortTime(ms) {
  if (!ms) return ''
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function actionText(n) {
  if (!n.action) return '根版本：空场景'
  try {
    const a = typeof n.action === 'string' ? JSON.parse(n.action) : n.action
    if (a.op) {
      const parts = [a.op]
      if (a.params) {
        if (a.params.name) parts.push(`「${a.params.name}」`)
        if (a.params.id) parts.push(`(${a.params.id})`)
        if (a.params.color && (a.op === 'scene.set_bg' || a.op === 'scene.set_ground')) parts.push(a.params.color)
      }
      return parts.join(' ')
    }
  } catch (e) {
    /* ignore */
  }
  return String(n.action)
}

function nodeTitle(n) {
  let t = `${n.no || n.id} · ${n.label || actionText(n)} · ${fmtTime(n.created_at)}`
  if (n.isCurrent) t += ' · 当前版本'
  if (n.parentNo) t += ` · 自 v${n.parentNo}`
  if (n.branchNo) t += ` · 分支 ${n.branchNo}`
  return t + ' · 双击预览'
}

function toggle() {
  store.graphOpen = !store.graphOpen
}

// 双击预览保护：300ms 内的第二次 click（双击前奏）不再切换选中，避免双击时选中态抖动
let lastClickAt = 0
function selectNode(n) {
  const now = Date.now()
  if (now - lastClickAt < 300) {
    lastClickAt = now
    return
  }
  lastClickAt = now
  selectedVersion.value = selectedVersion.value && selectedVersion.value.id === n.id ? null : n
}

// 双击节点：确保选中该版本后再加载快照预览（onInspect 内部读取 selectedVersion）
function onInspectNode(n) {
  selectedVersion.value = n
  onInspect()
}

async function refresh() {
  const m = store.currentModel
  if (!m) return
  const versions = await api.versions.list(m.id)
  store.versionList = versions
  syncVersionNo()
}

async function loadSnapshot(vid) {
  const m = store.currentModel
  const v = await api.versions.get(m.id, vid)
  // 不可变整体替换，仅改渲染快照，不改模型 current_version_id
  store.sceneSnapshot = v.snapshot
  store.snapshotVersionId = vid
  store.activeVersionId = vid
  store.selectedObjectId = null
}

async function onInspect() {
  const m = store.currentModel
  const n = selectedVersion.value
  if (!m || !n || busy.value) return
  busy.value = true
  try {
    await loadSnapshot(n.id)
    notify('info', '已查看版本「' + (n.no || n.id) + '」快照（仅预览，不改动模型当前版本）')
  } catch (e) {
    notify('error', e.message)
  } finally {
    busy.value = false
  }
}

async function onRollback() {
  const m = store.currentModel
  const n = selectedVersion.value
  if (!m || !n || busy.value) return
  busy.value = true
  try {
    await api.versions.setCurrent(m.id, n.id)
    await Promise.all([refresh(), api.models.list().then((list) => (store.models = list))])
    store.currentModel = { ...store.currentModel, current_version_id: n.id }
    await loadSnapshot(n.id)
    notify('success', '已回滚到「' + (n.no || n.id) + '」。可在会话中继续修改，新动作将挂在该版本下。')
  } catch (e) {
    notify('error', e.message)
  } finally {
    busy.value = false
  }
}

async function onBranch() {
  const m = store.currentModel
  const n = selectedVersion.value
  if (!m || !n || busy.value) return
  busy.value = true
  try {
    const fresh = await api.versions.branch(m.id, n.id, '分支自 ' + (n.no || n.id))
    await Promise.all([refresh(), api.models.list().then((list) => (store.models = list))])
    store.currentModel = { ...store.currentModel, current_version_id: fresh.id }
    await loadSnapshot(fresh.id)
    notify('success', '已创建分支，可从会话继续修改（当前版本 ' + versionNo(fresh.id) + '）')
  } catch (e) {
    notify('error', e.message)
  } finally {
    busy.value = false
  }
}

/* ---------- 水平滚动控制 ---------- */
// 注意：userAtEnd 在此一并维护，反映「最近一次滚动」时的停留位置。
// 版本插入会使 scrollWidth 变宽，导致当前 scrollLeft 相对不再位于最右端；
// 因此插入节点的「播放跟进」逻辑必须在调用本函数（重算 userAtEnd）之前读取 userAtEnd。
async function updateScrollState() {
  await nextTick()
  const el = scrollRef.value
  if (!el) return
  canLeft.value = el.scrollLeft > 2
  canRight.value = el.scrollLeft < el.scrollWidth - el.clientWidth - 2
  userAtEnd.value = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4
}
function scrollLeft() {
  const el = scrollRef.value
  if (el) el.scrollBy({ left: -SCROLL_STEP, behavior: 'smooth' })
}
function scrollRight() {
  const el = scrollRef.value
  if (el) el.scrollBy({ left: SCROLL_STEP, behavior: 'smooth' })
}

/* 自动跟进滚动（打磨）：记录上一帧版本列表状态，用于判断「是否新增了位于最右端的新节点」 */
let prevVersionCount = 0
let prevMaxCreatedAt = 0

watch(
  () => store.versionList,
  async (list) => {
    // 先读取「插入前」的用户停留位置（由最近一次滚动事件维护），再调用 updateScrollState 重算当前滚动状态
    const wasAtEnd = userAtEnd.value
    await updateScrollState()

    // 版本图自动跟进：当列表「新增了位于最右端的新版本节点」、且用户插入前正停留在最右端时，平滑滚动到最右，
    // 让新节点一出现即被看到（配合播放中实时插节点，版本时间线随回合推进即时展开到最新）。
    // 取舍说明：
    //  · 若用户正手动滚动查看历史（插入前未停留在最右端），本回合不强制跟随、不打断浏览；
    //  · 冷启动首屏加载（prevVersionCount===0，即从空到有版本）也不跟随，避免打开即跳到最右；
    //  · 待下次再新增最右节点且用户回到最右端时才继续跟随。
    const count = list.length
    const maxAt = count
      ? list.reduce((m, v) => (v.created_at > m.created_at ? v : m), list[0])
      : null
    const prevCount = prevVersionCount
    const prevMax = prevMaxCreatedAt
    prevVersionCount = count
    prevMaxCreatedAt = maxAt ? maxAt.created_at : 0

    const gainedRightmost = prevCount > 0 && count > prevCount && maxAt && maxAt.created_at > prevMax
    if (gainedRightmost && wasAtEnd) {
      const el = scrollRef.value
      if (el) el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' })
    }
  }
)
onMounted(async () => {
  await updateScrollState()
  // 记录初始版本列表状态，供自动跟进基于真实初始值比较「新增最右节点」
  prevVersionCount = store.versionList.length
  prevMaxCreatedAt = store.versionList.length
    ? store.versionList.reduce((m, v) => (v.created_at > m.created_at ? v : m), store.versionList[0]).created_at
    : 0
})
</script>

<template>
  <div class="version-graph" :class="{ open: store.graphOpen }">
    <div class="vg-head">
      <div class="vg-title">
        <Icon name="branch" :size="14" />
        <span>版本时间线</span>
        <span class="vg-count mono">{{ nodes.length }} 节点</span>
      </div>

      <div class="vg-ops">
        <template v-if="selectedVersion">
          <span class="vg-sel mono">已选 {{ selectedVersion.no || selectedVersion.id }}</span>
          <button class="btn btn-ghost" :disabled="busy" @click="onRollback">
            <Icon name="back" :size="14" />
            回滚到此
          </button>
          <button class="btn btn-primary" :disabled="busy" @click="onBranch">
            <Icon name="branch" :size="14" />
            从此分支
          </button>
        </template>
        <button class="btn-icon" :title="store.graphOpen ? '折叠版本图' : '展开版本图'" @click="toggle">
          <Icon :name="store.graphOpen ? 'collapse' : 'expand'" :size="16" />
        </button>
      </div>
    </div>

    <div class="vg-body">
      <!-- 左右滚动箭头：到边界时对应禁用 -->
      <button class="vg-arrow vg-arrow-left" :disabled="!canLeft" title="向左滚动" @click="scrollLeft">
        <Icon name="chevronLeft" :size="18" />
      </button>
      <button class="vg-arrow vg-arrow-right" :disabled="!canRight" title="向右滚动" @click="scrollRight">
        <Icon name="chevronRight" :size="18" />
      </button>

      <div class="vg-scroll" ref="scrollRef" @scroll="updateScrollState">
        <div v-if="nodes.length" class="vg-track">
          <template v-for="(n, idx) in nodes" :key="n.id">
            <div v-if="idx > 0" class="vg-link" aria-hidden="true"></div>
            <div
              class="vg-node"
              :class="{ current: n.isCurrent, selected: selectedVersion && selectedVersion.id === n.id, root: n.isRoot, playing: n.isPlaying }"
              :title="nodeTitle(n)"
              @click="selectNode(n)"
              @dblclick="onInspectNode(n)"
            >
              <span v-if="n.branchNo" class="vg-branch-badge mono" :title="'分支自 v' + n.parentNo">分支 {{ n.branchNo }}</span>
              <span class="vg-dot"></span>
              <span class="vg-no mono">{{ n.no || 'v?' }}</span>
              <span class="vg-label elips">{{ n.label || actionText(n) }}</span>
              <span class="vg-time mono">{{ shortTime(n.created_at) }}</span>
            </div>
          </template>
        </div>
        <div v-else class="vg-empty">暂无版本记录</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.version-graph {
  flex: none;
  height: 240px;
  display: flex;
  flex-direction: column;
  background: var(--bg-panel);
  border-top: 1px solid var(--border-default);
  box-shadow: var(--shadow-panel);
  z-index: 20;
  overflow: hidden;
  transition: height var(--t-slow) var(--ease);
}
.version-graph:not(.open) {
  height: 42px;
}

.vg-head {
  flex: none;
  height: 42px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  padding: 0 var(--sp-3);
  border-bottom: 1px solid var(--border-default);
}
.vg-title {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-13);
  font-weight: 600;
  color: var(--text-secondary);
  font-family: var(--font-title);
  letter-spacing: 0.06em;
}
.vg-title svg {
  color: var(--accent);
}
.vg-count {
  font-size: var(--fs-12);
  color: var(--text-muted);
}
.vg-ops {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.vg-sel {
  font-size: var(--fs-12);
  color: var(--accent);
}

.vg-body {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* 滚动容器：横向滚动 + 隐藏滚动条 */
.vg-scroll {
  height: 100%;
  overflow-x: scroll;
  overflow-y: hidden;
  scrollbar-width: none;
}
.vg-scroll::-webkit-scrollbar {
  display: none;
}
.vg-track {
  display: flex;
  align-items: flex-start;
  min-width: max-content;
  padding: var(--sp-2) var(--sp-8);
}

/* 左右箭头：透明层叠，悬浮于滚动区两端 */
.vg-arrow {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-panel);
  color: var(--text-secondary);
  cursor: pointer;
  z-index: 5;
  border: none;
  transition: var(--tr-hover);
}
.vg-arrow:disabled {
  opacity: 0.28;
  cursor: not-allowed;
}
.vg-arrow:not(:disabled):hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.vg-arrow-left {
  left: 0;
  border-right: 1px solid var(--border-default);
}
.vg-arrow-right {
  right: 0;
  border-left: 1px solid var(--border-default);
}

/* 节点：固定宽度，纵向排布 [点 / vN / label / 时间] */
.vg-node {
  flex: none;
  width: 96px;
  padding: var(--sp-2) var(--sp-1);
  border-radius: var(--radius-card);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--sp-1);
  cursor: pointer;
  position: relative;
  transition: var(--tr-hover);
}
.vg-node:hover {
  background: var(--bg-hover);
}
.vg-node.selected {
  background: var(--bg-hover);
  box-shadow: 0 0 0 1px var(--border-active) inset;
}

/* 水平连接线：位于点中心高度（点 12px + padding-top 8px ≈ 中点 13px） */
.vg-link {
  flex: none;
  width: 20px;
  height: 2px;
  align-self: flex-start;
  margin-top: 13px;
  background: var(--border-default);
}

/* 版本点 */
.vg-dot {
  width: 12px;
  height: 12px;
  border-radius: var(--r-full);
  border: 2px solid var(--text-muted);
  background: var(--bg-card);
  flex: none;
}
.vg-node.root .vg-dot {
  background: var(--bg-app);
  border-style: dashed;
}
/* 当前版本：青色 + 发光 */
.vg-node.current .vg-dot {
  background: var(--c-cyan);
  border-color: var(--c-cyan-soft);
  box-shadow: 0 0 8px var(--alpha-cyan-9d);
}
.vg-node.current .vg-no {
  color: var(--accent);
  font-weight: 600;
}
/* 选中态：品红描边 */
.vg-node.selected .vg-dot {
  border-color: var(--c-magenta);
  box-shadow: 0 0 0 2px var(--alpha-cyan-12);
}

/* 播放中节点：半透明青色 + 呼吸描边（与 .current 的实心青色+发光区分：半透、空心、脉冲） */
.vg-node.playing .vg-dot {
  background: var(--alpha-cyan-12);
  border-color: var(--c-cyan);
  box-shadow: 0 0 0 2px var(--alpha-cyan-15), 0 0 8px var(--alpha-cyan-8d);
  animation: vg-playing-pulse 1.2s var(--ease) infinite;
}
.vg-node.playing .vg-no {
  color: var(--c-cyan-soft);
}
@keyframes vg-playing-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}

.vg-no {
  font-size: var(--fs-14);
  font-weight: 600;
  color: var(--text-primary);
  user-select: none;
}
.vg-label {
  font-size: var(--fs-12);
  color: var(--text-secondary);
  max-width: 100%;
}
.vg-time {
  font-size: var(--fs-11);
  color: var(--text-muted);
}

/* 分支角标：节点右上角 */
.vg-branch-badge {
  position: absolute;
  top: var(--sp-1);
  right: var(--sp-1);
  font-size: var(--fs-11);
  color: var(--accent-2);
  border: 1px solid var(--border-default);
  border-radius: var(--r-sm);
  padding: 0 var(--sp-1);
  line-height: 14px;
  background: var(--bg-panel);
}

.vg-empty {
  padding: var(--sp-6);
  text-align: center;
  color: var(--text-muted);
  font-size: var(--fs-13);
}
</style>
