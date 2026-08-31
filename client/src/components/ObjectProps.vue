<!--
  ObjectProps：属性面板 —— 选中物体的只读参数展示（位置/旋转/缩放/材质/kind 参数）
  + 可编辑项：显隐切换（包装为一条 chat 消息，通过 obj.set_visible 语义执行，契约内合法路径）
  参数持久化修改：通过右侧 AI 对话完成（本面板不做直接持久化，保持契约不变）
-->
<script setup>
import { computed, ref } from 'vue'
import { store, notify } from '../stores'
import { api } from '../api'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const emit = defineEmits(['updated'])

const selected = computed(() => {
  const list = (store.sceneSnapshot && store.sceneSnapshot.objects) || []
  const find = (arr) => {
    for (const o of arr) {
      if (o.id === store.selectedObjectId) return o
      if (o.children) {
        const r = find(o.children)
        if (r) return r
      }
    }
    return null
  }
  return find(list)
})

// 显隐切换（走 chat 会话执行）
const toggling = ref(false)
async function toggleVisible() {
  const obj = selected.value
  const sess = store.currentSession
  if (!obj || !sess || !store.currentModel) return
  if (store.chatRunning) return
  const next = !(obj.transform && obj.transform.visible === false)
  const text = `把物体「${obj.name || obj.id}」（${obj.id}）的可见性设为${next ? '隐藏' : '显示'}，执行后回复结果。`
  toggling.value = true
  try {
    await api.sessions.chat(sess.id, text)
    notify('success', '指令已发送给 AI，正在执行…')
  } catch (e) {
    notify('error', e.message)
  } finally {
    toggling.value = false
  }
}

// 世界坐标三元组格式化
function vec3(arr) {
  if (!arr || !arr.length) return '—'
  return arr.map((n) => (typeof n === 'number' ? n.toFixed(2) : n)).join(', ')
}
function colorPreview(c) {
  return c || '#ffffff'
}

const materialColor = computed(() => colorPreview(selected.value && selected.value.material && selected.value.material.color))
const kindText = computed(() => String((selected.value && selected.value.kind) || ''))
// GLB/GLTF/OBJ 资产节点：材质由源文件决定，本面板不渲染材质/参数表单，仅展示来源标识 + 变换
const isAsset = computed(() => kindText.value === 'glb' || kindText.value === 'gltf' || kindText.value === 'obj')

const modelId = computed(() => store.currentModel && store.currentModel.id)
const materialValue = computed(() => (selected.value && selected.value.material) || {})
const hasTexture = computed(() => Boolean(materialValue.value.map && materialValue.value.map.assetId))

// 实时编辑目标：非资产（glb/gltf/obj）、非 group、非 light，且默认挂 material/params 的普通物体
const editable = computed(() => {
  if (!selected.value) return false
  if (isAsset.value) return false
  if (kindText.value === 'group') return false
  if (kindText.value.endsWith('-light')) return false
  return true
})

// 请求期间禁用所有实时控件，防连点（快照不可变范式：编辑不是即时预览，response 后整体刷新）
const editing = ref(false)
// 贴图上传状态 + 隐藏 file input 引用
const textureUploading = ref(false)
const textureFile = ref(null)

/** 数值滑块字段：label/min/max/step/def（roughness/metalness/emissiveIntensity/opacity */ 
const sliderFields = [
  { key: 'roughness', label: '粗糙度', min: 0, max: 1, step: 0.01, def: 0.4 },
  { key: 'metalness', label: '金属度', min: 0, max: 1, step: 0.01, def: 0.2 },
  { key: 'emissiveIntensity', label: '自发光强度', min: 0, max: 1, step: 0.01, def: 0 },
  { key: 'opacity', label: '不透明度', min: 0, max: 1, step: 0.01, def: 1 },
]

/** kind 参数实时编辑字段：只取数值型参数，min/max 用宽松默认（尺寸类 0.01-50/0.1，分段类 1-64/1） */
const paramEditFields = computed(() => {
  const p = (selected.value && selected.value.params) || {}
  const out = []
  for (const [k, v] of Object.entries(p)) {
    if (typeof v !== 'number') continue
    const isSeg = /Segment/i.test(k)
    out.push({ key: k, min: isSeg ? 1 : 0.01, max: isSeg ? 64 : 50, step: isSeg ? 1 : 0.1 })
  }
  return out
})

/**
 * 发送材质部分更新。注意服务端 mergeMaterial 以 DEFAULT_MATERIAL 为基做浅合并，
 * 未带字段会被重置为默认，因此这里把当前材质**全量**带上，仅覆盖改动项（含保留 map 引用）。
 */
async function applyMaterialEdit(key, value) {
  const obj = selected.value
  const mId = modelId.value
  if (!obj || !mId) return
  if (editing.value) return // 忽略 in-flight（或 disabled 控件防连点）
  editing.value = true
  try {
    const material = { ...(obj.material || {}), [key]: value }
    // 传当前会话 id：落版本时同步推进该会话 active_version_id，保证继续对话从最新版本开始
    const res = await api.actions.execute(mId, { op: 'obj.modify', params: { id: obj.id, material } }, store.currentSession && store.currentSession.id)
    emit('updated', res.version && res.version.id)
  } catch (e) {
    notify('error', e.message)
  } finally {
    editing.value = false
  }
}

/** 发送 kind 参数部分更新（同样全量带当前 params，避免未改字段被重置） */
async function applyParamEdit(key, value) {
  const obj = selected.value
  const mId = modelId.value
  if (!obj || !mId) return
  if (editing.value) return
  editing.value = true
  try {
    const params = { ...(obj.params || {}), [key]: value }
    // 传当前会话 id：落版本时同步推进该会话 active_version_id
    const res = await api.actions.execute(mId, { op: 'obj.modify', params: { id: obj.id, params } }, store.currentSession && store.currentSession.id)
    emit('updated', res.version && res.version.id)
  } catch (e) {
    notify('error', e.message)
  } finally {
    editing.value = false
  }
}

/** 贴图上传：上传 texture 资产（后端 infer image/* → texture，不落版本）→ 再 obj.modify 应用到材质 */
async function onTextureFile(e) {
  const file = e.target.files && e.target.files[0]
  e.target.value = '' // 允许重复选择同一文件
  const obj = selected.value
  const mId = modelId.value
  if (!file || !obj || !mId) return
  textureUploading.value = true
  try {
    const name = file.name.replace(/\.[^.]+$/, '') // 去扩展名作资产名
    const up = await api.assets.upload(mId, file, name)
    const assetId = up.asset && up.asset.id
    if (!assetId) throw new Error('贴图上传未返回 assetId')
    const material = { ...(obj.material || {}), map: { assetId } }
    // 传当前会话 id：落版本时同步推进该会话 active_version_id
    const res = await api.actions.execute(mId, { op: 'obj.modify', params: { id: obj.id, material } }, store.currentSession && store.currentSession.id)
    emit('updated', res.version && res.version.id)
    notify('success', '贴图已应用')
  } catch (e2) {
    notify('error', e2.message)
  } finally {
    textureUploading.value = false
  }
}

/** 移除贴图：material.map=null（仅当当前物体已设置贴图时出现该按钮） */
async function removeTexture() {
  const obj = selected.value
  const mId = modelId.value
  if (!obj || !mId) return
  if (editing.value) return
  editing.value = true
  try {
    const material = { ...(obj.material || {}), map: null }
    // 传当前会话 id：落版本时同步推进该会话 active_version_id
    const res = await api.actions.execute(mId, { op: 'obj.modify', params: { id: obj.id, material } }, store.currentSession && store.currentSession.id)
    emit('updated', res.version && res.version.id)
    notify('success', '已移除贴图')
  } catch (e) {
    notify('error', e.message)
  } finally {
    editing.value = false
  }
}

// ============================================================
// 预设材质贴图库（内置索引 + 运行时按需下载，契约 §2.1b）
// ============================================================
// 分类 tabs：key 为后端逻辑分类，label 为中文显示（与 preset-textures.mjs CATEGORIES 对齐）
const PRESET_CATEGORIES = [
  { key: 'wood', label: '木材' },
  { key: 'metal', label: '金属' },
  { key: 'stone', label: '石材' },
  { key: 'concrete', label: '混凝土' },
  { key: 'brick', label: '砖块' },
  { key: 'ground', label: '地面' },
  { key: 'fabric', label: '布料' },
  { key: 'organic', label: '有机' },
]
const presetOpen = ref(false)
const presetCategory = ref('wood')
const presetTextures = ref([]) // [{assetId,name,previewUrl}]
const presetLoading = ref(false)
const presetLaunched = ref(new Set()) // 本会话内已拉取过的分类（防重复请求）
const presetApplying = ref(null) // 正在应用的 assetId（防连点）

/** 打开弹层：初始化分类 + 拉首分类 */
async function openPreset() {
  presetOpen.value = true
  await loadPresetCategory('wood', true)
}

/** 切换分类：防抖去重拉取一次并缓存本会话 */
async function switchPresetCategory() {
  await loadPresetCategory(presetCategory.value, false)
}

/** 拉取某分类列表；force 时忽略本会话缓存（首次/重试用） */
async function loadPresetCategory(cat, force) {
  if (presetLoading.value) return
  if (!force && presetLaunched.value.has(cat)) return // 会话内已缓存，不重复请求
  presetLoading.value = true
  presetLaunched.value.add(cat)
  try {
    const res = await api.presets.list(cat)
    presetTextures.value = Array.isArray(res.textures) ? res.textures : []
  } catch (e) {
    // 外网不可达/服务端错误：清空并提示（前端无法区分「无法连接 ambientCG」与其它，统一友好提示）
    presetTextures.value = []
    notify('error', e.message || '预设贴图列表加载失败')
  } finally {
    presetLoading.value = false
  }
}

/** 点击某项：下载预设贴图 → 应用到选中物体（复用 obj.modify 全量材质逻辑） */
async function applyPresetTexture(item) {
  const obj = selected.value
  const mId = modelId.value
  if (!obj || !mId || !item) return
  if (presetApplying.value || editing.value) return
  presetApplying.value = item.assetId
  try {
    // 1) 后端下载并落库为本地 texture 资产（不落版本）
    const res = await api.presets.download(mId, item.assetId)
    const assetId = res.asset && res.asset.id
    if (!assetId) throw new Error('预设贴图下载未返回 assetId')
    // 2) obj.modify 应用到材质（全量带当前材质，保留 map 引用）
    const material = { ...(obj.material || {}), map: { assetId } }
    // 传当前会话 id：落版本时同步推进该会话 active_version_id
    const actRes = await api.actions.execute(mId, { op: 'obj.modify', params: { id: obj.id, material } }, store.currentSession && store.currentSession.id)
    emit('updated', actRes.version && actRes.version.id)
    presetOpen.value = false
    notify('success', '已下载并应用贴图 ' + (item.name || item.assetId))
  } catch (e2) {
    notify('error', e2.message || '预设贴图应用失败')
  } finally {
    presetApplying.value = null
  }
}
</script>

<template>
  <div class="object-props">
    <div class="props-head">
      <span class="props-title">属性</span>
    </div>

    <div v-if="selected" class="props-body">
      <div class="prop-card">
        <div class="prop-row">
          <span class="prop-label">名称</span>
          <span class="elips prop-value">{{ selected.name || selected.id }}</span>
        </div>
        <div class="prop-row">
          <span class="prop-label">类型</span>
          <span class="prop-value mono">{{ selected.kind }}</span>
        </div>
        <div class="prop-row">
          <span class="prop-label">ID</span>
          <span class="prop-value mono">{{ selected.id }}</span>
        </div>
      </div>

      <template v-if="isAsset">
        <div class="prop-card">
          <div class="prop-sec">资产（GLB/GLTF/OBJ）</div>
          <div class="prop-row">
            <span class="prop-label">来源</span>
            <span class="prop-value mono">{{ { glb: 'GLB 二进制', gltf: 'GLTF JSON 文本', obj: 'OBJ 文本' }[selected.kind] }}（材质由源文件决定）</span>
          </div>
          <div v-if="selected.assetId" class="prop-row">
            <span class="prop-label">资产 ID</span>
            <span class="prop-value mono">{{ selected.assetId }}</span>
          </div>
        </div>
      </template>

      <template v-if="kindText === 'group'">
        <div class="prop-card">
          <div class="prop-row">
            <span class="prop-label">子物体</span>
            <span class="prop-value mono">{{ (selected.children || []).length }} 个</span>
          </div>
        </div>
      </template>

      <template v-else>
        <!-- 变换 -->
        <div class="prop-card">
          <div class="prop-sec">变换</div>
          <div class="prop-row">
            <span class="prop-label">位置</span>
            <span class="prop-value mono">{{ vec3(selected.transform && selected.transform.position) }}</span>
          </div>
          <div class="prop-row">
            <span class="prop-label">旋转</span>
            <span class="prop-value mono">{{ vec3(selected.transform && selected.transform.rotation) }}</span>
          </div>
          <div class="prop-row">
            <span class="prop-label">缩放</span>
            <span class="prop-value mono">{{ vec3(selected.transform && selected.transform.scale) }}</span>
          </div>
          <div class="prop-row">
            <span class="prop-label">可见</span>
            <button
              class="switch"
              :class="{ on: (selected.transform && selected.transform.visible) !== false }"
              :disabled="toggling || store.chatRunning"
              :title="(selected.transform && selected.transform.visible) !== false ? '点击通过 AI 隐藏该物体' : '点击通过 AI 显示该物体'"
              @click="toggleVisible"
            >
              <span class="knob"></span>
            </button>
          </div>
        </div>

        <!-- 材质实时编辑（非资产/非灯/非 group 的普通物体） -->
        <template v-if="editable && selected.material">
          <div class="prop-card">
            <div class="prop-sec">材质实时编辑</div>
            <div class="prop-row">
              <span class="prop-label">颜色</span>
              <input
                type="color"
                class="prop-color"
                :value="materialValue.color || '#ffffff'"
                :disabled="editing"
                @change="applyMaterialEdit('color', $event.target.value)"
              />
            </div>
            <div class="prop-row">
              <span class="prop-label">自发光</span>
              <input
                type="color"
                class="prop-color"
                :value="materialValue.emissive || '#000000'"
                :disabled="editing"
                @change="applyMaterialEdit('emissive', $event.target.value)"
              />
            </div>
            <div v-for="f in sliderFields" :key="f.key" class="prop-row">
              <span class="prop-label">{{ f.label }}</span>
              <span class="prop-range">
                <input
                  type="range"
                  :min="f.min"
                  :max="f.max"
                  :step="f.step"
                  :value="materialValue[f.key] ?? f.def"
                  :disabled="editing"
                  @change="applyMaterialEdit(f.key, Number($event.target.value))"
                />
                <span class="mono prop-num">{{ (materialValue[f.key] ?? f.def).toFixed(2) }}</span>
              </span>
            </div>
            <div class="prop-row">
              <span class="prop-label">线框</span>
              <input
                type="checkbox"
                :checked="Boolean(materialValue.wireframe)"
                :disabled="editing"
                @change="applyMaterialEdit('wireframe', $event.target.checked)"
              />
            </div>
            <div class="prop-row">
              <span class="prop-label">贴图</span>
              <span class="prop-texture">
                <button
                  v-if="!hasTexture"
                  class="btn btn-ghost prop-btn"
                  :disabled="textureUploading || editing"
                  @click="textureFile && textureFile.click()"
                >
                  {{ textureUploading ? '上传中…' : '上传贴图' }}
                </button>
                <template v-else>
                  <span class="mono prop-num">已设置</span>
                  <button class="btn btn-ghost prop-btn" :disabled="editing" @click="removeTexture">移除</button>
                </template>
                <button
                  class="btn btn-ghost prop-btn"
                  :disabled="editing || presetApplying"
                  @click="openPreset"
                >
                  从预设库选择…
                </button>
              </span>
            </div>
            <!-- 隐藏贴图文件选择：.png/.jpg/.jpeg/.webp -->
            <input
              ref="textureFile"
              type="file"
              accept=".png,.jpg,.jpeg,.webp"
              class="prop-file"
              @change="onTextureFile"
            />
          </div>
        </template>
        <!-- 材质只读兜底（资产/灯/组之外但不可实时编辑的极少情形） -->
        <template v-else-if="!isAsset && selected.material && !kindText.endsWith('-light')">
          <div class="prop-card">
            <div class="prop-sec">材质</div>
            <div class="prop-row">
              <span class="prop-label">颜色</span>
              <span class="prop-value">
                <span class="swatch" :style="{ background: materialColor }"></span>
                <span class="mono">{{ materialColor }}</span>
              </span>
            </div>
            <div v-for="(val, key) in {
              metalness: selected.material.metalness,
              roughness: selected.material.roughness,
              emissiveIntensity: selected.material.emissiveIntensity,
              opacity: selected.material.opacity,
              wireframe: selected.material.wireframe ? '是' : '否',
            }" :key="key" class="prop-row">
              <span class="prop-label">{{ key }}</span>
              <span class="prop-value mono">{{ val ?? '—' }}</span>
            </div>
          </div>
        </template>

        <!-- kind 参数实时编辑（普通物体数值字段） -->
        <div v-if="editable && paramEditFields.length" class="prop-card">
          <div class="prop-sec">参数实时编辑（{{ selected.kind }}）</div>
          <div v-for="f in paramEditFields" :key="f.key" class="prop-row">
            <span class="prop-label">{{ f.key }}</span>
            <input
              type="number"
              class="prop-num-input"
              :min="f.min"
              :max="f.max"
              :step="f.step"
              :value="selected.params[f.key]"
              :disabled="editing"
              @change="applyParamEdit(f.key, Number($event.target.value))"
            />
          </div>
        </div>
        <!-- kind 参数只读兜底（灯类等不可实时编辑） -->
        <div v-else-if="!isAsset && selected.params && Object.keys(selected.params).length" class="prop-card">
          <div class="prop-sec">参数（{{ selected.kind }}）</div>
          <div v-for="(val, key) in selected.params" :key="key" class="prop-row">
            <span class="prop-label">{{ key }}</span>
            <span class="elips prop-value mono">{{ Array.isArray(val) ? val.join(', ') : val }}</span>
          </div>
        </div>
      </template>

      <div class="props-hint">
        <Icon name="info" :size="14" />
        <span>变换（位置/旋转/缩放）请在右侧对话框向 AI 描述；材质与参数可直接编辑，松手即应用并落新版本。</span>
      </div>
    </div>

    <div v-else class="props-empty">
      <p>未选中物体。</p>
      <p class="muted">在左侧场景树中点击物体查看其属性。</p>
    </div>

    <!-- 预设材质贴图库弹层：分类 tabs + 缩略图网格，点击即下载并应用 -->
    <Modal
      title="从预设库选择贴图"
      :open="presetOpen"
      width="480px"
      @confirm="presetOpen = false"
      @cancel="presetOpen = false"
    >
      <div class="preset-body">
        <div class="preset-tabs">
          <button
            v-for="c in PRESET_CATEGORIES"
            :key="c.key"
            class="preset-tab"
            :class="{ active: presetCategory === c.key }"
            :disabled="presetLoading"
            @click="presetCategory = c.key; switchPresetCategory()"
          >
            {{ c.label }}
          </button>
        </div>

        <div v-if="presetLoading" class="preset-state">加载中…</div>
        <div v-else-if="!presetTextures.length" class="preset-state">
          暂无该分类资产，或无法连接 ambientCG（请检查网络）。
        </div>
        <div v-else class="preset-grid">
          <button
            v-for="t in presetTextures"
            :key="t.assetId"
            class="preset-card"
            :class="{ loading: presetApplying === t.assetId }"
            :disabled="presetApplying !== null"
            :title="t.name"
            @click="applyPresetTexture(t)"
          >
            <img v-if="t.previewUrl" :src="t.previewUrl" :alt="t.name" class="preset-thumb" />
            <span v-else class="preset-thumb empty">无预览</span>
            <span class="preset-name">{{ t.name }}</span>
          </button>
        </div>
      </div>
    </Modal>
  </div>
</template>

<style scoped>
.object-props {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-top: 1px solid var(--border-default);
  overflow: hidden;
}

.props-head {
  flex: none;
  padding: var(--sp-3) var(--sp-3) var(--sp-2);
}
.props-title {
  font-size: var(--fs-13);
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
  font-family: var(--font-title);
}

.props-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 var(--sp-3) var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

.prop-card {
  background: var(--bg-card);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--sp-2) var(--sp-3);
}
.prop-sec {
  font-size: var(--fs-12);
  letter-spacing: 0.1em;
  color: var(--accent);
  margin-bottom: var(--sp-1);
  font-family: var(--font-title);
  font-weight: 600;
}
.prop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  min-height: 28px;
  font-size: var(--fs-13);
}
.prop-label {
  color: var(--text-muted);
  flex: none;
}
.prop-value {
  color: var(--text-secondary);
  text-align: right;
  font-size: var(--fs-12);
}

.swatch {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: var(--r-sm);
  border: 1px solid var(--c-line);
  margin-right: var(--sp-1);
  vertical-align: -1px;
}

/* 实时编辑控件 */
.prop-color {
  width: 48px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--border-default);
  border-radius: var(--r-sm);
  background: var(--bg-input);
  cursor: pointer;
}
.prop-range {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
}
.prop-range input[type='range'] {
  width: 110px;
  accent-color: var(--accent);
}
.prop-num {
  color: var(--text-secondary);
  font-size: var(--fs-12);
  min-width: 36px;
  text-align: right;
}
.prop-btn {
  height: 24px;
  padding: 0 var(--sp-2);
  font-size: var(--fs-12);
}
.prop-texture {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
}
.prop-file {
  display: none;
}
.prop-num-input {
  width: 120px;
  height: 26px;
  padding: 0 var(--sp-2);
  border: 1px solid var(--border-default);
  border-radius: var(--r-sm);
  background: var(--bg-input);
  color: var(--text-secondary);
  font-size: var(--fs-12);
}
.prop-color:disabled,
.prop-range input:disabled,
.prop-num-input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 显隐开关 */
.switch {
  position: relative;
  width: 34px;
  height: 18px;
  border-radius: var(--r-full);
  border: 1px solid var(--border-default);
  background: var(--bg-input);
  cursor: pointer;
  transition: var(--tr-hover);
  flex: none;
}
.switch .knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: var(--r-full);
  background: var(--text-muted);
  transition: left var(--t-fast) var(--ease), background var(--t-fast) var(--ease);
}
.switch.on {
  border-color: var(--border-active);
  background: var(--alpha-cyan-15);
}
.switch.on .knob {
  left: 18px;
  background: var(--accent);
  box-shadow: 0 0 6px var(--alpha-cyan-8d);
}
.switch:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.props-hint {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-2);
  padding: var(--sp-2);
  border-radius: var(--r-sm);
  background: var(--alpha-amber-6);
  border: 1px solid var(--alpha-amber-2);
  color: var(--sem-warning);
  font-size: var(--fs-12);
  line-height: 1.6;
}

.props-empty {
  padding: var(--sp-4) var(--sp-3);
  color: var(--text-secondary);
  font-size: var(--fs-13);
}
.props-empty p {
  margin: 0 0 var(--sp-2);
}

/* 预设材质贴图库弹层 */
.preset-body {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}
.preset-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-1);
}
.preset-tab {
  padding: 4px 10px;
  font-size: var(--fs-12);
  border: 1px solid var(--border-default);
  border-radius: var(--r-full);
  background: var(--bg-input);
  color: var(--text-secondary);
  cursor: pointer;
  transition: var(--tr-hover);
}
.preset-tab:hover {
  border-color: var(--border-active);
  color: var(--text-primary);
}
.preset-tab.active {
  border-color: var(--border-active);
  background: var(--alpha-cyan-15);
  color: var(--accent);
}
.preset-state {
  color: var(--text-muted);
  font-size: var(--fs-13);
  padding: var(--sp-4) 0;
  text-align: center;
}
.preset-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--sp-2);
  max-height: 320px;
  overflow-y: auto;
}
.preset-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--sp-1);
  padding: var(--sp-1);
  border: 1px solid var(--border-default);
  border-radius: var(--r-sm);
  background: var(--bg-card);
  cursor: pointer;
  transition: var(--tr-hover);
}
.preset-card:hover {
  border-color: var(--border-active);
}
.preset-card.loading {
  opacity: 0.6;
  cursor: wait;
}
.preset-thumb {
  width: 100%;
  height: 64px;
  object-fit: cover;
  border-radius: var(--r-sm);
  background: var(--bg-input);
  display: flex;
  align-items: center;
  justify-content: center;
}
.preset-thumb.empty {
  color: var(--text-muted);
  font-size: var(--fs-11);
}
.preset-name {
  font-size: var(--fs-11);
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
}
</style>