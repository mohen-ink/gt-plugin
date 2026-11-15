import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { buildLocalTrack } from './drag.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const GT_JS = path.join(ROOT, 'resources', 'gt.js')
const SALT = 'xV8v4Qu54lUKrEYFZkJhB8cuOh9Asafs'
const CREATE_URL = 'https://bbs-api.miyoushe.com/misc/wapi/createVerification?gids=2&is_high=false'
const VERIFY_URL = 'https://bbs-api.miyoushe.com/misc/wapi/verifyVerfication'

const config = {
  chromePath: process.env.CHROME_PATH || '',
  attempts: 3,
  cooldown: 25000,
  offset: 0,
  timeout: 25000,
  keepProfile: false
}

export function configure (patch = {}) {
  Object.assign(config, patch)
  config.chromePath = config.chromePath || findChrome()
  return config
}

function findChrome () {
  const candidates = process.platform === 'win32'
    ? [
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe')
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium']
  return candidates.find(p => p && fs.existsSync(p)) || ''
}

function sign (session, url, body = '') {
  const t = Math.round(Date.now() / 1000)
  const r = Math.floor(Math.random() * 900000 + 100000)
  const q = new URL(url).search.slice(1)
  const hash = createHash('md5').update(`salt=${SALT}&t=${t}&r=${r}&b=${body}&q=${q}`).digest('hex')
  return { t, r, hash }
}

function headersFor (session, url, body = '') {
  const { t, r, hash } = sign(session, url, body)
  const headers = {
    DS: `${t},${r},${hash}`,
    'x-rpc-app_version': session.appVersion || '2.40.1',
    'x-rpc-client_type': '5',
    'x-rpc-device_id': session.deviceId,
    'User-Agent': uaFor(session),
    Referer: 'https://webstatic.mihoyo.com/',
    'Content-Type': 'application/json'
  }
  headers['Cookie'] = session.cookie
  if (session.deviceFp) headers['x-rpc-device_fp'] = session.deviceFp
  return headers
}

function uaFor (session) {
  if (session.ua) return session.ua
  return `Mozilla/5.0 (Linux; Android 12; ${session.deviceId}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99.0.4844.73 Mobile Safari/537.36 miHoYoBBS/${session.appVersion || '2.40.1'}`
}

export async function createChallenge (session) {
  const res = await fetch(CREATE_URL, { headers: headersFor(session, CREATE_URL), signal: AbortSignal.timeout(config.timeout) })
  const json = await res.json()
  if (Number(json.retcode) !== 0 || !json.data?.gt || !json.data?.challenge) {
    throw new Error(`createVerification 失败: retcode=${json.retcode} ${json.message || ''}`)
  }
  return json.data
}

export async function submit (session, validate) {
  const body = JSON.stringify(validate)
  const res = await fetch(VERIFY_URL, {
    method: 'POST',
    headers: headersFor(session, VERIFY_URL, body),
    body,
    signal: AbortSignal.timeout(config.timeout)
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { ok: Number(json?.retcode) === 0, status: res.status, retcode: json?.retcode, message: json?.message, raw: text.slice(0, 500) }
}

const HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
<title>verify</title>
<style>html,body{margin:0;background:#fff}#captcha{padding:12px}#status{margin:12px;font:12px system-ui}</style>
</head>
<body>
<div id="captcha"></div><div id="status">loading</div>
<script src="/gt.js"></script>
<script>
var q = new URLSearchParams(location.search)
var st = document.getElementById('status')
function setStatus (t) { st.textContent = t }
if (!q.get('gt') || !q.get('challenge')) setStatus('missing params')
else if (typeof window.initGeetest !== 'function') setStatus('gt.js missing')
else window.initGeetest({
  gt: q.get('gt'), challenge: q.get('challenge'), new_captcha: 1, offline: 0, product: 'bind', width: '100%'
}, function (obj) {
  obj.appendTo('#captcha')
  obj.onReady(function () { setStatus('ready'); obj.verify() })
  obj.onSuccess(function () {
    var data = obj.getValidate() || {}
    setStatus('success')
    fetch('/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ validate: data }) }).catch(function () {})
  })
  obj.onFail(function () { setStatus('fail') })
  obj.onError(function (err) { setStatus('error:' + (err && err.msg || '')) })
})
</script>
</body>
</html>`

let server = null
let serverPort = 0
let lastValidate = null

function ensureServer () {
  if (server) return Promise.resolve(serverPort)
  return new Promise((resolve, reject) => {
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (req.method === 'POST' && url.pathname === '/report') {
        let body = ''
        for await (const chunk of req) body += chunk
        try { lastValidate = JSON.parse(body) } catch {}
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{"ok":true}')
        return
      }
      if (url.pathname === '/result') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify(lastValidate))
        return
      }
      if (url.pathname === '/gt.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(fs.readFileSync(GT_JS))
        return
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(HTML)
        return
      }
      res.writeHead(404)
      res.end('not found')
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      serverPort = server.address().port
      resolve(serverPort)
    })
  })
}

export function closeServer () {
  if (server) { server.close(); server = null; serverPort = 0 }
}

let sharedChecked = false
let sharedRenderer = null

async function getSharedRenderer () {
  if (sharedChecked) return sharedRenderer
  sharedChecked = true
  try {
    const mod = await import(new URL('../../../lib/renderer/loader.js', import.meta.url).href)
    const Renderer = mod.default || mod.Renderer
    const renderer = Renderer?.getRenderer?.('puppeteer') || Renderer?.get?.('puppeteer') || null
    if (!renderer) return null
    await renderer.browserInit?.()
    const browser = renderer.browser
    if (!browser || (browser.isConnected && !browser.isConnected())) return null
    sharedRenderer = renderer
    return renderer
  } catch {
    return null
  }
}

async function openSharedPage () {
  const renderer = await getSharedRenderer()
  if (!renderer?.browser) return null
  try { return await renderer.browser.newPage() } catch { return null }
}

async function attemptOnPage (page, session, challenge, index) {
  const url = `http://127.0.0.1:${serverPort}/?gt=${encodeURIComponent(challenge.gt)}&challenge=${encodeURIComponent(challenge.challenge)}`
  try { await page.setUserAgent(uaFor(session)) } catch {}
  try { await page.setViewport({ width: 420, height: 760, deviceScaleFactor: 1, isMobile: false }) } catch {}
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 })
  try { await page.bringToFront() } catch {}

  for (let i = 0; i < 30; i++) {
    await sleep(150)
    const clicked = await page.evaluate(`(() => {
      const t = document.querySelector('.geetest_radar_tip')
      if (!t) return false
      const r = t.getBoundingClientRect()
      t.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.x + r.width/2, clientY: r.y + r.height/2 }))
      return true
    })()`)
    if (clicked) break
  }

  let m = null
  for (let i = 0; i < 80; i++) {
    await sleep(200)
    const raw = await page.evaluate(MEASURE)
    if (!raw) continue
    const cur = JSON.parse(raw)
    if (cur.drawn) { m = cur; break }
  }
  if (!m) throw new Error('验证码控件未绘制完成')

  const distance = (m.notch - m.sliceMinX) * m.scale + config.offset
  const track = buildLocalTrack(distance, { startX: 0, y: 0, points: 52 + Math.floor(Math.random() * 16) })
  const x0 = m.btn.x
  const y0 = m.btn.y

  await page.mouse.move(x0, y0)
  await sleep(90 + Math.random() * 60)
  await page.mouse.down()
  let prev = 0
  for (const p of track) {
    const dt = p.t - prev
    if (dt > 0) await sleep(dt)
    prev = p.t
    await page.mouse.move(x0 + p.x, y0 + (Math.random() - 0.5) * 0.8)
  }
  await sleep(70 + Math.random() * 80)
  await page.mouse.up()

  let validate = null
  let status = ''
  for (let i = 0; i < 30; i++) {
    await sleep(300)
    status = await page.evaluate(`document.getElementById('status').textContent`).catch(() => '')
    const r = JSON.parse(await (await fetch(`http://127.0.0.1:${serverPort}/result`)).text() || 'null')
    if (r?.validate?.geetest_validate) { validate = r.validate; break }
  }
  return { validate, status, distance, points: track.length, index }
}

async function launchChrome (port) {
  const userDataDir = path.join(os.tmpdir(), 'gt-verify-' + Date.now())
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--disable-dev-shm-usage',
    '--lang=zh-CN',
    '--window-size=420,760',
    'about:blank'
  ]
  const child = spawn(config.chromePath, args, { stdio: 'ignore' })
  const cleanup = () => {
    try { child.kill() } catch {}
    if (!config.keepProfile) { try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch {} }
  }
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) return { child, cleanup } } catch {}
    await sleep(120)
  }
  cleanup()
  throw new Error('Chrome 启动失败，检查 CHROME_PATH')
}

async function connect (port) {
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  const ws = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let id = 0
  const pending = new Map()
  ws.onmessage = evt => {
    const msg = JSON.parse(evt.data)
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
  }
  const send = (method, params = {}) => new Promise(resolve => {
    const mid = ++id
    pending.set(mid, resolve)
    ws.send(JSON.stringify({ id: mid, method, params }))
  })
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    return r.result?.result?.value
  }
  return { ws, send, ev }
}

const MEASURE = `(() => {
  const bg = document.querySelector('.geetest_canvas_bg')
  const fb = document.querySelector('.geetest_canvas_fullbg')
  const sl = document.querySelector('.geetest_canvas_slice')
  const btn = document.querySelector('.geetest_slider_button')
  if (!bg || !fb || !sl || !btn) return null
  const W = bg.width, H = bg.height
  const A = bg.getContext('2d').getImageData(0, 0, W, H)
  const B = fb.getContext('2d').getImageData(0, 0, W, H)
  const S = sl.getContext('2d').getImageData(0, 0, sl.width, sl.height)
  const col = new Array(W).fill(0)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4
    const d = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i+1] - B.data[i+1]) + Math.abs(A.data[i+2] - B.data[i+2])
    if (d > 60) col[x]++
  }
  let notch = -1
  for (let x = 0; x < W; x++) if (col[x] >= 3) { notch = x; break }
  let minX = sl.width, opaque = 0
  for (let y = 0; y < sl.height; y++) for (let x = 0; x < sl.width; x++) {
    if (S.data[(y * sl.width + x) * 4 + 3] > 32) { opaque++; if (x < minX) minX = x }
  }
  const r = btn.getBoundingClientRect(), br = bg.getBoundingClientRect()
  return JSON.stringify({
    notch, sliceMinX: minX, opaque, scale: br.width / W,
    drawn: notch >= 0 && opaque > 300,
    btn: { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
})()`

async function solveInPage (send, ev, session) {
  for (let i = 0; i < 30; i++) {
    await sleep(150)
    const clicked = await ev(`(() => {
      const t = document.querySelector('.geetest_radar_tip')
      if (!t) return false
      const r = t.getBoundingClientRect()
      t.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.x + r.width/2, clientY: r.y + r.height/2 }))
      return true
    })()`)
    if (clicked) break
  }

  let m = null
  for (let i = 0; i < 80; i++) {
    await sleep(200)
    const raw = await ev(MEASURE)
    if (!raw) continue
    const cur = JSON.parse(raw)
    if (cur.drawn) { m = cur; break }
  }
  if (!m) throw new Error('验证码控件未绘制完成')

  const distance = (m.notch - m.sliceMinX) * m.scale + config.offset
  const track = buildLocalTrack(distance, { startX: 0, y: 0, points: 52 + Math.floor(Math.random() * 16) })
  const x0 = m.btn.x, y0 = m.btn.y

  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0, button: 'none' })
  await sleep(90 + Math.random() * 60)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 })
  let prev = 0
  for (const p of track) {
    const dt = p.t - prev
    if (dt > 0) await sleep(dt)
    prev = p.t
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: x0 + p.x,
      y: y0 + (Math.random() - 0.5) * 0.8,
      button: 'left',
      buttons: 1
    })
  }
  await sleep(70 + Math.random() * 80)
  const last = track[track.length - 1]
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x0 + last.x, y: y0, button: 'left', buttons: 0, clickCount: 1 })
  return { distance, points: track.length }
}

async function attempt (session, challenge, index) {
  const sharedPage = await openSharedPage()
  if (sharedPage) {
    try {
      return await attemptOnPage(sharedPage, session, challenge, index)
    } finally {
      try { await sharedPage.close() } catch {}
    }
  }
  if (!config.chromePath) throw new Error('没有可用浏览器：Yunzai 渲染器不可用，且未设置 CHROME_PATH')

  const port = 9600 + Math.floor(Math.random() * 300)
  const { cleanup } = await launchChrome(port)
  const { ws, send, ev } = await connect(port)
  try {
    await send('Page.enable')
    await send('Runtime.enable')
    try { await send('Emulation.setFocusEmulationEnabled', { enabled: true }) } catch {}
    try {
      await send('Emulation.setUserAgentOverride', {
        userAgent: uaFor(session),
        acceptLanguage: 'zh-CN',
        platform: 'Linux armv8l'
      })
    } catch {}
    const url = `http://127.0.0.1:${serverPort}/?gt=${encodeURIComponent(challenge.gt)}&challenge=${encodeURIComponent(challenge.challenge)}`
    await send('Page.navigate', { url })
    try { await send('Page.bringToFront') } catch {}
    const info = await solveInPage(send, ev, session)

    let validate = null
    let status = ''
    for (let i = 0; i < 30; i++) {
      await sleep(300)
      status = await ev(`document.getElementById('status').textContent`)
      const r = JSON.parse(await (await fetch(`http://127.0.0.1:${serverPort}/result`)).text() || 'null')
      if (r?.validate?.geetest_validate) { validate = r.validate; break }
    }
    return { validate, status, ...info, index }
  } finally {
    try { ws.close() } catch {}
    cleanup()
  }
}

export async function solve ({ gt, challenge, ua } = {}) {
  configure()
  if (!gt || !challenge) throw new Error('solve 需要 gt 和 challenge')
  await ensureServer()
  lastValidate = null
  const r = await attempt({ ua }, { gt, challenge }, 1)
  return r.validate
}

export async function pass (session, options = {}) {
  configure(options)
  await ensureServer()
  lastValidate = null

  let last = null
  for (let i = 1; i <= config.attempts; i++) {
    const challenge = await createChallenge(session)
    last = await attempt(session, challenge, i)
    if (last.validate) {
      const submitted = await submit(session, last.validate)
      return { validate: last.validate, submitted, attempts: i, distance: last.distance, status: last.status }
    }
    if (/forbidden|forbiden/i.test(last.status || '')) await sleep(config.cooldown)
  }
  return { validate: null, attempts: config.attempts, status: last?.status, distance: last?.distance }
}

export const gtpass = { configure, createChallenge, submit, pass, solve, closeServer }
export default gtpass