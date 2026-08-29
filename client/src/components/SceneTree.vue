<!--
  SceneTree：左栏场景树 —— 物体层级列表（名称 + kind 图标，group 递归缩进）
  点击选中并同步 Three.js 高亮（选中态青色）
-->
<script setup>
import { computed } from 'vue'
import { store, versionNo } from '../stores'
import Icon from './Icon.vue'

// 每个 kind 对应的迷你图标（统一 // 兼容不存在的回退）
const KIND_ICON = {
  box: 'box',
  sphere: 'sphere',
  cylinder: 'cylinder',
  cone: 'cone',
  torus: 'torus',
  plane: 'plane',
  text: 'text',
  group: 'group',
  'ambient-light': 'light',
  'directional-light': 'light',
  'point-light': 'light',
}

const tree = computed(() => (store.sceneSnapshot && store.sceneSnapshot.objects) || [])

function select(id) {
  store.selectedObjectId = store.selectedObjectId === id ? null : id
}
</script>

<template>
  <div class="scene-tree">
    <div class="tree-head">
      <span class="tree-title">场景物体</span>
      <span class="tree-count mono">
        {{ tree.length }} 个
        <template v-if="store.snapshotVersionId">
          · {{ versionNo(store.snapshotVersionId) || store.snapshotVersionId }}
        </template>
      </span>
    </div>

    <div v-if="tree.length" class="tree-scroll">
      <div
        v-for="obj in tree"
        :key="obj.id"
        class="tree-row"
        :class="{ selected: store.selectedObjectId === obj.id }"
        :style="{ paddingLeft: 'var(--sp-2)' }"
        @click="select(obj.id)"
      >
        <Icon :name="KIND_ICON[obj.kind] || 'box'" :size="14" />
        <span class="elips row-name">{{ obj.name || obj.id }}</span>
        <span class="row-kind mono">{{ obj.kind }}</span>
      </div>

      <!-- group 子物体递归：缩进展示 -->
      <template v-for="obj in tree" :key="'sub-' + obj.id">
        <template v-if="obj.children && obj.children.length">
          <div
            v-for="child in obj.children"
            :key="child.id"
            class="tree-row tree-row-sub"
            :class="{ selected: store.selectedObjectId === child.id }"
            @click="select(child.id)"
          >
            <Icon :name="KIND_ICON[child.kind] || 'box'" :size="14" />
            <span class="elips row-name">{{ child.name || child.id }}</span>
            <span class="row-kind mono">{{ child.kind }}</span>
          </div>
        </template>
      </template>
    </div>

    <div v-else class="tree-empty">
      <p>场景为空。</p>
      <p class="muted">在右侧对话框中告诉 AI 你想创建的模型，例如「创建一个低多边形机甲」。</p>
    </div>
  </div>
</template>

<style scoped>
.scene-tree {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.tree-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--sp-3) var(--sp-3) var(--sp-2);
  border-bottom: 1px solid var(--border-default);
}
.tree-title {
  font-size: var(--fs-13);
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
  font-family: var(--font-title);
}
.tree-count {
  font-size: var(--fs-12);
  color: var(--text-muted);
}

.tree-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--sp-1);
}

.tree-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  height: 32px;
  padding: 0 var(--sp-2);
  border-radius: var(--r-sm);
  border: 1px solid transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: var(--tr-hover);
}
.tree-row:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.tree-row.selected {
  background: var(--bg-hover);
  border-color: var(--border-active);
  color: var(--accent);
}
.tree-row-sub {
  margin-left: var(--sp-3);
}

.row-name {
  flex: 1;
  font-size: var(--fs-13);
}
.row-kind {
  font-size: var(--fs-12);
  color: var(--text-muted);
  flex: none;
}

.tree-empty {
  padding: var(--sp-4) var(--sp-3);
  color: var(--text-secondary);
  font-size: var(--fs-13);
  line-height: 1.7;
}
.tree-empty p {
  margin: 0 0 var(--sp-2);
}
</style>