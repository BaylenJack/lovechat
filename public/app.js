/* lovechat — 前端逻辑(好友制)
 *
 * 结构:
 *   1. 图标 / 小工具 / 手势锁定
 *   2. 状态与常量
 *   3. WebSocket 连接与消息分发
 *   4. 好友列表 / 会话 / 消息渲染(含已读状态)
 *   5. 语音播放
 *   6. 通知与提示音
 *   7. 录音(按住说话)
 *   8. 通话(WebRTC + 小窗 + 降噪)
 *   9. 输入栏 / 面板 / 上传
 *   10. 头像裁剪
 *   11. 后台推送
 *   12. 设置 / 动态 / 入口
 */
'use strict';

const $ = (id) => document.getElementById(id);

// ================= 1. 图标 / 小工具 =================
const ICON = {
  file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3.5H7.5A1.5 1.5 0 0 0 6 5v14a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 18 19V7.5z"/><path d="M14 3.5V7a1 1 0 0 0 1 1h3"/></svg>',
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7.3-4.5-7.3-9.3A4.2 4.2 0 0 1 12 7.6a4.2 4.2 0 0 1 7.3 3.1C19.3 15.5 12 20 12 20z"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5.2" y="10.4" width="13.6" height="9.4" rx="2.2"/><path d="M8.4 10.4V8a3.6 3.6 0 0 1 7.2 0v2.4"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.6 9.6 17 19 7.6"/></svg>',
  comment: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12.4c0 3.9-3.6 7-8 7a9 9 0 0 1-2.6-.4L5.2 20.6l1-3.3A6.6 6.6 0 0 1 4 12.4c0-3.9 3.6-7 8-7s8 3.1 8 7z"/></svg>',
  // 语音条: 小喇叭 + 两道声波(播放时第二道会动)
  wave: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.6 9.6h2.9l4.3-3.5v11.8l-4.3-3.5H4.6z" fill="currentColor" stroke="none"/><path class="w1" d="M15.4 9.3a3.8 3.8 0 0 1 0 5.4"/><path class="w2" d="M18.2 6.8a7.2 7.2 0 0 1 0 10.4"/></svg>',
};

const clampNum = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

// 本地存储读写: 存档损坏(比如手改过)不应该让整个脚本挂掉
const store = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* 隐私模式等: 忽略 */ }
  },
  del(key) {
    try { localStorage.removeItem(key); } catch { /* 忽略 */ }
  },
  json(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
  },
};

let toastTimer = null;
function toast(msg, ms = 2000) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

function fmtTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// 「x 分钟前在线」
function fmtLastSeen(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60 * 1000) return '刚刚在线';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前在线`;
  if (diff < 86400 * 1000) return `${Math.floor(diff / 3600000)} 小时前在线`;
  return `${Math.floor(diff / 86400000)} 天前在线`;
}

// ================= 手势锁定 =================
// 目标: 页面不横向漂移、不被双指/双击缩放放大; 纵向滚动与输入照常
(function lockViewport() {
  const canScrollX = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const ox = getComputedStyle(n).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    return false;
  };

  let sx = 0;
  let sy = 0;

  document.addEventListener('touchstart', (e) => {
    if (e.touches && e.touches.length > 1) { e.preventDefault(); return; }
    const t = e.touches && e.touches[0];
    if (!t) return;
    sx = t.clientX;
    sy = t.clientY;
  }, { passive: false });

  document.addEventListener('touchmove', (e) => {
    if (!e.touches) return;
    if (e.touches.length > 1) { e.preventDefault(); return; }
    // iOS: 横向为主的拖动一律拦掉, 否则整页会跟着左右橡皮筋晃动
    const t = e.touches[0];
    const dx = Math.abs(t.clientX - sx);
    const dy = Math.abs(t.clientY - sy);
    if (dx > dy && dx > 6 && !canScrollX(e.target)) e.preventDefault();
  }, { passive: false });

  // iOS Safari 的捏合手势
  ['gesturestart', 'gesturechange', 'gestureend'].forEach((t) => {
    document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
  });

  // 横向位移一律归零, 纵向位置保留
  const resetX = () => {
    if (window.scrollX !== 0) window.scrollTo(0, window.scrollY);
    if (document.documentElement.scrollLeft) document.documentElement.scrollLeft = 0;
    if (document.body.scrollLeft) document.body.scrollLeft = 0;
  };
  window.addEventListener('scroll', resetX, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(resetX, 260), { passive: true });

  // 视觉视口被系统放大时(如辅助功能), 回正到 1 倍
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      if (window.visualViewport.scale > 1.02) resetX();
    }, { passive: true });
  }
})();

// ================= 2. 状态与常量 =================
const KEY = {
  token: 'lovechat.token',
  name: 'lovechat.name',
  bg: 'lovechat.bg',
  notify: 'lovechat.notify',
  noise: 'lovechat.noise',
  push: 'lovechat.push',
  mini: 'lovechat.callmini',
  voiceMode: 'lovechat.voicemode',
  voiceRead: 'lovechat.voiceread',
  msgSound: 'lovechat.sound.msg',
  callSound: 'lovechat.sound.call',
};

function getToken() {
  let t = store.get(KEY.token);
  if (!t || !/^[A-Za-z0-9_-]{8,64}$/.test(t)) {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    t = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
    store.set(KEY.token, t);
  }
  return t;
}
const TOKEN = getToken();

let ws = null;
let me = null;            // { id, name, avatar }
let friends = [];         // [{ id, name, avatar, online, lastSeen, unread, last }]
let requests = [];        // [{ id, name, avatar, at }]
let peer = null;          // 当前会话对象 { id, name, avatar, online, lastSeen }
let activePeerId = '';    // 当前打开的会话对象 id
let messages = [];
let moments = [];         // 朋友圈时间线(服务端已按权限过滤, 最新在前)
let momentImages = [];    // 发布器里已上传的图片
let composeScope = 'all'; // all | exclude | include
let composeIds = new Set(); // 发布器里勾选的好友 id
let commentTarget = null;    // 正在评论哪条: { id, replyTo, replyToName }
let peerReadAt = 0;       // 对方读到的时间戳: 我的消息 at <= peerReadAt 即「已读」
const people = {};        // id -> { id, name, avatar } 资料缓存
const renderedIds = new Set(); // 当前会话已渲染的消息 id, 防重复

// 端到端加密: 密钥只在设备本地, 服务器只有公钥和密文
const e2ee = {
  ready: false,        // 身份密钥是否就绪
  error: '',           // 不支持时的提示
  bundles: {},         // peerId -> 公钥包(从服务器取的)
  sessions: new Set(), // 已建立会话的 peerId
  busy: new Set(),     // 正在建立会话, 防并发重复协商
  pendingInit: {},     // peerId -> X3DH 首条消息要带的 init 头
  enc: null,           // LCCrypto 实例
  plainCache: new Map(), // 消息 id -> 已解开的明文(棘轮不可倒退, 历史重开只能查缓存)
  bundlePromises: new Map(), // peerId -> 正在拉取公钥包的 Promise
  chain: Promise.resolve(), // 串行化解密, 防止并发打乱棘轮序号
};
// 棘轮只能前进, 刷新页面后没法倒退回旧密钥; 解密过的消息只在本地留一份明文,
// 跟所有端到端加密聊天软件一样: 服务器与传输链路始终只有密文。
const PLAIN_CACHE_KEY = 'lovechat.e2ee.plain';
const PLAIN_CACHE_MAX = 800;
function e2eeRememberPlain(m) {
  if (!m || !m.id) return m;
  e2ee.plainCache.set(m.id, m);
  const all = store.json(PLAIN_CACHE_KEY, {});
  all[m.id] = m;
  const keys = Object.keys(all);
  if (keys.length > PLAIN_CACHE_MAX) for (const k of keys.slice(0, keys.length - PLAIN_CACHE_MAX)) delete all[k];
  store.set(PLAIN_CACHE_KEY, JSON.stringify(all));
  return m;
}

let reconnectAttempt = 0;
let reconnectTimer = null;
let manualClose = false;
let typingStatusTimer = null;
let pingTimer = null;

// 通话状态
let callState = 'idle';   // idle | calling | ringing | talking | reconnecting
let callPeer = null;      // { id, name, avatar }
let pc = null;
let localStream = null;
let remoteAudio = null;
let callStartTime = 0;
let callTimerRaf = null;
let pendingOffer = null;
let pendingIce = [];
let iceRestartCount = 0;
let muted = false;
let speakerOn = false;
let callRingTimer = null; // 呼叫超时: 响太久没人接就当未接来电
const CALL_RING_TIMEOUT = 40000;

// 未接来电留言: 通话没接通时弹出, 录一段语音挂在「未接来电」上发过去
const NOTE_REASON_TEXT = {
  offline: '对方不在线',
  noanswer: '对方无人接听',
  rejected: '对方拒绝了通话',
  busy: '对方忙线中',
};
const noteState = {
  open: false,
  peerId: '',
  reason: 'noanswer',
  recording: false,
  mr: null,
  stream: null,
  chunks: [],
  start: 0,
  raf: 0,
  meterRaf: 0,
  ctx: null,
  analyser: null,
};
// 通话降噪(默认开启, 用户可关)
let noiseOn = store.get(KEY.noise) !== '0';
// 后台推送
const pushApi = {
  supported: 'serviceWorker' in navigator && 'PushManager' in window && window.isSecureContext,
  reg: null,
  sub: null,
};

// ---------- 头像 ----------
function remember(p) {
  if (!p || !p.id) return;
  const clean = {};
  for (const k of Object.keys(p)) if (p[k] !== undefined && p[k] !== null) clean[k] = p[k];
  people[p.id] = { ...(people[p.id] || {}), ...clean };
  // 资料缓存只保留最近用到的人, 避免长时间运行后无限增长
  const ids = Object.keys(people);
  if (ids.length > 400) for (const id of ids.slice(0, ids.length - 300)) delete people[id];
}

// 默认头像: 按 6 位 ID 稳定分配到 6 套预置头像之一
function defaultAvatar(id) {
  const s = String(id || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return `/avatars/av${(h % 6) + 1}.svg`;
}

const avatarSrc = (id, url) => (url && /^\/api\/file\/[\w.-]+$/.test(url) ? url : defaultAvatar(id));

// 把头像画进元素: 有自定义图用图, 否则用预置默认头像
function paintAvatar(el, id, url) {
  if (!el) return;
  el.innerHTML = '';
  const img = document.createElement('img');
  img.src = avatarSrc(id, url);
  img.alt = '';
  img.decoding = 'async';
  el.appendChild(img);
  el.classList.add('has-img');
}

const nameOf = (id, fallback) => people[id]?.name || fallback || '对方';
const avatarOf = (id) => people[id]?.avatar || '';

// ================= 2b. 端到端加密 =================
// 加密模块的实例挂在 window.LCCrypto, 密钥存 IndexedDB; 这一层只负责协议编排。
async function e2eeInit() {
  if (!window.LCCrypto || !window.LCCrypto.supported) {
    e2ee.error = '当前浏览器不支持加密，聊天内容将无法得到端到端保护';
    return;
  }
  try {
    e2ee.enc = window.LCCrypto;
    await e2ee.enc.init();
    e2ee.ready = true;
    e2ee.busy.clear();
    e2ee.sessions.clear();
    const saved = store.json(PLAIN_CACHE_KEY, null);
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [id, plain] of Object.entries(saved)) e2ee.plainCache.set(id, plain);
    }
    await e2eePublishBundle();
    refreshE2eeUI().catch(() => {});
  } catch (e) {
    console.error('[e2ee] 初始化失败', e);
    e2ee.error = '加密初始化失败：' + (e.message || '未知错误');
    refreshE2eeUI().catch(() => {});
  }
}

async function e2eePublishBundle() {
  if (!e2ee.ready) return;
  send({ type: 'e2eePublish', bundle: await e2ee.enc.bundle() });
}

// 取对方公钥(只公钥, 不建立会话; 安全码验证与发消息共用, 并发只拉一次)
function e2eeGetBundle(peerId) {
  if (e2ee.bundles[peerId]) return Promise.resolve(e2ee.bundles[peerId]);
  if (e2ee.bundlePromises.has(peerId)) return e2ee.bundlePromises.get(peerId);
  const p = new Promise((resolve, reject) => {
    let timer = null;
    const cleanup = () => { clearTimeout(timer); ws.removeEventListener('message', onMsg); };
    const onMsg = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'e2eeBundle' && m.peerId === peerId) { cleanup(); resolve(m.bundle); }
      else if (m.type === 'error' && /好友/.test(m.error || '')) { cleanup(); reject(new Error(m.error)); }
    };
    ws.addEventListener('message', onMsg);
    timer = setTimeout(() => { cleanup(); reject(new Error('获取对方加密资料超时')); }, 6000);
    send({ type: 'e2eeFetch', to: peerId });
  }).then((b) => {
    if (!b) throw new Error('对方还没有启用加密，请让对方打开一次聊天页');
    e2ee.bundles[peerId] = b;
    return b;
  }).finally(() => e2ee.bundlePromises.delete(peerId));
  e2ee.bundlePromises.set(peerId, p);
  return p;
}

// 取对方公钥并建立会话(幂等, 并发只协商一次)
async function e2eeEnsureSession(peerId) {
  if (!e2ee.ready) throw new Error('加密尚未就绪');
  if (e2ee.sessions.has(peerId) && await e2ee.enc.hasSess(peerId)) return;
  if (e2ee.busy.has(peerId)) {
    for (let i = 0; i < 40; i++) {
      if (e2ee.sessions.has(peerId)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('加密会话建立超时');
  }
  e2ee.busy.add(peerId);
  try {
    const b = await e2eeGetBundle(peerId);
    e2ee.pendingInit[peerId] = await e2ee.enc.establishOutbound(peerId, b);
    e2ee.sessions.add(peerId);
  } finally {
    e2ee.busy.delete(peerId);
  }
}

// 把明文对象加密成服务端看不懂的 box
async function e2eeBox(peerId, plain) {
  await e2eeEnsureSession(peerId);
  // 只有 X3DH 建立后的第一条消息需要带 init 头; 之后双方都靠棘轮推进
  const initHdr = e2ee.pendingInit[peerId] || null;
  let box;
  try {
    box = await e2ee.enc.encrypt(peerId, plain, initHdr);
  } catch (e) {
    // 刚收到对方首条消息、异步解密还没跑完时, 发送链尚未建立; 等队列排空再试一次
    if (!/尚未建立加密会话/.test(e.message || '')) throw e;
    await e2ee.chain.catch(() => {});
    box = await e2ee.enc.encrypt(peerId, plain, initHdr);
  }
  if (initHdr) delete e2ee.pendingInit[peerId];
  return box;
}

// WebSocket 收到密文后解成明文(失败返回 null)
async function e2eeUnbox(peerId, box) {
  if (!e2ee.ready) return null;
  try { return await e2ee.enc.decrypt(peerId, box); }
  catch (e) {
    console.warn('[e2ee] 解密失败', String(e && e.name), String(e && e.message), JSON.stringify(e && e.stack || '').slice(0,200));
    toast('这条加密消息无法解开，可能对方更换了设备');
    return null;
  }
}

// ================= 3. WebSocket 连接与消息分发 =================
function wsURL() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}`;
}

function connect() {
  clearTimeout(reconnectTimer);
  manualClose = false;

  try { ws = new WebSocket(wsURL()); }
  catch { return scheduleReconnect(); }

  ws.onopen = () => {
    reconnectAttempt = 0;
    ws.send(JSON.stringify({ type: 'hello', token: TOKEN, name: me?.name || store.get(KEY.name) || '' }));
    sendPresence();
    syncPush();
    startPing();
  };

  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    try { handle(m); } catch (e) { console.error('[app] 处理消息出错', m?.type, e); }
  };

  ws.onclose = () => {
    stopPing();
    if (manualClose) return;
    if (peer) setStatus('连接断开，重连中…', false);
    scheduleReconnect();
  };
  ws.onerror = () => {};
}

function scheduleReconnect() {
  reconnectAttempt++;
  // 指数退避 + 抖动: 避免服务端重启后所有客户端同一时刻挤进来
  const base = Math.min(600 * Math.pow(1.6, reconnectAttempt - 1), 8000);
  const delay = Math.round(base * (0.75 + Math.random() * 0.5));
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, delay);
}

// 客户端主动 ping: 移动网络下「假死连接」不会触发 onclose, 靠它发现并重连
function startPing() {
  stopPing();
  pingTimer = setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ type: 'ping' })); } catch { /* 忽略 */ }
    }
  }, 25000);
}
function stopPing() {
  if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
}

function send(obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) { toast('还没连上'); return false; }
  try { ws.send(JSON.stringify(obj)); return true; } catch { toast('发送失败'); return false; }
}

// 告知服务端我是否在前台: 后台由推送服务兜底, 前台走站内提示
function sendPresence() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify({ type: 'presence', visible: document.visibilityState === 'visible' }));
  } catch { /* 忽略 */ }
}

function setStatus(text, online = false) {
  const el = $('peerStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('online', !!online);
}

// 聊天页顶部状态: 在线 / x 分钟前在线 / 离线
function refreshPeerStatus() {
  if (!peer || callState !== 'idle') return;
  if (peer.online) setStatus('在线', true);
  else setStatus(fmtLastSeen(peer.lastSeen) || '离线', false);
}

function handle(m) {
  switch (m.type) {
    case 'welcome':
      me = m.me;
      remember(me);
      store.set(KEY.name, me.name);
      $('myNameLabel').textContent = me.name;
      $('myIdLabel').textContent = me.id;
      $('settingsName').textContent = me.name;
      $('settingsId').textContent = me.id;
      paintAvatar($('myAvatar'), me.id, me.avatar);
      paintAvatar($('settingsAvatar'), me.id, me.avatar);
      paintMomentsMe();
      applySocial(m);
      e2eeInit(); // 登录后立即准备加密身份并发布公钥
      showView('friends');
      if (me.name) $('lobby').classList.add('hidden');
      $('app').classList.remove('hidden');
      // 重连后自动回到原会话(重新拉历史, 否则这段时间的消息会缺)
      if (activePeerId && friends.some((f) => f.id === activePeerId)) openChat(activePeerId);
      if (window.__openMomentsAfterLogin) {
        window.__openMomentsAfterLogin = false;
        openMoments();
      }
      break;

    case 'socialUpdate':
      applySocial(m);
      break;

    case 'friendAdded':
      remember(m.user);
      toast(`${m.user.name} 已同意，可以开始聊天了`);
      notifyLocal('新的好友', `${m.user.name} 和你成为好友`);
      break;

    case 'friendRequest':
      remember(m.from);
      toast(`${m.from.name} 请求加你为好友`);
      banner(m.from, '好友请求', `${m.from.name}（ID ${m.from.id}）想加你为好友`, () => { showView('friends'); }, true);
      notifyLocal('好友请求', `${m.from.name} 想加你为好友`);
      break;

    case 'friendRequestSent':
      toast('请求已发送，等对方同意');
      break;

    case 'chatOpened':
      remember(m.peer);
      peer = { ...m.peer, online: !!m.online, lastSeen: m.lastSeen || 0 };
      people[peer.id] = { ...people[peer.id], ...peer };
      peerReadAt = m.peerReadAt || 0;
      renderChatHeader();
      refreshPeerStatus();
      // 历史里可能混着明文(旧版本)和密文, 逐个解开再渲染
      const chatPeerId = m.peerId || m.peer?.id;
      decryptHistory(chatPeerId, m.messages || []).then((list) => {
        if (activePeerId !== chatPeerId) return; // 期间切走了, 别覆盖新会话
        messages = list;
        renderMessages();
      });
      break;

    case 'message':
      // 解密是异步的, 先挂个占位避免顺序错乱
      decryptOne(m.peerId, m.message).then((plain) => {
        if (plain) onMessage(m.peerId, plain, m.self);
      });
      break;

    case 'messageUpdate':
      // 未接来电上挂了一条留言: 原地把那一行换成带语音的卡片
      if (m.message && m.peerId === activePeerId) {
        if (m.message.box) {
          decryptOne(m.peerId, { ...m.message, kind: 'e2ee' }).then((plain) => {
            replaceMessageRow({ ...plain, kind: 'call', url: m.message.url });
          });
        } else replaceMessageRow(m.message);
      }
      break;

    case 'readReceipt':
      // 对方读到了哪一刻: 把我的消息从「未读」翻成「已读」
      if (m.peerId === activePeerId) {
        peerReadAt = Math.max(peerReadAt, m.at || 0);
        updateReadStatuses();
      }
      break;

    case 'unreadCleared':
      // 本人其它设备已读
      break;

    case 'typing':
      if (m.from === activePeerId) {
        setStatus(`${m.fromName || nameOf(m.from)} 正在输入…`, !!peer?.online);
        clearTimeout(typingStatusTimer);
        typingStatusTimer = setTimeout(refreshPeerStatus, 1500);
      }
      break;

    // ---- 朋友圈 ----
    case 'momentsFeed':
      moments = m.moments || [];
      renderMoments();
      break;

    case 'momentNew': {
      const mo = m.moment;
      if (!mo) break;
      if (!moments.some((x) => x.id === mo.id)) moments.unshift(mo);
      renderMoments();
      if (me && mo.author !== me.id && $('momentsView').classList.contains('hidden')) {
        toast(`${mo.authorName || '好友'} 发布了朋友圈`);
      }
      break;
    }

    case 'momentUpdate': {
      const mo = m.moment;
      if (!mo) break;
      const i = moments.findIndex((x) => x.id === mo.id);
      if (i >= 0) moments[i] = mo; else moments.unshift(mo);
      renderMoments();
      break;
    }

    case 'momentRemoved': {
      const id = (m.moment && m.moment.id) || m.id;
      moments = moments.filter((x) => x.id !== id);
      renderMoments();
      break;
    }

    case 'call':
      handleCall(m.from, m.fromName, m.action);
      break;

    case 'callOffline': {
      const id = callPeer ? callPeer.id : m.to;
      endCall('对方不在线');
      if (id) openNotePrompt(id, 'offline');
      break;
    }

    case 'pushReady':
      updateNotifyUI();
      break;

    case 'signal':
      handleSignal(m.from, m.signal);
      break;

    case 'pong':
      break;

    case 'error':
      toast(m.error || '出错了');
      break;
  }
}

// 好友/请求列表整包刷新
function applySocial(m) {
  friends = m.friends || friends;
  requests = m.requests || requests;
  for (const f of friends) remember(f);
  for (const r of requests) remember(r);

  // 当前会话的在线状态跟随
  if (peer) {
    const f = friends.find((x) => x.id === peer.id);
    if (f) {
      peer.online = !!f.online;
      peer.lastSeen = f.lastSeen || 0;
      renderChatHeader();
      if (callState === 'idle' && !$('chatView').classList.contains('hidden')) refreshPeerStatus();
    }
  }
  renderFriends();
  updateTitleBadge();
}

function unreadTotal() {
  return friends.reduce((n, f) => n + (f.unread || 0), 0);
}

function updateTitleBadge() {
  const n = unreadTotal();
  document.title = n ? `(${n}) lovechat` : 'lovechat';
}

// ================= 4. 好友列表 / 会话 / 消息渲染 =================
// 宽屏(平板 / 桌面)下好友列表与聊天并排常驻, 不再互相隐藏
const wideMQ = window.matchMedia('(min-width: 760px) and (min-height: 520px)');
const isWide = () => wideMQ.matches;

function syncLayout() {
  const wide = isWide();
  document.body.classList.toggle('wide', wide);
  const empty = wide && !activePeerId;
  $('chatView').classList.toggle('is-empty', empty);
  $('chatEmpty').classList.toggle('hidden', !empty);
}

function showView(which) {
  const wide = isWide();
  $('friendsView').classList.toggle('hidden', !wide && which !== 'friends');
  $('chatView').classList.toggle('hidden', !wide && which !== 'chat');
  syncLayout();
}
wideMQ.addEventListener('change', () => {
  showView(peer ? 'chat' : 'friends');
});

function renderFriends() {
  const list = $('friendList');
  list.innerHTML = '';

  // 好友请求
  const reqWrap = $('reqWrap');
  const reqList = $('reqList');
  reqWrap.classList.toggle('hidden', requests.length === 0);
  reqList.innerHTML = '';
  for (const r of requests) {
    const row = document.createElement('div');
    row.className = 'req-item';
    const av = document.createElement('span');
    av.className = 'avatar req-avatar';
    paintAvatar(av, r.id, r.avatar);
    const body = document.createElement('div');
    body.className = 'req-body';
    body.innerHTML = '<div class="req-name"></div><div class="req-sub"></div>';
    body.querySelector('.req-name').textContent = r.name;
    body.querySelector('.req-sub').textContent = `ID ${r.id}`;
    const acts = document.createElement('div');
    acts.className = 'req-acts';
    const ok = document.createElement('button');
    ok.className = 'btn-mini tiny';
    ok.textContent = '同意';
    ok.onclick = () => { send({ type: 'friendAccept', fromId: r.id }); };
    const no = document.createElement('button');
    no.className = 'btn-mini tiny ghost';
    no.textContent = '忽略';
    no.onclick = () => { send({ type: 'friendReject', fromId: r.id }); };
    acts.append(ok, no);
    row.append(av, body, acts);
    reqList.appendChild(row);
  }

  // 好友
  $('friendEmpty').classList.toggle('hidden', friends.length > 0);
  $('friendLabel').classList.toggle('hidden', friends.length === 0);
  // 一个好友都没有时, 把「加好友」输入框展开, 新用户一眼能看到怎么加
  if (!addRowTouched) setAddRowOpen(friends.length === 0, false);

  for (const f of friends) {
    const row = document.createElement('button');
    row.className = 'friend-item' + (f.id === activePeerId ? ' active' : '');
    row.dataset.id = f.id;
    row.onclick = () => openChat(f.id);

    const wrap = document.createElement('span');
    wrap.className = 'avatar-wrap';
    const av = document.createElement('span');
    av.className = 'avatar friend-avatar';
    paintAvatar(av, f.id, f.avatar);
    wrap.appendChild(av);
    if (f.online) {
      const dot = document.createElement('i');
      dot.className = 'online-dot';
      wrap.appendChild(dot);
    }

    const body = document.createElement('div');
    body.className = 'friend-body';
    const top = document.createElement('div');
    top.className = 'friend-top';
    const nm = document.createElement('span');
    nm.className = 'friend-name';
    nm.textContent = f.name;
    top.appendChild(nm);

    // 在线 / x 分钟前在线
    const st = document.createElement('span');
    st.className = 'friend-status' + (f.online ? ' online' : '');
    st.textContent = f.online ? '在线' : (fmtLastSeen(f.lastSeen) || '');
    if (st.textContent) top.appendChild(st);

    if (f.last) {
      const t = document.createElement('span');
      t.className = 'friend-time';
      t.textContent = fmtTime(f.last.at);
      top.appendChild(t);
    }
    const sub = document.createElement('div');
    sub.className = 'friend-sub';
    sub.textContent = f.last ? `${f.last.mine ? '我: ' : ''}${f.last.text}` : `ID ${f.id}`;
    body.append(top, sub);

    const tail = document.createElement('div');
    tail.className = 'friend-tail';
    if (f.unread) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = f.unread > 99 ? '99+' : String(f.unread);
      tail.appendChild(b);
    }

    row.append(wrap, body, tail);
    list.appendChild(row);
  }
}

// 「x 分钟前在线」会随时间变化: 只改文字, 不重建列表(重建会打断正在进行的点击)
function refreshFriendStatus() {
  const byId = new Map(friends.map((f) => [f.id, f]));
  document.querySelectorAll('#friendList .friend-item').forEach((row) => {
    const f = byId.get(row.dataset.id);
    const st = row.querySelector('.friend-status');
    if (!f || !st) return;
    const text = f.online ? '在线' : (fmtLastSeen(f.lastSeen) || '');
    if (st.textContent !== text) {
      st.textContent = text;
      st.classList.toggle('online', !!f.online);
    }
  });
}

// 「加好友」输入行的展开 / 收起
let addRowTouched = false; // 用户手动开合过之后, 不再被自动展开/收起覆盖
function setAddRowOpen(open, focus = true) {
  const row = $('addRow');
  const btn = $('addToggle');
  if (!row || !btn) return;
  row.classList.toggle('collapsed', !open);
  btn.classList.toggle('open', open);
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open && focus) setTimeout(() => $('addInput').focus(), 120);
}

function openChat(peerId, opts = {}) {
  const f = friends.find((x) => x.id === peerId);
  if (!f && !people[peerId]) return;
  activePeerId = peerId;
  peer = {
    id: peerId,
    name: f?.name || nameOf(peerId),
    avatar: f?.avatar || avatarOf(peerId),
    online: !!f?.online,
    lastSeen: f?.lastSeen || 0,
  };
  remember(peer);
  $('msgList').innerHTML = '';
  messages = [];
  peerReadAt = 0;
  renderedIds.clear();
  renderChatHeader();
  showView('chat');
  if (!opts.silent) send({ type: 'openChat', peerId });
  // 本地先清角标, 服务端确认后会整包下发
  if (f) { f.unread = 0; renderFriends(); updateTitleBadge(); }
  setTimeout(() => { $('msgList').scrollTop = $('msgList').scrollHeight; }, 0);
}

function renderChatHeader() {
  if (!peer) return;
  $('peerName').textContent = peer.name;
  paintAvatar($('peerAvatar'), peer.id, peer.avatar);
}

function closeChat() {
  activePeerId = '';
  peer = null;
  messages = [];
  renderedIds.clear();
  stopVoice();
  showView('friends');
  renderFriends();
}

function scrollToBottom() {
  const list = $('msgList');
  list.scrollTop = list.scrollHeight;
}

// 一条消息: 密文解开后合并外层路由字段(id/from/at), 交给原有渲染逻辑
async function decryptOne(peerId, m) {
  if (!m) return null;
  if (m.kind !== 'e2ee') return m; // 旧版本遗留的明文消息, 照常显示
  // 刚连上服务器时消息可能比 welcome 的处理还快, 等加密身份就绪
  for (let i = 0; i < 50 && !e2ee.ready && !e2ee.error; i++) await new Promise((r) => setTimeout(r, 100));
  if (e2ee.plainCache.has(m.id)) return e2ee.plainCache.get(m.id);
  // 串行执行: 棘轮状态推进不能交错
  let result = null;
  e2ee.chain = e2ee.chain.then(async () => {
    if (e2ee.plainCache.has(m.id)) { result = e2ee.plainCache.get(m.id); return; }
    const plain = await e2eeUnbox(peerId, m.box);
    result = plain
      ? { ...plain, id: m.id, from: m.from, fromName: m.fromName, at: m.at, enc: true }
      : { id: m.id, from: m.from, fromName: m.fromName, at: m.at,
          kind: 'text', text: '[加密消息无法解开 · 请对方重新发送]', enc: true };
    e2eeRememberPlain(result);
  }).catch((e) => { console.error('[e2ee] 解密队列出错', e); });
  await e2ee.chain;
  return result;
}

// 历史消息必须按序解: 棘轮是有状态的, 并发解会打乱序号
async function decryptHistory(peerId, list) {
  const out = [];
  for (const m of list) {
    const plain = await decryptOne(peerId, m);
    if (plain) out.push(plain);
  }
  return out;
}

function onMessage(peerId, m, self) {
  if (!m || !m.id) return;
  remember({ id: m.from, name: m.fromName });
  const inThisChat = peerId === activePeerId;

  if (inThisChat) {
    if (renderedIds.has(m.id)) return; // 断线重连时同一条可能被投递两次
    messages.push(m);
    renderMessage(m, false);
    scrollToBottom();
    if (!self) {
      const top = $('msgList');
      const nearBottom = top.scrollHeight - top.scrollTop - top.clientHeight < 220;
      if (!nearBottom) toast('有新消息');
      send({ type: 'read', peerId });
    }
  } else if (!self) {
    // 不在当前会话: 通知 + 角标
    const from = { id: m.from, name: m.fromName, avatar: avatarOf(m.from) };
    const text = previewOf(m);
    banner(from, from.name, text, () => openChat(m.from));
    notifyLocal(from.name, text, m.from);
    chime();
  }
}

function previewOf(m) {
  if (m.kind === 'text') return m.text;
  if (m.kind === 'voice') return `[语音] ${m.duration || 0}"`;
  if (m.kind === 'call') return m.url ? '[未接来电留言]' : '[未接来电]';
  if (m.kind === 'image') return '[图片]';
  return `[文件] ${m.name || ''}`;
}

// ---------- 消息渲染 ----------
function renderMessages() {
  const list = $('msgList');
  list.innerHTML = '';
  renderedIds.clear();
  voiceDom.clear();
  const frag = document.createDocumentFragment();
  if (!messages.length) {
    const tip = document.createElement('div');
    tip.className = 'day-divider';
    tip.textContent = '开始聊天吧';
    frag.appendChild(tip);
  }
  for (const m of messages) renderMessage(m, true, frag);
  list.appendChild(frag);
  scrollToBottom();
}

function isReadByPeer(m) {
  return !!peerReadAt && Number(m.at) <= peerReadAt;
}

function renderMessage(m, isHistory = false, container = null) {
  if (!m || !m.id) return;
  const mine = !!(me && m.from === me.id);
  const parent = container || $('msgList');

  // 没带留言的未接来电: 居中的一行小字, 不占气泡
  if (m.kind === 'call' && !m.url) {
    const sys = document.createElement('div');
    sys.className = 'sys-note' + (isHistory ? '' : ' enter');
    sys.dataset.id = m.id;
    sys.dataset.at = String(m.at || 0);
    sys.textContent = `${mine ? '对方未接听' : '未接来电'} · ${fmtTime(m.at)}`;
    renderedIds.add(m.id);
    parent.appendChild(sys);
    return;
  }

  const row = document.createElement('div');
  row.className = 'msg ' + (mine ? 'mine' : 'peer') + (isHistory ? '' : ' enter');
  row.dataset.id = m.id;
  row.dataset.at = String(m.at || 0);
  renderedIds.add(m.id);

  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  paintAvatar(avatar, m.from, avatarOf(m.from));
  row.appendChild(avatar);

  const body = document.createElement('div');
  body.className = 'body';

  const meta = document.createElement('div');
  meta.className = 'meta';
  if (m.enc) {
    const lk = document.createElement('span');
    lk.className = 'msg-lock';
    lk.innerHTML = ICON.lock;
    lk.title = '端到端加密';
    meta.appendChild(lk);
  }
  if (mine) {
    const st = document.createElement('span');
    const read = isReadByPeer(m);
    st.className = 'msg-status' + (read ? ' read' : '');
    st.textContent = read ? '已读' : '未读';
    meta.appendChild(st);
  }
  const tm = document.createElement('span');
  tm.textContent = fmtTime(m.at);
  meta.appendChild(tm);
  body.appendChild(meta);

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  if (m.kind === 'text') {
    bubble.textContent = m.text;
  } else if (m.kind === 'image') {
    bubble.classList.add('image');
    const img = document.createElement('img');
    img.alt = m.name || '图片';
    img.loading = 'lazy';
    if (m.url) {
      img.src = '';
      decryptedMediaUrl(m).then((u) => { img.src = u; img.onclick = () => showImagePreview(u); })
        .catch(() => { img.alt = '图片加载失败'; });
    } else {
      img.src = 'data:' + (m.mime || 'image/png') + ';base64,' + (m.data || '');
      img.onclick = () => showImagePreview(img.src);
    }
    bubble.appendChild(img);
  } else if (m.kind === 'voice') {
    // 微信风格: 气泡宽度随时长变化, 喇叭在左, 时长与未读点在气泡外
    const dur = Math.max(1, Math.round(Number(m.duration) || 0));
    const wrap = document.createElement('div');
    wrap.className = 'voice-row';

    bubble.classList.add('voice-msg');
    bubble.style.setProperty('--v-w', `${voiceWidth(dur)}px`);
    bubble.style.setProperty('--p', '0');
    bubble.innerHTML = `<span class="v-wave">${ICON.wave}</span><span class="v-prog"></span>`;
    bubble.setAttribute('role', 'button');
    bubble.setAttribute('aria-label', `语音 ${dur} 秒`);
    bubble.onclick = () => startVoice(bubble, m);
    prewarmVoice(m); // 提前把音频取回来, 点击时就能立刻播

    const durEl = document.createElement('span');
    durEl.className = 'v-dur';
    durEl.textContent = `${dur}″`;
    wrap.append(bubble, durEl);
    if (m.url) voiceDom.set(m.url, { durEl, bubble });

    if (!mine && !isVoiceRead(m.id)) {
      const dot = document.createElement('i');
      dot.className = 'v-dot';
      wrap.appendChild(dot);
    }

    body.appendChild(wrap);
  } else if (m.kind === 'call' && m.url) {
    // 未接来电 + 留言: 上面一行小字说明来历, 下面是可播放的语音条
    const dur = Math.max(1, Math.round(Number(m.duration) || 0));
    const wrap = document.createElement('div');
    wrap.className = 'voice-row';

    bubble.classList.add('voice-msg', 'call-note');
    bubble.style.setProperty('--v-w', `${voiceWidth(dur)}px`);
    bubble.style.setProperty('--p', '0');
    bubble.innerHTML = `<span class="v-wave">${ICON.wave}</span><span class="v-prog"></span>`;
    bubble.setAttribute('role', 'button');
    bubble.setAttribute('aria-label', `未接来电留言 ${dur} 秒`);
    bubble.onclick = () => startVoice(bubble, m);
    prewarmVoice(m);

    const durEl = document.createElement('span');
    durEl.className = 'v-dur';
    durEl.textContent = `${dur}″`;
    wrap.append(bubble, durEl);
    if (m.url) voiceDom.set(m.url, { durEl, bubble });

    if (!mine && !isVoiceRead(m.id)) {
      const dot = document.createElement('i');
      dot.className = 'v-dot';
      wrap.appendChild(dot);
    }

    const cap = document.createElement('div');
    cap.className = 'call-note-cap';
    cap.textContent = mine ? '未接来电 · 我的留言' : '未接来电 · 留言';
    body.append(cap, wrap);
  } else if (m.kind === 'file') {
    bubble.classList.add('file');
    bubble.innerHTML = `<span class="f-icon">${ICON.file}</span><span class="f-name"></span>`;
    bubble.querySelector('.f-name').textContent = m.name || '文件';
    bubble.onclick = () => {
      if (m.url) {
        decryptedMediaUrl(m).then((u) => window.open(u, '_blank')).catch(() => toast('文件解密失败'));
        return;
      }
      const a = document.createElement('a');
      a.href = 'data:' + (m.mime || 'application/octet-stream') + ';base64,' + m.data;
      a.download = m.name || 'file';
      a.click();
    };
  }

  if (!bubble.parentElement) body.appendChild(bubble);
  row.appendChild(body);
  parent.appendChild(row);
}

// 对方已读回执到达后, 把界面上的「未读」翻成「已读」
function updateReadStatuses() {
  const rows = document.querySelectorAll('#msgList .msg.mine');
  for (const row of rows) {
    const st = row.querySelector('.msg-status');
    if (!st) continue;
    const at = Number(row.dataset.at || 0);
    const read = !!peerReadAt && at > 0 && at <= peerReadAt;
    const text = read ? '已读' : '未读';
    if (st.textContent === text) continue;
    st.textContent = text;
    st.classList.toggle('read', read);
    if (read) {
      st.classList.remove('flash');
      void st.offsetWidth; // 触发重绘, 让动画能重播
      st.classList.add('flash');
    }
  }
}

// 服务端改了一条已经存在的消息(未接来电挂上留言): 原地把那一行换掉, 不整页重绘
function replaceMessageRow(m) {
  if (!m || !m.id) return;
  const i = messages.findIndex((x) => x.id === m.id);
  if (i >= 0) messages[i] = m;
  const list = $('msgList');
  let old = null;
  for (const r of list.children) {
    if (r.dataset && r.dataset.id === m.id) { old = r; break; }
  }
  if (!old) return;
  if (voicePlayer && voicePlayer.bubble && old.contains(voicePlayer.bubble)) stopVoice();
  const holder = document.createElement('div');
  renderMessage(m, true, holder);
  const fresh = holder.firstElementChild;
  if (fresh) old.replaceWith(fresh);
}

// 加密图片/文件: 解出字节后生成临时 blob URL (缓存避免重复解密)
const mediaUrlCache = new Map();
async function decryptedMediaUrl(m) {
  if (!m.url) return '';
  if (!m.fileKey) return m.url; // 旧版本明文文件
  const hit = mediaUrlCache.get(m.url);
  if (hit) return hit.url;
  const blob = await fetchMediaBlob(m);
  const url = URL.createObjectURL(blob);
  mediaUrlCache.set(m.url, { url, at: Date.now() });
  if (mediaUrlCache.size > 30) {
    const oldest = [...mediaUrlCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) { URL.revokeObjectURL(oldest[1].url); mediaUrlCache.delete(oldest[0]); }
  }
  return url;
}

function showImagePreview(src) {
  const overlay = document.createElement('div');
  overlay.className = 'img-preview';
  const img = document.createElement('img');
  img.src = src;
  overlay.appendChild(img);
  overlay.onclick = () => overlay.remove();
  document.body.appendChild(overlay);
}

// ================= 5. 语音播放 =================
let voicePlayer = null;
const voiceRead = new Set((store.json(KEY.voiceRead, []) || []).slice(-300));

function isVoiceRead(id) { return voiceRead.has(id); }
function markVoiceRead(id) {
  if (!id || voiceRead.has(id)) return;
  voiceRead.add(id);
  if (voiceRead.size > 300) voiceRead.delete(voiceRead.values().next().value);
  store.set(KEY.voiceRead, JSON.stringify([...voiceRead]));
}

// 气泡宽度随时长变化: 1 秒最窄, 60 秒封顶
function voiceWidth(dur) {
  return Math.round(Math.min(214, 78 + Math.min(dur, 60) * 2.25));
}

function fmtDur(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * 语音地址缓存。
 * 之前「点了没声音」的根因有两层:
 *   1) 服务端对 .m4a 回了 application/octet-stream, 且不支持 Range, iOS 的播放器直接罢工;
 *   2) iOS 录出来的是 MP4 容器, 扩展名却可能写成 .webm。
 * 服务端已修(按文件头给类型 + 支持 Range), 这里再把音频取成 blob 用真实类型播放, 双保险。
 * 预取放在渲染时做, 点击那一刻就能同步 play(), 不丢用户手势。
 */
const voiceBlobCache = new Map(); // url -> { url(blob), blob, at }
let voicePrewarmRunning = 0;
const voiceMeasured = new Set(); // 已量过真实时长的语音 url
const voiceDom = new Map();      // url -> { durEl, bubble } 当前渲染在页面上的语音条

// 量出这段音频「真正」有多长。
// iOS 的 MediaRecorder 产出的 mp4/fMP4, 容器里的时长元数据经常不可信(偏大数倍甚至回绕),
// 播放正常但读出来的 duration 是错的。解码后的采样数才是准的, 所以统一解码量一次。
// 解不了(比如 iOS 解不了 webm/opus)就返回 0, 由调用方退回别的依据。
async function measureAudioSeconds(blob) {
  if (!blob || !blob.size || blob.size > 6 * 1024 * 1024) return 0;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return 0;
  let ctx = null;
  try {
    ctx = new AC();
    const ab = await blob.arrayBuffer();
    const buf = await Promise.race([
      // 用回调形式, 兼容老版本 Safari(它的 decodeAudioData 不返回 Promise)
      new Promise((res, rej) => ctx.decodeAudioData(ab, res, rej)),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2500)),
    ]);
    const d = buf && buf.duration;
    return Number.isFinite(d) && d > 0.15 && d < 3600 ? d : 0;
  } catch {
    return 0;
  } finally {
    try { if (ctx) ctx.close(); } catch { /* 忽略 */ }
  }
}

// 拿到真实时长后纠正本地消息与已渲染的气泡
function applyVoiceDur(m, sec) {
  const real = Math.max(1, Math.round(sec));
  const declared = Number(m.duration) || 0;
  voiceMeasured.add(m.url);
  if (declared && Math.abs(real - declared) < 1) return; // 本来就对, 不用动
  m.duration = real; // 本地纠正: 之后重渲染、播放都用真实值
  const dom = voiceDom.get(m.url);
  if (!dom) return;
  dom.durEl.textContent = `${real}″`;
  dom.bubble.style.setProperty('--v-w', `${voiceWidth(real)}px`);
  dom.bubble.setAttribute('aria-label', `语音 ${real} 秒`);
}

function mimeFromName(name) {
  const ext = (String(name).match(/\.[^.?#]+$/) || [''])[0].toLowerCase();
  return {
    '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.aac': 'audio/aac', '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.webm': 'audio/webm',
  }[ext] || '';
}

function rememberVoiceBlob(url, blobUrl, blob) {
  voiceBlobCache.set(url, { url: blobUrl, blob, at: Date.now() });
  if (voiceBlobCache.size > 24) {
    const oldest = [...voiceBlobCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) {
      URL.revokeObjectURL(oldest[1].url);
      voiceBlobCache.delete(oldest[0]);
    }
  }
}

// 取回文件字节; 加密文件用消息里的 fileKey/fileIv 就地解开
async function fetchMediaBlob(m) {
  const resp = await fetch(m.url, { cache: 'force-cache' });
  if (!resp.ok) throw new Error('load failed');
  let bytes = new Uint8Array(await resp.arrayBuffer());
  if (m.fileKey && m.fileIv) {
    if (!e2ee.ready) throw new Error('加密尚未就绪');
    bytes = await e2ee.enc.decryptBytes(bytes, m.fileKey, m.fileIv);
  }
  let type = m.mime || '';
  if (!type || type === 'application/octet-stream') type = mimeFromName(m.url) || 'application/octet-stream';
  return new Blob([bytes], { type });
}

async function fetchVoiceBlobUrl(m) {
  if (!m.url) return '';
  const hit = voiceBlobCache.get(m.url);
  if (hit) return hit.url;
  const typed = await fetchMediaBlob(m);
  let type = typed.type;
  if (!type || type === 'application/octet-stream') type = mimeFromName(m.url) || m.mime || 'audio/mp4';
  const finalBlob = type === typed.type ? typed : new Blob([typed], { type });
  const url = URL.createObjectURL(finalBlob);
  rememberVoiceBlob(m.url, url, finalBlob);
  return url;
}

// 渲染时就悄悄取回音频(并发最多 3 条, 避免一口气拉几十个)
function prewarmVoice(m) {
  if (!m.url || voiceBlobCache.has(m.url) || voicePrewarmRunning >= 3) return;
  voicePrewarmRunning++;
  fetchVoiceBlobUrl(m)
    .then(async () => {
      // 顺手把真实时长量出来, 页面上的秒数就不用等点了播放才纠正
      if (voiceMeasured.has(m.url)) return;
      const hit = voiceBlobCache.get(m.url);
      const real = await measureAudioSeconds(hit && hit.blob);
      if (real > 0) applyVoiceDur(m, real);
    })
    .catch(() => { /* 预取失败不影响点击时再试 */ })
    .finally(() => { voicePrewarmRunning--; });
}

function stopVoice() {
  if (!voicePlayer) return;
  const vp = voicePlayer;
  voicePlayer = null;
  try { vp.audio.pause(); } catch { /* 忽略 */ }
  vp.bubble.classList.remove('playing');
  vp.bubble.style.setProperty('--p', '0');
  if (vp.durEl) vp.durEl.textContent = `${vp.dur}″`;
}

function voiceTotal(vp) {
  const d = vp.audio.duration;
  const base = Number(vp.dur) || 0;
  if (Number.isFinite(d) && d > 0) {
    if (!base) return d;
    // 容器时长不可信: 明显比已知时长长就丢弃, 进度条和倒计时都以已知时长为准
    if (d <= base * 1.3 + 1) return d;
  }
  return base || 1;
}

function paintVoice(vp, cur) {
  const total = voiceTotal(vp) || 1;
  const p = Math.max(0, Math.min(1, cur / total));
  vp.bubble.style.setProperty('--p', p.toFixed(4));
  if (vp.durEl) vp.durEl.textContent = `${Math.max(1, Math.ceil(total - cur))}″`;
}

function startVoice(bubble, m) {
  // 同一气泡: 播放中则暂停, 暂停则续播
  if (voicePlayer && voicePlayer.bubble === bubble) {
    const vp = voicePlayer;
    if (vp.audio.paused) {
      vp.audio.play().then(() => bubble.classList.add('playing')).catch(() => {});
    } else {
      vp.audio.pause();
      bubble.classList.remove('playing');
    }
    return;
  }

  stopVoice();

  const row = bubble.parentElement;
  const vp = {
    audio: new Audio(),
    bubble,
    dur: Math.max(1, Math.round(Number(m.duration) || 0)),
    durEl: row ? row.querySelector('.v-dur') : null,
    dot: row ? row.querySelector('.v-dot') : null,
    failed: false,
  };
  voicePlayer = vp;
  bubble.classList.add('playing');
  // 听过就去掉未读小红点
  if (vp.dot) { vp.dot.remove(); vp.dot = null; }
  markVoiceRead(m.id);

  const audio = vp.audio;
  audio.preload = 'auto';
  audio.playsInline = true;
  audio.setAttribute('playsinline', '');
  audio.onloadedmetadata = () => paintVoice(vp, audio.currentTime || 0);
  audio.ontimeupdate = () => paintVoice(vp, audio.currentTime);
  audio.onended = () => {
    bubble.classList.remove('playing');
    bubble.style.setProperty('--p', '0');
    // 实际播到哪儿, 这段语音就多长 —— 拿它再校正一次
    const played = audio.currentTime;
    if (Number.isFinite(played) && played > 0.3 && Math.abs(played - vp.dur) >= 1) {
      vp.dur = Math.max(1, Math.round(played));
      m.duration = vp.dur;
      bubble.style.setProperty('--v-w', `${voiceWidth(vp.dur)}px`);
      bubble.setAttribute('aria-label', `语音 ${vp.dur} 秒`);
    }
    if (vp.durEl) vp.durEl.textContent = `${vp.dur}″`;
    if (voicePlayer === vp) voicePlayer = null;
  };

  const fail = (msg) => {
    if (vp.failed) return;
    vp.failed = true;
    bubble.classList.remove('playing');
    bubble.style.setProperty('--p', '0');
    if (vp.durEl) vp.durEl.textContent = `${vp.dur}″`;
    if (voicePlayer === vp) voicePlayer = null;
    if (msg) toast(msg);
  };

  audio.onerror = () => fail('语音播放失败');

  // 首选已预取好的 blob(类型最准); 没有就先用直链, 失败再退回 blob
  const cached = m.url ? voiceBlobCache.get(m.url) : null;
  const direct = m.url || ('data:' + (m.mime || 'audio/webm') + ';base64,' + (m.data || ''));
  const first = cached ? cached.url : direct;

  const playWith = (src) => {
    if (voicePlayer !== vp) return;
    audio.src = src;
    const p = audio.play();
    if (p && typeof p.catch === 'function') {
      p.catch(async () => {
        if (voicePlayer !== vp) return;
        // 直链播不了 → 换 blob 再试一次(这一步可能已经丢了用户手势, 失败就提示)
        if (!cached && m.url) {
          try {
            const blobUrl = await fetchVoiceBlobUrl(m);
            if (voicePlayer !== vp) return;
            audio.src = blobUrl;
            await audio.play();
            return;
          } catch { /* 落到下面统一提示 */ }
        }
        fail('这段语音暂时播放不了');
      });
    }
  };

  playWith(first);
  // 预取没赶上时, 后台补一份, 下次点击就能秒播
  if (!cached && m.url) prewarmVoice(m);
}

// ================= 6. 通知与提示音 =================
let notifyOn = store.get(KEY.notify) === '1';
let audioCtx = null;
let ringTimer = null;

function ensureAudioCtx() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { /* 忽略 */ }
  return audioCtx;
}

// 合成一段音符(无需音频素材, 离线可用)
function tone(freq, dur, when = 0, gain = 0.14, type = 'sine') {
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const t0 = ctx.currentTime + when;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

// 两类提示音刻意做得差别很大: 消息是「短、轻、一次」, 来电是「长、循环、有节奏」
const MSG_SOUNDS = [
  { id: 'bell', name: '轻铃', play() { tone(880, 0.15, 0, 0.1); tone(1174.7, 0.22, 0.12, 0.09); } },
  { id: 'drop', name: '水滴', play() { tone(1320, 0.09, 0, 0.09); tone(990, 0.16, 0.07, 0.08); } },
  { id: 'wood', name: '木鱼', play() { tone(520, 0.07, 0, 0.12, 'triangle'); tone(520, 0.07, 0.13, 0.09, 'triangle'); } },
];
const CALL_SOUNDS = [
  { id: 'classic', name: '经典', play() { tone(659.3, 0.2, 0, 0.12); tone(880, 0.28, 0.22, 0.12); } },
  { id: 'pulse', name: '脉冲', play() { tone(784, 0.12, 0, 0.11); tone(784, 0.12, 0.18, 0.11); tone(1046.5, 0.2, 0.36, 0.11); } },
  { id: 'soft', name: '柔和', play() { tone(523.3, 0.3, 0, 0.1); tone(659.3, 0.3, 0.32, 0.1); } },
];

const pickSound = (list, key) => list.find((s) => s.id === store.get(key)) || list[0];
const msgSound = () => pickSound(MSG_SOUNDS, KEY.msgSound);
const callSound = () => pickSound(CALL_SOUNDS, KEY.callSound);

function updateSoundUI() {
  const a = $('msgSoundBtn');
  const b = $('callSoundBtn');
  if (a) a.textContent = msgSound().name;
  if (b) b.textContent = callSound().name;
}

function cycleSound(kind) {
  const list = kind === 'call' ? CALL_SOUNDS : MSG_SOUNDS;
  const key = kind === 'call' ? KEY.callSound : KEY.msgSound;
  const cur = pickSound(list, key);
  const next = list[(list.indexOf(cur) + 1) % list.length];
  store.set(key, next.id);
  updateSoundUI();
  ensureAudioCtx();
  next.play(); // 切换即试听
  toast(`已切换：${next.name}`);
}

// 新消息提示音(受通知开关控制)
function chime() {
  if (!notifyOn) return;
  ensureAudioCtx();
  msgSound().play();
}

// 来电铃声: 循环 + 震动(来电必须响, 不受通知开关影响)
function startRing() {
  ensureAudioCtx();
  const play = () => {
    callSound().play();
    if (navigator.vibrate) navigator.vibrate([260, 160, 260]);
  };
  play();
  stopRing();
  ringTimer = setInterval(play, 1600);
}
function stopRing() {
  if (ringTimer) { clearInterval(ringTimer); ringTimer = null; }
  if (navigator.vibrate) navigator.vibrate(0);
}

// 站内横幅
let bannerTimer = null;
let bannerAction = null;
function banner(who, title, text, onClick, sticky = false) {
  const el = $('banner');
  paintAvatar($('bannerAvatar'), who?.id, who?.avatar || avatarOf(who?.id));
  $('bannerTitle').textContent = title;
  $('bannerText').textContent = text;
  $('bannerAct').textContent = sticky ? '查看' : '回复';
  bannerAction = onClick;
  el.classList.remove('hidden');
  el.classList.add('show');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.classList.add('hidden'), 260);
  }, sticky ? 6000 : 4200);
}
$('banner').onclick = () => {
  const fn = bannerAction;
  $('banner').classList.remove('show');
  setTimeout(() => $('banner').classList.add('hidden'), 240);
  if (fn) fn();
};

// 系统通知(切到其它应用时)
function notifyPermission() {
  return typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
}
function notifyLocal(title, body, peerId) {
  if (!notifyOn) return;
  if (document.visibilityState === 'visible') return; // 前台用站内横幅
  // 已订阅 Web Push 时交给系统推送, 避免同一条消息弹两次
  if (pushWanted() && pushApi.sub) return;
  if (notifyPermission() !== 'granted') return;
  try {
    const n = new Notification(title, {
      body,
      tag: peerId ? `lovechat-${peerId}` : 'lovechat',
      icon: '/avatars/av2.svg',
      badge: '/avatars/av2.svg',
      silent: false,
    });
    n.onclick = () => {
      window.focus();
      if (peerId) openChat(peerId);
      n.close();
    };
  } catch { /* 部分浏览器需 Service Worker, 忽略 */ }
}

function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

// 「消息与来电通知」一个开关管到底: 站内提醒 + 提示音 + 系统通知 + 后台推送
async function toggleNotify() {
  if (notifyOn) {
    notifyOn = false;
    store.set(KEY.notify, '0');
    stopRing();
    await disablePush(true);
    updateNotifyUI();
    toast('通知已关闭');
    return;
  }

  notifyOn = true;
  store.set(KEY.notify, '1');
  ensureAudioCtx(); // 用户手势内激活音频, 后续提示音才能响
  if (notifyPermission() === 'default') {
    try { await Notification.requestPermission(); } catch { /* 忽略 */ }
  }
  // 能订阅后台推送就一并开起来(iPhone 需要先加到主屏幕)
  if (pushApi.supported && notifyPermission() === 'granted') await enablePush(true);
  updateNotifyUI();
  toast(notifyPermission() === 'granted' ? '通知已开启' : '通知已开启（仅站内提醒）');
  chime();
}

function updateNotifyUI() {
  const sw = $('notifyToggle');
  if (sw) {
    sw.classList.toggle('on', notifyOn);
    sw.setAttribute('aria-pressed', notifyOn ? 'true' : 'false');
  }
  const sub = $('notifySub');
  if (!sub) return;
  if (!window.isSecureContext) {
    sub.textContent = '当前不是加密连接，系统通知不可用';
    return;
  }
  if (!notifyOn) {
    sub.textContent = '开启后切到别的应用也能收到提醒';
    return;
  }
  const granted = notifyPermission() === 'granted';
  const pushOn = pushWanted() && !!pushApi.sub;
  if (pushOn) sub.textContent = '已开启：退到后台或关掉页面也能收到';
  else if (granted) {
    sub.textContent = isIOS() && !isStandalone()
      ? '已开启站内提醒；iPhone 需先「添加到主屏幕」才有后台推送'
      : '已开启系统通知与提示音';
  } else sub.textContent = '已开启站内提醒与提示音';
}

// 首次交互解锁音频(移动端必须)
document.addEventListener('pointerdown', () => ensureAudioCtx(), { once: true });

// ================= 7. 录音(按住说话) =================
let isRecording = false;
let recStream = null;
let mediaRecorder = null;
let recChunks = [];
let recStart = 0;
let recTimerRaf = null;
let recMeterRaf = null;
let recCtx = null;
let recAnalyser = null;
let recHolding = false;   // 手指是否还按着
let recCancel = false;    // 是否已滑到取消区
let recSeq = 0;
const REC_MAX = 60;

function buildRecBars() {
  const box = $('recBars');
  if (box.childElementCount) return;
  for (let i = 0; i < 22; i++) box.appendChild(document.createElement('i'));
}

function showRecOverlay() {
  buildRecBars();
  $('recordingOverlay').classList.remove('hidden');
  $('recCard').classList.remove('cancel');
  $('recCancelZone').classList.remove('on');
  $('recTimer').textContent = '0:00';
  $('recHint').textContent = '手指上滑，取消发送';
  for (const b of $('recBars').children) b.style.height = '6px';
}

function hideRecOverlay() {
  $('recordingOverlay').classList.add('hidden');
}

function setRecCancel(on) {
  if (recCancel === on) return;
  recCancel = on;
  $('recCard').classList.toggle('cancel', on);
  $('recCancelZone').classList.toggle('on', on);
  $('recHint').textContent = on ? '松开手指，取消发送' : '手指上滑，取消发送';
  const bar = $('voiceBar');
  bar.classList.toggle('cancel', on);
  if (recHolding) bar.textContent = on ? '松开 取消' : '松开 发送';
}

// 实时音量条: 用 AnalyserNode 取中低频能量, 中间高两侧低
function startRecMeter(stream) {
  try {
    recCtx = new (window.AudioContext || window.webkitAudioContext)();
    const src = recCtx.createMediaStreamSource(stream);
    recAnalyser = recCtx.createAnalyser();
    recAnalyser.fftSize = 256;
    src.connect(recAnalyser);
    const buf = new Uint8Array(recAnalyser.frequencyBinCount);
    const bars = [...$('recBars').children];
    const mid = (bars.length - 1) / 2;
    const loop = () => {
      if (!isRecording || !recAnalyser) return;
      recAnalyser.getByteFrequencyData(buf);
      let sum = 0;
      for (let i = 2; i < 42; i++) sum += buf[i];
      const level = Math.min(1, sum / (40 * 170));
      bars.forEach((b, i) => {
        const dist = Math.abs(i - mid) / mid;
        b.style.height = Math.round(6 + level * 50 * (1 - dist * 0.72)) + 'px';
      });
      recMeterRaf = requestAnimationFrame(loop);
    };
    recMeterRaf = requestAnimationFrame(loop);
  } catch { /* 没有可视化也不影响录音 */ }
}

function stopRecMeter() {
  if (recMeterRaf) cancelAnimationFrame(recMeterRaf);
  recMeterRaf = null;
  recAnalyser = null;
  if (recCtx) { try { recCtx.close(); } catch { /* 忽略 */ } recCtx = null; }
}

async function startRecording() {
  if (isRecording) return;
  const seq = ++recSeq;
  recHolding = true;
  recCancel = false;
  showRecOverlay();

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    recHolding = false;
    hideRecOverlay();
    return toast('需要用 https 地址打开才能录音');
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
  } catch (e) {
    if (seq === recSeq) {
      recHolding = false;
      hideRecOverlay();
      const name = e && e.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') toast('没有麦克风权限，请到系统设置里允许');
      else if (name === 'NotFoundError') toast('没有找到麦克风');
      else toast('无法访问麦克风');
    }
    return;
  }
  // 授权期间手指已经松开 / 又重新按了一次
  if (!recHolding || seq !== recSeq) { stream.getTracks().forEach((t) => t.stop()); return; }

  recStream = stream;
  // 每个 recorder 持有自己的 chunk 数组。
  // 关键: 最后一批 dataavailable 是在 stop() 之后才到的, 如果它往「模块级 recChunks」里推,
  // 而 recChunks 已经在 stopRecording 里被换成新数组, 就会得到空 blob —— 表现就是
  // 「语音一直发不出去, 反复提示没有声音」。所以这里用闭包里的数组, 不受外面重置影响。
  const chunks = [];
  recChunks = chunks;
  recStart = Date.now();
  // iOS Safari 不支持 webm, 优先挑它能录的容器
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg']
    .find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  let mr;
  try { mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); }
  catch {
    try { mr = new MediaRecorder(stream); }
    catch {
      stream.getTracks().forEach((t) => t.stop());
      recStream = null;
      recHolding = false;
      hideRecOverlay();
      return toast('当前浏览器不支持录音');
    }
  }
  mr.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  mr.onerror = () => { if (isRecording) stopRecording(false); };
  mediaRecorder = mr;
  try { mr.start(); }
  catch {
    stream.getTracks().forEach((t) => t.stop());
    recStream = null;
    mediaRecorder = null;
    recHolding = false;
    hideRecOverlay();
    return toast('录音启动失败，请重试');
  }
  isRecording = true;
  startRecMeter(stream);
  tickRecTimer();
}

function tickRecTimer() {
  if (!isRecording) return;
  const sec = Math.floor((Date.now() - recStart) / 1000);
  $('recTimer').textContent = `0:${String(sec).padStart(2, '0')}`;
  if (!recCancel) {
    $('recHint').textContent = sec >= REC_MAX - 10 ? `还能说 ${REC_MAX - sec} 秒` : '手指上滑，取消发送';
  }
  if (sec >= REC_MAX) { stopRecording(true); return; }
  recTimerRaf = requestAnimationFrame(tickRecTimer);
}

// 录到的音频到底是什么容器: 按文件头判断, 不再只信 MediaRecorder 报的 mimeType
function sniffAudioType(buf) {
  const b = new Uint8Array(buf);
  if (b.length < 12) return '';
  const ascii = (s, e) => String.fromCharCode(...b.slice(s, e));
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm';
  if (ascii(0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(4, 8) === 'ftyp') return 'audio/mp4';
  return '';
}

function stopRecording(sendIt = true) {
  recHolding = false;
  recSeq++;
  cancelAnimationFrame(recTimerRaf);
  stopRecMeter();
  if (!isRecording || !mediaRecorder) { hideRecOverlay(); return; }
  isRecording = false;

  const mr = mediaRecorder;
  const stream = recStream;
  const chunks = recChunks; // 闭包数组, 最后一批 dataavailable 仍会推进来
  const dur = Math.max(1, Math.round((Date.now() - recStart) / 1000));
  recStream = null;
  mediaRecorder = null;
  recChunks = [];

  let finished = false;
  let guard = null;
  const finish = async () => {
    if (finished) return;
    finished = true;
    if (guard) clearTimeout(guard);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    hideRecOverlay();
    if (!sendIt || !peer) return;
    if (!chunks.length) return toast('没录到声音，请按住久一点再松开');
    const declared = (mr.mimeType || 'audio/webm').split(';')[0];
    const blob = new Blob(chunks, { type: declared });
    if (!blob.size) return toast('没录到声音，请按住久一点再松开');
    // 真实容器优先看文件头, 其次看 MediaRecorder 声明
    let type = '';
    try { type = sniffAudioType(await blob.slice(0, 16).arrayBuffer()); } catch { /* 忽略 */ }
    if (!type) type = declared;
    const ext = /mp4|aac|m4a/.test(type) ? '.m4a' : /ogg/.test(type) ? '.ogg' : '.webm';
    const file = new File([blob], `voice${ext}`, { type });
    // 墙钟时间只是「按了多久」, iOS 可能把结尾丢掉一部分, 所以以解码出的真实长度为准
    const real = await measureAudioSeconds(blob);
    const sendDur = real > 0 ? Math.min(dur, Math.max(1, Math.round(real))) : dur;
    toast('发送中…');
    try {
      await sendEncryptedFile('voice', file, file.name, type, sendDur);
    } catch {
      toast('语音上传失败，请重试');
    }
  };

  mr.onstop = finish;
  // 兜底: 个别浏览器 stop() 之后不触发 onstop, 不能让浮层一直挂着
  guard = setTimeout(finish, 1500);
  try {
    if (mr.state === 'inactive') finish();
    else mr.stop();
  } catch { finish(); }
}

// ================= 8. 通话 =================
const iceServers = [
  { urls: 'stun:47.82.0.187:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  {
    urls: 'turn:47.82.0.187:3478?transport=udp',
    username: 'love',
    credential: '0f46acd18fe61a4a',
  },
  {
    urls: 'turn:47.82.0.187:3478?transport=tcp',
    username: 'love',
    credential: '0f46acd18fe61a4a',
  },
];

// 采集约束: 回声消除常开, 降噪跟随用户开关
function audioConstraints() {
  return {
    echoCancellation: true,
    noiseSuppression: noiseOn,
    autoGainControl: true,
    channelCount: 1,
  };
}

async function createPeer() {
  pc = new RTCPeerConnection({ iceServers });
  pc.onicecandidate = (e) => {
    if (!callPeer) return;
    send({ type: 'signal', to: callPeer.id, signal: { type: 'ice', ice: e.candidate } });
  };
  pc.ontrack = (e) => { if (e.streams[0]) playRemoteAudio(e.streams[0]); };
  pc.oniceconnectionstatechange = () => {
    const s = pc && pc.iceConnectionState;
    if (s === 'failed' || s === 'disconnected') {
      if (iceRestartCount < 1 && callState === 'talking') {
        iceRestartCount++;
        showCallUI('reconnecting');
        restartIce();
      } else if (s === 'failed') {
        endCall('通话中断');
      }
    } else if (s === 'connected' || s === 'completed') {
      iceRestartCount = 0;
      if (callState === 'reconnecting') showCallUI('talking');
    }
  };
  pc.onconnectionstatechange = () => {
    if (pc && ['failed', 'disconnected', 'closed'].includes(pc.connectionState) && callState !== 'idle') {
      endCall('通话中断');
    }
  };
  return pc;
}

async function restartIce() {
  if (!pc || !callPeer) return;
  try {
    const offer = await pc.createOffer({ iceRestart: true });
    await pc.setLocalDescription(offer);
    send({ type: 'signal', to: callPeer.id, signal: { type: 'offer', sdp: pc.localDescription, restart: true } });
  } catch {
    endCall('重连失败');
  }
}

function unlockAudio() {
  ensureAudioCtx();
  if (!remoteAudio) {
    remoteAudio = new Audio();
    remoteAudio.style.display = 'none';
    document.body.appendChild(remoteAudio);
  }
  remoteAudio.muted = true;
  tryPlay(remoteAudio);
}

function tryPlay(audio) {
  audio.play().then(() => {
    audio.muted = false;
    if (audio.srcObject) audio.play().catch(() => {});
  }).catch(() => {
    const retry = () => { try { audio.play(); } catch { /* 忽略 */ } };
    document.addEventListener('click', retry, { once: true });
    document.addEventListener('touchstart', retry, { once: true });
  });
}

function playRemoteAudio(stream) {
  if (!remoteAudio) {
    remoteAudio = new Audio();
    remoteAudio.style.display = 'none';
    document.body.appendChild(remoteAudio);
  }
  remoteAudio.srcObject = stream;
  tryPlay(remoteAudio);
  applySpeaker();
  $('callEq').classList.add('on');
}

async function startCall() {
  if (callState !== 'idle' || !peer) return;
  // 对方不在线: 不必白响一场, 直接问要不要留个言
  if (!peer.online) return openNotePrompt(peer.id, 'offline');
  callPeer = { ...peer };
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
    ensureAudioCtx();
    localStream.getAudioTracks().forEach((t) => { t.enabled = true; });
  } catch {
    return toast('无法访问麦克风');
  }
  callState = 'calling';
  iceRestartCount = 0;
  callStartTime = 0;
  muted = false;
  speakerOn = false;
  pc = await createPeer();
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send({ type: 'call', to: callPeer.id, action: 'invite' });
  send({ type: 'signal', to: callPeer.id, signal: { type: 'offer', sdp: pc.localDescription } });
  showCallUI('calling');
  armRingTimeout();
}

// 响铃超时: 一直没人接就按未接来电处理, 并给出留言入口
function armRingTimeout() {
  clearRingTimeout();
  callRingTimer = setTimeout(() => {
    callRingTimer = null;
    if (callState !== 'calling' || !callPeer) return;
    const id = callPeer.id;
    endCall('对方无人接听');
    openNotePrompt(id, 'noanswer');
  }, CALL_RING_TIMEOUT);
}

function clearRingTimeout() {
  if (callRingTimer) { clearTimeout(callRingTimer); callRingTimer = null; }
}

function handleCall(from, fromName, action) {
  remember({ id: from, name: fromName });
  if (action === 'invite') {
    if (callState !== 'idle') {
      send({ type: 'call', to: from, action: 'busy' });
      return;
    }
    if (noteState.open) closeNotePrompt(); // 正在留言时来了新电话: 留言先放一边
    callPeer = { id: from, name: fromName || nameOf(from), avatar: avatarOf(from) };
    callState = 'ringing';
    pendingOffer = null;
    pendingIce = [];
    showCallUI('ringing');
    startRing();
    banner(callPeer, `${callPeer.name} 来电`, '正在邀请你语音通话', () => { $('callOverlay').classList.remove('hidden'); }, true);
    notifyLocal(`${callPeer.name} 来电`, '邀请你语音通话', from);
    if (navigator.vibrate) navigator.vibrate([260, 160, 260]);
  } else if (action === 'busy') {
    endCall(`${fromName || '对方'} 忙线中`);
    openNotePrompt(from, 'busy');
  } else if (action === 'accept') {
    clearRingTimeout();
    if (callState === 'calling') {
      callState = 'talking';
      showCallUI('talking');
    }
  } else if (action === 'reject') {
    endCall('对方拒绝了通话');
    openNotePrompt(from, 'rejected');
  } else if (action === 'hangup') {
    endCall('通话已结束');
  }
}

// 通话界面: 三种布局(响铃 / 呼叫 / 通话中)由按钮可见性决定
function showCallUI(mode) {
  if (!callPeer) return;
  const el = $('callOverlay');
  el.classList.remove('hidden', 'state-ringing', 'state-calling', 'state-talking', 'state-reconnecting');
  el.classList.add(`state-${mode}`);
  paintAvatar($('callAvatar'), callPeer.id, callPeer.avatar || avatarOf(callPeer.id));

  $('callKicker').textContent =
    mode === 'ringing' ? '来电' : mode === 'calling' ? '正在呼叫' : mode === 'reconnecting' ? '正在重连' : '语音通话';
  $('callTitle').textContent = callPeer.name;
  $('callStatus').textContent =
    mode === 'calling' ? '等待对方接听…' :
    mode === 'ringing' ? '邀请你语音通话…' :
    mode === 'talking' ? '00:00' :
    mode === 'reconnecting' ? '重新连接中…' : '';

  const show = (id, on) => $(id).classList.toggle('hidden', !on);

  // 通话中才可缩小为小窗; 呼叫/响铃态一律还原全屏
  const canMini = mode === 'talking' || mode === 'reconnecting';
  show('callMinBtn', canMini);
  show('callHeadSpacer', !canMini);
  if (mode === 'ringing' || mode === 'calling') {
    el.classList.remove('mini');
    el.style.removeProperty('--mini-x');
    el.style.removeProperty('--mini-y');
  }

  // 左: 响铃时是拒绝, 通话中是静音
  show('callReject', mode === 'ringing');
  show('callMute', mode === 'talking');
  $('ctlLeftLabel').textContent = mode === 'ringing' ? '拒绝' : mode === 'talking' ? (muted ? '已静音' : '静音') : '';

  // 中: 响铃是接听, 其余是挂断
  show('callAccept', mode === 'ringing');
  show('callHangup', mode === 'calling' || mode === 'talking' || mode === 'reconnecting');
  $('ctlCenterLabel').textContent = mode === 'ringing' ? '接听' : mode === 'calling' ? '取消' : '挂断';

  // 右: 通话中才有免提
  show('callSpeaker', mode === 'talking');
  $('ctlRightLabel').textContent = mode === 'talking' ? (speakerOn ? '免提中' : '免提') : '';
  $('callSpeaker').classList.toggle('on', speakerOn);
  $('callMute').classList.toggle('on', muted);

  // 空槽位不占宽度, 让按钮组始终居中
  const slots = document.querySelectorAll('.call-controls .ctl');
  if (slots[0]) slots[0].style.display = (mode === 'ringing' || mode === 'talking') ? '' : 'none';
  if (slots[2]) slots[2].style.display = mode === 'talking' ? '' : 'none';

  // 只有响铃态才允许铃声存在: 一旦进入其它状态(含接听瞬间)立即停
  if (mode !== 'ringing') stopRing();

  if (mode === 'talking' || mode === 'reconnecting') {
    callStartTime = callStartTime || Date.now();
    if (!callTimerRaf) callTimerRaf = requestAnimationFrame(tickCallTimer);
  } else {
    stopRing();
    if (callTimerRaf) cancelAnimationFrame(callTimerRaf);
    callTimerRaf = null;
  }
}

function tickCallTimer() {
  if (callState !== 'talking') { callTimerRaf = null; return; }
  const sec = Math.floor((Date.now() - callStartTime) / 1000);
  $('callStatus').textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  if ($('callOverlay').classList.contains('mini')) updateMiniInfo();
  callTimerRaf = requestAnimationFrame(tickCallTimer);
}

// ---------- 通话小窗: 缩小 / 拖动 / 还原 ----------
let miniDrag = null;

function miniBounds() {
  const el = $('callOverlay');
  const w = el.offsetWidth || 158;
  const h = el.offsetHeight || 120;
  const pad = 8;
  return { pad, maxX: Math.max(pad, window.innerWidth - w - pad), maxY: Math.max(pad, window.innerHeight - h - pad) };
}

function applyMiniPos(x, y, persist = false) {
  const el = $('callOverlay');
  const b = miniBounds();
  const px = Math.round(Math.min(Math.max(x, b.pad), b.maxX));
  const py = Math.round(Math.min(Math.max(y, b.pad), b.maxY));
  el.style.setProperty('--mini-x', `${px}px`);
  el.style.setProperty('--mini-y', `${py}px`);
  if (persist) store.set(KEY.mini, JSON.stringify({ x: px, y: py }));
  return { x: px, y: py };
}

function savedMiniPos() {
  const p = store.json(KEY.mini, null);
  if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
  const b = miniBounds();
  return { x: b.maxX, y: b.pad + 84 };
}

function updateMiniInfo() {
  if (!callPeer) return;
  paintAvatar($('miniAvatar'), callPeer.id, callPeer.avatar || avatarOf(callPeer.id));
  $('miniName').textContent = callPeer.name;
  const t = $('callStatus').textContent;
  if (t) $('miniTimer').textContent = t;
}

function minimizeCall() {
  if (callState !== 'talking' && callState !== 'reconnecting') return;
  const el = $('callOverlay');
  el.classList.add('mini');
  const p = savedMiniPos();
  applyMiniPos(p.x, p.y);
  updateMiniInfo();
}

function restoreCall() {
  const el = $('callOverlay');
  if (!el.classList.contains('mini')) return;
  el.classList.remove('mini');
  el.style.removeProperty('--mini-x');
  el.style.removeProperty('--mini-y');
  if (callState !== 'idle') showCallUI(callState === 'reconnecting' ? 'reconnecting' : callState);
}

(function setupMiniDrag() {
  const el = $('callOverlay');

  el.addEventListener('pointerdown', (e) => {
    if (!el.classList.contains('mini')) return;
    if (e.target.closest('button')) return;
    miniDrag = {
      id: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      ox: parseFloat(el.style.getPropertyValue('--mini-x')) || 0,
      oy: parseFloat(el.style.getPropertyValue('--mini-y')) || 0,
      moved: false,
    };
    try { el.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    e.preventDefault();
  });

  el.addEventListener('pointermove', (e) => {
    if (!miniDrag || e.pointerId !== miniDrag.id) return;
    const dx = e.clientX - miniDrag.sx;
    const dy = e.clientY - miniDrag.sy;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) miniDrag.moved = true;
    applyMiniPos(miniDrag.ox + dx, miniDrag.oy + dy);
  });

  const finish = (e) => {
    if (!miniDrag || (e && e.pointerId !== miniDrag.id)) return;
    const d = miniDrag;
    miniDrag = null;
    try { el.releasePointerCapture(d.id); } catch { /* 忽略 */ }
    const x = parseFloat(el.style.getPropertyValue('--mini-x')) || d.ox;
    const y = parseFloat(el.style.getPropertyValue('--mini-y')) || d.oy;
    applyMiniPos(x, y, true);
    if (!d.moved) restoreCall(); // 轻点小窗即展开
  };
  el.addEventListener('pointerup', finish);
  el.addEventListener('pointercancel', finish);

  window.addEventListener('resize', () => {
    if (!el.classList.contains('mini')) return;
    const x = parseFloat(el.style.getPropertyValue('--mini-x')) || 0;
    const y = parseFloat(el.style.getPropertyValue('--mini-y')) || 0;
    applyMiniPos(x, y, true);
  }, { passive: true });
})();

function endCall(reason) {
  if (callState === 'idle') return;
  clearRingTimeout();
  const target = callPeer;
  if (target && (callState === 'talking' || callState === 'calling' || callState === 'reconnecting')) {
    send({ type: 'call', to: target.id, action: 'hangup' });
  }
  callState = 'idle';
  callStartTime = 0;
  stopRing();
  if (callTimerRaf) cancelAnimationFrame(callTimerRaf);
  callTimerRaf = null;
  if (pc) { try { pc.close(); } catch { /* 忽略 */ } pc = null; }
  if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
  if (remoteAudio) { remoteAudio.srcObject = null; remoteAudio.remove(); remoteAudio = null; }
  pendingIce = [];
  pendingOffer = null;
  muted = false;
  speakerOn = false;
  const overlay = $('callOverlay');
  overlay.classList.add('hidden');
  overlay.classList.remove('mini', 'state-ringing', 'state-calling', 'state-talking', 'state-reconnecting');
  overlay.style.removeProperty('--mini-x');
  overlay.style.removeProperty('--mini-y');
  $('callEq').classList.remove('on');
  if (reason) toast(reason);
  if (target) callPeer = null;
}

async function acceptCall() {
  if (callState !== 'ringing' || !callPeer) return;
  // 点接听的这一刻就停铃, 不要等麦克风授权和 SDP 协商
  stopRing();
  if (navigator.vibrate) navigator.vibrate(0);
  $('callStatus').textContent = '正在接通…';
  if (!pendingOffer) { toast('连接未就绪，请重试'); return; }
  unlockAudio();
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
    ensureAudioCtx();
    localStream.getAudioTracks().forEach((t) => { t.enabled = true; });
  } catch {
    return toast('无法访问麦克风');
  }
  callState = 'talking';
  iceRestartCount = 0;
  callStartTime = 0;
  muted = false;
  pc = await createPeer();
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  try {
    await pc.setRemoteDescription(pendingOffer.sdp);
  } catch {
    endCall('连接失败');
    return;
  }
  pendingOffer = null;
  for (const c of pendingIce) { try { await pc.addIceCandidate(c); } catch { /* 忽略 */ } }
  pendingIce = [];
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  send({ type: 'signal', to: callPeer.id, signal: { type: 'answer', sdp: pc.localDescription } });
  send({ type: 'call', to: callPeer.id, action: 'accept' });
  showCallUI('talking');
}

async function handleSignal(from, signal) {
  if (!signal) return;
  if (signal.type === 'offer') {
    if (signal.restart) {
      if (pc && (callState === 'talking' || callState === 'reconnecting')) {
        try {
          await pc.setRemoteDescription(signal.sdp);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          send({ type: 'signal', to: from, signal: { type: 'answer', sdp: pc.localDescription } });
          showCallUI('reconnecting');
        } catch {
          endCall('重连失败');
        }
      }
    } else if (callState === 'ringing') {
      pendingOffer = signal;
    } else if (callState === 'idle') {
      handleCall(from, nameOf(from), 'invite');
      pendingOffer = signal;
    }
  } else if (signal.type === 'answer') {
    if (pc && (callState === 'calling' || callState === 'reconnecting')) {
      try {
        await pc.setRemoteDescription(signal.sdp);
        for (const c of pendingIce) { try { await pc.addIceCandidate(c); } catch { /* 忽略 */ } }
        pendingIce = [];
      } catch { /* 忽略: 过期 answer */ }
    }
  } else if (signal.type === 'ice') {
    if (signal.ice === undefined) return;
    if (pc && pc.remoteDescription) {
      try { await pc.addIceCandidate(signal.ice); } catch { /* 忽略 */ }
    } else {
      pendingIce.push(signal.ice);
    }
  }
}

function toggleMute() {
  if (!localStream) return;
  muted = !muted;
  localStream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
  $('callMute').classList.toggle('on', muted);
  $('ctlLeftLabel').textContent = muted ? '已静音' : '静音';
  toast(muted ? '已静音' : '已恢复');
}

// 免提: 桌面 Chrome 支持 setSinkId, 移动端多数不支持, 做能力兜底
async function applySpeaker() {
  if (!remoteAudio) return;
  if (typeof remoteAudio.setSinkId !== 'function') return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter((d) => d.kind === 'audiooutput');
    if (!outputs.length) return;
    const pick = speakerOn
      ? (outputs.find((d) => /speaker/i.test(d.label)) || outputs[outputs.length - 1])
      : (outputs.find((d) => /default/i.test(d.label)) || outputs[0]);
    await remoteAudio.setSinkId(pick.deviceId);
  } catch { /* 忽略 */ }
}

function toggleSpeaker() {
  if (typeof remoteAudio?.setSinkId !== 'function') return toast('当前设备不支持切换扬声器');
  speakerOn = !speakerOn;
  applySpeaker();
  $('callSpeaker').classList.toggle('on', speakerOn);
  $('ctlRightLabel').textContent = speakerOn ? '免提中' : '免提';
}

// ---------- 通话降噪开关(通话界面左上角) ----------
function updateNoiseUI() {
  const b = $('callNoiseBtn');
  if (!b) return;
  b.classList.toggle('on', noiseOn);
  b.setAttribute('aria-pressed', noiseOn ? 'true' : 'false');
  const label = $('callNoiseLabel');
  if (label) label.textContent = noiseOn ? '降噪 开' : '降噪 关';
}

async function applyNoiseToLiveTrack() {
  if (!localStream) return;
  for (const t of localStream.getAudioTracks()) {
    try {
      await t.applyConstraints({ noiseSuppression: noiseOn, echoCancellation: true, autoGainControl: true });
    } catch { /* 部分设备不支持运行期调整, 下次通话生效 */ }
  }
}

function toggleNoise() {
  noiseOn = !noiseOn;
  store.set(KEY.noise, noiseOn ? '1' : '0');
  updateNoiseUI();
  applyNoiseToLiveTrack();
  toast(noiseOn ? '降噪已开启' : '降噪已关闭，环境声会更明显');
}

// ---------- 未接来电留言 ----------
// 通话没接通时弹出: 先把「未接来电」记进聊天(对方即使没看到留言也知道你打过),
// 然后可以录一段语音挂在这条记录上发过去 —— 把「打不通」变成一次说得上的沟通。

function openNotePrompt(peerId, reason) {
  if (!peerId || callState !== 'idle' || noteState.open) return;
  Object.assign(noteState, {
    open: true, peerId, reason: reason || 'noanswer',
    recording: false, mr: null, stream: null, chunks: [], start: 0,
  });
  paintAvatar($('noteAvatar'), peerId, avatarOf(peerId));
  $('noteTitle').textContent = nameOf(peerId);
  $('noteSub').textContent = NOTE_REASON_TEXT[reason] || '通话未接通';
  $('noteHint').textContent = '给 TA 留一段话吧';
  $('noteRec').classList.add('hidden');
  $('noteStart').classList.remove('hidden');
  $('noteSend').classList.add('hidden');
  $('noteOverlay').classList.remove('hidden');
  send({ type: 'callMiss', to: peerId, reason: reason || 'noanswer' });
}

function closeNotePrompt() {
  if (noteState.recording) stopNoteRecording(false);
  noteState.open = false;
  noteState.peerId = '';
  $('noteOverlay').classList.add('hidden');
}

function buildNoteBars() {
  const box = $('noteBars');
  if (box.childElementCount) return;
  for (let i = 0; i < 22; i++) box.appendChild(document.createElement('i'));
}

// 留言界面的音量条(和按住说话共用同一套画法, 只是画在留言卡片里)
function startNoteMeter(stream) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    noteState.ctx = ctx;
    noteState.analyser = analyser;
    const buf = new Uint8Array(analyser.frequencyBinCount);
    const bars = [...$('noteBars').children];
    const mid = (bars.length - 1) / 2;
    const loop = () => {
      if (!noteState.recording || !noteState.analyser) return;
      noteState.analyser.getByteFrequencyData(buf);
      let sum = 0;
      for (let i = 2; i < 42; i++) sum += buf[i];
      const level = Math.min(1, sum / (40 * 170));
      bars.forEach((b, i) => {
        const dist = Math.abs(i - mid) / mid;
        b.style.height = Math.round(6 + level * 50 * (1 - dist * 0.72)) + 'px';
      });
      noteState.meterRaf = requestAnimationFrame(loop);
    };
    noteState.meterRaf = requestAnimationFrame(loop);
  } catch { /* 没有可视化也不影响录音 */ }
}

function stopNoteMeter() {
  if (noteState.meterRaf) cancelAnimationFrame(noteState.meterRaf);
  noteState.meterRaf = 0;
  noteState.analyser = null;
  if (noteState.ctx) { try { noteState.ctx.close(); } catch { /* 忽略 */ } noteState.ctx = null; }
}

function tickNoteTimer() {
  if (!noteState.recording) return;
  const sec = Math.floor((Date.now() - noteState.start) / 1000);
  $('noteTimer').textContent = `0:${String(sec).padStart(2, '0')}`;
  if (sec >= REC_MAX) { stopNoteRecording(true); return; } // 到 60 秒自动收尾发送
  noteState.raf = requestAnimationFrame(tickNoteTimer);
}

async function startNoteRecording() {
  if (!noteState.open || noteState.recording) return;
  if (isRecording) return toast('正在录音，先把按住说话松开');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return toast('需要用 https 地址打开才能录音');
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
  } catch (e) {
    const name = e && e.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') toast('没有麦克风权限，请到系统设置里允许');
    else if (name === 'NotFoundError') toast('没有找到麦克风');
    else toast('无法访问麦克风');
    return;
  }
  if (!noteState.open) { stream.getTracks().forEach((t) => t.stop()); return; }

  // iOS Safari 不支持 webm, 优先挑它能录的容器
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg']
    .find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  let mr;
  try { mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); }
  catch {
    try { mr = new MediaRecorder(stream); }
    catch {
      stream.getTracks().forEach((t) => t.stop());
      return toast('当前浏览器不支持录音');
    }
  }
  const chunks = []; // 每个 recorder 持有自己的数组: 最后一批 dataavailable 在 stop() 之后才到
  mr.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  mr.onerror = () => { if (noteState.recording) stopNoteRecording(false); };
  noteState.stream = stream;
  noteState.mr = mr;
  noteState.chunks = chunks;
  noteState.start = Date.now();
  noteState.recording = true;
  try { mr.start(); }
  catch {
    stream.getTracks().forEach((t) => t.stop());
    noteState.stream = null;
    noteState.mr = null;
    noteState.recording = false;
    return toast('录音启动失败，请重试');
  }

  buildNoteBars();
  for (const b of $('noteBars').children) b.style.height = '6px';
  $('noteTimer').textContent = '0:00';
  $('noteRec').classList.remove('hidden');
  $('noteStart').classList.add('hidden');
  $('noteSend').classList.remove('hidden');
  $('noteHint').textContent = '说完点「发送」';
  startNoteMeter(stream);
  tickNoteTimer();
}

function stopNoteRecording(sendIt) {
  if (!noteState.recording || !noteState.mr) return;
  noteState.recording = false;
  cancelAnimationFrame(noteState.raf);
  stopNoteMeter();

  const mr = noteState.mr;
  const stream = noteState.stream;
  const chunks = noteState.chunks;
  const peerId = noteState.peerId;
  const dur = Math.max(1, Math.round((Date.now() - noteState.start) / 1000));
  noteState.mr = null;
  noteState.stream = null;
  noteState.chunks = [];
  $('noteRec').classList.add('hidden');

  let finished = false;
  let guard = null;
  const finish = async () => {
    if (finished) return;
    finished = true;
    if (guard) clearTimeout(guard);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (!sendIt) return;
    if (!chunks.length) return toast('没录到声音，请再说久一点');
    const declared = (mr.mimeType || 'audio/webm').split(';')[0];
    const blob = new Blob(chunks, { type: declared });
    if (!blob.size) return toast('没录到声音，请再说久一点');
    let type = '';
    try { type = sniffAudioType(await blob.slice(0, 16).arrayBuffer()); } catch { /* 忽略 */ }
    if (!type) type = declared;
    const ext = /mp4|aac|m4a/.test(type) ? '.m4a' : /ogg/.test(type) ? '.ogg' : '.webm';
    const file = new File([blob], `note${ext}`, { type });
    // iOS 容器里的时长不可信, 以解码出的真实长度为准
    const real = await measureAudioSeconds(blob);
    const sendDur = real > 0 ? Math.min(dur, Math.max(1, Math.round(real))) : dur;
    toast('发送中…');
    try {
      if (!e2ee.ready) { toast(e2ee.error || '加密尚未就绪'); return; }
      const meta = await uploadEncrypted(file, file.name);
      const box = await e2eeBox(peerId, { kind: 'call', name: file.name, mime: type, duration: sendDur, ...meta });
      if (!send({ type: 'e2eeNote', to: peerId, url: meta.url, box })) return;
      closeNotePrompt();
      toast('留言已发送');
    } catch {
      closeNotePrompt();
      toast('留言上传失败，请重试');
    }
  };

  mr.onstop = finish;
  guard = setTimeout(finish, 1500); // 个别浏览器 stop() 之后不触发 onstop
  try {
    if (mr.state === 'inactive') finish();
    else mr.stop();
  } catch { finish(); }
}

// ================= 9. 输入栏 / 面板 / 上传 =================
async function sendText() {
  if (!peer) return;
  const input = $('textInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  updateSendBtn();
  if (!voiceMode) input.focus();
  if (!e2ee.ready) { toast(e2ee.error || '加密尚未就绪，消息未发送'); return; }
  try {
    const box = await e2eeBox(peer.id, { kind: 'text', text });
    send({ type: 'e2eeSend', to: peer.id, box });
  } catch (e) {
    toast('加密发送失败：' + (e.message || '未知错误'));
  }
}
$('sendBtn').onclick = sendText;

// 输入框有内容时显示「发送」, 否则显示「更多」
let voiceMode = store.get(KEY.voiceMode) === '1';
function updateSendBtn() {
  const has = $('textInput').value.trim().length > 0;
  $('sendBtn').classList.toggle('hidden', voiceMode || !has);
  $('moreBtn').classList.toggle('hidden', voiceMode || has);
}

function applyVoiceMode(focusInput = false) {
  $('voiceBar').classList.toggle('hidden', !voiceMode);
  $('textInput').classList.toggle('hidden', voiceMode);
  $('voiceToggle').classList.toggle('on', voiceMode);
  $('voiceToggle').setAttribute('aria-label', voiceMode ? '切换键盘输入' : '切换语音输入');
  closePanels();
  updateSendBtn();
  if (focusInput && !voiceMode) $('textInput').focus();
}

// typing 提示 2s debounce
let typingDebounce = null;
$('textInput').addEventListener('input', () => {
  updateSendBtn();
  if (!peer) return;
  if (!typingDebounce) send({ type: 'typing', to: peer.id });
  clearTimeout(typingDebounce);
  typingDebounce = setTimeout(() => { typingDebounce = null; }, 2000);
});
$('textInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { clearTimeout(typingDebounce); typingDebounce = null; sendText(); }
});
$('textInput').addEventListener('focus', () => {
  setTimeout(() => { $('msgList').scrollTop = $('msgList').scrollHeight; }, 260);
});

// 键盘交互: 输入时向下拖动聊天区域 → 收起键盘
(function setupDragToDismissKeyboard() {
  const list = $('msgList');
  let startY = 0;
  let startX = 0;
  let tracking = false;
  const inputFocused = () => document.activeElement === $('textInput');

  list.addEventListener('touchstart', (e) => {
    if (!inputFocused()) { tracking = false; return; }
    const t = e.touches[0];
    startY = t.clientY;
    startX = t.clientX;
    tracking = true;
  }, { passive: true });

  list.addEventListener('touchmove', (e) => {
    if (!tracking) return;
    const t = e.touches[0];
    const dy = t.clientY - startY;
    const dx = Math.abs(t.clientX - startX);
    // 明显的向下拖动, 且不是横向滑动 → 收起键盘
    if (dy > 28 && dy > dx * 1.5) {
      tracking = false;
      $('textInput').blur();
      if (window.getSelection) window.getSelection().removeAllRanges();
    }
  }, { passive: true });

  list.addEventListener('touchend', () => { tracking = false; }, { passive: true });
})();

// 更多面板: 相册 / 拍照 / 文件 / 表情
function closePanels() {
  $('morePanel').classList.add('hidden');
  $('emojiPanel').classList.add('hidden');
  $('emojiBtn').classList.remove('open');
  $('emojiBtn').setAttribute('aria-expanded', 'false');
  $('moreBtn').classList.remove('open');
}
function toggleMorePanel() {
  const p = $('morePanel');
  const willOpen = p.classList.contains('hidden');
  closePanels();
  if (willOpen) {
    p.classList.remove('hidden');
    $('moreBtn').classList.add('open');
  }
}
$('moreBtn').onclick = (e) => { e.stopPropagation(); toggleMorePanel(); };
$('albumBtn').onclick = () => { closePanels(); $('imgPicker').click(); };
// 独立带 capture 的 input: iOS / 安卓都会直接拉起相机, 不再依赖系统是否给「拍照」选项
$('cameraBtn').onclick = () => { closePanels(); $('cameraPicker').click(); };
$('fileBtn').onclick = () => { closePanels(); $('filePicker').click(); };
$('voiceToggle').onclick = () => {
  voiceMode = !voiceMode;
  store.set(KEY.voiceMode, voiceMode ? '1' : '0');
  applyVoiceMode(true);
};

// ---------- 语音通话: 入口在输入框旁的「+」面板里 ----------
$('callBtn').onclick = () => {
  closePanels();
  unlockAudio();
  if (callState === 'idle') startCall();
};

async function uploadFile(file) {
  const ext = (file.name.match(/\.[^.]+$/) || ['.bin'])[0];
  const resp = await fetch('/api/upload', {
    method: 'POST',
    body: file,
    headers: { 'X-File-Ext': ext },
  });
  if (!resp.ok) throw new Error('upload failed');
  const j = await resp.json();
  return j.url;
}

// 端到端加密上传: 文件字节先用随机密钥加密, 服务器只拿到一段看不懂的二进制
async function uploadEncrypted(blob, name) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const enc = await e2ee.enc.encryptBytes(bytes);
  const sealed = new Blob([enc.ct], { type: 'application/octet-stream' });
  const url = await uploadFile(new File([sealed], 'blob.bin', { type: 'application/octet-stream' }));
  return { url, fileKey: enc.key, fileIv: enc.iv };
}

async function sendEncryptedFile(kind, blob, name, mime, duration) {
  if (!peer || !e2ee.ready) { toast(e2ee.error || '加密尚未就绪'); return; }
  try {
    const meta = await uploadEncrypted(blob, name);
    const plain = { kind, name, mime, ...meta };
    if (duration) plain.duration = duration;
    const box = await e2eeBox(peer.id, plain);
    send({ type: 'e2eeSend', to: peer.id, box, url: meta.url });
  } catch (e) {
    console.error('[e2ee] 文件加密发送失败', e);
    toast('加密发送失败，请重试');
  }
}

async function readAndSend(file, kind) {
  if (!file || !peer) return;
  if (file.size > 8 * 1024 * 1024) return toast('文件不能超过 8MB');
  toast('上传中…');
  try {
    let toUpload = file;
    if (kind === 'image' && file.type.startsWith('image/')) toUpload = await compressImage(file);
    await sendEncryptedFile(kind, toUpload, file.name, toUpload.type || 'application/octet-stream');
  } catch {
    toast('上传失败');
  }
}

// 图片压缩: 最长边 1200px, JPEG 0.82
function compressImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const maxSide = 1200;
      let { width, height } = img;
      if (width > maxSide || height > maxSide) {
        const ratio = maxSide / Math.max(width, height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('compress failed'));
        const name = file.name.replace(/\.[^.]+$/, '.jpg');
        resolve(new File([blob], name, { type: 'image/jpeg' }));
      }, 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('load failed')); };
    img.src = url;
  });
}

/**
 * 把整张图缩放成正方形。
 * 注意: 旧实现是「从中心截取 size×size」, 裁剪区一旦大于 320 就只剩中间一小块,
 * 换完头像后看起来「被挡住了一半」——现在整张缩放, 裁剪时选了什么就是什么。
 */
function resizeToSquare(file, size) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, 0, 0, size, size);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('compress failed'));
        resolve(new File([blob], 'avatar.jpg', { type: 'image/jpeg' }));
      }, 'image/jpeg', 0.9);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('load failed')); };
    img.src = url;
  });
}

$('imgPicker').addEventListener('change', (e) => {
  readAndSend(e.target.files[0], 'image');
  e.target.value = '';
});
$('cameraPicker').addEventListener('change', (e) => {
  readAndSend(e.target.files[0], 'image');
  e.target.value = '';
});
$('filePicker').addEventListener('change', (e) => {
  readAndSend(e.target.files[0], 'file');
  e.target.value = '';
});

// 表情: 收在「更多」面板里, 输入栏少一个按钮
const EMOJIS = ['❤️', '😊', '😘', '🥰', '😭', '😮', '🤔', '👏', '🌙', '☀️',
  '😂', '🤣', '😍', '😜', '🤗', '😇', '😴', '🥺', '😳', '🔥',
  '💔', '💖', '💝', '💕', '✨', '🌟', '🎉', '🍀', '🌹', '🐱',
  '🍰', '☕', '🎵', '💤', '🙏', '👍', '💪', '👋', '🫶', '🥹'];

function toggleEmojiPanel() {
  const panel = $('emojiPanel');
  const btn = $('emojiBtn');
  const willOpen = panel.classList.contains('hidden');
  if (!willOpen) {
    panel.classList.add('hidden');
    btn.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
    return;
  }
  if (!panel.dataset.built) {
    panel.dataset.built = '1';
    for (const e of EMOJIS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emoji-cell';
      b.textContent = e;
      b.onclick = () => {
        $('textInput').value += e;
        updateSendBtn();
        $('textInput').focus();
      };
      panel.appendChild(b);
    }
  }
  panel.classList.remove('hidden');
  btn.classList.add('open');
  btn.setAttribute('aria-expanded', 'true');
}
$('emojiBtn').onclick = (e) => { e.stopPropagation(); toggleEmojiPanel(); };
document.addEventListener('click', (e) => {
  const mp = $('morePanel');
  if (!mp.classList.contains('hidden') && !mp.contains(e.target) && !e.target.closest('#moreBtn')) closePanels();
});

// 按住说话: Pointer 事件 + 指针捕获, 上滑超过阈值即进入取消区
(function setupPressToTalk() {
  const bar = $('voiceBar');
  let pid = null;
  let startY = 0;

  const release = (sendIt) => {
    if (pid === null) return;
    pid = null;
    bar.classList.remove('holding', 'cancel');
    bar.textContent = '按住 说话';
    stopRecording(sendIt);
  };

  bar.addEventListener('pointerdown', (e) => {
    if (pid !== null) return;
    e.preventDefault();
    pid = e.pointerId;
    startY = e.clientY;
    try { bar.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    bar.classList.add('holding');
    bar.textContent = '松开 发送';
    startRecording();
  });

  bar.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pid) return;
    setRecCancel(startY - e.clientY > 70);
  });

  bar.addEventListener('pointerup', (e) => { if (e.pointerId === pid) release(!recCancel); });
  bar.addEventListener('pointercancel', (e) => { if (e.pointerId === pid) release(false); });
  bar.addEventListener('lostpointercapture', () => { if (pid !== null) release(false); });
  bar.addEventListener('contextmenu', (e) => e.preventDefault());

  // 兜底: 指针捕获失败或事件被系统吞掉时, 仍然要能结束录音, 否则会一直录到 60 秒
  window.addEventListener('pointerup', (e) => { if (pid !== null && e.pointerId === pid) release(!recCancel); }, true);
  window.addEventListener('pointercancel', (e) => { if (pid !== null && e.pointerId === pid) release(false); }, true);
  window.addEventListener('blur', () => { if (pid !== null) release(false); });
  document.addEventListener('visibilitychange', () => { if (pid !== null && document.visibilityState !== 'visible') release(false); });
})();

// 通话按钮
$('callAccept').onclick = () => { unlockAudio(); acceptCall(); };
$('callReject').onclick = () => {
  if (callPeer) send({ type: 'call', to: callPeer.id, action: 'reject' });
  endCall('已拒绝');
};
$('callHangup').onclick = () => endCall();
$('callMute').onclick = toggleMute;
$('callSpeaker').onclick = toggleSpeaker;
$('callMinBtn').onclick = minimizeCall;
$('miniRestore').onclick = (e) => { e.stopPropagation(); restoreCall(); };
$('miniHangup').onclick = (e) => { e.stopPropagation(); endCall(); };
$('callNoiseBtn').onclick = toggleNoise;

// 未接来电留言界面
$('noteStart').onclick = () => { ensureAudioCtx(); startNoteRecording(); };
$('noteSend').onclick = () => stopNoteRecording(true);
$('noteCancel').onclick = closeNotePrompt;
$('noteOverlay').addEventListener('click', (e) => {
  if (e.target === $('noteOverlay') && !noteState.recording) closeNotePrompt();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && noteState.open && !noteState.recording) closeNotePrompt();
});

// ================= 10. 头像裁剪 =================
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('load failed'));
    im.src = url;
  });
}

// 肤色判别(YCbCr 区间), 兼容多数肤色
function skinScore(r, g, b) {
  if (r < 70 || r < g || r < b) return 0;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 ? 1 : 0;
}

function clampSquare(cx, cy, side, w, h) {
  const s = Math.max(32, Math.min(side, Math.min(w, h)));
  return { x: clampNum(cx - s / 2, 0, w - s), y: clampNum(cy - s / 2, 0, h - s), side: s };
}

/**
 * 自动找出适合做头像的方形区域。
 * 1) 浏览器带 FaceDetector 就直接用人脸;
 * 2) 否则把图缩到 ~96px, 逐像素算「细节 + 肤色 + 中心偏置」的显著度,
 *    再用积分图扫不同边长的方形窗口, 取平均显著度最高的那个。
 *    窗口偏大一点更保险: 头像里要露出发型和肩膀, 贴太紧反而像被裁掉半张脸。
 */
async function detectFocus(source, sw, sh) {
  try {
    if (typeof window.FaceDetector === 'function') {
      const fd = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 6 });
      const faces = await fd.detect(source);
      if (faces && faces.length) {
        const box = faces
          .map((f) => f.boundingBox)
          .sort((a, b) => b.width * b.height - a.width * a.height)[0];
        const side = Math.max(box.width, box.height) * 1.7;
        return clampSquare(box.x + box.width / 2, box.y + box.height * 0.44, side, sw, sh);
      }
    }
  } catch { /* 不支持就走显著性 */ }

  const scale = 96 / Math.max(sw, sh);
  const W = Math.max(8, Math.round(sw * scale));
  const H = Math.max(8, Math.round(sh * scale));
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;

  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];

  // 积分图: ii[(y+1)*(W+1)+(x+1)] = 左上角到 (x,y) 的显著度之和
  const sal = new Float32Array(W * H);
  const ii = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const xm = Math.max(0, x - 1);
      const xp = Math.min(W - 1, x + 1);
      const ym = Math.max(0, y - 1);
      const yp = Math.min(H - 1, y + 1);
      const gx = lum[y * W + xp] - lum[y * W + xm];
      const gy = lum[yp * W + x] - lum[ym * W + x];
      const detail = Math.sqrt(gx * gx + gy * gy) / 255;
      const skin = skinScore(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
      const nx = (x + 0.5) / W - 0.5;
      const ny = (y + 0.5) / H - 0.45; // 人像的脸通常略偏上
      const center = Math.exp(-(nx * nx + ny * ny) / 0.1);
      const v = detail * 0.85 + skin * 1.25 + center * 0.16;
      sal[i] = v;
      row += v;
      ii[(y + 1) * (W + 1) + (x + 1)] = ii[y * (W + 1) + (x + 1)] + row;
    }
  }

  const minSide = Math.min(W, H);
  let best = { score: -1, x: 0, y: 0, s: minSide };
  for (const frac of [0.62, 0.72, 0.82, 0.92, 1]) {
    const s = Math.max(6, Math.round(minSide * frac));
    // 同样显著度下, 窗口越大越不容易把脸切掉
    const bias = 0.92 + 0.08 * frac;
    for (let y = 0; y + s <= H; y += 2) {
      for (let x = 0; x + s <= W; x += 2) {
        const sum = ii[(y + s) * (W + 1) + (x + s)] - ii[y * (W + 1) + (x + s)]
          - ii[(y + s) * (W + 1) + x] + ii[y * (W + 1) + x];
        const score = (sum / (s * s)) * bias;
        if (score > best.score) best = { score, x, y, s };
      }
    }
  }

  // 窗口内再按显著度求一次质心, 把窗口挪过去, 修正偏置带来的上下偏移
  let wsum = 0;
  let wx = 0;
  let wy = 0;
  for (let y = best.y; y < best.y + best.s; y++) {
    for (let x = best.x; x < best.x + best.s; x++) {
      const v = sal[y * W + x];
      wsum += v;
      wx += v * (x + 0.5);
      wy += v * (y + 0.5);
    }
  }
  if (wsum > 0) {
    best.x = clampNum(Math.round(wx / wsum - best.s / 2), 0, W - best.s);
    best.y = clampNum(Math.round(wy / wsum - best.s / 2), 0, H - best.s);
  }

  return clampSquare((best.x + best.s / 2) / scale, (best.y + best.s / 2) / scale, best.s / scale, sw, sh);
}

async function openCropper(file) {
  // 先在幕后解码并限制尺寸: 打开裁剪器时尺寸已经就绪, 不会出现「先小后大」的跳变
  let work = null;
  let w = 0;
  let h = 0;
  let src = '';
  try {
    const raw = URL.createObjectURL(file);
    try {
      const im = await loadImage(raw);
      const max = 1600;
      w = im.naturalWidth;
      h = im.naturalHeight;
      if (w > max || h > max) {
        const r = max / Math.max(w, h);
        w = Math.round(w * r);
        h = Math.round(h * r);
      }
      work = document.createElement('canvas');
      work.width = w;
      work.height = h;
      work.getContext('2d').drawImage(im, 0, 0, w, h);
      const blob = await new Promise((res) => work.toBlob(res, 'image/jpeg', 0.92));
      if (!blob) throw new Error('decode failed');
      src = URL.createObjectURL(blob);
    } finally {
      URL.revokeObjectURL(raw);
    }
  } catch {
    toast('图片读取失败，请换一张');
    return false;
  }

  // 自动选区在进界面之前就算好
  const focus = await detectFocus(work, w, h);

  return new Promise((resolve) => {
    const stage = $('cropStage');
    const img = $('cropImg');
    const box = $('cropBox');
    const handle = $('cropHandle');
    const overlay = $('cropOverlay');
    let done = false;
    let drag = null;
    // 状态统一用「原图像素」记录, 显示时再乘缩放
    const state = { x: 0, y: 0, side: Math.min(w, h), dispW: 1, dispH: 1 };

    const k = () => state.dispW / w;
    const applyBox = () => {
      const offX = (stage.clientWidth - state.dispW) / 2;
      const offY = (stage.clientHeight - state.dispH) / 2;
      const r = k();
      box.style.left = `${offX + state.x * r}px`;
      box.style.top = `${offY + state.y * r}px`;
      box.style.width = `${state.side * r}px`;
      box.style.height = `${state.side * r}px`;
    };

    const fit = () => {
      const sw2 = stage.clientWidth || 300;
      const sh2 = stage.clientHeight || 300;
      const ir = w / h;
      const sr = sw2 / sh2;
      const extreme = ir > 2.2 || ir < 0.45; // 特别细长的图铺满裁剪台, 否则留白太多
      let dispW;
      let dispH;
      if (extreme) {
        if (ir > 1) { dispH = sh2; dispW = dispH * ir; } else { dispW = sw2; dispH = dispW / ir; }
      } else if (ir > sr) { dispW = sw2; dispH = dispW / ir; } else { dispH = sh2; dispW = dispH * ir; }
      state.dispW = dispW;
      state.dispH = dispH;
      img.style.width = `${dispW}px`;
      img.style.height = `${dispH}px`;
      img.style.left = `${(sw2 - dispW) / 2}px`;
      img.style.top = `${(sh2 - dispH) / 2}px`;
    };

    // 从「整图居中」平滑过渡到自动选区, 不做突兀的跳变
    const animateTo = (target) => {
      const from = { x: (w - state.side) / 2, y: (h - state.side) / 2, side: state.side };
      const t0 = performance.now();
      const dur = 240;
      const step = (now) => {
        if (done) return;
        const p = Math.min(1, (now - t0) / dur);
        const e = 1 - Math.pow(1 - p, 3);
        state.x = from.x + (target.x - from.x) * e;
        state.y = from.y + (target.y - from.y) * e;
        state.side = from.side + (target.side - from.side) * e;
        applyBox();
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };

    const onDown = (e) => {
      if (done) return;
      e.preventDefault();
      e.stopPropagation();
      drag = {
        id: e.pointerId,
        mode: e.target === handle ? 'grip' : 'move',
        sx: e.clientX,
        sy: e.clientY,
        ox: state.x,
        oy: state.y,
        os: state.side,
      };
      box.classList.add('dragging');
      try { box.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    };

    const onMove = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const r = k();
      const dx = (e.clientX - drag.sx) / r;
      const dy = (e.clientY - drag.sy) / r;
      if (drag.mode === 'move') {
        state.x = clampNum(drag.ox + dx, 0, w - state.side);
        state.y = clampNum(drag.oy + dy, 0, h - state.side);
      } else {
        const max = Math.min(w - state.x, h - state.y);
        state.side = clampNum(drag.os + Math.max(dx, dy), Math.min(w, h) * 0.25, max);
      }
      applyBox();
    };

    const onUp = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      try { box.releasePointerCapture(drag.id); } catch { /* 忽略 */ }
      box.classList.remove('dragging');
      drag = null;
    };

    const cleanup = () => {
      done = true;
      box.removeEventListener('pointerdown', onDown);
      box.removeEventListener('pointermove', onMove);
      box.removeEventListener('pointerup', onUp);
      box.removeEventListener('pointercancel', onUp);
      window.removeEventListener('resize', onResize);
      if (src) URL.revokeObjectURL(src);
      overlay.classList.add('hidden');
      overlay.classList.remove('preparing');
      $('cropConfirm').disabled = false;
    };

    const onResize = () => { if (!done) { fit(); applyBox(); } };

    box.addEventListener('pointerdown', onDown);
    box.addEventListener('pointermove', onMove);
    box.addEventListener('pointerup', onUp);
    box.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', onResize);

    overlay.classList.add('preparing');
    overlay.classList.remove('hidden');
    $('cropConfirm').disabled = true;

    img.onload = () => {
      fit();
      state.side = Math.min(w, h);
      state.x = (w - state.side) / 2;
      state.y = (h - state.side) / 2;
      applyBox();
      overlay.classList.remove('preparing');
      $('cropConfirm').disabled = false;
      animateTo(focus);
    };
    img.onerror = () => { cleanup(); resolve(false); toast('图片加载失败，请换一张'); };
    img.src = src;

    $('cropCancel').onclick = () => { cleanup(); resolve(false); };
    $('cropConfirm').onclick = () => {
      const s = Math.max(32, Math.round(state.side));
      const sx = Math.round(clampNum(state.x, 0, w - s));
      const sy = Math.round(clampNum(state.y, 0, h - s));
      let canvas;
      try {
        canvas = document.createElement('canvas');
        canvas.width = s;
        canvas.height = s;
        canvas.getContext('2d').drawImage(work, sx, sy, s, s, 0, 0, s, s);
      } catch {
        cleanup();
        resolve(false);
        return toast('图片处理失败');
      }
      $('cropConfirm').disabled = true;
      canvas.toBlob((blob) => {
        cleanup();
        resolve(blob ? new File([blob], 'avatar.jpg', { type: 'image/jpeg' }) : false);
      }, 'image/jpeg', 0.92);
    };
  });
}

// ================= 11. 后台推送 (Web Push) =================
function urlB64ToUint8Array(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

async function ensureSW() {
  if (!pushApi.supported) return null;
  if (pushApi.reg) return pushApi.reg;
  try {
    pushApi.reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    return pushApi.reg;
  } catch {
    return null;
  }
}

function pushWanted() {
  return store.get(KEY.push) === '1';
}

// Service Worker 回传: 通知点击 / 订阅轮换
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data || {};
    // 朋友圈推送点进来: 直接打开朋友圈页面
    if (d.type === 'push-open' && d.kind === 'moment') {
      if (me) openMoments();
      return;
    }
    if (d.type === 'push-open' && /^[1-9]\d{5}$/.test(d.peerId || '')) {
      if (friends.some((f) => f.id === d.peerId)) openChat(d.peerId);
      else {
        activePeerId = d.peerId;
        showView('friends');
        toast('对方还不在好友列表里');
      }
    }
    if (d.type === 'push-resubscribe' && d.subscription) {
      pushApi.sub = d.subscription;
      send({ type: 'pushSubscribe', subscription: d.subscription });
    }
  });
}

async function subscribePush() {
  const reg = await ensureSW();
  if (!reg) return null;
  let sub = null;
  try { sub = await reg.pushManager.getSubscription(); } catch { /* 忽略 */ }
  if (!sub) {
    const { key } = await fetch('/api/push/key').then((r) => r.json());
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlB64ToUint8Array(key),
    });
  }
  pushApi.sub = sub;
  send({ type: 'pushSubscribe', subscription: sub.toJSON() });
  return sub;
}

async function syncPush() {
  if (!pushWanted() || !pushApi.supported) return;
  try { await subscribePush(); } catch { /* 忽略 */ }
  updateNotifyUI();
}

async function enablePush(quiet = false) {
  if (!pushApi.supported) {
    if (!quiet) toast('当前环境不支持后台推送（需要 HTTPS）');
    return false;
  }
  if (notifyPermission() !== 'granted') {
    try { await Notification.requestPermission(); } catch { /* 忽略 */ }
  }
  if (notifyPermission() !== 'granted') {
    if (!quiet) toast('需要允许浏览器通知后才能后台提醒');
    return false;
  }
  let sub = null;
  try { sub = await subscribePush(); } catch { sub = null; }
  if (!sub) {
    if (!quiet) toast('订阅失败，请稍后再试');
    return false;
  }
  store.set(KEY.push, '1');
  updateNotifyUI();
  if (!quiet) toast('后台推送已开启');
  return true;
}

async function disablePush(quiet = false) {
  store.set(KEY.push, '0');
  const sub = pushApi.sub || (pushApi.reg ? await pushApi.reg.pushManager.getSubscription().catch(() => null) : null);
  if (sub) {
    send({ type: 'pushUnsubscribe', endpoint: sub.endpoint });
    try { await sub.unsubscribe(); } catch { /* 忽略 */ }
  }
  pushApi.sub = null;
  updateNotifyUI();
  if (!quiet) toast('后台推送已关闭');
}

// ================= 12. 设置 / 动态 / 入口 =================
$('backBtn').onclick = closeChat;

// ---------- 好友操作 ----------
function addFriend() {
  const raw = $('addInput').value.trim();
  if (!/^[1-9]\d{5}$/.test(raw)) return toast('请输入对方的 6 位数字 ID');
  if (me && raw === me.id) return toast('不能添加自己');
  if (friends.some((f) => f.id === raw)) return toast('对方已经是你的好友');
  send({ type: 'friendRequest', toId: raw });
  $('addInput').value = '';
  addRowTouched = true;
  if (friends.length) setAddRowOpen(false);
}
$('addBtn').onclick = addFriend;
$('addInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') addFriend(); });
$('addInput').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
});
$('addToggle').onclick = () => {
  const open = $('addRow').classList.contains('collapsed');
  addRowTouched = true;
  setAddRowOpen(open);
  if (!open) $('addInput').value = '';
};

// ---------- 设置面板 ----------
function openSettings() { $('settingsOverlay').classList.remove('hidden'); }
function closeSettings() { $('settingsOverlay').classList.add('hidden'); }
$('meBtn').onclick = openSettings;
$('settingsClose').onclick = closeSettings;
$('settingsOverlay').addEventListener('click', (e) => {
  if (e.target === $('settingsOverlay')) closeSettings();
});
$('pickAvatarBtn').onclick = () => $('avatarPicker').click();
$('pickBgBtn').onclick = () => $('bgPicker').click();
$('notifyToggle').onclick = toggleNotify;
$('msgSoundBtn').onclick = () => cycleSound('msg');
$('callSoundBtn').onclick = () => cycleSound('call');
$('copyIdBtn').onclick = async () => {
  if (!me) return;
  try {
    await navigator.clipboard.writeText(me.id);
    toast('ID 已复制');
  } catch {
    toast(`我的 ID：${me.id}`);
  }
};

// ---------- 访问地址 / 安全上下文 ----------
let canonicalUrl = '';
async function loadSiteInfo() {
  try {
    const j = await fetch('/api/info', { cache: 'no-store' }).then((r) => r.json());
    canonicalUrl = j.canonical || '';
  } catch { canonicalUrl = ''; }
  applySiteUI();
}

function applySiteUI() {
  const secure = window.isSecureContext;
  const bar = $('secureBar');
  // 只有「非加密访问」才提示; 加密站点上不打扰
  bar.classList.toggle('hidden', secure || !canonicalUrl);
  $('siteRow').classList.toggle('hidden', !canonicalUrl);
  $('siteSub').textContent = canonicalUrl ? canonicalUrl.replace(/^https?:\/\//, '') : location.host;
  updateNotifyUI();
}
// ---------- 端到端加密 / 安全码 ----------
let e2eeSafetyCode = '';
let e2eeFingerprintText = '';

async function refreshE2eeUI() {
  const chip = $('e2eeBtn');
  chip.classList.toggle('on', e2ee.ready);
  chip.classList.toggle('off', !e2ee.ready && !!e2ee.error);
  $('e2eeBtnText').textContent = e2ee.ready ? '加密' : (e2ee.error ? '未加密' : '准备中');
  $('e2eeState').textContent = e2ee.ready ? '端到端加密已开启' : (e2ee.error ? '加密不可用' : '正在准备加密…');
  $('e2eeStateSub').textContent = e2ee.error || '每条消息在发送前就已加密，服务器只保存密文';
  if (!e2ee.ready) return;
  try {
    const b = await e2ee.enc.bundle();
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', e2ee.enc.b64d(b.ik)));
    e2eeFingerprintText = Array.from(h.slice(0, 8), (x) => x.toString(16).padStart(2, '0'))
      .join('').toUpperCase().match(/.{1,4}/g).join(' ');
    if (!$('e2eeFingerprint').textContent || $('e2eeFingerprint').textContent.startsWith('----')) {
      $('e2eeFingerprint').textContent = e2eeFingerprintText;
    }
  } catch (_) { /* 指纹只是提示, 不影响收发 */ }
}

async function openE2eeSheet() {
  $('e2eeOverlay').classList.remove('hidden');
  e2eeSafetyCode = '';
  await refreshE2eeUI();
  const pid = activePeerId;
  if (!pid || !e2ee.ready) { $('e2eePeerGroup').classList.add('hidden'); return; }
  $('e2eePeerGroup').classList.remove('hidden');
  $('e2eePeerName').textContent = peer?.name || nameOf(pid);
  $('e2eeCode').textContent = '正在获取…';
  try {
    const [mine, theirs] = await Promise.all([e2ee.enc.bundle(), e2eeGetBundle(pid)]);
    e2eeSafetyCode = await e2ee.enc.safetyNumber(mine, theirs);
    $('e2eeCode').textContent = e2eeSafetyCode;
  } catch (e) { $('e2eeCode').textContent = e.message || '获取失败'; }
}
function closeE2eeSheet() { $('e2eeOverlay').classList.add('hidden'); }
$('e2eeBtn').onclick = openE2eeSheet;
$('e2eeClose').onclick = closeE2eeSheet;
$('e2eeOverlay').addEventListener('click', (e) => { if (e.target === $('e2eeOverlay')) closeE2eeSheet(); });
$('e2eeCopyBtn').onclick = async () => {
  if (!e2eeSafetyCode) return toast('安全码还没准备好');
  try { await navigator.clipboard.writeText(e2eeSafetyCode); toast('安全码已复制'); }
  catch { toast(e2eeSafetyCode); }
};
$('e2eeFpCopyBtn').onclick = async () => {
  if (!e2eeFingerprintText) return toast('指纹还没准备好');
  try { await navigator.clipboard.writeText(e2eeFingerprintText); toast('指纹已复制'); }
  catch { toast(e2eeFingerprintText); }
};
$('e2eeExportBtn').onclick = async () => {
  if (!e2ee.ready) return toast('加密尚未就绪');
  const pass = prompt('设置备份口令（至少 8 位，遗失后无法找回）');
  if (!pass) return;
  if (pass.length < 8) return toast('口令至少 8 位');
  try {
    const text = await e2ee.enc.backup(pass);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = `lovechat-keys-${me ? me.id : 'backup'}-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('备份已导出，请妥善保管');
  } catch (e) { toast('导出失败：' + (e.message || '未知错误')); }
};
$('e2eeImportBtn').onclick = () => $('e2eeImportPicker').click();
$('e2eeImportPicker').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const pass = prompt('输入备份口令');
  if (!pass) return;
  try {
    await e2ee.enc.restore(pass, await f.text());
    store.del(PLAIN_CACHE_KEY);
    e2ee.plainCache.clear();
    e2ee.bundles = {}; e2ee.sessions.clear(); e2ee.pendingInit = {};
    await e2eePublishBundle();
    await refreshE2eeUI();
    toast('密钥已恢复，请重新打开聊天');
    closeE2eeSheet();
  } catch (err) { toast(err.message || '导入失败'); }
});

$('secureGo').onclick = () => { if (canonicalUrl) location.replace(canonicalUrl); };
$('siteCopyBtn').onclick = async () => {
  const url = canonicalUrl || location.href;
  try {
    await navigator.clipboard.writeText(url);
    toast('地址已复制');
  } catch {
    toast(url);
  }
};

$('avatarPicker').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (!f.type.startsWith('image/')) return toast('请选择图片');
  try {
    const cropped = await openCropper(f);
    if (!cropped) return;
    // 裁剪结果本身就是正方形, 这里只做等比缩小, 不再二次截取
    const small = await resizeToSquare(cropped, 320);
    const url = await uploadFile(small);
    send({ type: 'setAvatar', url });
    me.avatar = url;
    paintAvatar($('myAvatar'), me.id, url);
    paintAvatar($('settingsAvatar'), me.id, url);
    paintMomentsMe();
    toast('头像已更新');
  } catch {
    toast('头像上传失败');
  }
});

$('bgPicker').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  toast('上传背景中…');
  try {
    const small = await compressImage(f);
    const url = await uploadFile(small);
    store.set(KEY.bg, url);
    applyBg();
  } catch {
    toast('背景上传失败');
  }
});
$('resetBgBtn').onclick = () => {
  store.del(KEY.bg);
  applyBg();
};

function applyBg() {
  const url = store.get(KEY.bg);
  const list = $('msgList');
  list.classList.toggle('bg-custom', !!url);
  if (url) list.style.setProperty('--bg-url', `url('${url}')`);
}
applyBg();

// ---------- 朋友圈 ----------
const momentsOpen = () => !$('momentsView').classList.contains('hidden');

function paintMomentsMe() {
  if (!me) return;
  paintAvatar($('momentsMeAvatar'), me.id, me.avatar);
  $('momentsMeName').textContent = me.name;
}

function openMoments() {
  $('momentsView').classList.remove('hidden');
  paintMomentsMe();
  renderMoments();
  send({ type: 'momentsOpen' }); // 每次进来都重新拉一遍, 权限/好友关系变了也能对上
}
function closeMoments() {
  closeCommentBar();
  $('momentsView').classList.add('hidden');
}
$('momentsEntry').onclick = openMoments;
$('momentsBack').onclick = closeMoments;

// 自己的动态在卡片上标一下可见范围
function scopeLabel(mo) {
  const n = mo.scope === 'include' ? (mo.allow || []).length : (mo.deny || []).length;
  if (!n) return '';
  return mo.scope === 'include' ? `只给 ${n} 人看` : `不给 ${n} 人看`;
}

function renderMoments() {
  const list = $('momentList');
  if (!list) return;
  list.innerHTML = '';
  $('momentEmpty').classList.toggle('hidden', moments.length > 0);

  for (const mo of moments) {
    remember({ id: mo.author, name: mo.authorName, avatar: mo.authorAvatar });
    const mine = !!(me && mo.author === me.id);
    const liked = !!(me && (mo.likes || []).includes(me.id));

    const card = document.createElement('article');
    card.className = 'moment-card';

    const av = document.createElement('span');
    av.className = 'avatar';
    paintAvatar(av, mo.author, mo.authorAvatar || avatarOf(mo.author));

    const main = document.createElement('div');
    main.className = 'moment-main';

    const author = document.createElement('div');
    author.className = 'moment-author';
    author.textContent = mo.authorName || nameOf(mo.author);
    main.appendChild(author);

    if (mo.text) {
      const body = document.createElement('div');
      body.className = 'moment-text-body';
      body.textContent = mo.text;
      main.appendChild(body);
    }

    if (mo.images && mo.images.length) {
      const grid = document.createElement('div');
      grid.className = 'moment-grid' + (mo.images.length === 1 ? ' one' : mo.images.length === 2 ? ' two' : '');
      for (const u of mo.images) {
        const img = document.createElement('img');
        img.src = u;
        img.loading = 'lazy';
        img.onclick = () => showImagePreview(u);
        grid.appendChild(img);
      }
      main.appendChild(grid);
    }

    const foot = document.createElement('div');
    foot.className = 'moment-foot';
    const time = document.createElement('span');
    time.className = 'moment-time';
    time.textContent = fmtTime(mo.at);
    foot.appendChild(time);

    const scope = scopeLabel(mo);
    if (mine && scope) {
      const chip = document.createElement('span');
      chip.className = 'moment-scope';
      chip.innerHTML = ICON.lock;
      chip.appendChild(document.createTextNode(scope));
      foot.appendChild(chip);
    }

    if (mine) {
      // 删除要点两下, 避免误触
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'moment-del';
      del.textContent = '删除';
      let armed = false;
      del.onclick = () => {
        if (!armed) {
          armed = true;
          del.textContent = '确认删除';
          del.style.color = 'var(--danger)';
          setTimeout(() => { armed = false; del.textContent = '删除'; del.style.color = ''; }, 3000);
          return;
        }
        send({ type: 'momentDelete', id: mo.id });
      };
      foot.appendChild(del);
    }

    // 微信式: 点赞和评论收在同一个浅色块里, 谁赞了、谁说了什么一目了然
    const comments = mo.comments || [];
    if ((mo.likes && mo.likes.length) || comments.length) {
      const social = document.createElement('div');
      social.className = 'moment-social';

      if (mo.likes && mo.likes.length) {
        const likeRow = document.createElement('div');
        likeRow.className = 'moment-like-row';
        likeRow.innerHTML = `<span class="lk-ico">${ICON.heart}</span>`;
        const names = document.createElement('span');
        names.className = 'lk-names';
        names.textContent = mo.likes.map((id) => nameOf(id, '好友')).join('、');
        likeRow.appendChild(names);
        social.appendChild(likeRow);
      }

      for (const c of comments) {
        const row = document.createElement('div');
        row.className = 'moment-comment';
        const who = document.createElement('b');
        who.textContent = c.authorName || nameOf(c.author);
        row.appendChild(who);
        if (c.replyTo) {
          const rp = document.createElement('span');
          rp.className = 'rp-word';
          rp.textContent = ' 回复 ';
          const to = document.createElement('b');
          to.textContent = c.replyToName || nameOf(c.replyTo);
          row.append(rp, to);
        }
        row.appendChild(document.createTextNode('：' + c.text));

        // 点评论 = 回复这个人; 自己的评论(或自己是动态作者)可以删
        const canDel = !!(me && (c.author === me.id || mo.author === me.id));
        row.onclick = () => {
          if (me && c.author === me.id) return; // 自己的评论不回复, 免得误触
          openCommentBar(mo.id, c.author, c.authorName || nameOf(c.author));
        };
        if (canDel) {
          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'moment-comment-del';
          del.textContent = '删除';
          let armed = false;
          del.onclick = (e) => {
            e.stopPropagation();
            if (!armed) {
              armed = true;
              del.textContent = '确认';
              del.classList.add('armed');
              setTimeout(() => { armed = false; del.textContent = '删除'; del.classList.remove('armed'); }, 3000);
              return;
            }
            send({ type: 'momentCommentDelete', id: mo.id, commentId: c.id });
          };
          row.appendChild(del);
        }
        social.appendChild(row);
      }
      main.appendChild(social);
    }

    const cmtBtn = document.createElement('button');
    cmtBtn.type = 'button';
    cmtBtn.className = 'moment-cmt-btn';
    cmtBtn.innerHTML = `<span class="cmt-ico">${ICON.comment}</span><span class="cmt-count"></span>`;
    cmtBtn.querySelector('.cmt-count').textContent = comments.length ? String(comments.length) : '评论';
    cmtBtn.onclick = () => openCommentBar(mo.id, '', '');
    foot.appendChild(cmtBtn);

    const likeBtn = document.createElement('button');
    likeBtn.type = 'button';
    likeBtn.className = 'moment-like' + (liked ? ' on' : '');
    likeBtn.innerHTML = `<span class="heart">${ICON.heart}</span><span class="like-count"></span>`;
    likeBtn.querySelector('.like-count').textContent =
      mo.likes && mo.likes.length ? String(mo.likes.length) : '赞';
    likeBtn.onclick = () => {
      send({ type: 'momentLike', id: mo.id });
      likeBtn.classList.add('pop');
      setTimeout(() => likeBtn.classList.remove('pop'), 460);
    };
    foot.appendChild(likeBtn);

    main.appendChild(foot);
    card.append(av, main);
    list.appendChild(card);
  }
}

// ---------- 评论输入条 ----------
function openCommentBar(momentId, replyTo = '', replyToName = '') {
  commentTarget = { id: momentId, replyTo, replyToName };
  const input = $('momentCommentInput');
  input.value = '';
  input.placeholder = replyToName ? `回复 ${replyToName}` : '评论';
  $('momentCommentBar').classList.remove('hidden');
  setTimeout(() => input.focus(), 60);
}

function closeCommentBar() {
  commentTarget = null;
  $('momentCommentBar').classList.add('hidden');
  $('momentCommentInput').blur();
}

function submitComment() {
  if (!commentTarget) return;
  const text = $('momentCommentInput').value.trim();
  if (!text) return toast('说点什么吧');
  const ok = send({
    type: 'momentComment',
    id: commentTarget.id,
    text,
    replyTo: commentTarget.replyTo || '',
  });
  if (!ok) return;
  closeCommentBar();
}

$('momentCommentSend').onclick = submitComment;
$('momentCommentInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitComment(); }
  if (e.key === 'Escape') closeCommentBar();
});
$('momentCommentBar').addEventListener('click', (e) => {
  if (e.target === $('momentCommentBar')) closeCommentBar();
});

// ---------- 发布器 ----------
function openCompose() {
  composeScope = 'all';
  composeIds = new Set();
  momentImages = [];
  $('momentText').value = '';
  renderMomentPics();
  renderPerm();
  $('momentComposeOverlay').classList.remove('hidden');
  setTimeout(() => $('momentText').focus(), 120);
}
function closeCompose() {
  $('momentComposeOverlay').classList.add('hidden');
}
$('momentComposeBtn').onclick = openCompose;
$('momentCancel').onclick = closeCompose;
$('momentComposeOverlay').addEventListener('click', (e) => {
  if (e.target === $('momentComposeOverlay')) closeCompose();
});

$('momentPicBtn').onclick = () => $('momentPicker').click();
$('momentPicker').addEventListener('change', async (e) => {
  const files = [...e.target.files].slice(0, 9 - momentImages.length);
  e.target.value = '';
  if (!files.length) return;
  toast('上传图片中…');
  for (const f of files) {
    try {
      const small = await compressImage(f);
      momentImages.push(await uploadFile(small));
      renderMomentPics();
    } catch {
      toast('图片上传失败');
    }
  }
});

function renderMomentPics() {
  const box = $('momentPics');
  box.innerHTML = '';
  momentImages.forEach((u, i) => {
    const w = document.createElement('div');
    w.className = 'pic-x';
    const img = document.createElement('img');
    img.src = u;
    w.appendChild(img);
    w.onclick = () => {
      momentImages.splice(i, 1);
      renderMomentPics();
    };
    box.appendChild(w);
  });
  box.appendChild($('momentPicBtn')); // 「+」格子永远排在最后
}

// 谁可以看: 全部好友 / 不给谁看 / 只给谁看
function renderPerm() {
  for (const b of $('permSeg').children) b.classList.toggle('on', b.dataset.scope === composeScope);
  const picker = $('permPicker');
  const summary = $('permSummary');

  if (composeScope === 'all') {
    picker.classList.add('hidden');
    summary.textContent = '所有好友都能看到';
    return;
  }

  picker.classList.remove('hidden');
  picker.innerHTML = '';
  if (!friends.length) {
    summary.textContent = '你还没有好友';
    return;
  }
  for (const f of friends) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'perm-friend' + (composeIds.has(f.id) ? ' on' : '');
    const av = document.createElement('span');
    av.className = 'avatar';
    paintAvatar(av, f.id, f.avatar);
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = f.name;
    const check = document.createElement('span');
    check.className = 'perm-check';
    check.innerHTML = ICON.check;
    row.append(av, nm, check);
    row.onclick = () => {
      if (composeIds.has(f.id)) composeIds.delete(f.id);
      else composeIds.add(f.id);
      renderPerm();
    };
    picker.appendChild(row);
  }

  const n = composeIds.size;
  if (composeScope === 'exclude') {
    summary.textContent = n ? `除了选中的 ${n} 位好友，其他好友都能看到` : '还没选人，选中的好友将看不到这条';
  } else {
    summary.textContent = n ? `只有选中的 ${n} 位好友能看到` : '还没选人，至少要选一位好友';
  }
}

$('permSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-scope]');
  if (!b) return;
  composeScope = b.dataset.scope;
  composeIds = new Set();
  renderPerm();
});

$('momentPublish').onclick = () => {
  const text = $('momentText').value.trim();
  if (!text && !momentImages.length) return toast('写点内容或加张图吧');
  if (composeScope === 'include' && !composeIds.size) return toast('「只给谁看」至少要选一位好友');
  const ids = [...composeIds];
  const ok = send({
    type: 'momentPost',
    text,
    images: momentImages,
    scope: composeScope,
    allow: composeScope === 'include' ? ids : [],
    deny: composeScope === 'exclude' ? ids : [],
  });
  if (!ok) return;
  closeCompose();
  toast('已发布');
};

// ---------- 入口 ----------
function enter() {
  const name = ($('nameInput').value.trim() || '某人').slice(0, 16);
  me = { ...(me || {}), name };
  store.set(KEY.name, name);
  $('lobby').classList.add('hidden');
  $('app').classList.remove('hidden');
  connect();
}

$('enterBtn').onclick = enter;
$('nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') enter(); });
$('nameInput').value = store.get(KEY.name) || '';

updateNotifyUI();
updateNoiseUI();
updateSoundUI();
applyVoiceMode();
syncLayout();
loadSiteInfo();

// 「x 分钟前在线」会随时间变化: 每分钟刷一次好友列表状态和聊天页状态
setInterval(() => {
  if (!me) return;
  refreshFriendStatus();
  refreshPeerStatus();
}, 60000);

// 推送注册尽早做: 让系统通知的点击事件能第一时间被接管
if (window.isSecureContext && 'serviceWorker' in navigator) ensureSW();

// 从推送通知点进来: /?peer=123456 直接落到对应会话
(function openFromQuery() {
  const q = new URLSearchParams(location.search);
  const p = q.get('peer');
  if (p && /^[1-9]\d{5}$/.test(p)) activePeerId = p;
  // 朋友圈推送在页面没打开时点进来: /?moments=1
  if (q.get('moments') === '1') {
    // 登录完成(welcome)之后才会真正打开, 这里只记个标记
    window.__openMomentsAfterLogin = true;
  }
  if (p || q.get('moments')) {
    try { history.replaceState(null, '', location.pathname); } catch { /* 忽略 */ }
  }
})();

// 老用户直接进入: 已保存过名字就不必每次刷新都再点一遍「进入」
(function autoEnter() {
  const saved = (store.get(KEY.name) || '').trim();
  if (!saved) return;
  $('nameInput').value = saved;
  enter();
})();

// 断线自动重连 + 后台恢复
document.addEventListener('visibilitychange', () => {
  sendPresence();
  if (document.visibilityState === 'visible') {
    if (me && (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING)) {
      reconnectAttempt = 0;
      connect();
    }
  }
});

// 页面关闭前通知对方挂断, 避免对面卡在通话界面
window.addEventListener('beforeunload', () => {
  if (callPeer && callState !== 'idle') {
    try { send({ type: 'call', to: callPeer.id, action: 'hangup' }); } catch { /* 忽略 */ }
  }
});

// ================= 可见视口同步(iPhone 键盘适配) =================
// iOS 弹出键盘时不会缩小布局视口, 而是平移「视觉视口」把输入框顶到可见区域,
// 结果整页(连同顶栏头像)一起被推上去, 微信那种「顶栏不动、消息区压缩」的效果就没了。
// 做法: 把根容器和全屏浮层锁到视觉视口上 —— top 用 offsetTop, 高度用 visualViewport.height。
// 键盘弹起时: 顶栏仍在屏幕最上方, 输入栏正好贴着键盘上沿, 中间的消息区自动变矮。
(function syncVisualViewport() {
  const root = document.documentElement;
  let raf = 0;

  const apply = () => {
    raf = 0;
    const vv = window.visualViewport;
    if (!vv) return;
    const h = Math.round(vv.height);
    const top = Math.round(vv.offsetTop);
    root.style.setProperty('--vvh', h + 'px');
    root.style.setProperty('--vvtop', top + 'px');
    root.style.setProperty('--kb', Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) + 'px');
    // iOS 顺手会把文档滚走一点, 一律归位
    if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    // 键盘占掉高度后, 聊天内容要跟着贴到底部, 否则最后一条消息会被挡住
    if (peer && document.activeElement === $('textInput')) scrollToBottom();
  };

  const schedule = () => { if (!raf) raf = requestAnimationFrame(apply); };

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', schedule, { passive: true });
    window.visualViewport.addEventListener('scroll', schedule, { passive: true });
  }
  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(apply, 260), { passive: true });
  // 聚焦后 iOS 会在动画结束时再滚一次, 补两刀
  $('textInput').addEventListener('focus', () => { setTimeout(apply, 320); setTimeout(apply, 620); });
  $('textInput').addEventListener('blur', () => setTimeout(apply, 120));
  apply();
})();
