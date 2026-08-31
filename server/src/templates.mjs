// templates.mjs —— 参数化品类模板
// 每个模板由一组确定性动作组成（用现有 KINDS 与动作协议自洽构建），params 里用 {{key}} 占位，
// 由 /api/models/:id/templates/:templateId/apply 路由做占位替换后逐条 apply → advanceVersion。
// paramsSchema 每键带 type：'number'（替换时 Number 还原）| 'string' | 'hex'（原样字符串）。
// 注意：模板动作的 params 必须与 actions.mjs 现有校验一致（transform 结构、material 字段对齐）。

export const TEMPLATES = [
  // ---------- 1. 低多边形机甲 ----------
  {
    id: 'lowpoly-mech',
    name: '低多边形机甲',
    description: '拼装一台低多边形机甲：躯干 + 头部 + 四肢 + 发光双眼 + 背部装甲，整体受 size / color / accent 参数控制。',
    paramsSchema: {
      size: { label: '整体缩放', default: 1, type: 'number' },
      color: { label: '主色', default: '#2ea8e0', type: 'hex' },
      accent: { label: '副色', default: '#ff2e88', type: 'hex' },
    },
    actions: [
      { op: 'scene.set_bg', params: { color: '#0a0e14' }, message: '设置机甲深色背景' },
      {
        op: 'obj.add', message: '拼装机甲躯干',
        params: {
          kind: 'box', name: '机体核心',
          params: { width: 1.2, height: 1.6, depth: 0.8 },
          material: { color: '{{color}}', metalness: 0.5, roughness: 0.4 },
          transform: { position: [0, 1.2, 0], scale: ['{{size}}', '{{size}}', '{{size}}'] },
        },
      },
      {
        op: 'obj.add', message: '创建机甲头部',
        params: {
          kind: 'sphere', name: '机首',
          params: { radius: 0.4 },
          material: { color: '{{color}}', metalness: 0.6, roughness: 0.3 },
          transform: { position: [0, 2.1, 0], scale: ['{{size}}', '{{size}}', '{{size}}'] },
        },
      },
      {
        op: 'obj.add', message: '拼装机甲左臂',
        params: {
          kind: 'box', name: '左臂',
          params: { width: 0.35, height: 1.3, depth: 0.35 },
          material: { color: '{{accent}}', metalness: 0.6, roughness: 0.35 },
          transform: { position: [0.8, 1.4, 0], rotation: [0, 0, 0.15], scale: ['{{size}}', '{{size}}', '{{size}}'] },
        },
      },
      {
        op: 'obj.add', message: '拼装机甲右臂',
        params: {
          kind: 'box', name: '右臂',
          params: { width: 0.35, height: 1.3, depth: 0.35 },
          material: { color: '{{accent}}', metalness: 0.6, roughness: 0.35 },
          transform: { position: [-0.8, 1.4, 0], rotation: [0, 0, -0.15], scale: ['{{size}}', '{{size}}', '{{size}}'] },
        },
      },
      {
        op: 'obj.add', message: '拼装机甲左腿',
        params: {
          kind: 'cylinder', name: '左腿',
          params: { radiusTop: 0.22, radiusBottom: 0.3, height: 1.2 },
          material: { color: '{{color}}', metalness: 0.5, roughness: 0.5 },
          transform: { position: [0.3, 0.3, 0], scale: ['{{size}}', '{{size}}', '{{size}}'] },
        },
      },
      {
        op: 'obj.add', message: '拼装机甲右腿',
        params: {
          kind: 'cylinder', name: '右腿',
          params: { radiusTop: 0.22, radiusBottom: 0.3, height: 1.2 },
          material: { color: '{{color}}', metalness: 0.5, roughness: 0.5 },
          transform: { position: [-0.3, 0.3, 0], scale: ['{{size}}', '{{size}}', '{{size}}'] },
        },
      },
      {
        op: 'obj.add', message: '安装机甲发光左眼',
        params: {
          kind: 'box', name: '左眼',
          params: { width: 0.14, height: 0.09, depth: 0.05 },
          material: { color: '#ffffff', emissive: '{{accent}}', emissiveIntensity: 2.5 },
          transform: { position: [0.15, 2.15, 0.4], scale: ['{{size}}', '{{size}}', '{{size}}'] },
        },
      },
      {
        op: 'obj.add', message: '安装机甲发光右眼',
        params: {
          kind: 'box', name: '右眼',
          params: { width: 0.14, height: 0.09, depth: 0.05 },
          material: { color: '#ffffff', emissive: '{{accent}}', emissiveIntensity: 2.5 },
          transform: { position: [-0.15, 2.15, 0.4], scale: ['{{size}}', '{{size}}', '{{size}}'] },
        },
      },
      {
        op: 'obj.add', message: '安装机甲背部装甲',
        params: {
          kind: 'box', name: '背部装甲',
          params: { width: 1.0, height: 0.9, depth: 0.15 },
          material: { color: '{{accent}}', metalness: 0.85, roughness: 0.2 },
          transform: { position: [0, 1.5, -0.45], scale: ['{{size}}', '{{size}}', '{{size}}'] },
        },
      },
    ],
  },

  // ---------- 2. 霓虹抽象雕塑 ----------
  {
    id: 'neon-sculpture',
    name: '霓虹抽象雕塑',
    description: '悬浮的霓虹圆环、方块与尖锥组合，配合点光源与深色背景，color 控制主色、ring 控制圆环精细分段。',
    paramsSchema: {
      color: { label: '主色', default: '#ff2eb0', type: 'hex' },
      ring: { label: '环数（圆环分段）', default: 64, type: 'number' },
    },
    actions: [
      { op: 'scene.set_bg', params: { color: '#05010d' }, message: '设置霓虹深色背景' },
      {
        op: 'obj.add', message: '放置悬浮霓虹环一',
        params: {
          kind: 'torus', name: '霓虹环一',
          params: { radius: 0.8, tube: 0.08, radialSegments: 16, tubularSegments: '{{ring}}' },
          material: { color: '{{color}}', emissive: '{{color}}', emissiveIntensity: 1.8 },
          transform: { position: [0, 1.7, 0], rotation: [0.4, 0, 0.2] },
        },
      },
      {
        op: 'obj.add', message: '放置悬浮霓虹环二',
        params: {
          kind: 'torus', name: '霓虹环二',
          params: { radius: 0.55, tube: 0.06, radialSegments: 16, tubularSegments: '{{ring}}' },
          material: { color: '{{color}}', emissive: '{{color}}', emissiveIntensity: 1.6 },
          transform: { position: [1.1, 1.3, 0], rotation: [0.9, 0.4, 0], scale: [0.9, 0.9, 0.9] },
        },
      },
      {
        op: 'obj.add', message: '放置悬浮霓虹环三',
        params: {
          kind: 'torus', name: '霓虹环三',
          params: { radius: 0.45, tube: 0.05, radialSegments: 16, tubularSegments: '{{ring}}' },
          material: { color: '{{color}}', emissive: '{{color}}', emissiveIntensity: 1.4 },
          transform: { position: [-1.1, 1.5, 0.2], rotation: [0.2, 1.1, 0] },
        },
      },
      {
        op: 'obj.add', message: '放置悬浮方块',
        params: {
          kind: 'box', name: '悬浮方块',
          params: { width: 0.5, height: 0.5, depth: 0.5 },
          material: { color: '{{color}}', emissive: '{{color}}', emissiveIntensity: 1.5 },
          transform: { position: [0, 0.8, 0.7], rotation: [0.5, 0.6, 0] },
        },
      },
      {
        op: 'obj.add', message: '放置悬浮尖锥',
        params: {
          kind: 'cone', name: '悬浮尖锥',
          params: { radius: 0.28, height: 0.7 },
          material: { color: '{{color}}', emissive: '{{color}}', emissiveIntensity: 1.2 },
          transform: { position: [0.9, 0.6, 0.5], rotation: [0.3, 0, 0] },
        },
      },
      {
        op: 'obj.add', message: '添加氛围点光源',
        params: {
          kind: 'point-light', name: '氛围光',
          params: { color: '{{color}}', intensity: 1.2, distance: 8, decay: 2 },
          transform: { position: [0, 3, 1] },
        },
      },
      {
        op: 'obj.add', message: '添加冷色补光',
        params: {
          kind: 'point-light', name: '补光',
          params: { color: '#ffffff', intensity: 0.6, distance: 10, decay: 2 },
          transform: { position: [-3, 2.5, 0] },
        },
      },
    ],
  },

  // ---------- 3. 赛博建筑 ----------
  {
    id: 'cyber-building',
    name: '赛博建筑',
    description: '堆叠式赛博建筑：楼体 + 多层发光窗户带 + 屋顶锥形塔尖 + 地面网格，floors 控制楼体高度、color 控制窗户与灯光色。',
    paramsSchema: {
      floors: { label: '楼层数（楼体高度）', default: 6, type: 'number' },
      color: { label: '窗户色', default: '#00e5ff', type: 'hex' },
    },
    actions: [
      { op: 'scene.set_ground', params: { visible: true, grid: true, size: 30, color: '#102a30' }, message: '铺设赛博地面' },
      {
        op: 'obj.add', message: '搭建楼体主体',
        params: {
          kind: 'box', name: '楼体',
          params: { width: 3.2, height: '{{floors}}', depth: 3.2 },
          material: { color: '#22303f', metalness: 0.6, roughness: 0.45 },
          transform: { position: [0, 3, 0] },
        },
      },
      {
        op: 'obj.add', message: '安装底层发光窗户',
        params: {
          kind: 'box', name: '窗户带一',
          params: { width: 3.4, height: 0.5, depth: 0.2 },
          material: { color: '{{color}}', emissive: '{{color}}', emissiveIntensity: 1.6 },
          transform: { position: [0, 1.8, 1.62] },
        },
      },
      {
        op: 'obj.add', message: '安装中层发光窗户',
        params: {
          kind: 'box', name: '窗户带二',
          params: { width: 3.4, height: 0.5, depth: 0.2 },
          material: { color: '{{color}}', emissive: '{{color}}', emissiveIntensity: 1.6 },
          transform: { position: [0, 3.4, 1.62] },
        },
      },
      {
        op: 'obj.add', message: '安装上层发光窗户',
        params: {
          kind: 'box', name: '窗户带三',
          params: { width: 3.4, height: 0.5, depth: 0.2 },
          material: { color: '{{color}}', emissive: '{{color}}', emissiveIntensity: 1.6 },
          transform: { position: [0, 5, 1.62] },
        },
      },
      {
        op: 'obj.add', message: '安装屋顶锥形塔尖',
        params: {
          kind: 'cone', name: '屋顶塔尖',
          params: { radius: 0.9, height: 1.2 },
          material: { color: '#1a2530', metalness: 0.7, roughness: 0.3 },
          transform: { position: [0, 6.6, 0] },
        },
      },
      {
        op: 'obj.add', message: '安装楼顶标识灯',
        params: {
          kind: 'point-light', name: '楼顶标识灯',
          params: { color: '{{color}}', intensity: 1, distance: 12, decay: 2 },
          transform: { position: [0, 8, 0] },
        },
      },
      {
        op: 'obj.add', message: '安装发光入口',
        params: {
          kind: 'box', name: '侧翼入口',
          params: { width: 1, height: 1.2, depth: 0.8 },
          material: { color: '{{color}}', emissive: '{{color}}', emissiveIntensity: 1.2 },
          transform: { position: [0, 0.6, 1.9] },
        },
      },
    ],
  },
]
