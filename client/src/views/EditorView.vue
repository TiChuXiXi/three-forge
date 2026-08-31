<!--
  EditorView：编辑器视图（三栏 + 底部版本图抽屉）
  左 260px 场景树+属性；中 flex:1 3D 视口；右 340px 会话面板；底部版本分支图（可折叠）
  间距 --sp-3，面板间 1px --c-line 分隔
-->
<script setup>
import { computed, ref } from 'vue'
import { store, notify, syncVersionNo } from '../stores'
import { api } from '../api'
import Icon from '../components/Icon.vue'
import SceneTree from '../components/SceneTree.vue'
import ObjectProps from '../components/ObjectProps.vue'
import ThreeSceneView from '../components/ThreeSceneView.vue'
import ChatPanel from '../components/ChatPanel.vue'
import VersionGraph from '../components/VersionGraph.vue'
import Modal from '../components/Modal.vue'

/* ---------- 资产导入（GLB/GLTF/OBJ） ---------- */
const fileInput = ref(null)
const uploading = ref(false)

function openImport() {
  if (!store.currentModel) {
    notify('warning', '请先选择模型')
    return
  }
  if (fileInput.value) fileInput.value.click()
}

async function onFileChange(e) {
  const file = e.target.files && e.target.files[0]
  e.target.value = '' // 允许重复选择同一文件
  if (!file || !store.currentModel) return
  uploading.value = true
  try {
    const name = file.name.replace(/\.[^.]+$/, '') // 去扩展名作资产名
    // 传当前会话 id：GLB/GLTF/OBJ 落版本时同步推进该会话 active_version_id，保证继续对话从最新版本开始
    const res = await api.assets.upload(store.currentModel.id, file, name, store.currentSession && store.currentSession.id)
    const newVid = res.version && res.version.id
    await refreshVersionsAndSnapshot(newVid)
    notify('success', '已导入资产 ' + name)
  } catch (e2) {
    notify('error', e2.message)
  } finally {
    uploading.value = false
  }
}

/* ---------- 品类模板应用 ---------- */
const templateModal = ref(false)
const templates = ref([])
const selectedTemplate = ref(null)
const overrides = ref({})
const applyingTemplate = ref(false)

const templateConfirmText = computed(() => (selectedTemplate.value ? '应用模板' : '请选择模板'))

async function openTemplate() {
  templateModal.value = true
  selectedTemplate.value = null
  overrides.value = {}
  templates.value = []
  try {
    templates.value = await api.templates.list()
  } catch (e) {
    notify('error', e.message)
  }
}

function selectTemplate(t) {
  selectedTemplate.value = t
  const o = {}
  for (const [k, s] of Object.entries(t.paramsSchema || {})) {
    if (s.default !== undefined) o[k] = s.default
    else if (s.type === 'number') o[k] = 0
    else if (s.type === 'hex') o[k] = '#000000'
    else o[k] = ''
  }
  overrides.value = o
}

function resetSelect() {
  selectedTemplate.value = null
}

async function applyTemplate() {
  const m = store.currentModel
  const t = selectedTemplate.value
  if (!m) return
  if (!t) {
    notify('warning', '请先选择一个模板')
    return
  }
  if (applyingTemplate.value) return
  applyingTemplate.value = true
  try {
    // overrides 键 = paramsSchema key，值按 type 转换：number→Number，hex/string→String
    const o = {}
    for (const [k, s] of Object.entries(t.paramsSchema || {})) {
      const raw = overrides.value[k]
      o[k] = s.type === 'number' ? Number(raw) : String(raw)
    }
    // 传当前会话 id：逐次落版本时同步推进该会话 active_version_id
    const res = await api.templates.apply(m.id, t.id, o, store.currentSession && store.currentSession.id)
    await refreshVersionsAndSnapshot(res.finalVersionId)
    templateModal.value = false
    notify('success', '模板已应用')
  } catch (e) {
    let msg = e.message || '模板应用失败'
    // 后端失败体附带 appliedVersionCount/errorAction，给出「已应用 N 步后中止」提示
    if (e.data && typeof e.data === 'object' && e.data.appliedVersionCount !== undefined) {
      msg += `（已应用 ${e.data.appliedVersionCount} 步后中止）`
    }
    notify('error', msg)
  } finally {
    applyingTemplate.value = false
  }
}

/* ---------- 刷新版本列表 + 当前版本快照 ----------
 * 上传资产 / 应用模板后：后端已落新版本并推进 current_version_id，
 * 此处同步版本列表、渲染目标版本快照，并刷新模型元信息。 */
async function refreshVersionsAndSnapshot(vid) {
  const m = store.currentModel
  if (!m) return
  const versions = await api.versions.list(m.id)
  store.versionList = versions
  syncVersionNo()
  const targetVid =
    vid || (store.currentSession && store.currentSession.active_version_id) || m.current_version_id || store.activeVersionId
  if (targetVid) {
    const v = await api.versions.get(m.id, targetVid)
    store.sceneSnapshot = v.snapshot
    store.snapshotVersionId = targetVid
    store.activeVersionId = targetVid
  }
  const modelsList = await api.models.list()
  store.models = modelsList
  const fresh = modelsList.find((x) => x.id === m.id)
  if (fresh) store.currentModel = { ...store.currentModel, ...fresh }
}

/** 属性面板实时编辑完成后回调：刷新版本列表 + 目标版本快照（复用 refreshVersionsAndSnapshot） */
async function onPropsUpdated(vid) {
  try {
    await refreshVersionsAndSnapshot(vid)
  } catch (e) {
    notify('error', e.message || '刷新失败')
  }
}
</script>

<template>
  <div class="editor-view">
    <!-- 页面级操作指引：说明当前所处视图与基本用法 -->
    <div class="editor-head">
      <div class="editor-head-left">
        <span class="editor-title">3D 编辑器</span>
        <span class="editor-model mono elips">{{ store.currentModel ? store.currentModel.name : '' }}</span>
      </div>
      <div class="editor-hint elips">
        <Icon name="info" :size="14" />
        在右侧对话框向 AI 描述建模需求；底部时间线支持查看版本 / 回滚 / 分支。
      </div>
      <div class="editor-head-right">
        <button
          class="btn btn-ghost head-btn"
          :disabled="uploading || !store.currentModel"
          title="导入 GLB / GLTF / OBJ 资产"
          @click="openImport"
        >
          <Icon name="download" :size="15" />
          <span>{{ uploading ? '导入中…' : '导入' }}</span>
        </button>
        <button
          class="btn btn-ghost head-btn"
          :disabled="!store.currentModel"
          title="应用参数化品类模板"
          @click="openTemplate"
        >
          <Icon name="group" :size="15" />
          <span>模板</span>
        </button>
        <!-- 隐藏文件选择：仅 .glb/.gltf/.obj -->
        <input ref="fileInput" type="file" accept=".glb,.gltf,.obj" class="head-file" @change="onFileChange" />
      </div>
    </div>

    <div class="editor-main">
      <aside class="editor-left">
        <SceneTree />
        <ObjectProps @updated="onPropsUpdated" />
      </aside>

      <section class="editor-center">
        <ThreeSceneView />
      </section>

      <aside class="editor-right">
        <ChatPanel />
      </aside>
    </div>

    <VersionGraph class="editor-graph" />

    <!-- 品类模板弹层：先列模板，选中后展示参数表单 -->
    <Modal
      :open="templateModal"
      :title="selectedTemplate ? selectedTemplate.name : '选择模板'"
      :confirm-text="templateConfirmText"
      width="440px"
      @confirm="applyTemplate"
      @cancel="templateModal = false"
    >
      <div v-if="!selectedTemplate" class="tpl-list">
        <div v-for="t in templates" :key="t.id" class="tpl-item" @click="selectTemplate(t)">
          <div class="tpl-name">{{ t.name }}</div>
          <div class="tpl-desc">{{ t.description }}</div>
        </div>
        <div v-if="!templates.length" class="tpl-empty">暂无可用模板</div>
      </div>

      <div v-else class="tpl-form">
        <div class="tpl-back" @click="resetSelect">‹ 返回模板列表</div>
        <div class="tpl-form-label">参数（默认值已预填，可调整）</div>
        <label v-for="(s, k) in selectedTemplate.paramsSchema" :key="k" class="tpl-field">
          <span class="elips tpl-field-name">{{ s.label || k }}</span>
          <input
            v-if="s.type === 'hex'"
            v-model="overrides[k]"
            type="color"
            class="field-input tpl-color"
          />
          <input
            v-else-if="s.type === 'number'"
            v-model="overrides[k]"
            type="number"
            class="field-input"
          />
          <input v-else v-model="overrides[k]" type="text" class="field-input" />
        </label>
      </div>
    </Modal>
  </div>
</template>

<style scoped>
.editor-view {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  width: 100%;
  position: relative;
}

/* 页面级操作指引头部：不占过多高度，保证后续布局不被破坏 */
.editor-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border-bottom: 1px solid var(--border-default);
  background: var(--bg-panel);
}
.editor-head-left {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
}
.editor-title {
  font-family: var(--font-title);
  font-size: var(--fs-14);
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--text-primary);
}
.editor-model {
  font-size: var(--fs-12);
  color: var(--accent);
}
.editor-hint {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-12);
  color: var(--text-muted);
  min-width: 0;
}
.editor-hint svg {
  color: var(--accent);
  flex: none;
}

.editor-main {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr) 340px;
  gap: var(--sp-3);
  padding: var(--sp-3);
}

.editor-left {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-radius: var(--radius-card);
  border: 1px solid var(--border-default);
  background: var(--bg-panel);
  overflow: hidden;
}
.editor-left > :first-child {
  flex: 1 1 0;
  min-height: 0;
}
.editor-left > :last-child {
  flex: 0 1 46%;
  min-height: 0;
}

.editor-center {
  min-width: 0;
  border-radius: var(--radius-card);
  border: 1px solid var(--border-default);
  overflow: hidden;
}

.editor-right {
  min-width: 0;
  border-radius: var(--radius-card);
  border: 1px solid var(--border-default);
  overflow: hidden;
}

.editor-graph {
  margin: 0 var(--sp-3) var(--sp-3);
  border-radius: var(--radius-card);
}

/* 顶部操作位（导入 / 模板） */
.editor-head-right {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex: none;
}
.head-btn {
  height: 28px;
  padding: 0 var(--sp-2);
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-12);
}
.head-file {
  display: none;
}

/* 模板弹层 */
.tpl-list {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  max-height: 320px;
  overflow-y: auto;
}
.tpl-item {
  padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  background: var(--bg-card);
  cursor: pointer;
  transition: var(--tr-hover);
}
.tpl-item:hover {
  border-color: var(--border-active);
  background: var(--bg-hover);
}
.tpl-name {
  font-size: var(--fs-14);
  color: var(--text-primary);
}
.tpl-desc {
  margin-top: var(--sp-1);
  font-size: var(--fs-12);
  color: var(--text-muted);
  line-height: 1.6;
}
.tpl-empty {
  padding: var(--sp-3);
  color: var(--text-muted);
  font-size: var(--fs-13);
  text-align: center;
}
.tpl-form {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}
.tpl-back {
  font-size: var(--fs-12);
  color: var(--accent);
  cursor: pointer;
  user-select: none;
}
.tpl-back:hover {
  text-decoration: underline;
}
.tpl-form-label {
  font-size: var(--fs-12);
  color: var(--text-muted);
}
.tpl-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
}
.tpl-field-name {
  font-size: var(--fs-13);
  color: var(--text-secondary);
}
.tpl-field input.field-input {
  width: 160px;
  flex: none;
}
.tpl-field input.tpl-color {
  width: 64px;
  height: 28px;
  padding: 0;
}
</style>