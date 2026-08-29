// NEXUS Forge 前端入口：挂载 App，引入全站唯一设计令牌 tokens.css
import { createApp } from 'vue'
import App from './App.vue'
import './styles/tokens.css'

createApp(App).mount('#app')