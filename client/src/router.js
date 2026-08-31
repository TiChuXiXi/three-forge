// NEXUS Forge 轻量 hash 路由（零依赖，与项目自实现风格一致）
// 路由表：#/ → models；#/model/:id → editor；#/settings → settings；其它/未知 → models
//
// 说明：后端同源托管 client/dist 已有 SPA fallback，hash 路由最稳，不依赖后端任何改动。
// 约定：navigate 入参为完整 hash 字符串（含 #），形如 '#/'、'#/settings'、'#/model/m_xxx'。

/**
 * 解析 hash → 路由描述
 * @param {string} [hash] location.hash（含 #）或裸路径
 * @returns {{name:'models'|'editor'|'settings', modelId?:string}}
 *   name=models 表示模型库；name=editor 附带 modelId（模型唯一 id）；未知一律归 models。
 */
export function parse(hash = '') {
  // 统一去掉 '#' 与可选前导 '/'，得到形如 'model/m_xxx' / 'settings' / '' 的路径
  const path = String(hash).replace(/^#/, '').replace(/^\//, '')

  if (!path) return { name: 'models' } // 空 → 模型库
  if (path === 'settings') return { name: 'settings' }

  const m = path.match(/^model\/([^/]+)$/)
  if (m) return { name: 'editor', modelId: decodeURIComponent(m[1]) }

  return { name: 'models' } // 其它未知 → 归模型库
}

/**
 * 导航到指定 hash
 * @param {string} path 完整 hash（含 #），如 '#/model/m_xxx'
 * 同 URL 重复点击（location.hash 已是该值）时 hashchange 不会触发，
 * 此处手动派发一次 hashchange，让 onHashChange 注册的处理器重跑，保证再次进入刷新状态。
 */
export function navigate(path) {
  if (location.hash === path) {
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    return
  }
  location.hash = path
}

/**
 * 订阅路由变化
 * @param {() => void} cb 路由处理回调（随 hashchange 触发）
 * 注册 hashchange 监听后立即调用一次，用于首次进页面处理初始 hash。
 */
export function onHashChange(cb) {
  window.addEventListener('hashchange', cb)
  cb()
}
