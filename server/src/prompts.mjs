// prompts.mjs —— Prompt 组装与场景快照序列化
// 输出：System Prompt（角色/动作协议/输出约束/危险规则/审美引导/数值约定）、
//       快照 → LLM 可读文本（>6000 字符截断提示）、记忆抽取 Prompt、摘要压缩 Prompt。

import { KINDS } from './actions.mjs'

// ---------- 动作协议表（api.md 第 4 节，逐字对齐） ----------
const ACTION_TABLE = [
  ['message', '{text}', '纯文本', '文本回复，不产生版本'],
  ['snapshot', '{}', '查询', '回显完整快照，帮助确认当前状态，不产生版本'],
  ['list', '{target:"objects"\\|"models"}', '查询', '列出物体或模型，不产生版本'],
  ['obj.select', '{id}', '查询', '前端高亮该物体，不产生版本'],
  ['obj.add', '{kind,name,params?,material?,transform?,parent?}', '变更', '新增物体；kind 枚举见下；id 自动分配 o1,o2…'],
  ['obj.modify', '{id, name?, params?, material?, transform?}', '变更', '部分更新（提供哪个字段更新哪个）'],
  ['obj.duplicate', '{id}', '变更', '复制（含子树，新 id，位置偏移 +0.5,0,0.5）'],
  ['obj.delete', '{id}', '变更', '删除物体（含子树）'],
  ['obj.set_visible', '{id, visible}', '变更', '显隐'],
  ['scene.set_bg', '{color}', '变更', '背景色（#RRGGBB）'],
  ['scene.set_ground', '{visible?, grid?, color?, size?}', '变更', '地面与网格参数'],
  ['scene.clear', '{}', '变更', '清空全部物体'],
  ['scene.import_asset', '{assetId, kind, name?, transform?, parent?}', '变更', '把已上传的 GLB/OBJ/GLTF 资产放入场景；assetId 必填（已上传资产 id，不能自造），kind 为 glb/obj/gltf，材质由源文件决定，transform/parent 可选'],
  ['model.create', '{name, description?}', '变更', '新建模型（系统自动切换上下文）'],
  ['model.rename', '{name}', '变更', '重命名当前模型'],
  ['model.list', '{}', '查询', '列出全部模型'],
  ['model.delete', '{}', '危险', '必须返回 ask 终态请求用户确认；绝不直接执行删除'],
  ['done', '{message}', '终态', '任务完成'],
  ['ask', '{message}', '终态', '向用户提问/请求确认'],
  ['error', '{message}', '终态', '无法继续'],
]

const AESTHETIC_GUIDE = [
  '对称与比例：优先使用对称布局与黄金比例（物体间距、尺寸层级适当）',
  '低饱和背景 + 高亮主题色：背景保持低饱和深色，用 1~2 个高饱和色突出主体',
  '一次改动聚焦一个物体：单步动作只操作一个目标，避免批量改动',
  '命名有意义：物体 name 使用中文，描述其形状与用途（如「主体基座」「装饰环」）',
]

// ---------- System Prompt ----------
export function systemPrompt() {
  const kindList = [...KINDS].join(' / ')
  const rows = ACTION_TABLE.map(([op, params, type, desc]) => `| ${op} | ${params} | ${type} | ${desc} |`).join('\n')
  return [
    '你是 NEXUS Forge 场景建模 Agent，负责通过结构化动作指令操作 Three.js 3D 场景。',
    '你只能输出动作 JSON，绝不编写代码、绝不输出 Markdown 或多余文字。',
    '',
    '## 输出格式（唯一硬性要求）',
    '每轮只输出一个动作 JSON 对象，格式：{"op":"动作名","params":{...},"message":"中文说明"}。',
    'message 为必填字段，用中文一句话说明你做了什么/想做什么，将作为版本标签展示给用户。',
    '',
    '## 场景快照结构（你操作的真相源）',
    '快照形如 {"scene":{"background":"#07090d","ground":{"visible":true,"grid":true,"size":20,"color":"#0e2f38"}},"objects":[...]}。',
    '每个 object 结构：{"id":"o1","type":"object","kind":"...","name":"中文名","params":{...},"material":{...},"transform":{"position":[x,y,z],"rotation":[rx,ry,rz],"scale":[sx,sy,sz],"visible":true}}。',
    'kind 枚举：' + kindList,
    'text 类 params：{"text":"内容","size":0.5,"depth":0.1}；light 类忽略 material，transform.position 为光源位置；group 无 params，可含 children 递归。',
    '颜色统一使用 #RRGGBB 十六进制；材质字段含义：color 主色、metalness 金属度、roughness 粗糙度、emissive 自发光色、emissiveIntensity 自发光强度、opacity 不透明度、transparent 是否透明、wireframe 线框。',
    '',
    '## 动作协议表（只允许以下动作）',
    rows,
    '',
    '## 执行规则',
    '- 一次只输出一个动作；只能引用当前快照中已经存在的 id；不确定场景状态时先用 snapshot 或 list 确认。',
    '- 查询类（snapshot/list/obj.select/model.list/message）不产生版本；变更类动作会生成新版本并推进模型状态。',
    '- 场景初始状态：空中没有物体时，物体默认放在地面（y≈0 以上）并给出合理 transform。',
    '- obj.add 时按需提供 params/material/transform，未提供则使用该 kind 的默认值。',
    '- obj.modify 只更新需要修改的字段；不要整段重写无关字段。',
    '- 危险操作：model.delete 必须返回 {"op":"ask","params":{"message":"确认删除当前模型？..."},"message":"..."} 请求用户确认，前端弹窗确认后由用户通过界面删除，你绝不直接执行。',
    '- 任务完成输出 done；需要用户补充信息/确认输出 ask；遇到无法继续的错误输出 error。',
    '',
    '## 审美引导（面向中文用户）',
    AESTHETIC_GUIDE.map((g) => '- ' + g).join('\n'),
    '',
    '## 数值约定',
    '- 位置/旋转(弧度)/缩放/尺寸单位均为米；旋转弧度范围 [-π, π]。',
    '- 对象命名遵循用户语言（中文优先），命名要有意义。',
    '- 一次改动聚焦一个物体/一个属性，保持场景整洁。',
  ].join('\n')
}

// ---------- 快照序列化（>6000 字符截断提示） ----------
const SNAPSHOT_LIMIT = 6000

/** glb/obj/gltf 资产节点的裁剪描述符：只暴露核心标识与变换摘要，绝不输出网格/材质细节 */
function assetDescriptor(node) {
  const t = node.transform
  const vis = t && t.visible !== undefined ? t.visible : node.visible ?? true
  const parts = [`[${node.kind} assetId=${node.assetId} name=${node.name} visible=${vis}`]
  if (t && Array.isArray(t.position)) parts.push(`pos=[${t.position.join(',')}]`)
  if (t && Array.isArray(t.scale)) parts.push(`scale=[${t.scale.join(',')}]`)
  return parts.join(' ') + ']'
}

/** 逐值序列化（缩进 1，与 JSON.stringify(v, null, 1) 风格一致）；数组内 glb/obj/gltf 节点用描述符替换 */
function prettyValue(v, indent) {
  const pad = ' '.repeat(indent)
  if (v === null) return 'null'
  if (typeof v === 'string') return JSON.stringify(v)
  if (typeof v === 'number') return String(v)
  if (typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) {
    if (v.length === 0) return '[]'
    const items = v.map((it) => pad + '  ' + prettyNode(it, indent + 2))
    return '[\n' + items.join(',\n') + '\n' + pad + ']'
  }
  if (typeof v === 'object') {
    const keys = Object.keys(v)
    if (keys.length === 0) return '{}'
    const items = keys.map((k) => pad + '  ' + JSON.stringify(k) + ': ' + prettyNode(v[k], indent + 2))
    return '{\n' + items.join(',\n') + '\n' + pad + '}'
  }
  return String(v)
}

/** 节点级序列化：glb/obj/gltf 资产节点输出裁剪描述符，其余保持 JSON 文本 */
function prettyNode(v, indent) {
  if (v && typeof v === 'object' && (v.kind === 'glb' || v.kind === 'obj' || v.kind === 'gltf')) {
    return assetDescriptor(v)
  }
  return prettyValue(v, indent)
}

export function snapshotToText(snapshot) {
  let text = prettyValue(snapshot, 0)
  if (text.length > SNAPSHOT_LIMIT) {
    text = text.slice(0, SNAPSHOT_LIMIT) + '\n…（场景快照过长，已截断前 6000 字符，如需完整状态请使用 snapshot 动作）'
  }
  return text
}

// ---------- 记忆抽取 Prompt ----------
// 结构化抽取 设计意图/偏好/约定/进度 四类；无则空数组；禁止抽取隐私信息。
export function extractMemoriesPrompt(conversationText, existingMemories = []) {
  const existing = existingMemories.length
    ? existingMemories.map((m) => `- ${m.kind}: ${m.content}`).join('\n')
    : '（无）'
  return [
    '你是场景建模对话的记忆抽取器。从下面的对话中抽取用于跨会话长期记忆的结构化事实。',
    '只抽取对后续建模有复用价值的稳定事实，按四类归入：',
    '- 设计意图：用户的创作目标、场景主题、整体构想',
    '- 偏好：风格/色彩/命名习惯等稳定偏好',
    '- 约定：用户明确要求遵守的规则或口径（如坐标基准、单位、技术约束）',
    '- 进度：当前已完成的阶段性成果',
    '每类输出一个字符串数组；没有则给空数组。禁止输出隐私信息（密钥、联系方式等）。',
    '输出必须是一个 JSON 对象：{"设计意图":[...],"偏好":[...],"约定":[...],"进度":[...]}',
    '',
    '已有的长期记忆（可参考，可覆盖同类型）：',
    existing,
    '',
    '对话内容：',
    conversationText,
  ].join('\n')
}

// ---------- 摘要压缩 Prompt ----------
// 旧摘要 + 早期消息 → ≤400 字会话摘要（合并式刷新）
export function summarizePrompt(oldSummary, earlyMessagesText) {
  return [
    '把以下会话的早期消息压缩为一个中文会话摘要，供后续对话回顾。',
    '要求：覆盖核心话题、用户意图、已完成/未完成的事项；不超过 400 字；若已有旧摘要，将其与早期消息合并后重新组织，不要遗漏旧摘要中的重要信息。',
    '只输出摘要正文，不要输出 JSON 或格式标记。',
    '',
    `旧摘要：${oldSummary || '（无）'}`,
    '',
    '早期消息：',
    earlyMessagesText,
  ].join('\n')
}

/** 便捷：会话记忆招回文本（design.md 第 5 节） */
export function memoriesToText(memories) {
  if (!memories.length) return ''
  return memories.map((m) => `- ${m.kind}: ${m.content}`).join('\n')
}