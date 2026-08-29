// ==========================================================================
// NEXUS Forge · 场景快照重建器
// 依据 docs/design.md 第 3 节快照协议：快照不可变，收到新快照整体重建。
// 支持 kind：box/sphere/cylinder/cone/torus/plane/text/group/灯三类；group 递归子物体；
// 灯类忽略 material；text 用本地 helvetiker 字体 JSON（禁用运行时外网加载）。
// ==========================================================================
import * as THREE from 'three'
import { FontLoader } from 'three/addons/loaders/FontLoader.js'
import { TextGeometry } from 'three/addons/geometries/TextGeometry.js'
import helvetiker from 'three/examples/fonts/helvetiker_regular.typeface.json' with { type: 'json' }

// 字体对象只解析一次
let _font = null
function getFont() {
  if (!_font) {
    _font = new FontLoader().parse(helvetiker)
  }
  return _font
}

const R = Math.PI / 180

/** 数值兜底：undefined/NaN → 默认值 */
function num(v, def) {
  const n = Number(v)
  return Number.isFinite(n) ? n : def
}

/** 构造标准材质（材质映射：color/metalness/roughness/emissive/opacity/transparent/wireframe） */
export function makeMaterial(m = {}) {
  const opacity = num(m.opacity, 1)
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(m.color || '#ffffff'),
    metalness: num(m.metalness, 0.2),
    roughness: num(m.roughness, 0.6),
    emissive: new THREE.Color(m.emissive || '#000000'),
    emissiveIntensity: num(m.emissiveIntensity, 0),
    opacity,
    transparent: Boolean(m.transparent) || opacity < 1,
    wireframe: Boolean(m.wireframe),
  })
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

/** 递归释放几何体与材质（含 group 子树），避免显存泄漏 */
export function disposeTree(root) {
  if (!root) return
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose()
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material]
      mats.forEach((m) => {
        if (m.map) m.map.dispose()
        m.dispose()
      })
    }
  })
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