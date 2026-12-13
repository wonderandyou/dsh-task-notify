/**
 * dsh-task-notify —— Client 半
 *
 * 页面这边只做两件事：
 *   1. 每 1.5 秒去宿主拉一次通知队列（/task-notify/pending），带 seq 游标
 *   2. 有新的就用 Web Notification 弹一条 Windows 系统通知
 *
 * 不注册界面元素、不写 DOM、不动宿主的样式。
 */

window.__ModuleLoader__.load({
  id: 'dsh-task-notify',
  factory() {
    return {
      apply(ctx) {
        if (typeof window === 'undefined' || typeof fetch !== 'function') return

        let since = 0
        let inited = false
        let busy = false
        let asked = false

        const askPermission = () => {
          try {
            if (typeof Notification === 'undefined') return
            if (Notification.permission === 'granted' || Notification.permission === 'denied') return
            if (asked || typeof Notification.requestPermission !== 'function') return
            asked = true
            const pending = Notification.requestPermission()
            if (pending && typeof pending.catch === 'function') pending.catch(() => {})
          } catch {
            /* 权限问不了就拉倒，构造时再兜底 */
          }
        }

        const pageHasFocus = () => {
          try {
            if (typeof document.hasFocus === 'function') return document.hasFocus()
            return document.visibilityState === 'visible'
          } catch {
            return false
          }
        }

        const show = (item) => {
          try {
            if (typeof Notification === 'undefined') return
            if (Notification.permission === 'denied') return
            if (item && item.onlyWhenUnfocused === true && pageHasFocus()) return
            askPermission()
            const note = new Notification(String(item.title || '任务完成'), {
              body: String(item.body || ''),
              silent: item.sound === false,
            })
            note.onclick = () => {
              try { window.focus() } catch { /* ignore */ }
              try { note.close() } catch { /* ignore */ }
            }
          } catch {
            /* 弹不出来就算了，别把页面搞坏 */
          }
        }

        const poll = async () => {
          if (busy) return
          busy = true
          try {
            const query = '/task-notify/pending?since=' + encodeURIComponent(String(since)) + (inited ? '' : '&init=1')
            const response = await fetch(query, {
              headers: { accept: 'application/json' },
              cache: 'no-store',
            })
            if (!response || !response.ok) return
            const data = await response.json()
            if (!data || typeof data !== 'object') return
            inited = true
            const next = Number(data.seq)
            if (Number.isFinite(next)) {
              // 宿主重启过时 seq 会从头开始，游标跟着回退，别卡在旧值上
              if (next < since) since = next
              else if (next > since) since = next
            }
            if (Array.isArray(data.items)) {
              for (const item of data.items) show(item)
            }
          } catch {
            /* 网络抖一下没关系，下一轮再试 */
          } finally {
            busy = false
          }
        }

        ctx.effect(() => {
          const timer = setInterval(() => { void poll() }, 1500)
          void poll()
          return () => {
            try { clearInterval(timer) } catch { /* ignore */ }
          }
        }, 'task-notify.poll')
      },
    }
  },
})
