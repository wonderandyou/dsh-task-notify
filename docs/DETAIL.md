# 任务完成通知

## 它做什么

- 一轮回复结束（会话事件 `turn/end`）时，弹一条 Windows 系统通知
- 点通知会把 DSH 窗口叫回前台
- 后台作业结算（`job/settled`）默认**不**通知 —— 因为每条后台命令跑完都会响一次，太吵。真要开就把 `notifyJobs` 设 `true`

## 什么时候会弹

默认有三道门槛，避免一直被打扰：

| 条件 | 默认 | 说明 |
|---|---|---|
| `onlyWhenUnfocused` | `true` | 只在 DSH 窗口不在前台时弹；你正看着它就不弹 |
| `minSeconds` | `8` | 一轮耗时不到 8 秒不弹；长任务才提醒 |
| 去重 | 1.2 秒 | 同一瞬间的多条事件只弹一次 |

## 配置

写在 `cordis.patch.yml` 这个插件行的 `config` 里：

| 键 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `notifyTurns` | `true` | 一轮结束是否通知 |
| `notifyJobs` | `false` | 后台作业结算是否通知（默认关，避免每条后台命令都响） |
| `onlyWhenUnfocused` | `true` | 只在窗口不在前台时通知 |
| `minSeconds` | `8` | 耗时低于这个秒数的轮次不通知；设 `0` 表示每次都通知 |
| `sound` | `true` | 是否带提示音 |
| `clickFocus` | `true` | 点通知是否把窗口叫回前台 |
| `bodyMaxChars` | `90` | 通知正文最多几个字 |

## 工作原理

1. Host 半订阅会话事件，把该提醒的内容放进内存队列
2. 页面（渲染进程）每 1.5 秒向宿主拉一次 `/task-notify/pending`，带 seq 游标
3. 拉到新消息就用浏览器 `Notification` 弹系统通知

宿主那半跑在 Node 侧车进程里，拿不到 Electron 主进程 API，所以弹窗放在页面这一侧做。

## 限制

- 需要一次「关掉 DSH 窗口重新打开」才能让页面加载这个插件的界面代码（之后改动 config 不用重启）。
- Windows 开了「专注助手 / 勿扰」时，通知会被折进通知中心，不弹气泡。
- 页面关掉就收不到；重启 DSH 后队列会清空（不会补发旧的）。
- 日志在 `~/.dsh/dsh-task-notify/notify.log`，超过 256 KB 自动清空。
- 不联网、不起独立服务、不启动任何外部程序。
