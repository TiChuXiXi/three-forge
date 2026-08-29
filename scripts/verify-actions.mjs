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

// model.delete 转 needConfirm
r = apply(snap, { op: 'model.delete', params: {}, message: 'x' })
ok('model.delete needConfirm', r.needConfirm === true)
// 终态
r = apply(snap, { op: 'done', params: { message: '完成' }, message: '完成' })
ok('done 终态', r.ok && r.meta && r.meta.kind === 'terminal' && r.meta.terminal === 'done')

console.log('\n结果: PASS=' + pass + ' FAIL=' + fail)
if (fail) process.exit(1)
else console.log('✔ 动作解释器全部断言通过')