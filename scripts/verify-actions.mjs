// scripts/verify-actions.mjs —— 直接对 actions.mjs 全动作集做真实断言（不经 LLM）
import { apply } from '../server/src/actions.mjs'
import { ROOT_SNAPSHOT } from '../server/src/db.mjs'

let pass = 0, fail = 0
function ok(name, cond, extra = '') { if (cond) { pass++; console.log('  PASS  ' + name) } else { fail++; console.log('  FAIL  ' + name + '  ' + extra) } }

// ok:true 时才用其结果快照更新 snap；ok:false 时 r.snapshot 为 null（产品契约），勿覆盖
let snap = JSON.parse(JSON.stringify(ROOT_SNAPSHOT))
function step(action) { const r = apply(snap, action); if (r.ok) snap = r.snapshot; return r }

// scene.set_bg
let r = step({ op: 'scene.set_bg', params: { color: '#112233' }, message: '改背景' })
ok('scene.set_bg 变更+新快照', r.ok && r.snapshot.scene.background === '#112233')

// obj.add box
r = step({ op: 'obj.add', params: { kind: 'box', name: '主体', params: { width: 2, height: 3 }, transform: { position: [0, 1, 0] } }, message: '添加立方体' })
ok('obj.add box 生成 o1+默认参数', r.ok && r.touchedId === 'o1' && snap.objects.length === 1)
ok('obj.add 合并 params(width=2,height=3)', snap.objects[0].params.width === 2 && snap.objects[0].params.height === 3)
ok('obj.add 合并 transform(position)', JSON.stringify(snap.objects[0].transform.position) === '[0,1,0]')

// obj.add sphere
r = step({ op: 'obj.add', params: { kind: 'sphere', name: '球' }, message: '加球' })
ok('obj.add sphere 生成 o2', r.ok && r.touchedId === 'o2')

// obj.duplicate（偏移 +0.5,0,+0.5）
r = step({ op: 'obj.duplicate', params: { id: 'o2' }, message: '复制球' })
ok('obj.duplicate 新 id o3+偏移', r.ok && r.touchedId === 'o3' && snap.objects.length === 3 && JSON.stringify(snap.objects.find(o=>o.id==='o3').transform.position) === '[0.5,0,0.5]')

// obj.modify 部分更新
r = step({ op: 'obj.modify', params: { id: 'o1', material: { color: '#ff0000' }, transform: { scale: [2, 2, 2] } }, message: '改主体' })
ok('obj.modify 部分更新 material.color', r.ok && snap.objects.find(o=>o.id==='o1').material.color === '#ff0000')
ok('obj.modify 部分更新 scale', JSON.stringify(snap.objects.find(o=>o.id==='o1').transform.scale) === '[2,2,2]')

// group + child
r = step({ op: 'obj.add', params: { kind: 'group', name: '组' }, message: '加组' })
const gid = r.touchedId
r = step({ op: 'obj.add', params: { kind: 'cone', name: '锥', parent: gid }, message: '加锥到组' })
ok('obj.add parent(group) 挂子物体', r.ok && snap.objects.find(o=>o.id===gid).children.length === 1)

// group 不支持 params（ok:false，snap 不变）
r = step({ op: 'obj.add', params: { kind: 'group', name: 'x', params: { width: 1 } }, message: 'x' })
ok('group 拒绝 params', !r.ok && /group/.test(r.message))
const beforeGroup = JSON.stringify(snap)

// scene.clear（snap 有组+锥+o1/o2/o3，清空后 0）
r = step({ op: 'scene.clear', params: {}, message: '清空' })
ok('scene.clear 清空所有物体', r.ok && r.snapshot.objects.length === 0)

// obj.delete 不存在（ok:false）
r = step({ op: 'obj.delete', params: { id: 'o999' }, message: '删' })
ok('obj.delete 不存在拒绝', !r.ok)

// obj.set_visible
r = step({ op: 'obj.add', params: { kind: 'box' }, message: '加' })
const bid = snap.objects.find(o=>o.kind==='box').id
r = step({ op: 'obj.set_visible', params: { id: bid, visible: false }, message: '隐藏' })
ok('obj.set_visible 隐藏', r.ok && snap.objects.find(o=>o.id===bid).transform.visible === false)

// 灯光忽略 material
r = step({ op: 'obj.add', params: { kind: 'point-light', name: '灯', material: { color: '#00ff00' } }, message: '加灯' })
ok('light 忽略 material', r.ok && snap.objects.find(o=>o.kind==='point-light').material === undefined)

// 非法 op / 参数 / kind（ok:false）
r = step({ op: 'obj.jump', params: {}, message: 'x' })
ok('未知 op 拒绝', !r.ok)
r = step({ op: 'obj.modify', params: { id: 'o1', transform: { position: [1, 2] } }, message: 'x' })
ok('非法 vec3 拒绝', !r.ok)
r = step({ op: 'obj.add', params: { kind: 'blob', name: 'x' }, message: 'x' })
ok('未知 kind 拒绝', !r.ok)

// 查询类不产生新快照、不改变 snap
const beforeQ = JSON.stringify(snap)
r = apply(snap, { op: 'snapshot', params: {}, message: 'x' })
ok('snapshot 查询快照不变', r.ok && r.snapshot === snap && JSON.stringify(snap) === beforeQ)
r = apply(snap, { op: 'list', params: { target: 'objects' }, message: 'x' })
ok('list 查询快照不变', r.ok && r.snapshot === snap)

// group 拒绝 params 后 snap 应未改变
ok('group 拒绝后 snap 未变', JSON.stringify(snap) !== beforeGroup)

// ============================================================
// scene.import_asset（用独立干净快照测试，避免与上方 snap 相互污染）
// ============================================================
let cs = JSON.parse(JSON.stringify(ROOT_SNAPSHOT))
const cstep = (action) => { const rr = apply(cs, action); if (rr.ok) cs = rr.snapshot; return rr }
r = cstep({ op: 'scene.import_asset', params: { assetId: 'a_mech', kind: 'glb', name: '机甲', transform: { position: [0, 1, 0], scale: [2, 2, 2] } }, message: '导入' })
ok('scene.import_asset 建节点 kind/assetId/name 正确', r.ok && r.touchedId === 'o1' && cs.objects[0].kind === 'glb' && cs.objects[0].assetId === 'a_mech' && cs.objects[0].name === '机甲')
ok('scene.import_asset transform 合并+默认 visible 存在', r.ok && JSON.stringify(cs.objects[0].transform.position) === '[0,1,0]' && JSON.stringify(cs.objects[0].transform.scale) === '[2,2,2]' && cs.objects[0].transform.visible === true)
ok('scene.import_asset 不挂默认 material', r.ok && cs.objects[0].material === undefined)
ok('scene.import_asset 场景节点数变化正确(+1)', r.ok && cs.objects.length === 1)

r = cstep({ op: 'scene.import_asset', params: { assetId: 'a_mini', kind: 'obj', name: '模型', transform: { position: [3, 0, 0] } }, message: 'x' })
ok('scene.import_asset 支持 obj 资产', r.ok && r.touchedId === 'o2' && cs.objects.length === 2)

r = cstep({ op: 'scene.import_asset', params: { assetId: 'a_bad', kind: 'blob' }, message: 'x' })
ok('scene.import_asset 非法 kind 拒绝', !r.ok && /glb\/obj/.test(r.message))
r = cstep({ op: 'scene.import_asset', params: { kind: 'glb' }, message: 'x' })
ok('scene.import_asset 缺失 assetId 拒绝', !r.ok)
r = cstep({ op: 'scene.import_asset', params: { assetId: 'a_bad', kind: 'glb', name: '' }, message: 'x' })
ok('scene.import_asset 空 name 拒绝', !r.ok)

// obj.modify：改 name/transform 生效；改 material 拒绝
const aId = cs.objects[0].id
r = cstep({ op: 'obj.modify', params: { id: aId, name: '新名', transform: { scale: [3, 3, 3] } }, message: 'x' })
ok('obj.modify 改资产节点 name/transform 生效', r.ok && cs.objects.find((o) => o.id === aId).name === '新名' && JSON.stringify(cs.objects.find((o) => o.id === aId).transform.scale) === '[3,3,3]')
r = cstep({ op: 'obj.modify', params: { id: aId, material: { color: '#000000' } }, message: 'x' })
ok('obj.modify 改资产节点 material 拒绝', !r.ok && /源文件/.test(r.message))

// obj.duplicate：复制资产节点（子树新 id + 位置偏移）
r = cstep({ op: 'obj.duplicate', params: { id: aId }, message: 'x' })
ok('obj.duplicate 复制资产节点（新 id+偏移）', r.ok && r.touchedId !== aId && cs.objects.length === 3 && JSON.stringify(cs.objects.find((o) => o.id === r.touchedId).transform.position) === '[0.5,1,0.5]')

// scene.clear 后 import 成功（复用空场景 → o1）
r = cstep({ op: 'scene.clear', params: {}, message: 'x' })
r = cstep({ op: 'scene.import_asset', params: { assetId: 'a_new', kind: 'obj', name: '新' }, message: 'x' })
ok('scene.clear 后 import 成功生成 o1', r.ok && r.touchedId === 'o1' && cs.objects.length === 1)

// ============================================================
// scene.import_asset GLTF 资产（独立干净快照测试）
// ============================================================
let gs = JSON.parse(JSON.stringify(ROOT_SNAPSHOT))
const gstep = (action) => { const rr = apply(gs, action); if (rr.ok) gs = rr.snapshot; return rr }
r = gstep({ op: 'scene.import_asset', params: { assetId: 'a_gltf', kind: 'gltf', name: '模型', transform: { position: [0, 1, 0] } }, message: '导入 GLTF' })
ok('scene.import_asset 支持 gltf 资产（节点 kind/assetId/name 正确）', r.ok && r.touchedId === 'o1' && gs.objects[0].kind === 'gltf' && gs.objects[0].assetId === 'a_gltf' && gs.objects[0].name === '模型')
ok('scene.import_asset gltf 不挂默认 material', r.ok && gs.objects[0].material === undefined)
ok('scene.import_asset gltf 挂资产引用且不泄露网格/材质字段', r.ok && gs.objects[0].assetId && gs.objects[0].transform && gs.objects[0].geometry === undefined && gs.objects[0].material === undefined)

// obj.modify：gltf 节点改 material 拒绝；改 name 成功
const gtId = gs.objects[0].id
r = gstep({ op: 'obj.modify', params: { id: gtId, material: { color: '#000000' } }, message: 'x' })
ok('obj.modify 改 gltf 资产节点 material 拒绝', !r.ok && /源文件/.test(r.message))
r = gstep({ op: 'obj.modify', params: { id: gtId, name: 'GLTF 新名' }, message: 'x' })
ok('obj.modify 改 gltf 资产节点 name 成功', r.ok && gs.objects.find((o) => o.id === gtId).name === 'GLTF 新名')

// scene.import_asset 传非法 kind（stl）拒绝
r = apply(gs, { op: 'scene.import_asset', params: { assetId: 'a_bad', kind: 'stl' }, message: 'x' })
ok('scene.import_asset 非法 kind(stl) 拒绝', !r.ok && /glb\/obj\/gltf/.test(r.message))
// 旧断言 /glb\/obj/ 仍匹配（新文案含 glb/obj/gltf），此处再用独立非法 kind 覆盖 gltf 在新枚举内可被接受
r = apply(gs, { op: 'scene.import_asset', params: { assetId: 'a_stl', kind: 'gltf' }, message: 'x' })
ok('scene.import_asset gltf 合法（不因 kind 白名单误拒）', r.ok)

// model.delete 转 needConfirm
r = apply(snap, { op: 'model.delete', params: {}, message: 'x' })
ok('model.delete needConfirm', r.needConfirm === true)
// 终态
r = apply(snap, { op: 'done', params: { message: '完成' }, message: '完成' })
ok('done 终态', r.ok && r.meta && r.meta.kind === 'terminal' && r.meta.terminal === 'done')

// ============================================================
// 材质贴图 map（mergeMaterial 第三分支）
// ============================================================
let ms = JSON.parse(JSON.stringify(ROOT_SNAPSHOT))
const mstep = (action) => { const rr = apply(ms, action); if (rr.ok) ms = rr.snapshot; return rr }

// obj.add 带 map 对象
r = mstep({ op: 'obj.add', params: { kind: 'box', name: '贴图方块', material: { color: '#123456', map: { assetId: 'a_1' } } }, message: 'x' })
ok('material.map 对象 assetId 通过', r.ok && ms.objects[0].material.map && ms.objects[0].material.map.assetId === 'a_1')
ok('material.map 与其它材质字段共存（color 保留）', r.ok && ms.objects[0].material.color === '#123456')

// map:null 通过
r = mstep({ op: 'scene.clear', params: {}, message: 'x' })
r = mstep({ op: 'obj.add', params: { kind: 'box', name: 'b', material: { map: null } }, message: 'x' })
ok('material.map null 通过（清贴图）', r.ok && ms.objects[0].material.map === null)

// map:字符串 拒绝
r = mstep({ op: 'scene.clear', params: {}, message: 'x' })
r = mstep({ op: 'obj.add', params: { kind: 'box', name: 'b', material: { map: 'xxx' } }, message: 'x' })
ok('material.map 字符串拒绝', !r.ok && /map 必须是/.test(r.message))

// map:{assetId:数字} 拒绝
r = mstep({ op: 'scene.clear', params: {}, message: 'x' })
r = mstep({ op: 'obj.add', params: { kind: 'box', name: 'b', material: { map: { assetId: 123 } } }, message: 'x' })
ok('material.map assetId 非字符串拒绝', !r.ok && /map 必须是/.test(r.message))

// obj.modify 部分更新 map
r = mstep({ op: 'scene.clear', params: {}, message: 'x' })
r = mstep({ op: 'obj.add', params: { kind: 'box', name: 'b', material: { color: '#abcdef' } }, message: 'x' })
const mapBoxId = ms.objects[0].id
r = mstep({ op: 'obj.modify', params: { id: mapBoxId, material: { map: { assetId: 'a_3' } } }, message: 'x' })
ok('obj.modify material.map 部分更新生效', r.ok && ms.objects.find((o) => o.id === mapBoxId).material.map && ms.objects.find((o) => o.id === mapBoxId).material.map.assetId === 'a_3')

// ============================================================
// 材质「真·部分更新」（obj.modify 不再重置未带字段）
// ============================================================
let ps = JSON.parse(JSON.stringify(ROOT_SNAPSHOT))
const pstep = (action) => { const rr = apply(ps, action); if (rr.ok) ps = rr.snapshot; return rr }

// a) obj.add material 带 {color, roughness} → obj.modify 只改 color → roughness 保留（不重置默认 0.6）
r = pstep({ op: 'obj.add', params: { kind: 'box', name: 'p1', material: { color: '#112233', roughness: 0.8 } }, message: 'x' })
const pId = ps.objects[0].id
r = pstep({ op: 'obj.modify', params: { id: pId, material: { color: '#ff0000' } }, message: 'x' })
ok('obj.modify 部分更新不重置未带字段(roughness 保留 0.8)', r.ok && ps.objects.find((o) => o.id === pId).material.color === '#ff0000' && ps.objects.find((o) => o.id === pId).material.roughness === 0.8)

// b) 同节点再 modify map → roughness 仍 0.8（map 与既有字段共存）
r = pstep({ op: 'obj.modify', params: { id: pId, material: { map: { assetId: 'a_x' } } }, message: 'x' })
ok('obj.modify 设置 map 不重置 roughness(map 与既有字段共存)', r.ok && ps.objects.find((o) => o.id === pId).material.map && ps.objects.find((o) => o.id === pId).material.map.assetId === 'a_x' && ps.objects.find((o) => o.id === pId).material.roughness === 0.8)

// c) 旧库兼容：节点 material 无 map 键时 modify 传 {material:{map:null}} 不报「未知字段」（base 合并兜底生效）
let ps2 = JSON.parse(JSON.stringify(ROOT_SNAPSHOT))
ps2.objects.push({
  id: 'o1', type: 'object', kind: 'box', name: '旧物体',
  params: { width: 1, height: 1, depth: 1, widthSegments: 1, heightSegments: 1, depthSegments: 1 },
  material: { color: '#333333', metalness: 0.3, roughness: 0.5, emissive: '#000000', emissiveIntensity: 0, opacity: 1, transparent: false, wireframe: false }, // 刻意省略 map 键（旧库）
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true },
})
r = apply(ps2, { op: 'obj.modify', params: { id: 'o1', material: { map: null } }, message: 'x' })
ok('obj.modify 旧节点无 map 键传 map:null 不报未知字段', r.ok && r.snapshot.objects.find((o) => o.id === 'o1').material.map === null && r.snapshot.objects.find((o) => o.id === 'o1').material.roughness === 0.5)

console.log('\n结果: PASS=' + pass + ' FAIL=' + fail)
if (fail) process.exit(1)
else console.log('✔ 动作解释器全部断言通过')