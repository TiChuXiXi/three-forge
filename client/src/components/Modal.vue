<!--
  通用弹层：自定义确认/输入等场景使用（禁令：删除确认禁止 window.confirm）
  支持：普通（默认）、danger 两种 footer 形态；Esc / 点击遮罩关闭
-->
<script setup>
import Icon from './Icon.vue'

defineProps({
  title: { type: String, default: '' },
  open: { type: Boolean, default: false },
  danger: { type: Boolean, default: false },
  confirmText: { type: String, default: '确认' },
  cancelText: { type: String, default: '取消' },
  width: { type: String, default: '340px' },
})
const emit = defineEmits(['confirm', 'cancel'])

function onKey(e) {
  if (e.key === 'Escape') emit('cancel')
}
</script>

<template>
  <Teleport to="body">
    <Transition name="modal">
      <div v-if="open" class="modal-mask" @mousedown.self="emit('cancel')" @keydown="onKey" tabindex="-1">
        <div class="modal-panel" :style="{ width }" role="dialog" :aria-label="title">
          <div class="modal-head">
            <span class="modal-title">{{ title }}</span>
            <button class="btn-icon" title="关闭" @click="emit('cancel')">
              <Icon name="back" :size="16" />
            </button>
          </div>
          <div class="modal-body">
            <slot />
          </div>
          <div class="modal-foot">
            <button class="btn btn-ghost" @click="emit('cancel')">{{ cancelText }}</button>
            <button class="btn" :class="danger ? 'btn-danger' : 'btn-primary'" @click="emit('confirm')">
              {{ confirmText }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1000;
  background: var(--alpha-void-72);
  display: flex;
  align-items: center;
  justify-content: center;
  outline: none;
}
.modal-panel {
  background: var(--bg-panel);
  border: 1px solid var(--border-active);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-panel);
  max-width: calc(100vw - var(--sp-8));
}
.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--border-default);
}
.modal-title {
  font-size: var(--fs-16);
  font-weight: 600;
  color: var(--text-primary);
  font-family: var(--font-title);
}
.modal-body {
  padding: var(--sp-4);
  font-size: var(--fs-14);
  color: var(--text-secondary);
}
.modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-4);
  border-top: 1px solid var(--border-default);
}
/* 弹出过渡：≤300ms、--ease、单属性 */
.modal-enter-active,
.modal-leave-active {
  transition: opacity var(--t-base) var(--ease);
}
.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}
</style>