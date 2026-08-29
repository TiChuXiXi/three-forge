// scripts/cdp-shot.mjs —— CDP 注入点击 + 诊断 + 截图
const wsGlobal = globalThis.WebSocket
const [, , port, outPath, selector] = process.argv
const base = `http://127.0.0.1:${port}`

const r = await fetch(`${base}/json/new?about:blank`, { method: 'PUT' })
const t = await r.json()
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

async function ev(expr) {
  const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  return res.result ? res.result.value : undefined
}

const hasCard = await ev(`!!document.querySelector('${selector}')`)
console.log('hasCard:', hasCard)
await ev(`(() => { const el=document.querySelector('${selector}'); if(el){ el.click(); return 'ok'; } return 'none'; })()`)
console.log('clicked')
await new Promise((rr) => setTimeout(rr, 1000))

// 轮询编辑视图是否出现
let appeared = false
for (let i = 0; i < 20; i++) {
  const has = await ev(`!!document.querySelector('.editor-view')`)
  if (has) { appeared = true; break }
  await new Promise((rr) => setTimeout(rr, 500))
}
console.log('editorView appeared:', appeared)

// 诊断：捕捉 console 错误/异常
const probe = await ev(`(() => { const b=document.querySelector('.editor-view'); return {
  editor: !!b, modelsBtn: !!document.querySelector('.model-card'),
  bodyText: (document.body.innerText||'').slice(0,400) } })()`)
console.log('probe:', JSON.stringify(probe))

await new Promise((rr) => setTimeout(rr, 1500))
const shot = await send('Page.captureScreenshot', { format: 'png' })
const fs = await import('node:fs')
fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'))
console.log('saved:', outPath)
process.exit(0)