<!--
  EditorView：编辑器视图（三栏 + 底部版本图抽屉）
  左 260px 场景树+属性；中 flex:1 3D 视口；右 340px 会话面板；底部版本分支图（可折叠）
  间距 --sp-3，面板间 1px --c-line 分隔
-->
<script setup>
import { onBeforeUnmount } from 'vue'
import { store } from '../stores'
import SceneTree from '../components/SceneTree.vue'
import ObjectProps from '../components/ObjectProps.vue'
import ThreeSceneView from '../components/ThreeSceneView.vue'
import ChatPanel from '../components/ChatPanel.vue'
import VersionGraph from '../components/VersionGraph.vue'
</script>

<template>
  <div class="editor-view">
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