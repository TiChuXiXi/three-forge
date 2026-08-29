# NEXUS Forge —— 赛博朋克科技风 UI 规范（Design Tokens + 禁令）

> 依据 frontend-aesthetic-boost 技能：所有取值必须出自本 token，禁止硬编码；负面禁令优先。深色赛博朋克 = 深空黑底 + 霓虹青主强调 + 品红副强调 + 细边框 + 克制的发光，绝不等于紫蓝渐变满屏。

## 1. 设计 Token（client/src/styles/tokens.css，全站唯一取值来源）

```css
:root {
  /* Primitive —— 色板 */
  --c-void:     #07090d;   /* 最深底（应用背景） */
  --c-panel:    #0d1117;   /* 面板底 */
  --c-panel-2:  #141a23;   /* 抬升面板 / 卡片 */
  --c-panel-3:  #1b2430;   /* hover / 输入框底 */
  --c-line:     rgba(0, 229, 255, .16);   /* 边框（霓虹青 16%） */
  --c-line-hot: rgba(0, 229, 255, .45);   /* 活跃边框 */
  --c-cyan:     #00e5ff;   /* 主强调：霓虹青 */
  --c-cyan-dim: #0a5260;
  --c-magenta:  #ff2e88;   /* 副强调：品红 */
  --c-amber:    #ffb300;   /* 警告 */
  --c-green:    #00ffa3;   /* 成功 */
  --c-red:      #ff3b5c;   /* 危险 */
  --c-text-1:   #e6edf3;   /* 主文字 */
  --c-text-2:   #94a3b8;   /* 次要文字 */
  --c-text-3:   #556070;   /* 弱化文字 */

  /* Primitive —— 间距（4px 阶梯，禁止中间值） */
  --sp-1: 4px; --sp-2: 8px; --sp-3: 12px; --sp-4: 16px;
  --sp-6: 24px; --sp-8: 32px; --sp-12: 48px; --sp-16: 64px;

  /* Primitive —— 圆角 / 阴影（阴影仅两档） */
  --r-sm: 4px; --r-md: 8px; --r-lg: 12px; --r-full: 9999px;
  --sh-1: 0 1px 0 rgba(0,0,0,.4), 0 0 0 1px rgba(0,229,255,.08);
  --sh-2: 0 4px 24px rgba(0,0,0,.5), 0 0 0 1px rgba(0,229,255,.14);

  /* Primitive —— 字号阶梯（标题间至少差 4px） */
  --fs-12: 12px; --fs-13: 13px; --fs-14: 14px; --fs-16: 16px;
  --fs-20: 20px; --fs-24: 24px; --fs-32: 32px;

  /* 字体：sans 用 Rajdhani（若加载失败回退系统），正文中文回退；数字/代码 monospace */
  --f-sans: "Rajdhani", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  --f-mono: "JetBrains Mono", "SFMono-Regular", Consolas, monospace;

  /* 动效 */
  --t-fast: 150ms; --t-base: 200ms; --t-slow: 300ms;
  --ease: cubic-bezier(.16,1,.3,1);

  /* Semantic */
  --bg-app:       var(--c-void);
  --bg-panel:     var(--c-panel);
  --bg-card:      var(--c-panel-2);
  --bg-input:     var(--c-panel-3);
  --bg-hover:     rgba(0,229,255,.06);
  --border-default: var(--c-line);
  --border-active:  var(--c-line-hot);
  --text-primary:   var(--c-text-1);
  --text-secondary: var(--c-text-2);
  --text-muted:     var(--c-text-3);
  --accent:         var(--c-cyan);
  --accent-2:       var(--c-magenta);
  --sem-success: var(--c-green); --sem-warning: var(--c-amber);
  --sem-danger:  var(--c-red);
  --radius-card: var(--r-md); --radius-button: var(--r-md); --radius-input: var(--r-md);
  --shadow-card: var(--sh-1); --shadow-panel: var(--sh-2);
  --font-title: var(--f-sans); --font-body: var(--f-sans); --font-code: var(--f-mono);
  --tr-hover: background var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
```

## 2. 视觉语言（可执行规则）

- 背景：`var(--bg-app)` 纯深色打底，附**细网格线**（`background-image: linear-gradient(var(--c-line) 1px, transparent 1px), linear-gradient(90deg, var(--c-line) 1px, transparent 1px); background-size: 32px 32px`，透明度叠加在内容区可减弱）。禁止大块渐变；霓虹发光只出现在：按钮 hover、活动态、虚拟光标、版本图当前节点、扫描线装饰条。
- 顶部命令条：64px 高，面板底 + 下边框 `var(--c-line)`，左侧 logo（inline SVG 几何标记，禁止 emoji）+ 产品名「NEXUS FORGE」，右侧设置入口。
- 三栏布局（编辑器视图）：左栏 260px 模型/场景树；中栏 Three.js 视口（flex:1，含视口内浮动控件条：重置视角/自动旋转/截图/版本图开关/回到当前版本）；右栏 340px 会话面板。间距 `--sp-3`，面板间 1px `--c-line` 分隔（不用大阴影）。
- 卡片层级两档：`--bg-card` 常规；选中/活跃态加 `border-color: var(--border-active)` + 微量发光（`box-shadow: 0 0 12px rgba(0,229,255,.15)` 仅此一档）。
- 按钮三档：primary（`--accent` 底、`#04131a` 字、hover 发光）、ghost（透明底 + `--border-default` 边）、danger（`--c-red` 描边/文字）。同屏最多两档。
- 文字：标题 `--fs-16` 600 / 区块 `--fs-20` 600 / 数值用 `--font-mono`；正文 `--font-body` 13-14px；次要信息 `--text-secondary`。
- 扫描线动效：顶部命令条下 2px 高 `linear-gradient(90deg, transparent, var(--c-cyan), transparent)` 平移（`animation: scan 6s linear infinite`），仅此一条常驻动画；其余动效 150-200ms、`--ease`、一次只动一处。
- 状态点：会话运行中青色脉冲；错误品红。

## 3. 反 AI Slop 禁令（逐条执行）

1. 禁止紫→靛→品红渐变背景；背景只用纯色 + 网格线。
2. 禁止 emoji 当图标——所有图标用 inline SVG（风格统一 stroke 1.5、24px 视口、currentColor）。
3. 禁止彩虹渐变装饰条；强调只用 `--c-cyan` 单色 2px 短线。
4. 禁止同一屏 3 种以上色系按钮；只允许 accent/ghost/danger 三档。
5. 禁止非 4px 阶梯间距、非 token 色值/圆角/阴影；任何硬编码值 = 不合格打回。
6. 禁止玻璃拟态满屏（backdrop-blur 仅限会话面板悬浮提示等单点浮层）。
7. 禁止 `shadow-xl` 类厚重阴影；只用 `--sh-1/--sh-2`。
8. 禁止所有卡片同尺寸同圆角无主次；列表行 hover 用 `--bg-hover`，卡片活跃用发光边。
9. 禁止字号混乱：只能取自 `--fs-*` 阶梯；标题/正文层级差 ≥4px。
10. 禁止长文本溢出：统一 `text-overflow: ellipsis; white-space: nowrap; min-width: 0`；按钮 `white-space: nowrap`。
11. 禁止无 hover/focus/disabled 态；focus 用 2px `--c-cyan` 焦点环（focus-visible）。
12. 禁止中心堆砌所有模块；列表/表单/对话左对齐，hero 无（本产品非营销页）。
13. 禁止 lorem/TODO 占位文案；空状态写真实引导文案（如「暂无模型 — 点击左上角创建，或直接对 AI 说『给我建一台机甲』」）。
14. 动效时长一律 ≤300ms，`--ease`，单属性。

## 4. Three.js 视口规范

- 场景：`background: var(--c-void)`（由快照 scene.background 控制）；地面网格半透明青（GridHelper，色 `#0e2f38`）；默认相机 (6,5,8) lookAt(0,0.5,0)；OrbitControls（阻尼 0.08）。
- 物体视觉：标准材质 + 环境光/定向光；选中物体加青色包围盒或 emissive 高亮；AI 操作目标（touchedId）播放 600ms 青色脉冲 outline（`THREE.Box3` 辅助线或 emissive 闪烁）。
- 缩略图：`renderer.domElement.toDataURL`（模型管理卡片用，真实存储）。
- 重建策略：快照全量重建（场景物体 ≤200 时足够流畅），销毁旧物体释放几何体/材质。
- text 物体：`three/examples/fonts/helvetiker_regular.typeface.json`（npm 引入或 JSON import，禁用运行时外网加载）。

## 5. 版型体验要点

- 首次进入：无模型 → 引导卡 + 「创建第一个模型」主按钮。
- Chat 输入区：推荐指令 chips（「创建一个低多边形机甲」「加一个发光胶囊」「删除所有物体」「把背景换成霓虹紫」）供一键填充（非 mock，真实发请求）。
- 版本图面板：底部可折叠抽屉（高 240px），SVG 横向 DAG：节点=圆点+版本号 v1..vn（根=空心），边=父连线；当前节点青色发光；hover 显示 label/时间/动作；节点操作：点击选中出现「回滚到此」「从此分支」按钮。
- 会话面板：顶部会话名（可重命名）+ 新建会话；消息用户右侧/助手左侧；action 步骤消息用等宽字体 + 青色 `[操作]` 前缀渲染成步骤卡（含版本号 vN）；运行中顶部状态条（「正在分析场景…」/「执行中：添加立方体」+ 停止按钮）。