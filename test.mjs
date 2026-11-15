import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import gtpass from './model/gtpass.mjs'

let cfg = {}
try { cfg = JSON.parse(fs.readFileSync(new URL('./config/config.json', import.meta.url), 'utf8')) } catch {}

const session = {
  cookie: process.env.GT_COOKIE || cfg.cookie,
  deviceId: process.env.GT_DEVICE_ID || cfg.deviceId || randomBytes(8).toString('hex'),
  deviceFp: process.env.GT_DEVICE_FP || cfg.deviceFp,
  appVersion: cfg.appVersion || '2.40.1'
}

if (!session.cookie) {
  console.error('缺 cookie：设置 GT_COOKIE，或复制 config/config.example.json 为 config/config.json 再填')
  process.exit(1)
}

const r = await gtpass.pass(session, { attempts: Number(process.env.ATTEMPTS || 2) })
console.log(JSON.stringify(r, null, 1))
gtpass.closeServer()
process.exit(r.validate ? 0 : 1)