<!--
  EditorView：编辑器视图（三栏 + 底部版本图抽屉）
  左 260px 场景树+属性；中 flex:1 3D 视口；右 340px 会话面板；底部版本分支图（可折叠）
  间距 --sp-3，面板间 1px --c-line 分隔
-->
<script setup>
import { onBeforeUnmount } from 'vue'
import { store } from '../stores'
import Icon from '../components/Icon.vue'
import SceneTree from '../components/SceneTree.vue'
import ObjectProps from '../components/ObjectProps.vue'
import ThreeSceneView from '../components/ThreeSceneView.vue'
import ChatPanel from '../components/ChatPanel.vue'
import VersionGraph from '../components/VersionGraph.vue'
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
    </div>

    <div class="editor-main">
      <aside class="editor-left">
        <SceneTree />
        <ObjectProps />
      </aside>

      <section class="editor-center">
        <ThreeSceneView />
      </section>

      <aside class="editor-right">
        <ChatPanel />
      </aside>
    </div>

    <VersionGraph class="editor-graph" />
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
</style>