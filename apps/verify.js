import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import gtpass from '../model/gtpass.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const CONFIG_PATH = path.join(ROOT, 'config', 'config.json')
const EXAMPLE_PATH = path.join(ROOT, 'config', 'config.example.json')
const Base = typeof plugin === 'undefined' ? class {} : plugin
const RETCODES = [1034, 5003, 10035]

let queue = Promise.resolve()
function serialize (fn) {
  const run = queue.then(fn, fn)
  queue = run.then(() => {}, () => {})
  return run
}

function safeLog (err) {
  try {
    if (typeof logger !== 'undefined' && logger?.error) logger.error(`[GT-Plugin] ${err?.stack || err}`)
  } catch {}
}

function readConfig () {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) } catch {}
  try { return JSON.parse(fs.readFileSync(EXAMPLE_PATH, 'utf8')) } catch { return {} }
}

function patchUrls (mysApi) {
  const orig = mysApi.urlMap.bind(mysApi)
  mysApi.urlMap = (data = {}) => ({
    ...orig(data),
    createVerification: {
      url: 'https://bbs-api.miyoushe.com/misc/wapi/createVerification',
      query: 'gids=2&is_high=false'
    },
    verifyVerification: {
      url: 'https://bbs-api.miyoushe.com/misc/wapi/verifyVerfication',
      body: data
    }
  })
}

function ensureDeviceId (cfg) {
  if (cfg.deviceId) return cfg.deviceId
  cfg.deviceId = randomBytes(8).toString('hex')
  try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2)) } catch {}
  return cfg.deviceId
}

async function findCookie (e, cfg) {
  const sources = []
  try {
    const noteUser = await e.runtime?.NoteUser?.create?.(e.user_id)
    if (noteUser) {
      sources.push(['noteUser.ck', noteUser.ck])
      let mys = noteUser.getMysUser?.()
      if (mys && typeof mys.then === 'function') mys = await mys
      mys = mys || {}
      sources.push(['mysUser.ck', mys.ck], ['mysUser.cookie', mys.cookie])
      const users = noteUser.mysUsers
      if (users && typeof users === 'object') {
        for (const key of Object.keys(users)) {
          sources.push([`mysUsers.${key}.ck`, users[key]?.ck])
          sources.push([`mysUsers.${key}.cookie`, users[key]?.cookie])
        }
      }
    }
  } catch (err) {
    safeLog(err)
  }
  sources.push(['config.cookie', cfg.cookie])

  const hit = sources.find(([, v]) => typeof v === 'string' && v.length > 10)
  if (hit) {
    try { if (typeof logger !== 'undefined' && logger?.mark) logger.mark(`[GT-Plugin] cookie 来源: ${hit[0]}`) } catch {}
  }
  return hit ? hit[1] : ''
}

async function resolveSession (e, cfg) {
  const cookie = await findCookie(e, cfg)
  if (!cookie) {
    throw new Error('请先绑定米游社账号，再发这个指令')
  }
  return {
    cookie,
    deviceId: ensureDeviceId(cfg),
    deviceFp: cfg.deviceFp,
    appVersion: cfg.appVersion || '2.40.1'
  }
}

export class GTVerify extends Base {
  constructor () {
    super({
      name: 'GT-Plugin',
      dsc: '米游社自动验证',
      event: 'message',
      priority: 10,
      rule: [
        { reg: '^#米游社验证$', fnc: 'run' },
        { reg: '^#米游社验证状态$', fnc: 'status' }
      ],
      handler: [
        { key: 'mys.req.err', fnc: 'mysReqErrHandler' }
      ]
    })
    this.last = null
  }

  async run (e) {
    const cfg = readConfig()
    let session
    try { session = await resolveSession(e, cfg) } catch (err) { return e.reply(err.message) }

    let r
    try {
      r = await serialize(() => gtpass.pass(session, { attempts: cfg.attempts, offset: cfg.offset }))
    } catch (err) {
      safeLog(err)
      return e.reply('验证服务暂时不可用，请稍后再试')
    }

    this.last = r
    if (!r.validate) {
      safeLog(new Error(`validate 未获取: ${r.status}`))
      return e.reply('这次没有通过，稍后再试试')
    }
    if (!r.submitted?.ok) {
      safeLog(new Error(`提交失败: ${JSON.stringify(r.submitted)}`))
      return e.reply('验证通过了，但提交没成功，稍后再试')
    }
    return e.reply('米游社验证成功')
  }

  async status (e) {
    if (!this.last) return e.reply('还没有验证记录')
    return e.reply(this.last.validate ? '上次验证成功' : '上次没有通过')
  }

  async mysReqErrHandler (e, options) {
    const { mysApi, type, data } = options || {}
    if (!RETCODES.includes(Number(options?.res?.retcode)) || !mysApi) return

    if (e.isVerify) return await mysApi.getData(type, data)

    const cfg = readConfig()
    const attempts = Math.max(1, Number(cfg.attempts || 3))
    try { patchUrls(mysApi) } catch { return options.res }

    for (let i = 0; i < attempts; i++) {
      const create = await mysApi.getData('createVerification')
      const c = create?.data || create
      if (!c?.gt || !c?.challenge) return options.res

      const validate = await serialize(() => gtpass.solve({ gt: c.gt, challenge: c.challenge, ua: c.ua }))
      if (!validate) continue

      const sub = await mysApi.getData('verifyVerification', validate)
      if (Number(sub?.retcode ?? 0) !== 0) return options.res

      e.isVerify = true
      return await mysApi.getData(type, data)
    }

    return options.res
  }
}