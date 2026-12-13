# dsh-task-notify

给 DeepSeek Harness（DSH）桌面端用的通知插件：**一轮任务跑完时，弹一条 Windows 系统通知**。

## 它能做什么

- 一轮回复结束（会话事件 `turn/end`）时弹系统通知
- 默认只在 DSH 窗口不在前台时弹，你正看着它就不打扰
- 默认本轮耗时不到 8 秒不弹，长任务才提醒
- 点通知把 DSH 窗口叫回前台
- 后台作业（后台命令 / 构建 / 下载）默认**不**通知，避免每条命令跑完都响一次

## 安装

DSH → 插件 → 添加插件 → 选这个目录，或者：

```
plugin_manager action=install_bundle target=<这个目录>
```

装完**关掉 DSH 窗口重新打开一次**（页面要加载插件的界面那半）。

## 配置

写在 `cordis.patch.yml` 这个插件行的 `config` 里：

| 键 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `notifyTurns` | `true` | 一轮结束是否通知 |
| `notifyJobs` | `false` | 后台作业结算是否通知 |
| `onlyWhenUnfocused` | `true` | 只在窗口不在前台时通知 |
| `minSeconds` | `8` | 耗时低于这个秒数的轮次不通知；`0` 表示每次都通知 |
| `sound` | `true` | 是否带提示音 |
| `clickFocus` | `true` | 点通知是否把窗口叫回前台 |
| `bodyMaxChars` | `90` | 通知正文最多几个字 |

改 `config` 后不用重启 DSH。

## 工作原理

- Host 半订阅会话事件，把该提醒的内容放进内存队列（seq 用毫秒起点，宿主重启不会让游标倒退）
- 页面（渲染进程）每 1.5 秒向宿主拉一次 `/task-notify/pending`，带 seq 游标
- 拉到新消息就用浏览器 `Notification` 弹系统通知

DSH 的 Host 跑在 Node 侧车进程里，拿不到 Electron 主进程的 `Notification` API，
所以弹窗放在页面这一侧做。

## 自测

宿主起来后打开：

```
http://127.0.0.1:<端口>/task-notify/test
```

会排一条不受"窗口在前台就不弹"限制的通知，用来确认链路。

## 限制

- 需要一次「关掉 DSH 窗口重新打开」才能让页面加载插件的界面代码
- Windows 开了「专注助手 / 勿扰」时，通知会被折进通知中心，不弹气泡
- 页面关掉就收不到；重启 DSH 后队列清空（不补发旧的）
- 日志在 `~/.dsh/dsh-task-notify/notify.log`，超过 256 KB 自动清空
- 不联网、不起独立服务、不启动任何外部程序
