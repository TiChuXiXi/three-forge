// ==========================================================================
// NEXUS Forge · 场景快照重建器
// 依据 docs/design.md 第 3 节快照协议：快照不可变，收到新快照整体重建。
// 支持 kind：box/sphere/cylinder/cone/torus/plane/text/group/灯三类；group 递归子物体；
// 灯类忽略 material；text 用本地 helvetiker 字体 JSON（禁用运行时外网加载）。
// ==========================================================================
import * as THREE from 'three'
import { FontLoader } from 'three/addons/loaders/FontLoader.js'
import { TextGeometry } from 'three/addons/geometries/TextGeometry.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js'
import helvetiker from 'three/examples/fonts/helvetiker_regular.typeface.json' with { type: 'json' }
import { api } from '../api'

// 字体对象只解析一次
let _font = null
function getFont() {
  if (!_font) {
    _font = new FontLoader().parse(helvetiker)
  }
  return _font
}

/* ==========================================================================
 * GLB/GLTF/OBJ 资产异步加载
 * --------------------------------------------------------------------------
 * 快照里 kind='glb'|'gltf'|'obj' 的节点只带 assetId/name/transform，不含几何/材质。
 * 加载策略：先放共享占位 Group + 半透明示意盒，异步 fetch 原始字节 → Blob URL →
 * loader 解析 → 产物挂入占位组。产物按 assetId 缓存于模块级 assetCache：
 *  - 同 assetId（短 id 全局唯一）跨快照复用，不重复下载/解析；
 *  - 不随 dispose 释放（几何/材质由缓存持有），占位盒等临时资源才释放；
 *  - 挂载前用 parent 判定 group 是否仍在场景中（异步回调晚到时不污染重建后的树）。
 * ========================================================================== */

// assetId → { loaded, root, promise }（root 为解析后的 Object3D，loaded=true 后可直接复用）
const assetCache = new Map()

/** 半透明示意盒：体现「加载中」 */
function makeAssetPlaceholder() {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: '#0e2f38', transparent: true, opacity: 0.4 })
  )
  mesh.name = '__asset_placeholder__'
  return mesh
}

/** 加载失败占位：红色小方盒 */
function makeAssetError() {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.5, 0.5),
    new THREE.MeshBasicMaterial({ color: '#ff2e50' })
  )
  mesh.name = '__asset_error__'
  return mesh
}

/** 移除组内加载中占位盒并释放其临时资源（产物替换前调用） */
function clearAssetPlaceholder(group) {
  const ph = group.getObjectByName('__asset_placeholder__')
  if (ph) {
    group.remove(ph)
    if (ph.geometry) ph.geometry.dispose()
    if (ph.material) ph.material.dispose()
  }
}

/**
 * 判定 group 是否仍挂载在场景中（parent 沿链存在）。异步回调用。
 * 注意：若某资产嵌套在已整棵移除的子树下，其直接 parent 可能仍非空，此时最坏情况是
 * 把产物挂到一个不会被渲染的隔离子树，无害且下轮随 GC 回收；重建时父容器先被 objectRoot
 * 移除，故本判定在常规场景下足够安全。
 */
function isAttached(group) {
  return Boolean(group.parent)
}

/**
 * 克隆缓存产物为一个独立实例用于挂载。
 * 同一 assetId 可能被多个节点引用；Three.js 一个 Object3D 只能有一个 parent，
 * 故不能直接复用同一 root —— 需 clone 出独立对象树。clone 默认共享几何/材质，
 * 顶层标记 isAssetRoot 使 disposeTree 跳过整个子树（共享产物不被重复释放）。
 */
function cloneAssetRoot(root) {
  const inst = root.clone(true)
  inst.userData = { ...(inst.userData || {}), isAssetRoot: true }
  return inst
}

/** 解析资产原始字节为 THREE.Object3D（GLB/GLTF→gltf.scene；OBJ→ObjGroup） */
async function fetchAssetRoot(assetId, kind) {
  const res = await fetch(api.assets.url(assetId))
  if (!res.ok) throw new Error('资产下载失败（HTTP ' + res.status + '）')
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  try {
    // GLB 二进制 / GLTF 文本 JSON（data URI 内嵌形态不发起外部请求，Blob URL 足够）
    if (kind === 'glb' || kind === 'gltf') {
      const gltf = await new GLTFLoader().loadAsync(url)
      return gltf.scene
    }
    // OBJ：只解析几何（OBJ 内嵌 MTL 关联不加载，材质由源文件决定）
    return await new OBJLoader().loadAsync(url)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * 把资产异步加载进占位组（同步调用，不 await，占位先行）
 * @param {THREE.Group} group 资产占位组（userData 含 assetId/kind）
 */
function loadAssetInto(group, assetId, kind) {
  const cached = assetCache.get(assetId)
  // 命中且已加载：克隆复用产物
  if (cached && cached.loaded) {
    if (cached.root && isAttached(group)) {
      clearAssetPlaceholder(group)
      group.add(cloneAssetRoot(cached.root))
    }
    return
  }
  // 未命中或加载中：复用同一 promise，避免同资产并发重复下载/解析
  if (!cached || !cached.promise) {
    const entry = { loaded: false, root: null, promise: null }
    entry.promise = fetchAssetRoot(assetId, kind)
      .then((root) => {
        entry.root = root
        entry.loaded = true
        return root
      })
      .catch((err) => {
        entry.promise = null // 失败后允许重试
        entry.loaded = false
        throw err
      })
    assetCache.set(assetId, entry)
  }
  const entry = assetCache.get(assetId)
  entry.promise
    .then((root) => {
      // 挂载前确认 group 仍在场景中（避免重建后的旧占位被迟到回调污染）
      if (root && isAttached(group)) {
        clearAssetPlaceholder(group)
        group.add(cloneAssetRoot(root))
      }
    })
    .catch((err) => {
      console.warn('资产加载失败，assetId=' + assetId + ' kind=' + kind, err)
      if (isAttached(group)) group.add(makeAssetError())
    })
}

/* ==========================================================================
 * 材质贴图（texture）异步挂载
 * --------------------------------------------------------------------------
 * 快照里 material.map = {assetId}，对应当前模型已上传的 texture 资产。加载策略与
 * assetCache 一致：先建材质（不阻塞），弱命中缓存直接同步挂 map；未命中则异步
 * fetch 原始字节 → Blob URL → THREE.TextureLoader 解析 → 完成后回填。产物按
 * assetId 缓存于模块级 textureCache，texture.userData.shared=true 标记共享，
 * 供 disposeTree 判定跳过释放（共享贴图由缓存持有，多材质/多快照复用）。
 * ========================================================================== */

/** assetId → { loaded, texture, promise }（texture 为解析后的 THREE.Texture） */
const textureCache = new Map()

/** 已被 disposeTree 释放过的材质集合（WeakSet），用于判断异步回填时材质是否仍有效 */
const _disposedMaterials = new WeakSet()
function markMaterialDisposed(m) { _disposedMaterials.add(m) }
function isMaterialDisposed(m) { return _disposedMaterials.has(m) }

/**
 * 按 assetId 返回「贴图就绪」的 Promise（resolve 出 THREE.Texture / reject 加载失败）。
 * 复用 textureCache 避免同资产并发重复下载/解析；已加载直接 resolve；失败后清 promise 允许重试。
 */
function whenTextureReady(assetId) {
  const cached = textureCache.get(assetId)
  if (cached && cached.loaded) return Promise.resolve(cached.texture)
  if (!cached || !cached.promise) {
    const entry = { loaded: false, texture: null, promise: null }
    entry.promise = (async () => {
      const url = api.assets.url(assetId)
      const res = await fetch(url)
      if (!res.ok) throw new Error('贴图下载失败（HTTP ' + res.status + '）')
      const blob = await res.blob()
      const objectUrl = URL.createObjectURL(blob)
      try {
        const texture = await new THREE.TextureLoader().loadAsync(objectUrl)
        texture.userData.shared = true // 共享贴图标记：disposeTree 据此跳过释放
        entry.texture = texture
        entry.loaded = true
        return texture
      } finally {
        URL.revokeObjectURL(objectUrl)
      }
    })().catch((err) => {
      entry.promise = null // 失败后允许重试
      entry.loaded = false
      throw err
    })
    textureCache.set(assetId, entry)
  }
  return textureCache.get(assetId).promise
}

const R = Math.PI / 180

/** 数值兜底：undefined/NaN → 默认值 */
function num(v, def) {
  const n = Number(v)
  return Number.isFinite(n) ? n : def
}

/** 构造标准材质（材质映射：color/metalness/roughness/emissive/opacity/transparent/wireframe + map）
 *  贴图：m.map={assetId} 命中缓存同步挂载；未命中异步加载，完成时若材质仍有效则回填 map。失败不阻塞。 */
export function makeMaterial(m = {}) {
  const opacity = num(m.opacity, 1)
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(m.color || '#ffffff'),
    metalness: num(m.metalness, 0.2),
    roughness: num(m.roughness, 0.6),
    emissive: new THREE.Color(m.emissive || '#000000'),
    emissiveIntensity: num(m.emissiveIntensity, 0),
    opacity,
    transparent: Boolean(m.transparent) || opacity < 1,
    wireframe: Boolean(m.wireframe),
  })
  if (m.map && m.map.assetId) {
    const assetId = m.map.assetId
    const cached = textureCache.get(assetId)
    if (cached && cached.loaded && cached.texture) {
      material.map = cached.texture
      material.needsUpdate = true
    } else {
      whenTextureReady(assetId)
        .then((texture) => {
          // 材质可能已被重建/释放（快照整体重建），仅当仍有效时回填，避免污染已释放对象
          if (texture && !isMaterialDisposed(material)) {
            material.map = texture
            material.needsUpdate = true
          }
        })
        .catch((err) => console.warn('贴图加载失败 assetId=' + assetId, err))
    }
  }
  return material
}

/** 根据 kind 构造几何体（默认参数兜底，兼容缺参快照） */
function makeGeometry(kind, params = {}) {
  switch (kind) {
    case 'box':
      return new THREE.BoxGeometry(
        num(params.width, 1),
        num(params.height, 1),
        num(params.depth, 1),
        num(params.widthSegments, 1),
        num(params.heightSegments, 1),
        num(params.depthSegments, 1)
      )
    case 'sphere':
      return new THREE.SphereGeometry(
        num(params.radius, 0.5),
        num(params.widthSegments, 32),
        num(params.heightSegments, 16)
      )
    case 'cylinder':
      return new THREE.CylinderGeometry(
        num(params.radiusTop, 0.5),
        num(params.radiusBottom, 0.5),
        num(params.height, 1),
        num(params.radialSegments, 32)
      )
    case 'cone':
      return new THREE.ConeGeometry(
        num(params.radius, 0.5),
        num(params.height, 1),
        num(params.radialSegments, 32)
      )
    case 'torus':
      return new THREE.TorusGeometry(
        num(params.radius, 0.5),
        num(params.tube, 0.2),
        num(params.radialSegments, 16),
        num(params.tubularSegments, 64)
      )
    case 'plane':
      return new THREE.PlaneGeometry(
        num(params.width, 1),
        num(params.height, 1),
        num(params.widthSegments, 1),
        num(params.heightSegments, 1)
      )
    case 'text':
      return new TextGeometry(String(params.text || params.content || 'text'), {
        font: getFont(),
        size: num(params.size, 0.5),
        depth: num(params.depth, 0.1),
        curveSegments: 6,
      })
    default:
      return new THREE.BoxGeometry(1, 1, 1)
  }
}

/** 构造灯对象（忽略 material，position=transform.position） */
function makeLight(kind, params = {}, transform = {}) {
  const color = params.color || '#ffffff'
  const intensity = num(params.intensity, 1)
  const p = transform.position || [0, 0, 0]
  let light
  switch (kind) {
    case 'ambient-light':
      light = new THREE.AmbientLight(color, intensity)
      break
    case 'directional-light': {
      light = new THREE.DirectionalLight(color, intensity)
      light.position.set(num(p[0], 0), num(p[1], 1), num(p[2], 0))
      break
    }
    case 'point-light': {
      light = new THREE.PointLight(color, intensity, num(params.distance, 0))
      light.position.set(num(p[0], 0), num(p[1], 2), num(p[2], 0))
      break
    }
    default:
      light = new THREE.AmbientLight('#ffffff', 0.5)
  }
  return light
}

function applyTransform(obj, transform = {}) {
  const pos = transform.position || []
  const rot = transform.rotation || []
  const scale = transform.scale || []
  obj.position.set(num(pos[0], 0), num(pos[1], 0), num(pos[2], 0))
  obj.rotation.set(num(rot[0], 0), num(rot[1], 0), num(rot[2], 0))
  obj.scale.set(num(scale[0], 1), num(scale[1], 1), num(scale[2], 1))
  obj.visible = transform.visible !== false
}

/**
 * 递归构建单个物体（obj 为快照 object 节点），返回 THREE.Object3D
 */
export function buildObject(obj) {
  const kind = obj.kind || 'box'
  const transform = obj.transform || {}
  const params = obj.params || {}
  const material = obj.material || {}

  let node
  if (kind === 'group') {
    node = new THREE.Group()
    node.name = obj.name || obj.id
    ;(obj.children || []).forEach((child) => {
      node.add(buildObject(child))
    })
  } else if (
    kind === 'ambient-light' ||
    kind === 'directional-light' ||
    kind === 'point-light'
  ) {
    node = makeLight(kind, params, transform)
    node.name = obj.name || obj.id
  } else if (kind === 'glb' || kind === 'gltf' || kind === 'obj') {
    // 资产占位组：先放半透明示意盒（体现「加载中」），异步加载产物后替换。
    // 材质由源文件决定，Geo/材质经 assetCache 缓存复用，不在此处兜底默认几何。
    node = new THREE.Group()
    node.name = obj.name || obj.id
    node.userData.assetId = obj.assetId
    node.add(makeAssetPlaceholder())
    loadAssetInto(node, obj.assetId, kind)
  } else {
    const geo = makeGeometry(kind, params)
    node = new THREE.Mesh(geo, kind === 'text' || material ? makeMaterial(material) : makeMaterial())
    node.name = obj.name || obj.id
    if (kind === 'text') {
      // 文本按包围盒居中，便于位置语义与 position 一致
      geo.computeBoundingBox()
      const bb = geo.boundingBox
      geo.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -(bb.min.z + bb.max.z) / 2)
    }
  }
  node.userData.snapshotId = obj.id
  node.userData.kind = kind
  applyTransform(node, transform)
  return node
}

/**
 * 全量重建物体层
 * @param {THREE.Group} objectRoot  物体容器（先清空并释放几何/材质）
 * @param {object} snapshot         快照 {scene, objects}
 */
export function rebuildObjects(objectRoot, snapshot) {
  // 释放旧资源
  disposeTree(objectRoot)
  while (objectRoot.children.length) objectRoot.remove(objectRoot.children[0])

  const objects = (snapshot && snapshot.objects) || []
  objects.forEach((o) => {
    objectRoot.add(buildObject(o))
  })
  return objectRoot
}

/** 递归释放几何体与材质（含 group 子树），避免显存泄漏。
 *  注意：GLB/GLTF/OBJ 资产产物在 assetCache 中按 assetId 缓存，被多个节点/快照复用，
 *  故标记为 isAssetRoot 的节点（及其子树）不在此处 dispose，只释放占位盒等临时资源；
 *  仅当资产根自身也被当作普通节点时才 dispose 属正常范围（本实现不走该路径）。 */
export function disposeTree(root) {
  if (!root) return
  const stack = [root]
  while (stack.length) {
    const o = stack.pop()
    // 资产根：几何/材质由 assetCache 持有，跳过其子树，勿释放共享产物
    if (o.userData && o.userData.isAssetRoot) continue
    if (o.geometry) o.geometry.dispose()
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material]
      mats.forEach((m) => {
        // 材质贴图：共享贴图（userData.shared=true）由 textureCache 持有，跳过分发释放；
        // 非共享贴图随材质一并释放。材质本身标记为已释放，供异步 map 回填判定。
        if (m.map) {
          const shared = m.map.userData && m.map.userData.shared
          if (!shared) m.map.dispose()
        }
        m.dispose()
        markMaterialDisposed(m)
      })
    }
    for (const c of o.children) stack.push(c)
  }
}

/** 依据快照 scene 配置地面/网格（GridHelper 半透明青 #0e2f38） */
export function rebuildGround(groundGroup, sceneCfg = {}) {
  while (groundGroup.children.length) groundGroup.remove(groundGroup.children[0])
  const g = sceneCfg.ground || {}
  const visible = g.visible !== false

  if (g.grid !== false) {
    const size = num(g.size, 20)
    const helper = new THREE.GridHelper(size, size / 2, new THREE.Color('#0e2f38'), new THREE.Color('#0e2f38'))
    const mat = helper.material
    mat.opacity = 0.55
    mat.transparent = true
    groundGroup.add(helper)
  }
  if (g.color) {
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(num(g.size, 20), num(g.size, 20)),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(g.color), transparent: true, opacity: 0.35 })
    )
    plane.rotation.x = -Math.PI / 2
    groundGroup.add(plane)
  }
  groundGroup.visible = visible
}

/** 天空背景色：快照 scene.background 优先，回退默认深空 */
export function sceneBackground(snapshot) {
  if (snapshot && snapshot.scene && snapshot.scene.background) {
    return new THREE.Color(snapshot.scene.background)
  }
  return new THREE.Color('#07090d')
}

export { R }