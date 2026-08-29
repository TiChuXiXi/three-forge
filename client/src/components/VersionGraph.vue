<!--
  VersionGraph：底部版本分支图抽屉（高 240px，可折叠）
  - GET versions 渲染 SVG DAG：横向 v1..vn 圆点 + 父→子连线；根空心；当前版本青色发光
  - hover tooltip 显示 label/动作/时间；节点选中出现「回滚到此」+「从此分支」按钮
  - 回滚：PATCH current-version + 刷新；分支：POST versions/branch + 刷新 + 提示
-->
<script setup>
import { computed, ref } from 'vue'
import { store, notify, syncVersionNo, versionNo, fmtTime } from '../stores'
import { api } from '../api'
import Icon from './Icon.vue'

const selectedVersion = ref(null)
const busy = ref(false)

// 版本节点（升序）与深度分层布局
const nodes = computed(() => {
  const list = [...store.versionList].sort((a, b) => a.created_at - b.created_at)
  const idTo = new Map(list.map((v) => [v.id, v]))
  const depthOf = new Map()
  const walk = (v) => {
    if (depthOf.has(v.id)) return depthOf.get(v.id)
    const d = v.parent_id && idTo.has(v.parent_id) ? walk(idTo.get(v.parent_id)) + 1 : 0
    depthOf.set(v.id, d)
    return d
  }
  list.forEach((v) => walk(v))
  return list.map((v, i) => ({
    ...v,
    index: i,
    depth: depthOf.get(v.id),
    no: versionNo(v.id),
    isRoot: !v.parent_id,
    isCurrent: store.currentModel && v.id === store.currentModel.current_version_id,
  }))
})

const STEP_X = 56
const STEP_Y = 56
const PAD = { x: 28, y: 28 }
const svgW = computed(() => nodes.value.length * STEP_X + PAD.x * 2)
const svgH = computed(() => {
  const d = nodes.value.reduce((m, n) => Math.max(m, n.depth), 0)
  return d * STEP_Y + PAD.y * 2 + 20
})

function pos(n) {
  return { x: PAD.x + n.index * STEP_X, y: PAD.y + n.depth * STEP_Y }
}

// 父节点坐标（防御：父缺失则退化为同层遮挡处理——正常由后端保证父链存在）
function parentPos(n) {
  const p = n.parent_id ? nodes.value.find((x) => x.id === n.parent_id) : null
  return p ? pos(p) : pos(n)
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

function toggle() {
  store.graphOpen = !store.graphOpen
}

function selectNode(n) {
  selectedVersion.value = selectedVersion.value && selectedVersion.value.id === n.id ? null : n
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
  store.sceneSnapshot = v.snapshot
  store.snapshotVersionId = vid
  store.activeVersionId = vid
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
</script>

<template>
  <div class="version-graph" :class="{ open: store.graphOpen }">
    <div class="vg-head">
      <div class="vg-title">
        <Icon name="branch" :size="14" />
        <span>版本分支图</span>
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
      <svg
        v-if="nodes.length"
        :width="svgW"
        :height="svgH"
        class="vg-svg"
        :viewBox="`0 0 ${svgW} ${svgH}`"
      >
        <!-- 连线：父 → 子 -->
        <g class="vg-edges">
          <line
            v-for="n in nodes"
            v-show="n.parent_id"
            :key="'e' + n.id"
            :x1="parentPos(n).x"
            :y1="parentPos(n).y"
            :x2="pos(n).x"
            :y2="pos(n).y"
            stroke="url(#vgEdgeGrad)"
            stroke-width="1.5"
          />
        </g>
        <defs>
          <linearGradient id="vgEdgeGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="var(--alpha-cyan-10)" />
            <stop offset="100%" stop-color="var(--alpha-cyan-45)" />
          </linearGradient>
        </defs>

        <!-- 节点 -->
        <g
          v-for="n in nodes"
          :key="n.id"
          class="vg-node"
          :class="{ current: n.isCurrent, selected: selectedVersion && selectedVersion.id === n.id }"
          :transform="`translate(${pos(n).x}, ${pos(n).y})`"
          @click="selectNode(n)"
        >
          <title>
            {{ n.no || n.id }} · {{ n.label || actionText(n) }}
            {{ fmtTime(n.created_at) }}
            {{ n.isCurrent ? '（当前版本）' : '' }}
          </title>
          <circle r="7" :class="{ root: n.isRoot }" class="vg-dot" />
          <text y="22" text-anchor="middle" class="vg-no mono">{{ n.no || 'v?' }}</text>
        </g>
      </svg>
      <div v-else class="vg-empty">暂无版本记录</div>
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
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--sp-1) var(--sp-2);
}
.vg-svg {
  display: block;
  min-width: 100%;
}
.vg-empty {
  padding: var(--sp-6);
  text-align: center;
  color: var(--text-muted);
  font-size: var(--fs-13);
}

/* 边 */
.vg-edges line {
  stroke-linecap: round;
}

/* 节点 */
.vg-node {
  cursor: pointer;
}
.vg-dot {
  fill: var(--bg-card);
  stroke: var(--text-muted);
  stroke-width: 1.5;
}
.vg-node .root {
  fill: var(--bg-app);
  stroke-dasharray: 2 2;
}
.vg-no {
  font-size: var(--fs-12);
  fill: var(--text-muted);
  user-select: none;
}
/* 当前版本：青色 + 发光 */
.vg-node.current .vg-dot {
  fill: var(--c-cyan);
  stroke: var(--c-cyan-soft);
  filter: drop-shadow(0 0 5px var(--alpha-cyan-9d));
}
.vg-node.current .vg-no {
  fill: var(--accent);
  font-weight: 600;
}
/* 选中态 */
.vg-node.selected .vg-dot {
  stroke: var(--c-magenta);
  stroke-width: 2.5;
}
.vg-node:hover .vg-dot {
  stroke: var(--c-line-hot);
}
</style>