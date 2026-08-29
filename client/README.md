# NEXUS FORGE · 前端（client/）

AI 对话式 Three.js 建模工坊 —— 前端单页应用。Vite + Vue 3（`<script setup>`）+ Three.js，无 UI 框架，全部样式走 `src/styles/tokens.css`（唯一取值来源）。

## 启动

```bash
cd client
npm install
npm run dev
```

浏览器打开 http://localhost:5173 。dev 阶段 `/api` 由 Vite proxy 转发到后端契约端口 **8787**（`vite.config.js`），因此**需要后端起在 8787** 才能联调（模型/会话/版本/设置全部来自真实 API，前端零 mock；后端未启动时页面会给出中英文友好提示与重试引导，不影响 UI 开发）。

| 命令 | 说明 |
|---|---|
| `npm run dev` | 开发服务器（端口 5173，proxy `/api` → 8787） |
| `npm run build` | 生产构建，输出 `dist/`（生产由后端 server 静态托管） |
| `npm run preview` | 本地预览产物 |
| `node scripts/sfc-check.mjs` | 静态校验全部 Vue SFC（parse + script + template 编译） |
| `node scripts/rebuild-check.mjs` | 运行时验证快照重建逻辑（无 WebGL 环境也可跑） |

> 验证说明：本仓库在受限沙箱环境（Windows 下禁止子进程管道 stdio，`spawn EPERM`）中无法启动 esbuild / Vite 子进程，因此 `npm run build` 与 `npm run dev` 的完整运行请在你的正常终端执行。沙箱内已完成的等效验证：全部 JS `node --check` 通过、全部 Vue SFC 经 `@vue/compiler-sfc` 编译通过、快照重建逻辑经 Node 运行时断言通过、导入路径与 `three` 包 exports 解析核对通过、全部源文件无 BOM。

## 技术栈与结构

```
client/
├── index.html                # zh-CN，标题；Google Fonts（Rajdhani/JetBrains Mono，display=swap 不阻塞）
├── vite.config.js            # dev 5173 + proxy /api→8787；build outDir dist
├── src/
│   ├── main.js               # 挂载入口
│   ├── App.vue               # 顶部命令条（logo+产品名+设置+LLM 未配置黄色角标）+ 视图切换 + 全局 Toast
│   ├── api.js                # fetch 封装：契约逐字对齐；401/429/502/网络错误中英文友好文案
│   ├── stores.js             # reactive 单例 store（currentModel/Session/messages/sceneSnapshot/…）+ 工具函数
│   ├── styles/tokens.css     # ui-spec 第 1 节 token 逐字落地 + 派生透明度 token + 网格/扫描线/焦点环/按钮等基础样式
│   ├── three/rebuild.js      # 快照协议（design.md §3）全量重建：全部 kind + 材质映射 + text 字体 + 灯类 + group 递归
│   ├── views/
│   │   ├── ModelsView.vue    # 模型 CRUD + 搜索 + 缩略图 + 统计卡 + 空状态引导 + 自定义确认弹层
│   │   ├── EditorView.vue    # 三栏（260 / flex:1 / 340）+ 底部版本图抽屉
│   │   └── SettingsView.vue  # LLM BaseURL/Key(可显隐)/模型名/Provider + 连接测试（延迟或错误）
│   └── components/
│       ├── Icon.vue          # inline SVG 图标库（24 viewBox / stroke 1.5 / currentColor，禁止 emoji）
│       ├── Modal.vue         # 自定义弹层（删除/重命名/新建确认，非 window.confirm）
│       ├── SceneTree.vue     # 场景树（层级 + kind 图标 + 选中同步高亮）
│       ├── ObjectProps.vue   # 属性面板（只读参数展示 + 显隐开关走 chat 指令）
│       ├── ThreeSceneView.vue# 3D 视口（重建/选中 BoxHelper/touchedId 青色脉冲/浮动控件/截图+缩略图上传）
│       ├── ChatPanel.vue     # 会话下拉/新建/重命名/删除 + 消息流 + steps 回放 + chips + 状态条/停止
│       └── VersionGraph.vue  # SVG DAG 版本图（回滚/分支/hover tooltip/当前节点发光）
└── scripts/                  # 沙箱内静态/运行时校验脚本（见上）
```

## 对接契约要点（docs/api.md）

- 所有请求挂 `/api`；错误统一 `{error}`；`api.js` 已按契约封装各方法并映射
  `api_key_invalid` / `rate_limited` / `llm_upstream_error` 中英文文案。
- 快照协议见 `docs/design.md §3`：快照不可变，收到新快照整体替换重建。
- 属性编辑的持久化走「契约内合法路径」：属性面板只读展示，可编辑项（显隐切换）
  包装为一条 chat 消息（`obj.set_visible` 语义）发给当前会话；参数修改引导用户通过
  AI 对话完成（如「把主体的缩放设为 [2,1,1]」）。
- 版本图回滚 = `PATCH /current-version`；分支 = `POST /versions/branch`；两者都会刷新版本列表并重新加载对应快照。

## 视觉规范

- 全部色值/间距/圆角/阴影/字号取自 `tokens.css`；发光/浮层/状态底使用由 Primitive 色板
  派生的透明度 token（`--alpha-*`），源色均可回溯主色板。
- Three.js 场景中的颜色常量（选中/触摸青 `#00e5ff`、地面网格青 `#0e2f38`、默认背景 `#07090d`）
  为相应 CSS token 的字面值映射，见 `SELFAUDIT.md`。