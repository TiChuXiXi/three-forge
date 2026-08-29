// scripts/cdp-chat.mjs —— 进入编辑器 → 点击推荐 chip → 观察 chat 错误/成功提示
const wsGlobal = globalThis.WebSocket
const [, , port, outPath] = process.argv
const base = `http://127.0.0.1:${port}`
const t = await (await fetch(`${base}/json/new?about:blank`, { method: 'PUT' })).json()
const ws = new wsGlobal(t.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const mid = ++id
    pending.set(mid, { resolve, reject })
    ws.send(JSON.stringify({ id: mid, method, params }))
  })
}
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) p.reject(new Error(JSON.stringify(msg.error)))
    else p.resolve(msg.result)
  }
})
await new Promise((res) => ws.addEventListener('open', res))
await send('Page.enable'); await send('Runtime.enable')
await send('Page.navigate', { url: 'http://localhost:8787/' })
await new Promise((rr) => setTimeout(rr, 3000))
async function ev(x) { const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); return r.result ? r.result.value : undefined }

await ev(`(() => { const el=document.querySelector('.model-card'); if(el){el.click();return 1}return 0 })()`)
for (let i = 0; i < 24; i++) { if (await ev(`!!document.querySelector('.editor-view')`)) break; await new Promise((rr)=>setTimeout(rr,500)) }
console.log('editor:', await ev(`!!document.querySelector('.editor-view')`))

// 点击第一个推荐 chip
const chip = await ev(`(() => { const c=[...document.querySelectorAll('.chip')]; if(c.length){ c[0].click(); return c[0].textContent.trim(); } return null })()`)
console.log('chip:', chip)
// 等待 chat 往返
await new Promise((rr) => setTimeout(rr, 4000))
const state = await ev(`(() => { const b=document.body.innerText||''; return {
  status: b.includes('正在分析')||b.includes('执行中'),
  err: /配置 LLM|API Key|无法连接|失败|错误/.test(b),
  tail: b.split('\n').slice(-8).join(' | ') } })()`)
console.log('state:', JSON.stringify(state))
const shot = await send('Page.captureScreenshot', { format: 'png' })
;(await import('node:fs')).writeFileSync(outPath, Buffer.from(shot.data, 'base64'))
console.log('saved:', outPath)
process.exit(0)