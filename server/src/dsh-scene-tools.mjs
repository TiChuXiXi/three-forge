// dsh-scene-tools.mjs —— 把本项目 actions.mjs 的 OPS 动作全集映射成 DSH 场景工具。
// 每个工具名为 `scene_<op>`（op 中的 `.` 换成 `_`，如 scene_obj_add），工具的 execute 调用
// actions.mjs 的 apply(snapshot, {op, params, message}) 做确定性快照变更，并把成功变更经
// db.advanceVersion 落到版本 DAG（串行、同步、单 agent 事件循环）。
//
// 关键点：DSH 一个 turn 内模型可能连续多次调用工具，因此工具需要读取「当前快照」闭包并随每次
// 成功 apply 更新，形成闭环；同时维护 lastVersionId 使多个连续动作按先后成链。
// 工具是全局注册、跨 agent 共享的，但执行状态通过 getState(dshSessionId) 按 agent 隔离，
// 避免多会话并发时快照互相污染。

import { apply, OPS, KINDS } from './actions.mjs'
import * as db from './db.mjs'

// ---------- op → 工具名 ----------
// 统一规则：scene_ + op（. → _），因此从工具名可逆推 op（scene_obj_add → obj.add）。
function toolNameFor(op) {
  return 'scene_' + op.replace(/\./g, '_')
}

/** 所有场景工具名（供 restrict 白名单使用） */
export function sceneToolNames() {
  return [...OPS].map(toolNameFor)
}

// ---------- 参数 schema（per op） ----------
// 仅描述关键字段；JSON Schema default additionalProperties=true，允许模型传多余键。
function enumOf(values) {
  return { type: 'string', enum: [...values] }
}

/** 开放对象（允许模型传任意键，DSH schema 要求 object 需显式声明 additionalProperties） */
function openObj() {
  return { type: 'object', additionalProperties: true }
}

/** 每个 op 的工具参数 schema（对象根，DSH defineTool 会编译为 {type:'object',properties,...}） */
function schemaFor(op) {
  switch (op) {
    case 'obj.add':
      return {
        kind: { ...enumOf(KINDS), description: '物体类型', required: true },
        name: { type: 'string', description: '物体中文名（缺省用该 kind 的默认名）' },
        params: openObj(),
        material: openObj(),
        transform: openObj(),
        parent: { type: 'string', description: '父 group 的 id' },
        message: { type: 'string', description: '本次动作的中文说明' },
      }
    case 'obj.modify':
      return {
        id: { type: 'string', required: true, description: '目标物体 id' },
        name: { type: 'string' },
        params: openObj(),
        material: openObj(),
        transform: openObj(),
        message: { type: 'string' },
      }
    case 'obj.duplicate':
      return { id: { type: 'string', required: true, description: '待复制物体 id' }, message: { type: 'string' } }
    case 'obj.delete':
      return { id: { type: 'string', required: true, description: '待删除物体 id' }, message: { type: 'string' } }
    case 'obj.set_visible':
      return {
        id: { type: 'string', required: true, description: '目标物体 id' },
        visible: { type: 'boolean', required: true, description: '是否可见' },
        message: { type: 'string' },
      }
    case 'obj.select':
      return { id: { type: 'string', required: true, description: '高亮物体 id' } }
    case 'scene.set_bg':
      return { color: { type: 'string', required: true, description: '背景色 #RRGGBB' }, message: { type: 'string' } }
    case 'scene.set_ground':
      return {
        visible: { type: 'boolean' }, grid: { type: 'boolean' },
        color: { type: 'string', description: '#RRGGBB' }, size: { type: 'number' },
        message: { type: 'string' },
      }
    case 'scene.clear':
      return { message: { type: 'string' } }
    case 'scene.import_asset':
      return {
        assetId: { type: 'string', required: true, description: '已上传资产 id（来自上传接口，不能自造）' },
        kind: { ...enumOf(['glb', 'obj', 'gltf']), description: '资产类型（glb/obj/gltf）', required: true },
        name: { type: 'string', description: '资产在场景中的名称（缺省用 assetId）' },
        transform: openObj(),
        parent: { type: 'string', description: '父 group 的 id' },
        message: { type: 'string', description: '本次动作的中文说明' },
      }
    case 'snapshot':
      return {}
    case 'list':
      return { target: { type: 'string', enum: ['objects', 'models'], description: '列出对象或模型' } }
    case 'message':
      return { text: { type: 'string', required: true, description: '纯文本回复内容' } }
    case 'model.create':
      return { name: { type: 'string', required: true }, description: { type: 'string' } }
    case 'model.rename':
      return { name: { type: 'string', required: true } }
    case 'model.delete':
      return { message: { type: 'string' } }
    case 'model.list':
      return {}
    case 'done':
      return { message: { type: 'string' } }
    case 'ask':
      return { message: { type: 'string', required: true, description: '要向用户提问/确认的内容' } }
    case 'error':
      return { message: { type: 'string', required: true, description: '无法继续的原因' } }
    default:
      return {}
  }
}

/** 每个 op 的中文工具描述（供模型理解何时调用） */
function descriptionFor(op) {
  const map = {
    'message': '向用户输出一段纯文本（不产生场景版本），作为本轮回复。',
    'snapshot': '回显当前完整场景快照，用于确认现状（不产生版本）。',
    'list': '列出当前场景物体或全部模型（不产生版本）。',
    'obj.add': '在场景中新增一个物体（确定性地改写快照），生成新版本。',
    'obj.modify': '对已存在物体做部分字段更新（name/params/material/transform 只更新给定字段），生成新版本。',
    'obj.duplicate': '复制一个物体（含子树，新 id，位置偏移），生成新版本。',
    'obj.delete': '删除一个物体（含子树），生成新版本。',
    'obj.set_visible': '设置目标物体是否可见，生成新版本。',
    'obj.select': '在前端高亮指定物体（不产生版本）。',
    'scene.set_bg': '设置场景背景色（#RRGGBB），生成新版本。',
    'scene.set_ground': '设置地面与网格参数（visible/grid/color/size），生成新版本。',
    'scene.clear': '清空场景全部物体，生成新版本。',
    'scene.import_asset': '把已经上传的 GLB/OBJ/GLTF 资产作为物体放入场景（assetId 必须来自已上传资产、属于当前模型，不能自造），生成新版本。',
    'model.create': '新建一个模型（系统切换上下文），生成模型记录。',
    'model.rename': '重命名当前模型。',
    'model.list': '列出全部模型。',
    'model.delete': '危险操作：请求确认后由用户界面删除模型，工具绝不直接执行删除。',
    'done': '任务完成，随后由代理输出最终中文总结。',
    'ask': '需要用户补充信息/确认时，中止本轮并向用户提问。',
    'error': '遇到无法继续的错误时中止本轮。',
  }
  return map[op] || `执行场景动作 ${op}`
}

/** 依据 op + params 生成一句中文标签（作为版本 label 与 message） */
function labelFor(op, params) {
  const p = params || {}
  switch (op) {
    case 'obj.add': {
      const name = p.name || (p.kind ? '一个物体' : '')
      return name ? `新增${name}` : '新增物体'
    }
    case 'obj.modify': return p.id ? `修改物体 ${p.id}` : '修改物体'
    case 'obj.duplicate': return p.id ? `复制物体 ${p.id}` : '复制物体'
    case 'obj.delete': return p.id ? `删除物体 ${p.id}` : '删除物体'
    case 'obj.set_visible': return p.id ? `设置物体 ${p.id} 可见性=${p.visible}` : '设置物体可见性'
    case 'obj.select': return p.id ? `选中物体 ${p.id}` : '选中物体'
    case 'scene.set_bg': return p.color ? `背景色设为 ${p.color}` : '设置背景色'
    case 'scene.set_ground': return '设置地面参数'
    case 'scene.clear': return '清空全部物体'
    case 'scene.import_asset': return p.name ? `导入资产 ${p.name}` : '导入资产'
    case 'snapshot': return '回显场景快照'
    case 'list': return (p.target === 'models' ? '列出模型' : '列出物体')
    case 'message': return (p.text || '文本回复')
    case 'model.create': return p.name ? `新建模型「${p.name}」` : '新建模型'
    case 'model.rename': return p.name ? `模型重命名为「${p.name}」` : '重命名模型'
    case 'model.list': return '列出模型'
    case 'model.delete': return '请求删除当前模型'
    case 'done': return (p.message || '任务完成')
    case 'ask': return (p.message || '向用户提问')
    case 'error': return (p.message || '出现错误')
    default: return op
  }
}

/** 变更类 op 集合（会落版本） */
const CHANGE_OPS = new Set([
  'obj.add', 'obj.modify', 'obj.duplicate', 'obj.delete', 'obj.set_visible',
  'scene.set_bg', 'scene.set_ground', 'scene.clear',
])

/**
 * 构建全部场景工具定义数组。
 * @param {object} params
 * @param {Function} params.defineTool  DSH dsh-tools 的 defineTool
 * @param {Function} params.getState    按 dshSessionId 返回当前 agent 的执行状态（{snapshot,lastVersionId,modelId,sessionId,steps,terminal,...}）
 * @returns {Array} 工具定义数组（供 ctx.tools.register 一次性注册）
 */
export function buildSceneTools({ defineTool, getState }) {
  return [...OPS].map((op) => {
    const name = toolNameFor(op)
    const stateKeyOf = (args, exec) => {
      // 优先用 exec.agent.session.id（DSH 会话 id），与 createSceneAgent 存入的 key 一致；
      // 个别无 agent 的调用回退到 exec.sessionId。
      return exec?.agent?.session?.id ?? exec?.sessionId ?? null
    }
    const execute = async (args, exec) => {
      const key = stateKeyOf(args, exec)
      const state = getState(key)
      if (!state) {
        return { ok: false, message: `场景工具 ${name} 找不到会话上下文` }
      }
      const params = args || {}
      const label = params.message || labelFor(op, params)
      const action = { op, params, message: label }

      // 终态动作：done / ask / error —— 记录终态，不落版本
      if (op === 'done' || op === 'ask' || op === 'error') {
        const res = apply(state.snapshot, action)
        if (res.meta && res.meta.kind === 'terminal') {
          state.terminal = { type: res.meta.terminal, message: res.message }
          state.steps.push({ op, params, versionId: null, label: res.label, message: res.message, touchedId: null, ok: true })
        }
        return resultFor(state, { ok: true, message: res.message, meta: res.meta })
      }

      // 危险动作：model.delete 解释器返回 needConfirm → 转 ask 终态，绝不执行
      if (op === 'model.delete') {
        const res = apply(state.snapshot, action)
        state.terminal = { type: 'ask', message: res.message }
        state.steps.push({ op, params, versionId: null, label: res.message, message: res.message, touchedId: null, ok: false })
        return resultFor(state, { ok: false, message: res.message, needConfirm: true })
      }

      // scene.import_asset：调用 apply 前校验资产归属（assetId 必须存在且属于当前模型，不能自造）
      if (op === 'scene.import_asset') {
        const asset = params.assetId ? db.getAsset(params.assetId) : null
        if (!asset) {
          state.steps.push({ op, params, versionId: null, label, message: '资产不存在，请先上传', touchedId: null, ok: false })
          return resultFor(state, { ok: false, message: `资产 ${String(params.assetId)} 不存在，请先上传到当前模型` })
        }
        if (asset.model_id !== state.modelId) {
          state.steps.push({ op, params, versionId: null, label, message: '资产不属于当前模型', touchedId: null, ok: false })
          return resultFor(state, { ok: false, message: `资产 ${String(params.assetId)} 不属于当前模型，请先上传到当前模型` })
        }
      }

      // 其余动作统一走 apply（查询/纯文本不产生新版本；变更类落版本）
      const res = apply(state.snapshot, action)

      // 校验被拒：记录 ok:false 步，回传错误让模型修正
      if (!res.ok) {
        state.steps.push({ op, params, versionId: null, label, message: res.message, touchedId: null, ok: false })
        return resultFor(state, { ok: false, message: res.message })
      }

      const kind = res.meta ? res.meta.kind : 'change'

      // 变更类：advanceVersion 写版本 DAG，更新快照/指针，串行成链
      if (kind === 'change' && res.snapshot) {
        const actionRecord = { op, params, result: { ok: true, touchedId: res.touchedId } }
        const newVersion = db.advanceVersion(state.modelId, state.sessionId, {
          parentId: state.lastVersionId,
          snapshot: res.snapshot,
          action: actionRecord,
          label,
        })
        state.lastVersionId = newVersion.id
        state.snapshot = res.snapshot
        // 变更类 step 附带「该步执行后」的完整快照，供前端按序逐步刷新 3D 场景；
        // snapshot 为不可变对象（apply 内 structuredClone），多步各自持有一份独立快照。
        state.steps.push({ op, params, versionId: newVersion.id, label, message: label, touchedId: res.touchedId, ok: true, snapshot: res.snapshot })
        db.addMessage(state.sessionId, 'action', label, {
          versionId: newVersion.id,
          metaJson: JSON.stringify({ op, touchedId: res.touchedId, actionText: label }),
        })
        return resultFor(state, { ok: true, message: `${label}（${newVersion.id}）`, touchedId: res.touchedId, objectCount: state.snapshot.objects.length, includeSnapshot: true })
      }

      // 模型级动作（db 写入由这里处理）
      if (kind === 'query-models') {
        const items = db.listModels()
        const listText = items.length ? items.map((m) => `- ${m.name} (id=${m.id})`).join('\n') : '（暂无模型）'
        state.steps.push({ op, params, versionId: null, label, message: label, touchedId: null, ok: true })
        return resultFor(state, { ok: true, message: `当前模型列表：\n${listText}` })
      }
      if (kind === 'model-create') {
        const created = db.createModel(res.meta.params.name, res.meta.params.description)
        state.steps.push({ op, params, versionId: null, label, message: label, touchedId: created.id, ok: true })
        return resultFor(state, { ok: true, message: `已创建新模型「${created.name}」(id=${created.id})，系统将切换上下文。`, newModelId: created.id })
      }
      if (kind === 'model-rename') {
        const updated = db.updateModel(state.modelId, { name: res.meta.params.name })
        state.steps.push({ op, params, versionId: null, label, message: label, touchedId: null, ok: true })
        return resultFor(state, { ok: true, message: `当前场景模型已重命名为「${updated.name}」` })
      }

      // 查询 / 纯文本类：不产生版本
      if (kind === 'query' || kind === 'text' || kind === 'query-models') {
        state.steps.push({ op, params, versionId: null, label, message: label, touchedId: res.touchedId, ok: true })
        return resultFor(state, { ok: true, message: label, touchedId: res.touchedId, includeSnapshot: true })
      }

      // 兜底
      state.steps.push({ op, params, versionId: null, label, message: label, touchedId: null, ok: false })
      return resultFor(state, { ok: false, message: `无法识别的动作分类「${kind}」` })
    }

    return defineTool({
      name,
      description: descriptionFor(op),
      parameters: schemaFor(op),
      output: {
        schema: { type: 'json' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      execute,
    })
  })
}

/** 组装回传模型的精简结果（含当前快照，供模型读最新物体 id；快照经 DSH 工具结果裁剪器控制体积） */
function resultFor(state, base = {}) {
  const out = { ok: !!base.ok, message: base.message }
  if (base.touchedId !== undefined) out.touchedId = base.touchedId
  if (base.needConfirm !== undefined) out.needConfirm = base.needConfirm
  if (base.objectCount !== undefined) out.objectCount = base.objectCount
  if (base.newModelId !== undefined) out.newModelId = base.newModelId
  // 变更/查询类附上最新快照，让模型拿到每次动作后的完整场景（含最新 id）
  if (base.includeSnapshot && state && state.snapshot) out.snapshot = state.snapshot
  return out
}
