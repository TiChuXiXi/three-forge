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
// GLB/OBJ 资产节点：材质由源文件决定，本面板不渲染材质/参数表单，仅展示来源标识 + 变换
const isAsset = computed(() => kindText.value === 'glb' || kindText.value === 'obj')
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
          <div class="prop-sec">资产（GLB/OBJ）</div>
          <div class="prop-row">
            <span class="prop-label">来源</span>
            <span class="prop-value mono">{{ selected.kind === 'glb' ? 'GLB 二进制' : 'OBJ 文本' }}（材质由源文件决定）</span>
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

        <!-- 材质（资产来源文件决定，隐藏） -->
        <template v-if="!isAsset && selected.material && !kindText.endsWith('-light')">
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

        <!-- kind 专属参数（资产节点无 params，隐藏） -->
        <div v-if="!isAsset && selected.params && Object.keys(selected.params).length" class="prop-card">
          <div class="prop-sec">参数（{{ selected.kind }}）</div>
          <div v-for="(val, key) in selected.params" :key="key" class="prop-row">
            <span class="prop-label">{{ key }}</span>
            <span class="elips prop-value mono">{{ Array.isArray(val) ? val.join(', ') : val }}</span>
          </div>
        </div>
      </template>

      <div class="props-hint">
        <Icon name="info" :size="14" />
        <span>修改参数请在右侧对话框向 AI 描述，例如「把主体缩放设为 [2,1,1]」。</span>
      </div>
    </div>

    <div v-else class="props-empty">
      <p>未选中物体。</p>
      <p class="muted">在左侧场景树中点击物体查看其属性。</p>
    </div>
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
</style>