// preset-textures.mjs —— 内置「预设材质贴图库」（数据源 ambientCG，CC0 免署名，公开 API 无需 key）
// 设计：仓库内只内置「分类 + 资产名 + 来源」索引（不内置贴图二进制），运行时按需从 ambientCG
//       下载 albedo/color 单通道 PNG，落为本地 texture 资产，之后离线复用。
// 关键约束：零新增 npm 依赖 —— 只用 Node 18+ 原生 fetch；只取免 zip 的 PNG 单文件（不引解压库）。
//
// ★ ambientCG API 实测结论（2026-08，端点以本次实测为准，任务旧假设已废弃）：
//   - 官方文档（docs.ambientcg.com/api/）提供的 v2 端点为 /full_json、/categories_json、/downloads_csv、/releases_rss；
//     任务规格里假设的 `GET /api/v2/textures` 与 `?file=<asset>_1K-PNG.png` 均返回 404（已废弃），已按实测改写。
//   - 资产列表（支持分类过滤，大小写不敏感）：
//       GET https://ambientcg.com/api/v2/full_json?category=<category>&limit=<n>
//       返回 { numberOfResults, foundAssets:[{ assetId, displayName, displayCategory, dataTypeName, previewImage }] }
//       其中 previewImage 是「尺寸-格式 → URL」字典，key 形如 '512-PNG' / '1024-PNG'，值为免 zip 的 albedo/color 直链。
//   - 单资产下载（PNG 单文件，免 zip，即 albedo/color 通道）：
//       previewImage['1024-PNG'] = https://acg-media.struffelproductions.com/file/ambientCG-Web/media/thumbnail/1024-PNG/<asset>.png
//       实测返回 image/png、约 1.9MB（1K≈1024），可直接作为贴图；列表预览用 previewImage['512-PNG']（约 500KB）。
//   - 分类：categories_json 实测 223 个分类。任务给定的 8 个分类中 stone/brick/organic 在 ambientCG 无同名，
//     已映射到实际存在的分类（见 CATEGORIES 注释）。全部只取 dataTypeName==='Material'（排除 HDRI/3D 模型等）。

// 所有外网 URL 与响应字段集中于此模块，index.mjs 不散落硬编码。

const API_BASE = 'https://ambientcg.com/api/v2'

// HTTP 超时（ms）：列接口与下载分开，下载给更宽裕容忍（1K PNG ~1.9MB）
const LIST_TIMEOUT_MS = 15000
const DOWNLOAD_TIMEOUT_MS = 30000

// 每类最多返回资产数
const LIMIT = 12

// 内存缓存 TTL（6h）：避免每次列表请求都打外网
const CACHE_TTL_MS = 6 * 60 * 60 * 1000

/**
 * 分类定义：{ 逻辑分类: { label: 中文名, acg: ambientCG 真实分类, fallback: ambientCG 无同名时优先使用的分类 } }
 * 前端/API 一律用「逻辑分类」作为 category 参数；映射到 ambientCG 键由本模块统一处理。
 * 实测依据：
 *   - wood/metal/concrete/ground/fabric 在 ambientCG 有同名分类（Wood/Metal/Concrete/Ground/Fabric）。
 *   - stone → ambientCG 无 Stone，用 Rock（67 个）最贴近；不用 Marble/Granite（过于具体）。
 *   - brick → 无 Brick（单数），用 Bricks（115 个）。
 *   - organic → 无对应物，用 Foliage（8 个，叶/植物，贴近"有机"）；也可选 Leather，本处取 Foliage。
 * 后续若 ambientCG 分类增删，仅需调整此处映射（API 优先用 acg 字段）。
 */
export const CATEGORIES = {
  wood: { label: '木材', acg: 'Wood' },
  metal: { label: '金属', acg: 'Metal' },
  stone: { label: '石材', acg: 'Rock' },
  concrete: { label: '混凝土', acg: 'Concrete' },
  brick: { label: '砖块', acg: 'Bricks' },
  ground: { label: '地面', acg: 'Ground' },
  fabric: { label: '布料', acg: 'Fabric' },
  organic: { label: '有机', acg: 'Foliage' },
}

/** 判断是否为合法逻辑分类 */
export function isValidCategory(category) {
  return Object.prototype.hasOwnProperty.call(CATEGORIES, category)
}

/**
 * 结果缓存（内存 Map）：category → { fetchedAt, textures:[{assetId,name,category,previewUrl,pngUrl}] }
 * pngUrl = previewImage['1024-PNG']（下载用免 zip 单文件）；previewUrl = previewImage['512-PNG']（前端 <img> 直连）。
 * 注意：仅做外网可达性/白名单校验，不持久化到磁盘（缓存 TTL 内复用）。
 */
const listCache = new Map()

/** 逐个/全量读取当前已知的预设资产（供防任意 slug 下载校验用；跨分类遍历） */
function collectKnown() {
  const out = new Map()
  for (const entry of listCache.values()) {
    for (const t of entry.textures) {
      out.set(t.assetId, t)
    }
  }
  return out
}

/**
 * 查询某分类下的资产列表，返回 [{assetId,name,category,previewUrl,pngUrl}]。
 * - 命中未过期缓存直接返回；否则请求 ambientCG 并写入缓存（记录 fetchedAt）。
 * - 只保留 dataTypeName==='Material'（材质贴图），排除 HDRI / 3D 模型等无用类型。
 */
export async function listByCategory(category) {
  if (!isValidCategory(category)) {
    throw new Error(`未知分类：${category}`)
  }
  const cached = listCache.get(category)
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.textures
  }

  const acgCat = CATEGORIES[category].acg
  const url = `${API_BASE}/full_json?category=${encodeURIComponent(acgCat)}&limit=${LIMIT}`
  const j = await fetchJson(url, LIST_TIMEOUT_MS)

  const src = Array.isArray(j?.foundAssets) ? j.foundAssets : []
  const textures = src
    .filter((a) => a && (a.dataTypeName === 'Material' || a.dataType === 'Material'))
    .map((a) => {
      const pngs = a.previewImage || {}
      return {
        assetId: a.assetId,
        name: a.displayName || a.assetId,
        category: a.displayCategory || acgCat,
        previewUrl: pngs['512-PNG'] || pngs['256-PNG'] || '',
        pngUrl: pngs['1024-PNG'] || pngs['512-PNG'] || '',
      }
    })
    .filter((t) => t.assetId && t.pngUrl) // 必须有可下载直链才可用

  listCache.set(category, { fetchedAt: Date.now(), textures })
  return textures
}

/** 判断 assetId 是否为「最近一次缓存列表中出现过」的资产（避免任意 slug 触发下载） */
export function isKnownAsset(assetId) {
  if (typeof assetId !== 'string' || assetId.trim() === '') return false
  return collectKnown().has(assetId)
}

/** 取某个已知资产的元数据（name 用于落库资产名）；未知返回 null */
export function getKnownAsset(assetId) {
  if (typeof assetId !== 'string') return null
  return collectKnown().get(assetId) || null
}

/**
 * 下载单个资产为 PNG 单文件（免 zip，albedo/color 通道）。
 * @param {string} assetId 必须是已出现在缓存列表中的 assetId（isKnownAsset 校验）
 * @returns {Promise<{buffer:Buffer, mime:string}>}
 * @throws {Error} 中文可读错误；网络失败/超时抛可读异常，不影响主功能
 */
export async function downloadPng(assetId) {
  const known = getKnownAsset(assetId)
  if (!known) throw new Error('该资产不在最近一次预设贴图列表中，请先刷新对应分类')
  if (!known.pngUrl) throw new Error('该资产缺少可下载的 PNG 直链')

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_TIMEOUT_MS)
  try {
    const res = await fetch(known.pngUrl, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`)
    const ct = (res.headers.get('content-type') || '').toLowerCase()
    if (!ct.includes('image/png')) throw new Error(`响应不是 PNG 图片（content-type: ${ct || '未知'}）`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length === 0) throw new Error('下载内容为空')
    return { buffer, mime: 'image/png' }
  } catch (err) {
    if (err.name === 'AbortError' || err.code === 'ABORT_ERR') {
      throw new Error('连接 ambientCG 超时，请检查网络后重试')
    }
    // 网络级失败（ENOTFOUND/ECONNREFUSED 等）→ 中文可读
    if (err instanceof Error && /fetch|network|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(String(err.cause || err.message))) {
      throw new Error('无法连接 ambientCG，请检查网络')
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 通用 JSON 拉取（带 AbortController 超时，失败抛中文错误）。
 * @param {string} url 完整请求地址
 * @param {number} timeoutMs 超时（ms）
 */
async function fetchJson(url, timeoutMs) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`ambientCG 请求失败（HTTP ${res.status}）`)
    return await res.json()
  } catch (err) {
    if (err.name === 'AbortError' || err.code === 'ABORT_ERR') {
      throw new Error('连接 ambientCG 超时，请检查网络后重试')
    }
    if (err instanceof Error && /fetch|network|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(String(err.cause || err.message))) {
      throw new Error('无法连接 ambientCG，请检查网络')
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}
