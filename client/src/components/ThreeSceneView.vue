<!--
  ThreeSceneView：中央 3D 视口（核心）
  - 按快照全量重建场景（rebuild.js），快照不可变：整体替换
  - OrbitControls 阻尼 0.08；GridHelper 半透明青；默认相机 (6,5,8) lookAt(0,0.5,0)
  - 选中物体青色 BoxHelper 高亮；AI touchedId 600ms 青色脉冲
  - 视口浮动控件：重置视角 / 自动旋转 / 截图下载（同时 POST 缩略图）/ 折叠版本图 / 回到当前版本
  - 渲染循环 requestAnimationFrame；WebGL 不可用捕获提示
-->
<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { store, notify, versionNo } from '../stores'
import { api } from '../api'
import {
  rebuildObjects,
  rebuildGround,
  sceneBackground,
  disposeTree,
  makeMaterial,
} from '../three/rebuild'
import Icon from './Icon.vue'

const mountRef = ref(null)
const glError = ref(null) // WebGL 不可用提示

let renderer = null
let scene = null
let camera = null
let controls = null
let objectRoot = null // 场景物体容器
let groundGroup = null // 地面/网格容器
let defaultLights = null // 基础环境光 + 定向光（保证可见）
let selectionHelper = null // 选中包围盒
let touchHelper = null // AI 触摸脉冲包围盒
let rafId = 0
let resizer = null

// 本地对象 id → Object3D 映射（选中/触摸查找）
const idMap = new Map()

// 触摸脉冲动画状态
const touchState = { active: false, mesh: null, originalEmissive: null, t: 0 }

const autoRotate = ref(false)

/* ---------- 初始化 ---------- */
function initScene() {
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
  } catch (e) {
    glError.value = '当前环境无法启用 WebGL 渲染。请更换支持 WebGL 的浏览器（Chrome / Edge / Firefox）或检查显卡驱动后刷新重试。'
    return
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  const w = mountRef.value.clientWidth || 800
  const h = mountRef.value.clientHeight || 600
  renderer.setSize(w, h)

  scene = new THREE.Scene()
  scene.background = sceneBackground(store.sceneSnapshot)

  camera = new THREE.PerspectiveCamera(50, w / h, 0.1, 1000)
  resetCamera()

  controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  controls.minDistance = 1
  controls.maxDistance = 80
  controls.autoRotate = false
  controls.autoRotateSpeed = 1.6

  objectRoot = new THREE.Group()
  groundGroup = new THREE.Group()
  scene.add(groundGroup)
  scene.add(objectRoot)

  // 基础光：环境 + 定向（ui-spec：标准材质 + 环境光/定向光；快照内的灯光物体叠加渲染）
  defaultLights = new THREE.Group()
  defaultLights.add(new THREE.AmbientLight('#ffffff', 0.55))
  const dir = new THREE.DirectionalLight('#ffffff', 0.9)
  dir.position.set(5, 8, 5)
  defaultLights.add(dir)
  scene.add(defaultLights)

  // 辅助轮廓：选中高亮 + AI 触摸脉冲
  selectionHelper = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color('#00e5ff'))
  selectionHelper.visible = false
  touchHelper = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color('#00e5ff'))
  touchHelper.visible = false
  scene.add(selectionHelper)
  scene.add(touchHelper)

  mountRef.value.appendChild(renderer.domElement)

  resizer = new ResizeObserver(() => {
    if (!renderer) return
    const w = mountRef.value.clientWidth
    const h = mountRef.value.clientHeight
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    renderer.setSize(w, h)
  })
  resizer.observe(mountRef.value)

  // 首次渲染
  applySnapshot(store.sceneSnapshot)
  updateSelection()

  renderer.setAnimationLoop(animate)
}

function resetCamera() {
  if (!camera) return
  camera.position.set(6, 5, 8)
  camera.lookAt(0, 0.5, 0)
  if (controls) controls.target.set(0, 0.5, 0)
}

/* ---------- 快照应用（整体替换） ---------- */
function applySnapshot(snapshot) {
  if (!objectRoot) return
  if (!snapshot) {
    rebuildObjects(objectRoot, { scene: {}, objects: [] })
    return
  }
  rebuildObjects(objectRoot, snapshot)
  rebuildGround(groundGroup, snapshot.scene)
  scene.background = sceneBackground(snapshot)

  // 重建 id 映射
  idMap.clear()
  objectRoot.traverse((o) => {
    if (o.userData.snapshotId) idMap.set(o.userData.snapshotId, o)
  })
  // 选中/触摸可能指向已删除物体，清理
  touchState.active = false
  if (store.touchedId) store.touchedId = null
  if (store.selectedObjectId && !idMap.has(store.selectedObjectId)) {
    store.selectedObjectId = null
  }
  updateSelection()
  updateTouchHelper()
}

/* ---------- 选中高亮 ---------- */
function updateSelection() {
  if (!selectionHelper) return
  const obj = idMap.get(store.selectedObjectId)
  if (obj) {
    selectionHelper.box.setFromObject(obj)
    selectionHelper.visible = true
  } else {
    selectionHelper.visible = false
  }
}

/* ---------- AI touchedId：600ms 青色脉冲（emissive 闪烁 + 包围盒微缩放） ---------- */
function updateTouchHelper() {
  if (!touchHelper) return
  const obj = touchState.active ? touchState.mesh : idMap.get(store.touchedId)
  if (obj && touchState.active) {
    touchHelper.box.setFromObject(obj)
    touchHelper.visible = true
  } else {
    touchHelper.visible = false
  }
}

function pulseStart() {
  const obj = idMap.get(store.touchedId)
  touchState.active = Boolean(obj)
  touchState.mesh = obj || null
  touchState.t = 0
  touchState.originalEmissive = null
  if (obj && obj.material) {
    touchState.originalEmissive = {
      color: (obj.material.emissive && obj.material.emissive.clone()) || null,
      intensity: obj.material.emissiveIntensity,
      isStandard: obj.material.isMeshStandardMaterial,
    }
  }
  updateTouchHelper()
}

function pulseEnd() {
  if (touchState.mesh && touchState.mesh.material && touchState.originalEmissive) {
    const m = touchState.mesh.material
    if (touchState.originalEmissive.isStandard) {
      if (touchState.originalEmissive.color) m.emissive.copy(touchState.originalEmissive.color)
      m.emissiveIntensity = touchState.originalEmissive.intensity
    }
  }
  touchState.active = false
  touchState.mesh = null
  touchHelper.scale.setScalar(1)
  updateTouchHelper()
  if (store.touchedId) store.touchedId = null
}

function pulseTick(dt) {
  if (!touchState.active || !touchState.mesh) return
  touchState.t += dt
  const t = Math.min(touchState.t / 0.6, 1)
  const pulse = Math.sin(Math.PI * t) // 0→1→0
  const m = touchState.mesh.material
  if (m && m.isMeshStandardMaterial) {
    m.emissive.set('#00e5ff')
    m.emissiveIntensity = 0.2 + pulse * 0.85
  }
  const s = 1 + pulse * 0.05
  touchHelper.scale.setScalar(s)
  if (t >= 1) pulseEnd()
}

/* ---------- 渲染循环 ---------- */
let last = performance.now()
function animate() {
  const now = performance.now()
  const dt = Math.min((now - last) / 1000, 0.05)
  last = now
  pulseTick(dt)
  controls.update()
  if (renderer) renderer.render(scene, camera)
}

/* ---------- 响应式 ---------- */
watch(
  () => store.sceneSnapshot,
  (s) => applySnapshot(s)
)
watch(
  () => store.selectedObjectId,
  () => updateSelection()
)
watch(
  () => store.touchedId,
  (id) => {
    if (id) pulseStart()
  }
)
watch(autoRotate, (v) => {
  if (controls) controls.autoRotate = v
})

/* ---------- 浮动控件动作 ---------- */
function onResetView() {
  resetCamera()
  controls.update()
  notify('info', '视角已重置')
}

function toggleRotate() {
  autoRotate.value = !autoRotate.value
}

function downloadBlob(dataUrl, filename) {
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}

async function onScreenshot() {
  if (!renderer) return
  try {
    const dataUrl = renderer.domElement.toDataURL('image/png')
    const m = store.currentModel
    downloadBlob(dataUrl, `nexus-forge-${m ? m.name : 'scene'}-${Date.now()}.png`)
    if (m) {
      await api.models.uploadThumbnail(m.id, dataUrl)
      notify('success', '截图已下载，并已存为模型缩略图')
    } else {
      notify('success', '截图已下载')
    }
  } catch (e) {
    notify('error', '截图失败：' + e.message)
  }
}

function toggleGraph() {
  store.graphOpen = !store.graphOpen
}

async function onBackToCurrent() {
  const m = store.currentModel
  if (!m || !m.current_version_id) return
  try {
    const v = await api.versions.get(m.id, m.current_version_id)
    store.sceneSnapshot = v.snapshot
    store.snapshotVersionId = m.current_version_id
    store.activeVersionId = m.current_version_id
    store.selectedObjectId = null
    notify('success', '已回到当前版本「' + (versionNo(m.current_version_id) || m.current_version_id) + '」')
  } catch (e) {
    notify('error', e.message)
  }
}

onMounted(() => {
  // 进入编辑器即拉取当前模型快照
  initScene()
})

onBeforeUnmount(() => {
  if (resizer) resizer.disconnect()
  if (renderer) {
    renderer.setAnimationLoop(null)
    disposeTree(scene)
    renderer.dispose()
  }
})
</script>

<template>
  <div ref="mountRef" class="viewport">
    <!-- 视口内浮动控件条 -->
    <div class="float-bar">
      <button class="btn-icon" title="重置视角" @click="onResetView">
        <Icon name="rotate" :size="16" />
      </button>
      <button
        class="btn-icon"
        :class="{ active: autoRotate }"
        title="自动旋转"
        @click="toggleRotate"
      >
        <Icon name="sphere" :size="16" />
      </button>
      <button class="btn-icon" title="截图下载（并保存缩略图）" @click="onScreenshot">
        <Icon name="camera" :size="16" />
      </button>
      <button class="btn-icon" :class="{ active: store.graphOpen }" title="折叠/展开版本图" @click="toggleGraph">
        <Icon :name="store.graphOpen ? 'collapse' : 'expand'" :size="16" />
      </button>
      <button class="btn-icon" title="回到当前版本" @click="onBackToCurrent">
        <Icon name="back" :size="16" />
      </button>
    </div>

    <!-- 视口状态角标 -->
    <div class="viewport-tag mono" v-if="store.snapshotVersionId">
      <span class="dot"></span>
      当前快照 {{ versionNo(store.snapshotVersionId) || store.snapshotVersionId }}
    </div>

    <!-- WebGL 不可用提示 -->
    <div v-if="glError" class="gl-error">
      <Icon name="warning" :size="20" />
      <p>{{ glError }}</p>
    </div>

    <!-- 空快照引导 -->
    <div v-else-if="!store.sceneSnapshot" class="gl-error">
      <Icon name="info" :size="20" />
      <p>场景尚未加载。请在右侧会话中向 AI 描述你想要创建的模型，或先检查后端服务是否可用。</p>
    </div>
  </div>
</template>

<style scoped>
.viewport {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg-app);
}
.viewport canvas {
  display: block;
}

.float-bar {
  position: absolute;
  top: var(--sp-3);
  right: var(--sp-3);
  display: flex;
  gap: var(--sp-1);
  padding: var(--sp-1);
  border-radius: var(--radius-card);
  background: var(--bg-panel);
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-card);
  z-index: 10;
}

.viewport-tag {
  position: absolute;
  bottom: var(--sp-3);
  left: var(--sp-3);
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  padding: var(--sp-1) var(--sp-2);
  border-radius: var(--r-full);
  background: var(--bg-panel);
  border: 1px solid var(--border-default);
  color: var(--text-secondary);
  font-size: var(--fs-12);
  z-index: 10;
}
.viewport-tag .dot {
  width: 6px;
  height: 6px;
  border-radius: var(--r-full);
  background: var(--accent);
  box-shadow: 0 0 6px var(--alpha-cyan-8d);
}

.gl-error {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  padding: var(--sp-6);
  text-align: center;
  color: var(--sem-warning);
  background: var(--bg-app);
}
.gl-error p {
  max-width: 420px;
  margin: 0;
  font-size: var(--fs-14);
  color: var(--text-secondary);
  line-height: 1.7;
}
</style>