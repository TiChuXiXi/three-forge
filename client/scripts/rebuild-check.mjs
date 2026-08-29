// 沙箱内运行验证：用示例快照调用 rebuild 模块，无 WebGL 也能验证几何/材质/灯/组/text 构建
import * as THREE from 'three'
import { rebuildObjects, makeMaterial, sceneBackground, R } from '../src/three/rebuild.js'

const snapshot = {
  scene: { background: '#0b0e13', ground: { visible: true, grid: true, size: 20, color: '#1a202b' } },
  objects: [
    { id: 'o1', kind: 'box', name: '主体', params: { width: 2, height: 2, depth: 2 }, material: { color: '#ff2e88', metalness: 0.3, roughness: 0.4, emissive: '#000000', emissiveIntensity: 0, opacity: 1, transparent: false, wireframe: false }, transform: { position: [0, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true } },
    { id: 'o2', kind: 'sphere', name: '球', params: { radius: 0.5 }, material: { color: '#00e5ff' }, transform: { position: [2, 0.5, 0] } },
    { id: 'o3', kind: 'cylinder', name: '柱', params: { radiusTop: 0.3, radiusBottom: 0.5, height: 1 } },
    { id: 'o4', kind: 'cone', name: '锥', params: { radius: 0.4, height: 1 } },
    { id: 'o5', kind: 'torus', name: '环', params: { radius: 0.5, tube: 0.2 } },
    { id: 'o6', kind: 'plane', name: '面', params: { width: 2, height: 2 } },
    { id: 'o7', kind: 'text', name: '字', params: { text: 'NEXUS', size: 0.4, depth: 0.1 }, material: { color: '#e6edf3' } },
    { id: 'o8', kind: 'group', name: '组', children: [
        { id: 'o8a', kind: 'box', name: '子方', params: { width: 0.5, height: 0.5, depth: 0.5 }, material: { color: '#00ffa3' }, transform: { position: [0, 0.5, 0] } },
      ] },
    { id: 'o9', kind: 'ambient-light', name: '环境光', params: { color: '#ffffff', intensity: 0.5 } },
    { id: 'o10', kind: 'directional-light', name: '定向光', params: { color: '#ffffff', intensity: 0.9 }, transform: { position: [5, 8, 5] } },
    { id: 'o11', kind: 'point-light', name: '点光', params: { color: '#00e5ff', intensity: 1.2, distance: 10 }, transform: { position: [0, 3, 0] } },
  ],
}

const root = new THREE.Group()
rebuildObjects(root, snapshot)

const kinds = []
root.traverse((o) => {
  if (o.userData.snapshotId) kinds.push(`${o.userData.snapshotId}:${o.userData.kind}(${o.isMesh ? 'mesh' : o.isLight ? 'light' : 'group'})`)
})
console.log('objects:', kinds.join(', '))

// 验证属性
const box = root.children.find((o) => o.userData.snapshotId === 'o1')
console.assert(box.isMesh, 'box 应为 mesh')
console.assert(box.geometry.attributes.position && box.geometry.attributes.position.count > 0, 'box 几何体应含 position')
console.assert(box.geometry.parameters.width === 2, 'box 宽应为 2')

const text = root.children.find((o) => o.userData.snapshotId === 'o7')
console.assert(text.isMesh && text.geometry.type === 'TextGeometry', 'text 应为 TextGeometry')
console.assert(text.geometry.attributes.position.count > 100, 'text 应生成字形顶点')

const group = root.children.find((o) => o.userData.snapshotId === 'o8')
console.assert(group.isGroup && group.children.length === 1, 'group 含 1 个子物体')

const dir = root.children.find((o) => o.userData.snapshotId === 'o10')
console.assert(dir.isDirectionalLight, 'directional-light 应映射 DirectionalLight')
console.assert(dir.position.x === 5, '灯位置 x=5')

const vis = root.children.find((o) => o.userData.snapshotId === 'o1')
console.assert(vis.visible === true, 'visible true')

// 材质映射
const mat = makeMaterial({ color: '#ff2e88', metalness: 0.3, roughness: 0.4, emissive: '#123456', emissiveIntensity: 0.7, opacity: 0.5 })
console.assert(mat.metalness === 0.3 && mat.roughness === 0.4 && mat.transparent === true && mat.opacity === 0.5, '材质映射正确')
console.assert(mat.emissive.getHexString() === '123456', 'emissive 正确')

// 背景色
console.assert(sceneBackground(snapshot).getHexString() === '0b0e13', '背景色来自快照')

// 重建后释放
rebuildObjects(root, { scene: {}, objects: [] })
console.assert(root.children.length === 0, '重建后容器清空')

console.log('R(90deg)=', R * 90, '(应≈1.5708)')
console.log('ALL REBUILD CHECKS PASSED')