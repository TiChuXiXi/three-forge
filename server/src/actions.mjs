// actions.mjs —— 场景动作解释器
// 入参（快照, 动作JSON）→ 深拷贝快照 → 确定性变更 → 返回 {snapshot, touchedId, label, ok, message, meta}。
// 动作全集与参数白名单严格按 docs/api.md 第 4 节实现；非法 op/参数一律返回 {ok:false, message}，绝不抛异常。
// 查询/纯文本类动作不产生变更；model.delete 属危险动作，返回 needConfirm 标记交由 agent 转 ask 终态。

// ---------- 白名单与默认值 ----------
const OPS = new Set([
  'message', 'snapshot', 'list',
  'scene.set_bg', 'scene.set_ground', 'scene.clear', 'scene.import_asset',
  'obj.add', 'obj.modify', 'obj.duplicate', 'obj.delete', 'obj.set_visible', 'obj.select',
  'model.create', 'model.rename', 'model.delete', 'model.list',
  'done', 'ask', 'error',
])

const KINDS = new Set([
  'box', 'sphere', 'cylinder', 'cone', 'torus', 'plane', 'text', 'group',
  'ambient-light', 'directional-light', 'point-light',
])
const LIGHT_KINDS = new Set(['ambient-light', 'directional-light', 'point-light'])

// kind → 中文默认名（obj.add 未提供 name 时兜底）
const KIND_NAMES = {
  box: '立方体', sphere: '球体', cylinder: '圆柱体', cone: '圆锥体', torus: '圆环',
  plane: '平面', text: '文字', group: '组',
  'ambient-light': '环境光', 'directional-light': '平行光', 'point-light': '点光源',
}

const DEFAULT_MATERIAL = {
  color: '#ff2e88', metalness: 0.3, roughness: 0.4,
  emissive: '#000000', emissiveIntensity: 0,
  opacity: 1, transparent: false, wireframe: false,
  map: null, // 贴图引用：null=无贴图；{assetId} 指向已上传 texture 资产（服务端只校验结构，存在性/归属由上传/调用方负责）
}
const DEFAULT_TRANSFORM = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true }

// kind → params 默认值（group 无 params；灯类 params 为光源参数）
const KIND_PARAMS = {
  box: { width: 1, height: 1, depth: 1, widthSegments: 1, heightSegments: 1, depthSegments: 1 },
  sphere: { radius: 0.5, widthSegments: 16, heightSegments: 12 },
  cylinder: { radiusTop: 0.5, radiusBottom: 0.5, height: 1, radialSegments: 16, heightSegments: 1, openEnded: false },
  cone: { radius: 0.5, height: 1, radialSegments: 16, heightSegments: 1, openEnded: false },
  torus: { radius: 0.5, tube: 0.15, radialSegments: 16, tubularSegments: 32, arc: Math.PI * 2 },
  plane: { width: 2, height: 2, widthSegments: 1, heightSegments: 1 },
  text: { text: '文本', size: 0.5, depth: 0.1, font: 'helvetiker' },
  group: {},
  'ambient-light': { color: '#ffffff', intensity: 1 },
  'directional-light': { color: '#ffffff', intensity: 1 },
  'point-light': { color: '#ffffff', intensity: 1, distance: 10, decay: 2 },
}

// ---------- 校验工具 ----------
const isStr = (v) => typeof v === 'string'
const isBool = (v) => typeof v === 'boolean'
const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const HEX = /^#[0-9a-fA-F]{6}$/
const isHex = (v) => isStr(v) && HEX.test(v)
const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(isNum)

/** 全局自增 id：扫描快照（含子树）现有 oN，取最大 +1 */
function nextObjectId(snapshot) {
  let max = 0
  const walk = (nodes) => {
    for (const o of nodes) {
      const m = /^o(\d+)$/.exec(o.id || '')
      if (m) max = Math.max(max, parseInt(m[1], 10))
      if (Array.isArray(o.children)) walk(o.children)
    }
  }
  walk(snapshot.objects)
  return `o${max + 1}`
}

/** 递归查找物体：返回 {node, parent, indexInParent}；parent=null 表示在顶层 objects */
function findObject(nodes, id, parent = null) {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (node.id === id) return { node, parent, index: i }
    if (Array.isArray(node.children)) {
      const hit = findObject(node.children, id, node)
      if (hit) return hit
    }
  }
  return null
}

/** 校验并合并 transform（部分字段）；非法字段返回错误串 */
function mergeTransform(base, input) {
  if (input === undefined) return { value: base, error: null }
  if (!isObj(input)) return { value: null, error: 'transform 必须是对象' }
  const out = { ...base }
  for (const key of ['position', 'rotation', 'scale']) {
    if (input[key] !== undefined) {
      if (!isVec3(input[key])) return { value: null, error: `transform.${key} 必须是 3 个数字的数组` }
      out[key] = [...input[key]]
    }
  }
  if (input.visible !== undefined) {
    if (!isBool(input.visible)) return { value: null, error: 'transform.visible 必须是布尔值' }
    out.visible = input.visible
  }
  return { value: out, error: null }
}

/** 校验并合并 material（部分字段）；非法字段返回错误串 */
function mergeMaterial(base, input) {
  if (input === undefined) return { value: base, error: null }
  if (!isObj(input)) return { value: null, error: 'material 必须是对象' }
  const out = { ...base }
  for (const key of Object.keys(input)) {
    const val = input[key]
    if (!(key in base)) return { value: null, error: `material 未知字段: ${key}` }
    if (key === 'color' || key === 'emissive') {
      if (!isHex(val)) return { value: null, error: `material.${key} 请使用 #RRGGBB 格式` }
      out[key] = val
    } else if (key === 'map') {
      // 贴图：null=清贴图；{assetId: string 非空}=设置贴图（其余值拒绝）
      if (val === null) {
        out[key] = null
      } else if (isObj(val) && isStr(val.assetId) && val.assetId.trim() !== '') {
        out[key] = { assetId: val.assetId } // 只保留 assetId，避免多余键泄入快照
      } else {
        return { value: null, error: 'material.map 必须是 {assetId} 对象或 null' }
      }
    } else if (typeof base[key] === 'number') {
      if (!isNum(val)) return { value: null, error: `material.${key} 必须是数字` }
      out[key] = val
    } else if (typeof base[key] === 'boolean') {
      if (!isBool(val)) return { value: null, error: `material.${key} 必须是布尔值` }
      out[key] = val
    }
  }
  return { value: out, error: null }
}

/** 校验并合并 params（部分字段，仅接受 kind 默认参数内的键） */
function mergeParams(kind, input) {
  const base = KIND_PARAMS[kind] || {}
  if (input === undefined) return { value: { ...base }, error: null }
  if (!isObj(input)) return { value: null, error: 'params 必须是对象' }
  if (kind === 'group') {
    // group 忽略 params（design.md：group 无 params）
    if (Object.keys(input).length > 0) return { value: null, error: 'group 不支持 params' }
    return { value: {}, error: null }
  }
  const out = { ...base }
  for (const key of Object.keys(input)) {
    const val = input[key]
    if (!(key in base)) {
      // text 允许自定义文本内容（text/size/depth/color 默认已含 text/size/depth）
      if (kind === 'text' && key === 'color') { out[key] = val; continue }
      return { value: null, error: `params 未知字段: ${key}（kind=${kind}）` }
    }
    if (typeof base[key] === 'number') {
      if (!isNum(val)) return { value: null, error: `params.${key} 必须是数字` }
      out[key] = val
    } else if (typeof base[key] === 'boolean') {
      if (!isBool(val)) return { value: null, error: `params.${key} 必须是布尔值` }
      out[key] = val
    } else if (isStr(base[key])) {
      if (!isStr(val)) return { value: null, error: `params.${key} 必须是字符串` }
      out[key] = val
    }
  }
  return { value: out, error: null }
}

/** 构造新物体（obj.add 用） */
function buildObject(kind, name, params, material, transform, id) {
  const obj = { id, type: 'object', kind, name }
  obj.params = params
  // light 类忽略 material；group 忽略 material（design.md 第 3 节）
  if (!LIGHT_KINDS.has(kind) && kind !== 'group') obj.material = material
  obj.transform = transform
  return obj
}

// ---------- 动作执行 ----------

/** 查询类：产生回显信息（不落版本） */
function applyQuery(op, params, snapshot, metaExtra = {}) {
  if (op === 'snapshot') {
    return okResult(snapshot, null, null, { kind: 'query', query: 'snapshot' })
  }
  if (op === 'list') {
    const target = params.target ?? 'objects'
    if (!['objects', 'models'].includes(target)) return fail('list.target 只能是 objects 或 models')
    if (target === 'models') return okResult(snapshot, null, null, { kind: 'query-models' })
    return okResult(snapshot, null, null, { kind: 'query', query: 'list-objects' })
  }
  if (op === 'obj.select') {
    const { id } = params
    if (!isStr(id)) return fail('obj.select 需要 id')
    const hit = findObject(snapshot.objects, id)
    if (!hit) return fail(`obj.select: 物体 ${id} 不存在`)
    return okResult(snapshot, id, null, { kind: 'query', query: 'select' })
  }
  if (op === 'model.list') {
    return okResult(snapshot, null, null, { kind: 'query-models' })
  }
  if (op === 'message') {
    const text = params.text
    if (!isStr(text) || text.trim() === '') return fail('message 需要非空 text 参数')
    return okResult(snapshot, null, null, { kind: 'text' })
  }
  return fail(`未知查询动作 ${op}`)
}

/** 变更类：在深拷贝快照上确定性变更 */
function applyChange(op, params, snapshot) {
  // ----- scene.* -----
  if (op === 'scene.set_bg') {
    const { color } = params
    if (!isHex(color)) return fail('scene.set_bg 需要 color 参数，格式 #RRGGBB')
    snapshot.scene.background = color
    return okResult(snapshot, null, null, { kind: 'change' })
  }
  if (op === 'scene.set_ground') {
    const { visible, grid, color, size } = params
    const g = snapshot.scene.ground
    if (visible !== undefined) {
      if (!isBool(visible)) return fail('scene.set_ground: visible 必须是布尔值'); g.visible = visible
    }
    if (grid !== undefined) {
      if (!isBool(grid)) return fail('scene.set_ground: grid 必须是布尔值'); g.grid = grid
    }
    if (color !== undefined) {
      if (!isHex(color)) return fail('scene.set_ground: color 请使用 #RRGGBB 格式'); g.color = color
    }
    if (size !== undefined) {
      if (!isNum(size) || size <= 0) return fail('scene.set_ground: size 必须是正数'); g.size = size
    }
    if (visible === undefined && grid === undefined && color === undefined && size === undefined) {
      return fail('scene.set_ground 至少需要 visible/grid/color/size 中的一个参数')
    }
    return okResult(snapshot, null, null, { kind: 'change' })
  }
  if (op === 'scene.clear') {
    snapshot.objects = []
    return okResult(snapshot, null, null, { kind: 'change' })
  }

  // ----- scene.import_asset（把已上传的 GLB/OBJ/GLTF 资产作为叶子节点放入场景） -----
  // 注意：assetId 只做纯结构校验（非空字符串），存在性/归属由调用方（DSH 工具/上传路由）验证。
  if (op === 'scene.import_asset') {
    const { assetId, kind, name, transform, parent } = params
    if (!isStr(assetId) || assetId.trim() === '') return fail('scene.import_asset 需要非空 assetId 参数')
    if (kind !== 'glb' && kind !== 'obj' && kind !== 'gltf') return fail('scene.import_asset 仅支持 glb/obj/gltf 资产，不支持 kind「' + kind + '」')
    const nameVal = name === undefined ? assetId : name
    if (!isStr(nameVal) || nameVal.trim() === '') return fail('scene.import_asset: name 必须是非空字符串')
    const tm = mergeTransform(DEFAULT_TRANSFORM, transform)
    if (tm.error) return fail(tm.error)

    // 资产节点：不走 buildObject（不挂默认 material），材质由源文件决定，只挂关键标识字段
    const id = nextObjectId(snapshot)
    const node = { id, kind, name: nameVal, assetId, transform: tm.value, visible: true }
    if (parent !== undefined) {
      const hit = findObject(snapshot.objects, parent)
      if (!hit) return fail(`scene.import_asset: 父物体 ${parent} 不存在`)
      if (hit.node.kind !== 'group') return fail(`scene.import_asset: parent ${parent} 不是 group，无法挂载子物体`)
      if (!Array.isArray(hit.node.children)) hit.node.children = []
      hit.node.children.push(node)
    } else {
      snapshot.objects.push(node)
    }
    return okResult(snapshot, id, null, { kind: 'change' })
  }

  // ----- obj.add -----
  if (op === 'obj.add') {
    const { kind, name, params: p, material, transform, parent } = params
    if (!KINDS.has(kind)) {
      return fail(`obj.add: 不支持的 kind「${kind}」，允许: ${[...KINDS].join('/')}`)
    }
    const nameVal = name === undefined ? KIND_NAMES[kind] : name
    if (!isStr(nameVal) || nameVal.trim() === '') return fail('obj.add: name 必须是非空字符串')

    const pm = mergeParams(kind, p)
    if (pm.error) return fail(pm.error)
    // 非灯/组类物体校验 material
    let mt = null
    if (!LIGHT_KINDS.has(kind) && kind !== 'group') {
      const mm = mergeMaterial(DEFAULT_MATERIAL, material)
      if (mm.error) return fail(mm.error)
      mt = mm.value
    }
    const tm = mergeTransform(DEFAULT_TRANSFORM, transform)
    if (tm.error) return fail(tm.error)

    const id = nextObjectId(snapshot)
    const obj = buildObject(kind, nameVal, pm.value, mt, tm.value, id)

    if (parent !== undefined) {
      const hit = findObject(snapshot.objects, parent)
      if (!hit) return fail(`obj.add: 父物体 ${parent} 不存在`)
      if (hit.node.kind !== 'group') return fail(`obj.add: parent ${parent} 不是 group，无法挂载子物体`)
      if (!Array.isArray(hit.node.children)) hit.node.children = []
      hit.node.children.push(obj)
    } else {
      snapshot.objects.push(obj)
    }
    return okResult(snapshot, id, null, { kind: 'change' })
  }

  // ----- obj.modify（部分更新：params/material/transform 浅合并；name 直接替换） -----
  if (op === 'obj.modify') {
    const { id, name, params: p, material, transform } = params
    if (!isStr(id)) return fail('obj.modify 需要 id')
    const hit = findObject(snapshot.objects, id)
    if (!hit) return fail(`obj.modify: 物体 ${id} 不存在`)
    if (name === undefined && p === undefined && material === undefined && transform === undefined) {
      return fail('obj.modify 至少需要 name/params/material/transform 中的一个字段')
    }
    const node = hit.node
    if (name !== undefined) {
      if (!isStr(name) || name.trim() === '') return fail('obj.modify: name 必须是非空字符串')
      node.name = name
    }
    if (p !== undefined) {
      const pm = mergeParams(node.kind, p)
      if (pm.error) return fail(pm.error)
      node.params = pm.value
    }
    if (material !== undefined) {
      // 资产节点：材质由源文件决定，禁止编辑（仅可改 name/transform）
      if (node.kind === 'glb' || node.kind === 'obj' || node.kind === 'gltf') {
        return fail('资产材质由源文件决定，仅可编辑 name/transform')
      }
      if (!LIGHT_KINDS.has(node.kind) && node.kind !== 'group') {
        // 真·部分更新：以「当前节点材质」为基（DEFAULT_MATERIAL 合并兜底，确保 map 等新增键在旧节点上也存在，
        // 避免 mergeMaterial 的 `key in base` 白名单拒绝），未带字段不再被重置为默认。
        const base = { ...DEFAULT_MATERIAL, ...(node.material || {}) }
        const mm = mergeMaterial(base, material)
        if (mm.error) return fail(mm.error)
        node.material = mm.value
      }
    }
    if (transform !== undefined) {
      const tm = mergeTransform(node.transform || DEFAULT_TRANSFORM, transform)
      if (tm.error) return fail(tm.error)
      node.transform = tm.value
    }
    return okResult(snapshot, id, null, { kind: 'change' })
  }

  // ----- obj.duplicate（含子树深拷贝，新 id，位置偏移 +0.5,0,+0.5） -----
  if (op === 'obj.duplicate') {
    const { id } = params
    if (!isStr(id)) return fail('obj.duplicate 需要 id')
    const hit = findObject(snapshot.objects, id)
    if (!hit) return fail(`obj.duplicate: 物体 ${id} 不存在`)
    // 子树深拷贝 + 为每个节点重新分配全局唯一 id
    const clone = structuredClone(hit.node)
    const remap = (o) => {
      o.id = nextObjectId(snapshot)
      if (Array.isArray(o.children)) o.children.forEach(remap)
    }
    remap(clone)
    // 根节点整体位置偏移
    const pos = clone.transform?.position || [0, 0, 0]
    clone.transform = { ...(clone.transform || DEFAULT_TRANSFORM), position: [...pos] }
    clone.transform.position[0] += 0.5
    clone.transform.position[2] += 0.5
    // 插入到原物体之后
    snapshot.objects.splice(hit.index + 1, 0, clone)
    return okResult(snapshot, clone.id, null, { kind: 'change' })
  }

  // ----- obj.delete（含子树） -----
  if (op === 'obj.delete') {
    const { id } = params
    if (!isStr(id)) return fail('obj.delete 需要 id')
    const hit = findObject(snapshot.objects, id)
    if (!hit) return fail(`obj.delete: 物体 ${id} 不存在`)
    if (hit.parent) {
      hit.parent.children.splice(hit.index, 1)
    } else {
      snapshot.objects.splice(hit.index, 1)
    }
    return okResult(snapshot, id, null, { kind: 'change' })
  }

  // ----- obj.set_visible -----
  if (op === 'obj.set_visible') {
    const { id, visible } = params
    if (!isStr(id)) return fail('obj.set_visible 需要 id')
    if (!isBool(visible)) return fail('obj.set_visible: visible 必须是布尔值')
    const hit = findObject(snapshot.objects, id)
    if (!hit) return fail(`obj.set_visible: 物体 ${id} 不存在`)
    hit.node.transform = { ...(hit.node.transform || DEFAULT_TRANSFORM), visible }
    return okResult(snapshot, id, null, { kind: 'change' })
  }

  return fail(`未知变更动作 ${op}`)
}

// ---------- 模型动作（agent 层处理 db 写入；此处只做校验/标记） ----------
function applyModelOp(op, params, snapshot) {
  if (op === 'model.create') {
    const { name, description } = params
    if (!isStr(name) || name.trim() === '') return fail('model.create 需要非空 name')
    if (description !== undefined && !isStr(description)) return fail('model.create: description 必须是字符串')
    return okResult(snapshot, null, null, { kind: 'model-create', params: { name, description: description || '' } })
  }
  if (op === 'model.rename') {
    const { name } = params
    if (!isStr(name) || name.trim() === '') return fail('model.rename 需要非空 name')
    return okResult(snapshot, null, null, { kind: 'model-rename', params: { name } })
  }
  if (op === 'model.delete') {
    // 危险操作：解释器层面返回需要确认标记，agent 必须转为 ask 终态，绝不直接执行
    return { ok: false, needConfirm: true, message: '确认删除当前模型？此操作将永久删除全部版本、会话与记忆，不可恢复。' }
  }
  return fail(`未知模型动作 ${op}`)
}

// ---------- 终态动作 ----------
function applyTerminal(op, params) {
  const terminalOps = { done: 'done', ask: 'ask', error: 'error' }
  const message = params.message
  if (!isStr(message) || message.trim() === '') {
    return fail(`${op} 动作需要非空 message 参数`)
  }
  const kind = terminalOps[op]
  return { snapshot: null, touchedId: null, label: message, ok: true, message, meta: { kind: 'terminal', terminal: kind } }
}

function okResult(snapshot, touchedId, label, meta) {
  return { snapshot, touchedId, label: label ?? null, ok: true, message: null, meta }
}
function fail(message) {
  return { snapshot: null, touchedId: null, label: null, ok: false, message, meta: { kind: 'invalid' } }
}

/**
 * 执行单个动作。
 * @param {object} snapshot 当前场景快照（将被深拷贝，不原地修改）
 * @param {object} action   {op, params, message}（LLM 输出，api.md 第 4 节）
 * @returns {{snapshot, touchedId, label, ok, message, meta}}
 *          - snapshot: 变更后的新快照（查询/纯文本类为原快照，不产生版本）
 *          - label: 中文一句话标签（= action.message，用于版本 label）
 *          - meta: {kind: query|query-models|text|change|model-create|model-rename|terminal|invalid, ...}
 *          - needConfirm: true 时表示危险动作需要用户确认（model.delete）
 */
export function apply(snapshot, action) {
  try {
    if (!isObj(snapshot) || !Array.isArray(snapshot.objects) || !isObj(snapshot.scene)) {
      return fail('场景快照结构非法，无法执行动作')
    }
    if (!isObj(action)) return fail('动作必须是 JSON 对象 {op, params, message}')
    const { op, params = {}, message } = action
    if (!isStr(op) || !OPS.has(op)) return fail(`未知动作 op「${op}」,允许: ${[...OPS].join('/')}`)
    if (!isObj(params)) return fail('动作 params 必须是对象')
    if (message !== undefined && !isStr(message)) return fail('动作 message 必须是字符串')

    // 终态动作无需快照变更
    if (op === 'done' || op === 'ask' || op === 'error') {
      return applyTerminal(op, params)
    }
    // 模型动作（db 写入由 agent 处理）
    if (op.startsWith('model.')) {
      return applyModelOp(op, params, snapshot)
    }

    // 查询 / 纯文本类（不产生变更）
    const queryOps = ['message', 'snapshot', 'list', 'obj.select', 'model.list']
    if (queryOps.includes(op)) {
      return applyQuery(op, params, snapshot)
    }

    // 变更类：深拷贝后变更
    const copy = structuredClone(snapshot)
    const result = applyChange(op, params, copy)
    if (result.ok) {
      // label 版本标签：使用动作说明（LLM 的 message）
      result.label = isStr(message) && message.trim() !== '' ? message : result.label
    }
    return result
  } catch (err) {
    return fail(`动作执行异常: ${err.message}`)
  }
}

export { OPS, KINDS }