# NEXUS Forge 前端 · 视觉自检清单（SELFAUDIT）

对照 `docs/ui-spec.md` 第 3 节反 AI Slop 禁令逐条核对 `client/src` 代码；结论 = 命中与否 + 依据。

## 一、禁令逐条核查

| # | 禁令 | 结论 | 依据 |
|---|---|---|---|
| 1 | 禁止紫→靛→品红渐变背景；背景只用纯色+网格线 | ✅ 命中 | `tokens.css` body/`.grid-faint` 仅 `--c-void` 纯色底 + `linear-gradient` 网格线（32px）；全站无其他渐变背景（`scan-line` 是 2px 装饰光带，非背景）；无紫/靛色出现 |
| 2 | 禁止 emoji 当图标；统一 inline SVG（stroke 1.5、24 视口、currentColor） | ✅ 命中 | 全站图标经 `components/Icon.vue`（viewBox 24、stroke-width 1.5、stroke=currentColor、fill none）；无 emoji 字符 |
| 3 | 禁止彩虹渐变装饰条；强调只用 `--c-cyan` 单色 2px 短线 | ✅ 命中 | 强调装饰仅：`chat-status` 青色状态点、action 卡 `border-left: 2px solid var(--accent)`、scan-line 青色；版本图边用青色单色淡渐变连线（语义为父→子指引，非彩虹） |
| 4 | 禁止同屏 3 种以上色系按钮；只允许 accent/ghost/danger 三档 | ✅ 命中 | `tokens.css` 仅定义 `.btn-primary`（accent 底）、`.btn-ghost`、`.btn-danger` 三档；各面板同屏最多出现其中两档 |
| 5 | 禁止非 4px 阶梯间距、非 token 色值/圆角/阴影 | ✅ 命中 | 所有 padding/margin/gap 均为 `--sp-1..16`；圆角仅 `--r-*`；阴影仅 `--sh-1/--sh-2` 与唯一发光档 `0 0 12px var(--alpha-cyan-15)`；色值全部 token（见第二节） |
| 6 | 禁止玻璃拟态满屏（backdrop-blur 仅限单点浮层） | ✅ 命中 | 全站无 `backdrop-filter` / `filter: blur()` |
| 7 | 禁止 shadow-xl 类厚重阴影；只用 `--sh-1/--sh-2` | ✅ 命中 | 全局阴影仅 `--sh-1`（卡片/浮动条）、`--sh-2`（弹层/抽屉）；发光统一 `--alpha-cyan-15` 一档 |
| 8 | 禁止所有卡片同尺寸同圆角无主次；列表行 hover 用 `--bg-hover`，卡片活跃用发光边 | ✅ 命中 | 模型卡片/统计卡/属性卡 hover 均 `var(--bg-hover)`；选中态 `border-color: var(--border-active)` + 发光；弹层用 `--shadow-panel` 拉开层级 |
| 9 | 禁止字号混乱：只能取自 `--fs-*` 阶梯；标题/正文层级差 ≥4px | ✅ 命中 | 全部 `--fs-12/13/14/16/20/24/32`；区块标题 20/16 与正文 13/14 差 ≥4px；无其他字号 |
| 10 | 禁止长文本溢出：`text-overflow: ellipsis; white-space: nowrap; min-width: 0`；按钮 nowrap | ✅ 命中 | 统一 `.elips` 工具类（三件套）；按钮 `.btn` 含 `white-space: nowrap`；消息气泡用 `word-break` |
| 11 | 禁止无 hover/focus/disabled 态；focus 用 2px `--c-cyan` 焦点环（focus-visible） | ✅ 命中 | 全局 `:focus-visible { outline: 2px solid var(--accent) }`；按钮/输入/行/chip/开关均补齐 `:hover` `:disabled` 态 |
| 12 | 禁止中心堆砌所有模块；列表/表单/对话左对齐，hero 无 | ✅ 命中 | 模型列表、场景树、会话消息、设置表单全部左对齐；欢迎区也是左对齐文本 + 统计卡网格，无营销英雄区 |
| 13 | 禁止 lorem/TODO 占位文案；空状态写真实引导文案 | ✅ 命中 | 空状态文案均真实引导（「暂无模型 — 点击左上角创建…」「场景为空，请在右侧对话框告诉 AI…」「未选中物体…」等）；无 lorem/TODO |
| 14 | 动效时长一律 ≤300ms、`--ease`、单属性 | ✅ 命中 | 过渡均 `var(--t-fast)/--t-base/--t-slow`（150/200/300ms）+ `var(--ease)`，单属性（opacity/transform/box-shadow 单项）；唯一常驻动画为 scan-line 6s 扫描线（规范第 2 节指定）与青色状态点 1.2s 脉冲（运行指示，同属规范允许的常驻装饰） |

## 二、取值来源核对（色值 / 间距 / 圆角 / 阴影 / 字号）

- **色值**：`src` 中 CSS 无任何硬编码色值 —— 所有颜色最终引用 `tokens.css` 的 Primitive/Semantic token 或其派生透明度 token（`--alpha-*`，源色可回溯 `--c-cyan/--c-red/--c-amber/--c-green/--c-void`）。
- **间距**：所有 padding/margin/gap 均为 `--sp-1/2/3/4/6/8/12/16`（4px 阶梯）；无中间值。
- **圆角**：仅 `--r-sm/md/lg/full`；**阴影**仅 `--sh-1/--sh-2` 与唯一发光档。
- **字号**：仅 `--fs-*` 阶梯。

### 例外清单（含理由）

1. **JS 内 Three.js 颜色常量**（非 CSS，无法引用 CSS 变量；均为对应 token 的字面值）：
   - `#00e5ff`（`ThreeSceneView.vue` 选中/触摸高亮=`--c-cyan`，`scenes` module line 88/90/209）
   - `#07090d`（`rebuild.js` 默认场景背景=`--c-void`）
   - `#0e2f38`（`rebuild.js` GridHelper 半透明青 —— ui-spec §4 直接给定的数值）
   - `#ffffff`（默认光源/材质兜底白色，中性色，非品牌色）
2. **规范直接给定的数值**：`.btn-primary` 文字色 `#04131a`（ui-spec §2「--accent 底、#04131a 字」）；版本图节点高亮描边 `--c-cyan-soft #9ff3ff`（已纳入派生 token，由 `--c-cyan` 提亮）。
3. **版式尺寸（布局尺寸，非间距 token 范畴）**：命令条 64px、左栏 260px、右栏 340px、版本图抽屉 240px（均 ui-spec 给定的全站版型）；按钮 32px、圆点 6/8px、开关 34×18px、缩略图 48px、版本图表头 42px 等为组件几何尺寸。

## 三、备注

- 沙箱内无法执行 `vite build`（Windows 沙箱禁止子进程管道 stdio，esbuild/Vite 触发 `spawn EPERM`）。已用等效手段验证：全部 JS `node --check` ✅、全部 Vue SFC 经 `@vue/compiler-sfc` parse+script+template 编译 ✅、快照重建逻辑 Node 运行时断言 ✅、`three` 包 exports（`addons/*`、`examples/fonts/*`）解析核对 ✅、全站文件无 BOM ✅。
- 上述禁令逐条核对的依据均来自对 `client/src` 全部源码的检索结果（grep：`rgba(`、十六进制色值、`px` 值、`backdrop-filter` 等已逐一核对）。