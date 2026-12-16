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
- 🔔 **通知系统** —— 新消息与来电提醒：站内横幅 + 未读角标 + 标题计数 + 系统通知 + 提示音 / 铃声；**消息提示音与来电铃声分开设置**（各 3 种，点一下即试听）
- 📲 **后台推送（Web Push）** —— 页面关掉、切到别的应用、甚至锁屏也能收到消息与来电；点通知直达会话（通知开关一次管到底，不用再分开开两个）
- ✅ **已读 / 未读** —— 自己发的每条消息带「已读 / 未读」状态，对方一打开会话就实时翻转
- 🟢 **在线状态** —— 好友列表与聊天页显示「在线」或「x 分钟前在线」
- 🖼️ **自定义头像** —— 双方可见；没设置时使用 6 套预置默认头像（按 ID 稳定分配）
- 🌄 **聊天背景** —— 自定义背景图，仅自己可见
- 🌙 **朋友圈** —— 独立页面，图文 + 点赞 + **评论 / 回复**；发布时可选「全部好友 / 不给谁看 / 只给谁看」，服务端按好友关系和权限双重过滤
- 🎤 **语音条（微信风格）** —— 气泡宽度随时长变化、喇叭在左、时长在气泡外、未听有红点；播放时声波动画 + 底色进度
- 🗣️ **按住说话** —— 输入栏一键切成整条「按住 说话」，录音浮层带实时音量条、上滑取消、最后 10 秒倒计时
- 📞 **语音通话** —— WebRTC 直连 + TURN 中继，穿透 NAT；接通后可缩小成悬浮小窗并随意拖动
- 📮 **未接来电留言** —— 打过去不在线 / 无人接听 / 被拒 / 忙线时，聊天里自动记一条「未接来电」，同时弹出留言界面：录一段语音（最长 60 秒）直接挂在这条记录上发过去，对方看到的是一张「未接来电 + 留言」卡片，点开就能听
- 🎚️ **通话降噪** —— 开关就在通话界面左上角，呼叫 / 响铃 / 通话中随时切换，立即作用于音轨
- ⌨️ **下滑收键盘** —— 输入时向下拖动聊天区即收起输入法
- 📐 **iPhone 键盘适配** —— 键盘弹出时顶栏头像保持原位（跟随可见视口定位），消息区自动压缩、输入栏贴着键盘上沿
- 📷 **图片消息** —— 相册与拍照分开入口（拍照走独立 `capture` 输入，iPhone 也能直接拍）；客户端自动压缩
- 🖼️ **圆形头像 + 自动选区** —— 换头像时自动定位人脸 / 主体区域，可再拖动微调；选区本身就是圆形，所见即所得，裁剪后整张缩放不再二次截取
- 💾 **历史持久化** —— 服务端存消息 + 文件，重连不丢
- 🔌 **断线重连** —— 自动指数退避，凭 token 认领身份
- 📱 **手势锁定** —— 页面宽度固定，不会被双指缩放或左右拖动带偏（iOS 额外拦掉横向为主的拖动）
- 💻 **iPad / 桌面双栏** —— 宽度够时好友列表与聊天并排显示，不用来回切
- 🧭 **按钮收拢** —— 加好友折叠在右上角「+」里；语音通话 / 相册 / 拍照 / 文件 / 表情都收进输入栏的「+」；设置按「资料 / 通知 / 外观」分组
- ✨ **交互动效** —— 新消息入场回弹、已读状态翻转、在线小绿点呼吸、面板从底部升起；系统开启「减弱动态效果」时自动关闭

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
│   ├── sw.js              # Service Worker — 接收推送、弹通知、点通知回到会话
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
| `PUBLIC_HOST` | `chat.htyiybb.top` | 规范访问域名。**用 IP 或明文 http 访问时会 302 到 `https://<PUBLIC_HOST>`** |
| `MAX_UPLOAD` | `10 MB` | 文件上传上限 |
| `FILES_DIR` | `data/files` | 上传文件存放目录 |

### 手机上怎么访问、怎么开通知

通知、拍照、后台推送都要求**安全上下文**（`https://`）。服务端已经做了兜底：用 `http://IP:端口` 打开会自动跳到
`https://<PUBLIC_HOST>`，所以只要记住域名即可。

1. 手机浏览器打开 `https://<PUBLIC_HOST>/`（设置页「访问地址」里可以一键复制）。
2. 进入「设置 → 消息与来电通知」打开开关，浏览器弹窗选**允许**（后台推送会一并开启）。
3. **iPhone / iPad**：Safari 底部「分享」→「添加到主屏幕」，之后**从主屏幕图标打开**才有推送（需 iOS 16.4+）。
4. 安卓 / Edge / Chrome：允许通知后直接退到后台即可。
5. 若系统里把浏览器通知关了，去手机「设置 → 通知」里给浏览器打开。

## 🔐 端到端加密

聊天内容在**发送前**就已在本机加密，服务器只转发和保存密文，没有解密密钥。

- **协议**：参照 Signal Protocol —— X3DH 密钥协商 + Double Ratchet 双棘轮。每条消息一把独立的一次性 AES-256-GCM 密钥；对称棘轮提供前向保密，DH 棘轮提供泄露后的自动恢复；消息头作为附加认证数据（AAD），任何篡改都会解密失败。
- **原语**：X25519（老浏览器回退 P-256 ECDH）、ECDSA-P256 预密钥签名、HKDF-SHA256、HMAC-SHA256、AES-256-GCM。随机数来自 `crypto.getRandomValues`。
- **密钥**：身份私钥与会话棘轮状态只存在浏览器 IndexedDB，永不上传。服务器公钥目录（`store.e2ee`）只保存公钥。
- **媒体**：语音、图片、文件先用随机 AES-256-GCM 密钥加密再上传，密钥只放在密文消息里；服务器看到的是加密文件和密文 URL。
- **安全码**：聊天页右上角的锁按钮可查看与当前好友的安全码（双方身份公钥的哈希指纹）。通过电话等其它渠道核对一致，即可排除服务器冒充。设置里的「本机加密指纹」只属于当前设备。
- **密钥备份**：加密面板里可导出/导入口令加密的备份文件（PBKDF2 250000 轮 + AES-GCM）。清除浏览器数据或换设备前务必导出；丢失后旧消息无法解开。
- **解密后的消息**只留在本机 `localStorage`（棘轮无法倒退，刷新后靠它显示历史），这一点与主流加密聊天软件一致；服务器和传输链路始终只有密文。

**边界，请知悉**：

1. 旧版本留下的历史消息没有加密（界面上不带锁标识），只有升级后新发的消息受保护。
2. WebRTC 语音通话走浏览器自带的 DTLS-SRTP 加密，但不经过这里的双棘轮，不属于本方案的端到端加密范围。
3. 网页由服务器下发 JavaScript：如果服务器本身被恶意替换了前端代码，仍能绕过客户端加密。这是所有纯 Web E2EE 的共同限制；真正要对抗这种攻击，需要独立审计的客户端或硬件隔离环境。
4. 安全码必须**带外核对**（电话、当面）。不核对就无法排除服务器中途换公钥的中间人攻击。

新增测试：`npm test` 会在 33 项里跑加密往返、乱序补解、重复投递、篡改拒绝、前向保密、安全码一致、备份恢复、媒体字节加密等用例。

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
- ✅ 未接来电留言：`callMiss` 记一条未接来电（3 分钟内重复打不通只留一条），`callNote` 把留言挂到最近那条未接来电上并实时同步给双方；非好友 / 非法文件地址被拒绝，留言时长封顶 60 秒
- ✅ 动态发布与点赞
- ✅ 输入提示定向转发
- ✅ 默认头像资源可访问
- ✅ 后台推送：VAPID 公钥可用、PWA 资源可访问
- ✅ 后台推送：订阅写入存档、退订后移除
- ✅ 后台推送：载荷可被「浏览器侧」解密（RFC8291 aes128gcm 往返）
- ✅ 后台推送：非法订阅被忽略
- ✅ HTTPS：IP / 明文 http 访问被 302 到规范域名，规范站点正常放行，本机自测不受影响
- ✅ `/api/info` 返回规范访问地址
- ✅ 朋友圈：默认全部好友可见，`scope=exclude`（不给谁看）/ `scope=include`（只给谁看），非好友一律看不到
- ✅ 朋友圈：点赞、删除（只能删自己的）、作者多端同步
- ✅ 朋友圈评论：评论 / 回复实时同步；评论本人和动态作者都能删；看不到该动态的人无法评论，也无法被回复
- ✅ 语音时长：以解码出的真实长度为准（iOS 的 MediaRecorder 容器时长不可信），接收端显示自动纠正
- ✅ 旧版按会话隔离的「动态」自动迁移到朋友圈，可见范围保持原样（只给原会话里的另一个人）
- ✅ 上传文件按文件头给真实类型（语音不再回 `octet-stream`），并支持 `Range` / `206`（iOS 播放的前提）
- ✅ 已读回执：对方打开会话后收到 `readReceipt`，`chatOpened` 带 `peerReadAt`
- ✅ 在线状态：好友项带 `lastSeen`，下线后刷新

## 🎨 设计原则

1. **隐私优先** —— 语音走 P2P，消息不经过任何云端（除自部署的服务端）
2. **极简** —— 只有两个人，只有聊天该有的功能，没有花哨
3. **暖中性底 + 单一强调色** —— 奶油底配一个珊瑚色，渐变与发光都收着用，靠留白和字号建立层级
4. **离线友好** —— 断网后重连、刷新页面，历史都不丢
5. **通知可靠** —— 前台有提示音，后台有系统推送，两条链路互不依赖

## 🛠️ 服务器优化（可选）

`deploy/11-optimize-server.sh` 会做三件事，每一步都有备份、可回滚：

1. **systemd**：`lovechat` 从 root 改为 `ubuntu` 运行；只监听 `127.0.0.1`（外部一律走 Caddy）；
   加 `MemoryMax=768M`、`LimitNOFILE=8192`、`ProtectSystem=strict` + `ReadWritePaths=/opt/lovechat/data` 沙箱、崩溃循环保护。
2. **Caddy**：给 `chat` 站点加 `encode zstd gzip`（JS / CSS / HTML 省 60%~70% 流量）、HSTS 等安全响应头、
   `request_body max_size 12MB`（上传上限与 Node 侧对齐）。
3. **journald**：`SystemMaxUse=300M`，并清理历史日志。

```bash
sudo bash deploy/11-optimize-server.sh
```

## 🛠️ 技术栈

- **后端**：Node 20+, `ws`（WebSocket）, 纯文件持久化（无数据库依赖）
- **前端**：零框架依赖（vanilla JS + Canvas-free UI），原生 WebRTC
- **传输**：WebSocket（消息 + 信令）+ HTTP/1.1（文件上传下载）
- **音频**：Opus via WebRTC, **P2P 直连优先**，失败时回退 TURN
- **通知**：站内横幅 + Notification API + WebAudio 合成提示音（无需音频素材）
- **后台推送**：自实现 VAPID（ES256 JWT）+ RFC8291 `aes128gcm` 载荷加密 + Service Worker
- **默认头像**：6 套 SVG，按用户 6 位 ID 哈希稳定分配
- **端到端加密**：X3DH + Double Ratchet + AES-256-GCM，密钥仅存本机，服务器只见密文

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
