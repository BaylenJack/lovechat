# ☕ 我们的客厅 (LoveChat)

> 一个像微信聊天界面一样的双人实时通信应用 —— 好友制、文字、语音条、图片、文件、语音通话。

[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933)](https://nodejs.org)
[![WebRTC](https://img.shields.io/badge/WebRTC-Audio%20%2FP2P-blue)](https://webrtc.org)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

<p align="center">
  <img src="screenshots/preview.svg" alt="我们的客厅 — 微信风格聊天界面" width="540" />
</p>

## ✨ 这是什么

为异地情侣 / 亲密伙伴设计的**极简双人聊天**：

- 🆔 **6 位数字 ID** —— 首次进入自动分配，凭设备身份认领，换页面也不会变
- 👫 **好友制** —— 输入对方 ID 加好友（请求 / 同意），在好友列表里点一下就能聊天，不用约同一个房间
- 💬 **微信风格 UI** —— 气泡消息流，输入区在最底部
- 🔔 **通知系统** —— 新消息与来电提醒：站内横幅 + 未读角标 + 标题计数 + 系统通知 + 提示音 / 铃声
- 📲 **后台推送（Web Push）** —— 页面关掉、切到别的应用、甚至锁屏也能收到消息与来电；点通知直达会话
- 🖼️ **自定义头像** —— 双方可见；没设置时使用 6 套预置默认头像（按 ID 稳定分配）
- 🌄 **聊天背景** —— 自定义背景图，仅自己可见
- 🌙 **动态** —— 图文动态 + 点赞，像两个人的朋友圈
- 🎤 **语音条** —— 按住说话、松开发送，上滑取消；进度条可点击拖动定位
- 📞 **语音通话** —— WebRTC 直连 + TURN 中继，穿透 NAT；接通后可缩小成悬浮小窗并随意拖动
- 🎚️ **通话降噪** —— 可按需开关的噪声抑制 / 回声消除 / 自动增益，通话中也能切换
- ⌨️ **下滑收键盘** —— 输入时向下拖动聊天区即收起输入法
- 📷 **图片消息** —— 客户端自动压缩（1200px / JPEG 0.82）
- 📎 **文件消息** —— HTTP 上传（不走 WebSocket，速度快 5×）
- 💾 **历史持久化** —— 服务端存消息 + 文件，重连不丢
- 🔌 **断线重连** —— 自动指数退避，凭 token 认领身份
- 📱 **手势锁定** —— 页面宽度固定，不会被双指缩放或左右拖动带偏

**和微信的区别**：完全自部署、开源、纯 P2P（语音通话）、无中间商、无审查、无云存储。
**和会议软件的区别**：没有视频墙、没有白板、没有参会者列表 —— 就是两个人聊天的样子。

## 🎬 截图

<p align="center">
  <img src="screenshots/preview.svg" alt="聊天界面与语音通话" width="540" />
</p>

预览由 SVG 生成 — 显示了文字气泡、语音条、图片消息、输入区、顶栏通话按钮等核心元素。

## 🚀 5 分钟部署

### 1. 克隆并安装

```bash
git clone https://github.com/BaylenJack/lovechat.git
cd lovechat
npm install
npm start
```

服务默认监听 **8080 端口**。浏览器打开 `http://localhost:8080/`，输入昵称进入，就会得到一个 6 位数字 ID。

### 2. 把对方加成好友

两个人都进入后，各自把界面左上角显示的数字 ID 告诉对方，在「输入对方 6 位 ID」里填上、点「添加」，
对方点「同意」即可出现在好友列表里。之后点好友就能聊天，**不需要约定任何房间名**。

### 3. 公网部署（推荐）

**最简方式 — Cloudflare Tunnel（不需要备案）**

```bash
# 1. 安装 cloudflared（你的电脑或服务器）
# 2. 登录
cloudflared tunnel login
# 3. 创建隧道
cloudflared tunnel create lovechat
# 4. 改 config.yml：
echo "
tunnel: <your-tunnel-id>
credentials-file: <your-tunnel-cred.json>
ingress:
  - hostname: chat.yourdomain.com
    service: http://127.0.0.1:8080
  - service: http_status:404
" > ~/.cloudflared/config.yml
# 5. 加 DNS 路由
cloudflared tunnel route dns lovechat chat.yourdomain.com
# 6. 启动隧道
cloudflared tunnel run lovechat
```

**自购 VPS**（最稳定）：一台 1 核 1GB 内存的轻量服务器够用，推荐**香港 / 日本**机房（延迟 < 100ms）。腾讯云轻量、香港轻量都行。

### 4. 语音通话需要 TURN（穿透 NAT）

手机在 4G/WiFi NAT 后时，P2P 直连会被防火墙拦。要配 TURN 中继：

```bash
# 安装 coturn（Linux）
sudo apt install coturn
# 配置见 deploy/coturn.conf
# 前端在 public/app.js 里改 iceServers 配置
```

## 📁 项目结构

```
lovechat/
├── src/
│   ├── server.js          # Node 服务端 — ws + HTTP, 用户 / 好友 / 会话 / 推送
│   └── push.js            # Web Push — VAPID 签发 + RFC8291 aes128gcm 加密
├── public/
│   ├── index.html         # 聊天界面 + 好友列表 + 通话界面
│   ├── style.css          # 暖色（奶油 + 珊瑚）设计系统
│   ├── app.js             # 前端逻辑（好友 / 消息 / 通知 / 录音 / WebRTC / 动态 / 推送）
│   ├── sw.js              # Service Worker — 接收推送、点通知回到会话
│   ├── manifest.json      # PWA 清单（可添加到主屏幕）
│   ├── icons/             # 应用图标（any / maskable）
│   └── avatars/           # 6 套预置默认头像 (SVG)
├── test/
│   └── e2e.test.mjs       # 端到端测试（自启服务，跑完自动清理）
├── deploy/
│   ├── systemd.service    # Linux 服务守护
│   └── coturn.conf        # TURN 服务器配置示例
├── docs/plans/            # 设计与实施计划
├── package.json
├── README.md
├── LICENSE
└── CONTRIBUTING.md
```

## ⚙️ 配置

通过环境变量覆盖（全部可选）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8080` | HTTP/WebSocket 端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_FILE` | `data/messages.json` | 用户 / 好友 / 会话存档路径 |
| `VAPID_FILE` | 与 `DATA_FILE` 同目录的 `vapid.json` | 后台推送的 VAPID 密钥，**首次启动自动生成**，请妥善备份 |
| `PUSH_SUBJECT` | `htyiybb.top` | VAPID 联系标识（`mailto:` 或域名） |
| `MAX_UPLOAD` | `10 MB` | 文件上传上限 |

> **后台推送必须走 HTTPS**。浏览器只在安全上下文（`https://` 或 `localhost`）开放 Service Worker 与 Push API；
> 用 `http://` + 域名访问时，设置里的「后台推送」会显示为不可用。

## 🧪 开发与测试

```bash
npm install
npm test          # 端到端测试: 自动在独立端口拉起服务, 用临时目录存档
npm start         # 启动服务
```

测试覆盖：
- ✅ 身份分配（6 位 ID）与同 token 重连
- ✅ 好友请求 / 同意 / 非法 ID 拒绝
- ✅ 会话消息双向投递、未读数、已读清零
- ✅ 非好友之间禁止发消息与发起通话
- ✅ 通话信令（invite / signal / answer）定向投递，不漏给第三方
- ✅ 动态发布与点赞
- ✅ 输入提示定向转发
- ✅ 默认头像资源可访问
- ✅ 后台推送：VAPID 公钥可用、PWA 资源可访问
- ✅ 后台推送：订阅写入存档、退订后移除
- ✅ 后台推送：载荷可被「浏览器侧」解密（RFC8291 aes128gcm 往返）
- ✅ 后台推送：非法订阅被忽略

## 🎨 设计原则

1. **隐私优先** —— 语音走 P2P，消息不经过任何云端（除自部署的服务端）
2. **极简** —— 只有两个人，只有聊天该有的功能，没有花哨
3. **暖色调** —— 奶油底 + 珊瑚 / 玫瑰 / 杏色点缀，年轻人用的暖色而不是深色控制台
4. **离线友好** —— 断网后重连、刷新页面，历史都不丢
5. **通知可靠** —— 前台有提示音，后台有系统推送，两条链路互不依赖

## 🛠️ 技术栈

- **后端**：Node 20+, `ws`（WebSocket）, 纯文件持久化（无数据库依赖）
- **前端**：零框架依赖（vanilla JS + Canvas-free UI），原生 WebRTC
- **传输**：WebSocket（消息 + 信令）+ HTTP/1.1（文件上传下载）
- **音频**：Opus via WebRTC, **P2P 直连优先**，失败时回退 TURN
- **通知**：站内横幅 + Notification API + WebAudio 合成提示音（无需音频素材）
- **后台推送**：自实现 VAPID（ES256 JWT）+ RFC8291 `aes128gcm` 载荷加密 + Service Worker
- **默认头像**：6 套 SVG，按用户 6 位 ID 哈希稳定分配

## 🤝 贡献

欢迎 PR！请先看 [CONTRIBUTING.md](CONTRIBUTING.md)。

特别欢迎：
- 🌐 国际化（i18n）翻译
- 🎨 主题（暗色 / 浅色 / 其它配色）
- 🔧 TURN 服务器自动化部署脚本
- 🐛 Bug 报告

## 📜 协议

[MIT License](LICENSE) — 你可以用它做任何事，包括商用。

## 🙏 致谢

设计灵感来自微信聊天界面。
技术选型参考了 [MiroTalk](https://github.com/miroslavpejic85/mirotalk) 的 WebRTC 架构。
金色主题来自配套的 [五子棋项目](https://github.com/BaylenJack/billiards-game)。

---

<p align="center">
  <sub>用 ❤️ 写给异地的人</sub>
</p>
