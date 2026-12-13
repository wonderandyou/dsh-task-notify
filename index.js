/**
 * dsh-task-notify —— Host 半
 *
 * 职责：
 *   1. 订阅 session 事件：turn/end（一轮回复结束）、job/settled（后台作业结算）
 *   2. 按配置过滤（耗时阈值 / 开关 / 去重）后放进通知队列
 *   3. 通过宿主自己的 webServer 暴露 /task-notify/pending 给页面拉取
 *
 * 为什么不直接在 Host 弹窗：Host 跑在 node 侧车进程（process.type 为空），
 * require('electron') / import('electron') 都拿不到 Electron API。
 * 真正的系统通知由渲染进程（client.js 的 Web Notification）弹。
 * 全程只用宿主机制：不起外部程序、不开独立服务。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = os.homedir()
const DIR = path.join(HOME, '.dsh', 'dsh-task-notify')
const LOG = path.join(DIR, 'notify.log')
const LOG_MAX = 256 * 1024
const QUEUE_MAX = 100

const DEFAULTS = {
  enabled: true,
  notifyTurns: true,
  notifyJobs: false,
  onlyWhenUnfocused: true,
  minSeconds: 8,
  sound: true,
  clickFocus: true,
  bodyMaxChars: 90,
}

let logBytes = 0

function ensureDir() {
  try {
    fs.mkdirSync(DIR, { recursive: true })
  } catch {
    /* 日志目录建不了也不影响通知 */
  }
}

function log(level, message) {
  try {
    ensureDir()
    if (logBytes === 0) {
      try { logBytes = fs.statSync(LOG).size } catch { logBytes = 0 }
    }
    if (logBytes > LOG_MAX) {
      try { fs.writeFileSync(LOG, '') } catch { /* ignore */ }
      logBytes = 0
    }
    const line = new Date().toISOString() + ' [' + level + '] ' + message + '\n'
    fs.appendFileSync(LOG, line)
    logBytes += Buffer.byteLength(line)
  } catch {
    /* 静默 */
  }
}

function eventText(message) {
  if (message === undefined || message === null) return ''
  const content = message?.content
  if (typeof content === 'string') return content.slice(0, 4000)
  if (!Array.isArray(content)) return typeof message?.text === 'string' ? message.text.slice(0, 4000) : ''
  const parts = []
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').slice(0, 4000)
}

function cleanBody(text, max) {
  let s = String(text ?? '')
  s = s.replace(/```[\s\S]*?```/g, ' ')
  s = s.replace(/`([^`]*)`/g, '$1')
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  s = s.replace(/^[ \t]*#{1,6}[ \t]*/gm, '')
  s = s.replace(/^[ \t]*[>*\-+][ \t]+/gm, '')
  s = s.replace(/[*_~|]+/g, ' ')
  s = s.replace(/\s+/g, ' ')
  s = s.trim()
  if (s === '') return ''
  if (s.length <= max) return s
  return s.slice(0, Math.max(1, max - 1)) + '…'
}

function durationText(ms) {
  const sec = Math.max(0, Math.round(ms / 1000))
  if (sec < 60) return sec + ' 秒'
  const min = Math.floor(sec / 60)
  const rest = sec % 60
  if (min < 60) return rest === 0 ? min + ' 分钟' : min + ' 分 ' + rest + ' 秒'
  return Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分'
}

function reasonTitle(reason) {
  const kind = String(reason?.kind ?? '')
  if (kind === 'aborted' || kind === 'cancel' || kind === 'cancelled') return '任务已取消'
  if (kind === 'error' || kind === 'failed' || kind === 'failure') return '任务出错'
  return '任务完成'
}

function jobStatusText(status) {
  const s = String(status ?? '')
  if (s === 'done' || s === 'success' || s === 'completed') return '完成'
  if (s === 'killed' || s === 'cancelled' || s === 'canceled' || s === 'aborted') return '已停止'
  if (s === 'failed' || s === 'error') return '失败'
  return s === '' ? '结束' : s
}

function writeJson(res, value, status = 200) {
  try {
    if (typeof res.writeHead === 'function') {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    } else {
      res.statusCode = status
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
    }
    res.end(JSON.stringify(value))
  } catch {
    /* 连接已断 */
  }
}

export function apply(ctx, config) {
  const cfg = { ...DEFAULTS, ...(config && typeof config === 'object' ? config : {}) }
  if (cfg.enabled !== true) {
    log('info', '插件已禁用（config.enabled=false）')
    return
  }

  /** 待页面拾取的通知；页面拿走后按 seq 游标丢弃 */
  const queue = []
  // 用毫秒当起点：宿主重启后游标只会往前走，不会倒退，页面不会卡在旧值上
  let seq = Date.now()
  /** sessionId -> { startedAt, lastText } */
  const turns = new Map()
  let lastNotifyAt = 0

  function enqueue(title, body) {
    seq += 1
    queue.push({
      id: seq,
      title,
      body,
      at: Date.now(),
      onlyWhenUnfocused: cfg.onlyWhenUnfocused === true,
      sound: cfg.sound !== false,
      clickFocus: cfg.clickFocus !== false,
    })
    if (queue.length > QUEUE_MAX) queue.splice(0, queue.length - QUEUE_MAX)
    log('info', '排队通知 #' + seq + '：' + title + ' | ' + String(body).slice(0, 100))
    return seq
  }

  // ------------------------------------------------------------- 路由 --
  ctx.inject(['webServer'], (webCtx) => {
    const server = webCtx?.webServer
    if (server === undefined || server === null || typeof server.register !== 'function') {
      log('warn', '宿主没有可用的 webServer，通知队列取不到')
      return
    }

    const pendingHandler = (req, res) => {
      let since = 0
      let init = false
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        since = Number(url.searchParams.get('since') ?? '0')
        init = url.searchParams.get('init') === '1'
      } catch { /* 用默认值 */ }
      if (!Number.isFinite(since) || since < 0) since = 0
      // init=1：页面第一次连上，只回游标，不补发历史，避免一打开就弹一堆旧通知
      if (init) {
        const ua = String(req?.headers?.['user-agent'] ?? '').slice(0, 40)
        log('info', '页面已接上通知通道（seq=' + seq + '，ua=' + ua + '）')
      }
      const items = init ? [] : queue.filter((item) => item.id > since)
      for (const item of items) {
        const idx = queue.indexOf(item)
        if (idx >= 0) queue.splice(idx, 1)
      }
      if (items.length > 0) log('info', '页面取走 ' + items.length + ' 条通知')
      writeJson(res, { seq, items })
    }

    const testHandler = (req, res) => {
      const id = enqueue('通知自测', '看到这条说明通知通道是通的。')
      // 自测消息不受「窗口在前台就不弹」限制，方便当场确认链路
      const item = queue.find((row) => row.id === id)
      if (item !== undefined) item.onlyWhenUnfocused = false
      writeJson(res, { ok: true, queued: id, seq })
    }

    try {
      ctx.effect(() => {
        const disposePending = server.register({ kind: 'exact', path: '/task-notify/pending', handler: pendingHandler })
        const disposeTest = server.register({ kind: 'exact', path: '/task-notify/test', handler: testHandler })
        log('info', '通知队列已挂上：/task-notify/pending')
        return () => {
          try { disposePending() } catch { /* ignore */ }
          try { disposeTest() } catch { /* ignore */ }
        }
      }, 'task-notify.route')
    } catch (error) {
      log('warn', '通知路由注册失败：' + String(error?.message ?? error))
    }
  })

  // ------------------------------------------------------------- 事件订阅 --
  ctx.on('session/event', (session, event) => {
    try {
      const type = event?.type
      if (type === undefined) return
      const sessionId = String(session?.id ?? '')
      if (sessionId === '') return

      if (type === 'turn/start') {
        turns.set(sessionId, { startedAt: Date.now(), lastText: '' })
        if (turns.size > 64) {
          const oldest = turns.keys().next()
          if (!oldest.done) turns.delete(oldest.value)
        }
        return
      }

      if (type === 'assistant/message') {
        const text = eventText(event.data?.message ?? event.data)
        if (text === '') return
        const prev = turns.get(sessionId)
        turns.set(sessionId, { startedAt: prev?.startedAt ?? Date.now(), lastText: text })
        return
      }

      if (type === 'job/settled') {
        if (cfg.notifyJobs !== true) return
        const data = event.data ?? {}
        const label = String(data.label ?? '').trim() || String(data.kind ?? '').trim() || '后台作业'
        const status = jobStatusText(data.status)
        const started = Number(data.startedAt)
        const finished = Number(data.finishedAt)
        const took = Number.isFinite(started) && Number.isFinite(finished) && finished > started
          ? durationText(finished - started)
          : ''
        const detail = cleanBody(data.detail, 60)
        const body = [label + '：' + status, took ? '用时 ' + took : '', detail].filter((x) => x !== '').join(' · ')
        const now = Date.now()
        if (now - lastNotifyAt < 1200) return
        lastNotifyAt = now
        enqueue('后台任务' + status, body)
        return
      }

      if (type === 'turn/end') {
        if (cfg.notifyTurns !== true) return
        const state = turns.get(sessionId)
        turns.delete(sessionId)
        const startedAt = state?.startedAt ?? 0
        const elapsed = startedAt > 0 ? Date.now() - startedAt : 0
        const minMs = Math.max(0, Number(cfg.minSeconds) || 0) * 1000
        if (minMs > 0 && elapsed > 0 && elapsed < minMs) {
          log('info', '跳过（本轮 ' + durationText(elapsed) + '，短于阈值）')
          return
        }
        const now = Date.now()
        if (now - lastNotifyAt < 1200) return
        lastNotifyAt = now
        const title = reasonTitle(event.data?.reason)
        const head = cleanBody(state?.lastText ?? '', Math.max(20, Number(cfg.bodyMaxChars) || 90))
        const tail = elapsed > 0 ? '用时 ' + durationText(elapsed) : ''
        enqueue(title, [head, tail].filter((x) => x !== '').join('\n'))
      }
    } catch (error) {
      log('warn', '事件处理失败：' + String(error?.message ?? error))
    }
  })

  log('info', '插件已加载：' + JSON.stringify(cfg))
}
