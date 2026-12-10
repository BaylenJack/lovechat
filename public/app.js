/* lovechat — 前端逻辑(好友制)
 * 身份(6 位 ID) / 好友 / 会话消息 / 语音条 / 图片文件 / WebRTC 通话 / 通知
 */
'use strict';

const $ = (id) => document.getElementById(id);

// ================= 内联图标 =================
// 与 index.html 里的线性图标风格保持一致(fill/stroke 用属性声明, 覆盖全局 svg 规则)
const ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5.6v12.8l10.2-6.4z" fill="currentColor" stroke="none"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7.6" y="5.4" width="3.1" height="13.2" rx="1.5" fill="currentColor" stroke="none"/><rect x="13.3" y="5.4" width="3.1" height="13.2" rx="1.5" fill="currentColor" stroke="none"/></svg>',
  file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3.5H7.5A1.5 1.5 0 0 0 6 5v14a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 18 19V7.5z"/><path d="M14 3.5V7a1 1 0 0 0 1 1h3"/></svg>',
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7.3-4.5-7.3-9.3A4.2 4.2 0 0 1 12 7.6a4.2 4.2 0 0 1 7.3 3.1C19.3 15.5 12 20 12 20z"/></svg>',
};

/** 切换语音条上的播放/暂停图标 */
function setPlayIcon(bubble, playing) {
  const btn = bubble && bubble.querySelector('.v-play');
  if (!btn) return;
  btn.innerHTML = playing ? ICON.pause : ICON.play;
  btn.setAttribute('aria-label', playing ? '暂停语音' : '播放语音');
}

// ================= 手势锁定 =================
// 目标: 页面不横向漂移、不被双指/双击缩放放大; 滚动与输入仍照常
(function lockViewport() {
  // 双指才开始就拦掉, 避免缩放动画把版面挤歪
  document.addEventListener('touchstart', (e) => {
    if (e.touches && e.touches.length > 1) e.preventDefault();
  }, { passive: false });

  // 双指移动同样拦掉(部分安卓浏览器 touchstart 不生效)
  document.addEventListener('touchmove', (e) => {
    if (e.touches && e.touches.length > 1) { e.preventDefault(); return; }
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

const KEY = {
  token: 'lovechat.token',
  name: 'lovechat.name',
  bg: 'lovechat.bg',
  notify: 'lovechat.notify',
  noise: 'lovechat.noise',
  push: 'lovechat.push',
  mini: 'lovechat.callmini',
};

// ================= 身份 =================
function getToken() {
  let t = localStorage.getItem(KEY.token);
  if (!t || !/^[A-Za-z0-9_-]{8,64}$/.test(t)) {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    t = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(KEY.token, t);
  }
  return t;
}
const TOKEN = getToken();

// ================= 状态 =================
let ws = null;
let me = null;            // { id, name, avatar }
let friends = [];         // [{ id, name, avatar, online, unread, last }]
let requests = [];        // [{ id, name, avatar, at }]
let peer = null;          // 当前会话对象
let activePeerId = '';    // 当前打开的会话对象 id
let messages = [];
let moments = [];
let momentImages = [];
const people = {};        // id -> { id, name, avatar } 资料缓存
let reconnectAttempt = 0;
let reconnectTimer = null;
let manualClose = false;
let typingStatusTimer = null;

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
// 通话降噪(默认开启, 用户可关)
let noiseOn = localStorage.getItem(KEY.noise) !== '0';
// 后台推送
const pushApi = {
  supported: 'serviceWorker' in navigator && 'PushManager' in window && location.protocol === 'https:',
  reg: null,
  sub: null,
};

// 录音状态
let mediaRecorder = null;
let recChunks = [];
let recStart = 0;
let recTimerRaf = null;
let recStream = null;
let autoPlayVoice = true;

// ================= 小工具 =================
let toastTimer = null;
function toast(msg, ms = 2000) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

function fmtTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function remember(p) {
  if (!p || !p.id) return;
  const clean = {};
  for (const k of Object.keys(p)) if (p[k] !== undefined && p[k] !== null) clean[k] = p[k];
  people[p.id] = { ...(people[p.id] || {}), ...clean };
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
  el.appendChild(img);
  el.classList.add('has-img');
}

const nameOf = (id, fallback) => people[id]?.name || fallback || '对方';
const avatarOf = (id) => people[id]?.avatar || '';

// ================= WebSocket =================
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
    ws.send(JSON.stringify({ type: 'hello', token: TOKEN, name: me?.name || localStorage.getItem(KEY.name) || '' }));
    sendPresence();
    syncPush();
  };

  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    handle(m);
  };

  ws.onclose = () => {
    if (manualClose) return;
    if (peer) setStatus('连接断开，重连中…');
    scheduleReconnect();
  };
  ws.onerror = () => {};
}

function scheduleReconnect() {
  reconnectAttempt++;
  const delay = Math.min(600 * Math.pow(1.6, reconnectAttempt - 1), 8000);
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, delay);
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

function setStatus(text) {
  const el = $('peerStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('online', text.includes('在线'));
}

// ================= 消息分发 =================
function handle(m) {
  switch (m.type) {
    case 'welcome':
      me = m.me;
      remember(me);
      localStorage.setItem(KEY.name, me.name);
      $('myNameLabel').textContent = me.name;
      $('myIdLabel').textContent = me.id;
      $('settingsName').textContent = me.name;
      $('settingsId').textContent = me.id;
      paintAvatar($('myAvatar'), me.id, me.avatar);
      paintAvatar($('settingsAvatar'), me.id, me.avatar);
      paintAvatar($('myAvatarPrev'), me.id, me.avatar);
      applySocial(m);
      showView('friends');
      if (me.name) $('lobby').classList.add('hidden');
      $('app').classList.remove('hidden');
      // 重连后自动回到原会话
      if (activePeerId && friends.some((f) => f.id === activePeerId)) openChat(activePeerId, { silent: true });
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
      peer = { ...m.peer, online: m.online };
      people[peer.id] = { ...people[peer.id], ...peer };
      messages = m.messages || [];
      moments = (m.moments || []).slice().reverse(); // 服务端按时间正序, 界面按最新在上
      renderChatHeader();
      renderMessages();
      renderMoments();
      setStatus(m.online ? '在线' : '离线');
      break;

    case 'message':
      onMessage(m.peerId, m.message, m.self);
      break;

    case 'unreadCleared':
      // 本人其它设备已读
      break;

    case 'typing':
      if (m.from === activePeerId) {
        setStatus(`${m.fromName || nameOf(m.from)} 正在输入…`);
        clearTimeout(typingStatusTimer);
        typingStatusTimer = setTimeout(() => {
          const f = friends.find((x) => x.id === activePeerId);
          setStatus(f?.online ? '在线' : '离线');
        }, 1500);
      }
      break;

    case 'moment':
      remember({ id: m.peerId, name: people[m.peerId]?.name });
      if (m.peerId === activePeerId) {
        moments.unshift(m.moment);
        renderMoments();
      }
      break;

    case 'momentUpdate': {
      const mo = moments.find((x) => x.id === m.id);
      if (mo) { mo.likes = m.likes || []; renderMoments(); }
      break;
    }

    case 'call':
      handleCall(m.from, m.fromName, m.action);
      break;

    case 'callOffline':
      endCall('对方不在线');
      break;

    case 'pushReady':
      updatePushUI();
      break;

    case 'signal':
      handleSignal(m.from, m.signal);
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
      peer.online = f.online;
      renderChatHeader();
      if (callState === 'idle' && !$('chatView').classList.contains('hidden')) setStatus(f.online ? '在线' : '离线');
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

// ================= 视图切换 =================
function showView(which) {
  $('friendsView').classList.toggle('hidden', which !== 'friends');
  $('chatView').classList.toggle('hidden', which !== 'chat');
}

// ================= 好友列表渲染 =================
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
    body.innerHTML = `<div class="req-name"></div><div class="req-sub">ID ${r.id}</div>`;
    body.querySelector('.req-name').textContent = r.name;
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

  for (const f of friends) {
    const row = document.createElement('button');
    row.className = 'friend-item' + (f.id === activePeerId ? ' active' : '');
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

// ================= 会话 =================
function openChat(peerId, opts = {}) {
  const f = friends.find((x) => x.id === peerId);
  if (!f && !people[peerId]) return;
  activePeerId = peerId;
  peer = { id: peerId, name: f?.name || nameOf(peerId), avatar: f?.avatar || avatarOf(peerId), online: !!f?.online };
  remember(peer);
  $('msgList').innerHTML = '';
  messages = [];
  moments = [];
  renderChatHeader();
  showView('chat');
  showMoments(false);
  if (!opts.silent) send({ type: 'openChat', peerId });
  // 本地先清角标, 服务端确认后会整包下发
  const ff = friends.find((x) => x.id === peerId);
  if (ff) { ff.unread = 0; renderFriends(); updateTitleBadge(); }
  setTimeout(() => $('msgList').scrollTop = $('msgList').scrollHeight, 0);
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
  showView('friends');
  renderFriends();
}

function scrollToBottom() {
  const list = $('msgList');
  list.scrollTop = list.scrollHeight;
}

function onMessage(peerId, m, self) {
  remember({ id: m.from, name: m.fromName });
  const inThisChat = peerId === activePeerId;

  if (inThisChat) {
    messages.push(m);
    renderMessage(m);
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

  if (self && inThisChat) { /* 已渲染 */ }
}

function previewOf(m) {
  if (m.kind === 'text') return m.text;
  if (m.kind === 'voice') return `[语音] ${m.duration || 0}"`;
  if (m.kind === 'image') return '[图片]';
  return `[文件] ${m.name || ''}`;
}

// ================= 消息渲染 =================
function renderMessages() {
  const list = $('msgList');
  list.innerHTML = '';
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

function renderMessage(m, isHistory = false, container = null) {
  const mine = me && m.from === me.id;
  const parent = container || $('msgList');
  const row = document.createElement('div');
  row.className = 'msg ' + (mine ? 'mine' : 'peer');

  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.dataset.name = m.from;
  paintAvatar(avatar, m.from, avatarOf(m.from));
  row.appendChild(avatar);

  const body = document.createElement('div');
  body.className = 'body';

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = fmtTime(m.at);
  body.appendChild(meta);

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  if (m.kind === 'text') {
    bubble.textContent = m.text;
  } else if (m.kind === 'image') {
    bubble.classList.add('image');
    const img = document.createElement('img');
    img.src = m.url || ('data:' + (m.mime || 'image/png') + ';base64,' + (m.data || ''));
    img.alt = m.name || '图片';
    img.loading = 'lazy';
    img.onclick = () => showImagePreview(img.src);
    bubble.appendChild(img);
  } else if (m.kind === 'voice') {
    bubble.classList.add('voice-msg');
    const dur = m.duration || 0;
    bubble.innerHTML = `
      <button class="v-play" type="button" aria-label="播放语音">${ICON.play}</button>
      <span class="v-track"><span class="v-fill"></span><span class="v-knob"></span></span>
      <span class="v-time">${fmtDur(dur)}</span>`;
    bubble.querySelector('.v-play').onclick = (e) => {
      e.stopPropagation();
      startVoice(bubble, m);
    };
    bubble.querySelector('.v-track').onclick = (e) => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      const ratio = r.width ? (e.clientX - r.left) / r.width : 0;
      startVoice(bubble, m, { ratio });
    };
    if (!isHistory && mine && m.url && autoPlayVoice) {
      autoPlayVoice = false;
      startVoice(bubble, m);
    }
  } else if (m.kind === 'file') {
    bubble.classList.add('file');
    bubble.innerHTML = `<span class="f-icon">${ICON.file}</span><span class="f-name"></span>`;
    bubble.querySelector('.f-name').textContent = m.name || '文件';
    bubble.onclick = () => {
      if (m.url) { window.open(m.url, '_blank'); return; }
      const a = document.createElement('a');
      a.href = 'data:' + (m.mime || 'application/octet-stream') + ';base64,' + m.data;
      a.download = m.name || 'file';
      a.click();
    };
  }

  body.appendChild(bubble);
  row.appendChild(body);
  parent.appendChild(row);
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

// ================= 语音条播放 =================
let voicePlayer = null;

function fmtDur(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function stopVoice() {
  if (!voicePlayer) return;
  const vp = voicePlayer;
  voicePlayer = null;
  try { vp.audio.pause(); } catch { /* 忽略 */ }
  vp.bubble.classList.remove('playing', 'seeking');
  setPlayIcon(vp.bubble, false);
  if (vp.fill) vp.fill.style.width = '0%';
  if (vp.knob) vp.knob.style.left = '0%';
  if (vp.time) vp.time.textContent = fmtDur(vp.dur);
}

function voiceTotal(vp) {
  const d = vp.audio.duration;
  return Number.isFinite(d) && d > 0 ? d : (vp.dur || 0);
}

function paintVoice(vp, cur) {
  const total = voiceTotal(vp) || 1;
  const p = Math.max(0, Math.min(1, cur / total));
  if (vp.fill) vp.fill.style.width = (p * 100).toFixed(2) + '%';
  if (vp.knob) vp.knob.style.left = (p * 100).toFixed(2) + '%';
  if (vp.time) {
    vp.time.textContent = cur > 0.15 ? fmtDur(Math.max(0, total - cur)) : fmtDur(vp.dur || total);
  }
}

function startVoice(bubble, m, opts = {}) {
  const src = m.url || ('data:' + (m.mime || 'audio/webm') + ';base64,' + (m.data || ''));
  if (!src) return null;

  // 同一气泡: 播放中则暂停, 暂停则续播
  if (voicePlayer && voicePlayer.bubble === bubble) {
    const vp = voicePlayer;
    if (opts.ratio != null) {
      const total = voiceTotal(vp);
      if (total) { vp.audio.currentTime = Math.max(0, Math.min(total - 0.08, total * opts.ratio)); paintVoice(vp, vp.audio.currentTime); }
      if (vp.audio.paused) vp.audio.play().catch(() => {});
      bubble.classList.add('playing');
      return vp.audio;
    }
    if (vp.audio.paused) {
      vp.audio.play().catch(() => {});
      bubble.classList.add('playing');
      setPlayIcon(bubble, true);
    } else {
      vp.audio.pause();
      bubble.classList.remove('playing');
      setPlayIcon(bubble, false);
    }
    return vp.audio;
  }

  stopVoice();
  const audio = new Audio(src);
  const vp = {
    audio,
    bubble,
    dur: m.duration || 0,
    fill: bubble.querySelector('.v-fill'),
    knob: bubble.querySelector('.v-knob'),
    time: bubble.querySelector('.v-time'),
  };
  voicePlayer = vp;
  bubble.classList.add('playing');
  setPlayIcon(bubble, true);

  audio.onloadedmetadata = () => paintVoice(vp, audio.currentTime || 0);
  audio.ontimeupdate = () => paintVoice(vp, audio.currentTime);
  audio.onended = () => {
    bubble.classList.remove('playing');
    setPlayIcon(bubble, false);
    paintVoice(vp, 0);
    if (voicePlayer === vp) voicePlayer = null;
  };
  audio.onerror = () => {
    bubble.classList.remove('playing');
    setPlayIcon(bubble, false);
    if (voicePlayer === vp) voicePlayer = null;
    toast('语音播放失败');
  };

  if (opts.ratio != null) {
    const seek = () => {
      const total = voiceTotal(vp);
      if (total) audio.currentTime = Math.max(0, Math.min(total - 0.08, total * opts.ratio));
    };
    if (audio.readyState >= 1) seek(); else audio.onloadedmetadata = () => { seek(); paintVoice(vp, audio.currentTime); };
  }

  audio.play().catch(() => { /* 移动端首次需用户手势, 点击本身即手势 */ });
  return audio;
}

// ================= 通知系统 =================
let notifyOn = localStorage.getItem(KEY.notify) === '1';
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

// 新消息提示音: 两声上行小铃
function chime() {
  if (!notifyOn) return;
  ensureAudioCtx();
  tone(880, 0.15, 0, 0.1);
  tone(1174.7, 0.22, 0.12, 0.09);
}

// 来电铃声: 循环的两段音 + 震动(来电必须响, 不受通知开关影响)
function startRing() {
  ensureAudioCtx();
  const play = () => {
    tone(659.3, 0.2, 0, 0.12);
    tone(880, 0.28, 0.22, 0.12);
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

async function toggleNotify() {
  if (notifyOn) {
    notifyOn = false;
    localStorage.setItem(KEY.notify, '0');
    stopRing();
    updateNotifyUI();
    toast('通知已关闭');
    return;
  }
  notifyOn = true;
  localStorage.setItem(KEY.notify, '1');
  ensureAudioCtx(); // 用户手势内激活音频, 后续提示音才能响
  if (notifyPermission() === 'default') {
    try { await Notification.requestPermission(); } catch { /* 忽略 */ }
  }
  updateNotifyUI();
  toast(notifyPermission() === 'granted' ? '通知已开启' : '通知已开启(站内提醒)');
  chime();
}

function updateNotifyUI() {
  const sw = $('notifyToggle');
  if (sw) sw.classList.toggle('on', notifyOn);
  if (sw) sw.setAttribute('aria-pressed', notifyOn ? 'true' : 'false');
  const dot = $('notifyDot');
  if (dot) dot.classList.toggle('hidden', notifyOn);
  const sub = $('notifySub');
  if (sub) {
    sub.textContent = notifyOn
      ? (notifyPermission() === 'granted' ? '已开启系统通知与提示音' : '已开启站内提醒与提示音')
      : '开启后即使切到别的应用也能收到提醒';
  }
}

// 首次交互解锁音频(移动端必须)
document.addEventListener('pointerdown', () => ensureAudioCtx(), { once: true });

// ================= 录音 =================
let isRecording = false;
function startRecording() {
  if (isRecording) return;
  navigator.mediaDevices.getUserMedia({ audio: audioConstraints() })
    .then((stream) => {
      recStream = stream;
      recChunks = [];
      recStart = Date.now();
      const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
      mediaRecorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) recChunks.push(e.data); };
      mediaRecorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        isRecording = false;
      };
      mediaRecorder.start();
      isRecording = true;
      $('recordingOverlay').classList.remove('hidden');
      $('recTimer').textContent = '0:00';
      recTimerRaf = requestAnimationFrame(tickRecTimer);
    })
    .catch(() => toast('无法访问麦克风'));
}

function tickRecTimer() {
  if (!isRecording) return;
  const sec = Math.floor((Date.now() - recStart) / 1000);
  $('recTimer').textContent = `0:${String(sec).padStart(2, '0')}`;
  if (sec >= 60) { stopRecording(true); return; }
  recTimerRaf = requestAnimationFrame(tickRecTimer);
}

function stopRecording(sendIt = true) {
  if (!isRecording) return;
  cancelAnimationFrame(recTimerRaf);
  $('recordingOverlay').classList.add('hidden');
  const stream = recStream;
  mediaRecorder.onstop = () => {
    stream.getTracks().forEach((t) => t.stop());
    recStream = null;
    isRecording = false;
    if (!sendIt || !peer) return;
    const dur = Math.max(1, Math.round((Date.now() - recStart) / 1000));
    const blob = new Blob(recChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
    toast('上传语音…');
    uploadFile(new File([blob], 'voice.webm', { type: blob.type }))
      .then((url) => {
        send({ type: 'file', to: peer.id, kind: 'voice', name: 'voice.webm', url, mime: blob.type || 'audio/webm', duration: dur });
      })
      .catch(() => toast('语音上传失败'));
  };
  mediaRecorder.stop();
}

// ================= 通话 =================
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
    const retry = () => { try { audio.play(); } catch {} };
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
}

async function startCall() {
  if (callState !== 'idle' || !peer) return;
  if (!peer.online) return toast('对方不在线，无法发起通话');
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
}

function handleCall(from, fromName, action) {
  remember({ id: from, name: fromName });
  if (action === 'invite') {
    if (callState !== 'idle') {
      send({ type: 'call', to: from, action: 'busy' });
      return;
    }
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
  } else if (action === 'accept') {
    if (callState === 'calling') {
      callState = 'talking';
      showCallUI('talking');
    }
  } else if (action === 'reject') {
    endCall('对方拒绝了通话');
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
  show('callMinBtn', mode === 'talking' || mode === 'reconnecting');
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

// ================= 通话小窗: 缩小 / 拖动 / 还原 =================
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
  if (persist) localStorage.setItem(KEY.mini, JSON.stringify({ x: px, y: py }));
  return { x: px, y: py };
}

function savedMiniPos() {
  try {
    const p = JSON.parse(localStorage.getItem(KEY.mini) || 'null');
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
  } catch { /* 忽略 */ }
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
  const target = callPeer;
  if (target && (callState === 'talking' || callState === 'calling' || callState === 'reconnecting')) {
    send({ type: 'call', to: target.id, action: 'hangup' });
  }
  callState = 'idle';
  callStartTime = 0;
  stopRing();
  if (callTimerRaf) cancelAnimationFrame(callTimerRaf);
  callTimerRaf = null;
  if (pc) { try { pc.close(); } catch {} pc = null; }
  if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
  if (remoteAudio) { remoteAudio.srcObject = null; remoteAudio = null; }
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
  for (const c of pendingIce) { try { await pc.addIceCandidate(c); } catch {} }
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
      await pc.setRemoteDescription(signal.sdp);
      for (const c of pendingIce) { try { await pc.addIceCandidate(c); } catch {} }
      pendingIce = [];
    }
  } else if (signal.type === 'ice') {
    if (signal.ice === undefined) return;
    if (pc && pc.remoteDescription) {
      try { await pc.addIceCandidate(signal.ice); } catch {}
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

// ================= 事件绑定 =================
// 发送文字
function sendText() {
  if (!peer) return;
  const input = $('textInput');
  const text = input.value.trim();
  if (!text) return;
  send({ type: 'chat', to: peer.id, text });
  input.value = '';
  input.focus();
}
$('sendBtn').onclick = sendText;

// typing 提示 2s debounce
let typingDebounce = null;
$('textInput').addEventListener('input', () => {
  if (!peer) return;
  if (!typingDebounce) send({ type: 'typing', to: peer.id });
  clearTimeout(typingDebounce);
  typingDebounce = setTimeout(() => { typingDebounce = null; }, 2000);
});
$('textInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { clearTimeout(typingDebounce); typingDebounce = null; sendText(); }
});
$('textInput').addEventListener('focus', () => {
  setTimeout(() => $('msgList').scrollTop = $('msgList').scrollHeight, 260);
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

// 图片 / 文件
$('imgBtn').onclick = () => $('imgPicker').click();
$('fileBtn').onclick = () => $('filePicker').click();

async function uploadFile(file) {
  const ext = (file.name.match(/\.[^.]+$/) || ['.bin'])[0];
  const resp = await fetch('/api/upload', {
    method: 'POST',
    body: file,
    headers: { 'X-File-Ext': ext },
  });
  if (!resp.ok) throw new Error('upload failed');
  const { url } = await resp.json();
  return url;
}

async function readAndSend(file, kind) {
  if (!file || !peer) return;
  if (file.size > 8 * 1024 * 1024) return toast('文件不能超过 8MB');
  toast('上传中…');
  try {
    let toUpload = file;
    if (kind === 'image' && file.type.startsWith('image/')) toUpload = await compressImage(file);
    const url = await uploadFile(toUpload);
    send({ type: 'file', to: peer.id, kind, name: file.name, url, mime: toUpload.type || 'application/octet-stream' });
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

function compressToSquare(file, size) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const side = Math.min(size, img.width, img.height);
      const canvas = document.createElement('canvas');
      canvas.width = side;
      canvas.height = side;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, side, side);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('compress failed'));
        resolve(new File([blob], 'avatar.jpg', { type: 'image/jpeg' }));
      }, 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('load failed')); };
    img.src = url;
  });
}

$('imgPicker').addEventListener('change', (e) => {
  readAndSend(e.target.files[0], 'image');
  e.target.value = '';
});
$('filePicker').addEventListener('change', (e) => {
  readAndSend(e.target.files[0], 'file');
  e.target.value = '';
});

// 表情
const EMOJIS = ['❤️', '😊', '😘', '🥰', '😭', '😮', '🤔', '👏', '🌙', '☀️',
  '😂', '🤣', '😍', '😜', '🤗', '😇', '😴', '🥺', '😳', '🔥',
  '💔', '💖', '💝', '💕', '✨', '🌟', '🎉', '🍀', '🌹', '🐱',
  '🍰', '☕', '🎵', '💤', '🙏', '👍', '💪', '👋', '🫶', '🥹'];
function toggleEmojiPanel() {
  const panel = $('emojiPanel');
  if (!panel.classList.contains('hidden')) { panel.classList.add('hidden'); return; }
  if (!panel.dataset.built) {
    panel.dataset.built = '1';
    for (const e of EMOJIS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emoji-cell';
      b.textContent = e;
      b.onclick = () => {
        $('textInput').value += e;
        $('textInput').focus();
        panel.classList.add('hidden');
      };
      panel.appendChild(b);
    }
  }
  panel.classList.remove('hidden');
}
$('emojiBtn').onclick = (e) => { e.stopPropagation(); toggleEmojiPanel(); };
document.addEventListener('click', (e) => {
  const panel = $('emojiPanel');
  if (!panel.classList.contains('hidden') && !panel.contains(e.target)) panel.classList.add('hidden');
});

// 录音(按住说话)
const micBtn = $('micBtn');
let recPointerActive = false;
function recDown(e) {
  e.preventDefault();
  if (recPointerActive) return;
  recPointerActive = true;
  startRecording();
}
function recUp(e) {
  e.preventDefault();
  if (!recPointerActive) return;
  recPointerActive = false;
  stopRecording(true);
}
function recCancel(e) {
  e.preventDefault();
  if (!recPointerActive) return;
  recPointerActive = false;
  stopRecording(false);
}
micBtn.addEventListener('touchstart', recDown, { passive: false });
micBtn.addEventListener('touchend', recUp, { passive: false });
micBtn.addEventListener('touchcancel', recCancel, { passive: false });
micBtn.addEventListener('mousedown', recDown);
micBtn.addEventListener('mouseup', recUp);
micBtn.addEventListener('mouseleave', recCancel);

$('recordingOverlay').addEventListener('touchmove', (e) => {
  const r = $('recordingOverlay').getBoundingClientRect();
  const t = e.touches[0];
  $('recordingOverlay').classList.toggle('cancel', t.clientY < r.top);
}, { passive: true });
$('recordingOverlay').addEventListener('touchend', (e) => {
  const r = $('recordingOverlay').getBoundingClientRect();
  const t = e.changedTouches[0];
  stopRecording(t.clientY >= r.top);
});

// 通话按钮
$('callBtn').onclick = () => {
  unlockAudio();
  if (callState === 'idle') startCall();
};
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

// ================= 通话降噪开关 =================
function updateNoiseUI() {
  const sw = $('noiseToggle');
  if (sw) {
    sw.classList.toggle('on', noiseOn);
    sw.setAttribute('aria-pressed', noiseOn ? 'true' : 'false');
  }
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
  localStorage.setItem(KEY.noise, noiseOn ? '1' : '0');
  updateNoiseUI();
  applyNoiseToLiveTrack();
  toast(noiseOn ? '已开启通话降噪' : '已关闭通话降噪（可能听到更多环境声）');
}

// ================= 后台推送 (Web Push) =================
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
  return localStorage.getItem(KEY.push) === '1';
}

// Service Worker 回传: 通知点击 / 订阅轮换
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data || {};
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

async function syncPush() {
  if (!pushWanted()) return;
  const reg = await ensureSW();
  if (!reg) return;
  let sub = null;
  try { sub = await reg.pushManager.getSubscription(); } catch { /* 忽略 */ }
  if (!sub) {
    try {
      const { key } = await fetch('/api/push/key').then((r) => r.json());
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(key),
      });
    } catch {
      return;
    }
  }
  pushApi.sub = sub;
  send({ type: 'pushSubscribe', subscription: sub.toJSON() });
  updatePushUI();
}

async function enablePush() {
  if (!pushApi.supported) return toast('当前环境不支持后台推送（需要 HTTPS）');
  if (notifyPermission() !== 'granted') {
    try { await Notification.requestPermission(); } catch { /* 忽略 */ }
  }
  if (notifyPermission() !== 'granted') return toast('需要允许浏览器通知后才能后台提醒');
  const reg = await ensureSW();
  if (!reg) return toast('后台服务注册失败，请刷新重试');
  let sub = null;
  try { sub = await reg.pushManager.getSubscription(); } catch { /* 忽略 */ }
  if (!sub) {
    try {
      const { key } = await fetch('/api/push/key').then((r) => r.json());
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(key),
      });
    } catch {
      return toast('订阅失败，请稍后再试');
    }
  }
  pushApi.sub = sub;
  localStorage.setItem(KEY.push, '1');
  localStorage.setItem(KEY.notify, '1');
  notifyOn = true;
  updateNotifyUI();
  send({ type: 'pushSubscribe', subscription: sub.toJSON() });
  updatePushUI();
  toast('后台推送已开启');
}

async function disablePush() {
  localStorage.setItem(KEY.push, '0');
  const sub = pushApi.sub || (pushApi.reg ? await pushApi.reg.pushManager.getSubscription() : null);
  if (sub) {
    send({ type: 'pushUnsubscribe', endpoint: sub.endpoint });
    try { await sub.unsubscribe(); } catch { /* 忽略 */ }
  }
  pushApi.sub = null;
  updatePushUI();
  toast('后台推送已关闭');
}

function togglePush() {
  return pushWanted() && !!pushApi.sub ? disablePush() : enablePush();
}

function updatePushUI() {
  const btn = $('pushBtn');
  const sub = $('pushSub');
  const on = pushWanted() && !!pushApi.sub;
  const usable = pushApi.supported;
  if (btn) {
    btn.textContent = on ? '关闭' : '开启';
    btn.classList.toggle('ghost', on);
    btn.disabled = !usable;
    btn.classList.toggle('disabled', !usable);
  }
  if (sub) {
    sub.textContent = on
      ? '已开启：页面关闭或退到后台也能收到提醒'
      : (usable
        ? '关闭页面后仍可收到消息与来电（需允许浏览器通知）'
        : '当前浏览器不支持后台推送（需通过 HTTPS 访问）');
  }
}

// ================= 返回好友列表 =================
$('backBtn').onclick = closeChat;

// ================= 好友操作 =================
function addFriend() {
  const raw = $('addInput').value.trim();
  if (!/^[1-9]\d{5}$/.test(raw)) return toast('请输入对方的 6 位数字 ID');
  if (me && raw === me.id) return toast('不能添加自己');
  if (friends.some((f) => f.id === raw)) return toast('对方已经是你的好友');
  send({ type: 'friendRequest', toId: raw });
  $('addInput').value = '';
}
$('addBtn').onclick = addFriend;
$('addInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') addFriend(); });
$('addInput').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
});

// ================= 设置: 头像 / 背景 / 通知 =================
$('meBtn').onclick = () => $('settingsOverlay').classList.remove('hidden');
$('settingsBtn').onclick = () => $('settingsOverlay').classList.remove('hidden');
$('settingsClose').onclick = () => $('settingsOverlay').classList.add('hidden');
$('pickAvatarBtn').onclick = () => $('avatarPicker').click();
$('pickBgBtn').onclick = () => $('bgPicker').click();
$('notifyBtn').onclick = () => { $('settingsOverlay').classList.remove('hidden'); };
$('notifyToggle').onclick = toggleNotify;
$('noiseToggle').onclick = toggleNoise;
$('pushBtn').onclick = togglePush;
$('copyIdBtn').onclick = async () => {
  if (!me) return;
  try {
    await navigator.clipboard.writeText(me.id);
    toast('ID 已复制');
  } catch {
    toast(`我的 ID：${me.id}`);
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
    const small = await compressToSquare(cropped, 320);
    const url = await uploadFile(small);
    send({ type: 'setAvatar', url });
    me.avatar = url;
    paintAvatar($('myAvatar'), me.id, url);
    paintAvatar($('settingsAvatar'), me.id, url);
    paintAvatar($('myAvatarPrev'), me.id, url);
    toast('头像已更新');
  } catch {
    toast('头像上传失败');
  }
});

// ---------- 头像裁剪器 ----------
function openCropper(file) {
  return new Promise((resolve) => {
    const objUrl = URL.createObjectURL(file);
    const stage = $('cropStage');
    const img = $('cropImg');
    const box = $('cropBox');
    const overlay = $('cropOverlay');
    let state = { x: 0, y: 0, side: 0, imgW: 0, imgH: 0, dispW: 0, dispH: 0 };
    let drag = null;
    let resolveFn = null;

    const fit = () => {
      const sr = stage.clientWidth / stage.clientHeight;
      const ir = img.naturalWidth / img.naturalHeight;
      let dispW, dispH;
      const useCover = ir > 2 || ir < 0.5;
      if (useCover) {
        if (ir > 1) { dispH = stage.clientHeight; dispW = dispH * ir; }
        else { dispW = stage.clientWidth; dispH = dispW / ir; }
      } else if (ir > sr) { dispW = stage.clientWidth; dispH = dispW / ir; }
      else { dispH = stage.clientHeight; dispW = dispH * ir; }
      state = { ...state, imgW: img.naturalWidth, imgH: img.naturalHeight, dispW, dispH, cover: useCover };
      img.style.width = dispW + 'px';
      img.style.height = dispH + 'px';
      img.style.left = (stage.clientWidth - dispW) / 2 + 'px';
      img.style.top = (stage.clientHeight - dispH) / 2 + 'px';
      const side = Math.max(48, Math.min(dispW, dispH) - 4);
      state.side = side;
      state.x = (dispW - side) / 2;
      state.y = (dispH - side) / 2;
      applyBox();
    };

    const applyBox = () => {
      const left = (stage.clientWidth - state.dispW) / 2 + state.x;
      const top = (stage.clientHeight - state.dispH) / 2 + state.y;
      box.style.left = left + 'px';
      box.style.top = top + 'px';
      box.style.width = state.side + 'px';
      box.style.height = state.side + 'px';
    };

    const cropRect = () => {
      const scale = state.imgW / state.dispW;
      return {
        sx: Math.max(0, state.x * scale),
        sy: Math.max(0, state.y * scale),
        s: Math.min(state.side * scale, state.imgW - Math.max(0, state.x * scale), state.imgH - Math.max(0, state.y * scale)),
      };
    };

    const onMove = (cx, cy) => {
      if (!drag) return;
      const dx = cx - drag.startX, dy = cy - drag.startY;
      if (drag.mode === 'move') {
        state.x = Math.min(Math.max(drag.orig.x + dx, 0), state.dispW - state.side);
        state.y = Math.min(Math.max(drag.orig.y + dy, 0), state.dispH - state.side);
      } else {
        state.side = Math.min(
          Math.max(drag.orig.side + Math.max(dx, dy), 48),
          Math.min(state.dispW - drag.orig.x, state.dispH - drag.orig.y),
        );
      }
      applyBox();
    };

    const onUp = () => { drag = null; };

    const bind = (el, onDown) => {
      el.addEventListener('touchstart', onDownTouch, { passive: false });
      el.addEventListener('mousedown', onDownMouse);
      function onDownTouch(e) { e.preventDefault(); const t = e.touches[0]; onDown(t.clientX, t.clientY); }
      function onDownMouse(e) { e.preventDefault(); onDown(e.clientX, e.clientY); }
      return [el, onDownTouch, onDownMouse];
    };
    function onTouchMove(e) {
      if (!drag) return;
      e.preventDefault();
      const t = e.touches[0];
      onMove(t.clientX, t.clientY);
    }
    function onMouseMove(e) { if (drag) onMove(e.clientX, e.clientY); }
    const bound = [];
    bound.push(bind(box, (cx, cy) => {
      if (cx > box.offsetLeft + box.offsetWidth - 24 && cy > box.offsetTop + box.offsetHeight - 24) {
        drag = { mode: 'grip', startX: cx, startY: cy, orig: { ...state } };
      } else {
        drag = { mode: 'move', startX: cx, startY: cy, orig: { ...state } };
      }
    }));
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend', onUp);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onUp);

    const cleanup = () => {
      URL.revokeObjectURL(objUrl);
      overlay.classList.add('hidden');
      for (const [el, t, m] of bound) {
        el.removeEventListener('touchstart', t);
        el.removeEventListener('mousedown', m);
      }
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', onUp);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onUp);
      drag = null;
    };

    overlay.classList.remove('hidden');
    resolveFn = resolve;
    const confirmBtn = $('cropConfirm');
    confirmBtn.disabled = true;
    let downgraded = false;
    img.onload = () => {
      if (!downgraded && (img.naturalWidth > 2000 || img.naturalHeight > 2000)) {
        downgraded = true;
        const scale = 2000 / Math.max(img.naturalWidth, img.naturalHeight);
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * scale);
        c.height = Math.round(img.naturalHeight * scale);
        try {
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        } catch {
          toast('图片过大，处理失败');
          cleanup();
          resolveFn(false);
          return;
        }
        c.toBlob((blob) => {
          if (!blob) { toast('图片处理失败'); cleanup(); resolveFn(false); return; }
          img.src = URL.createObjectURL(blob);
        }, 'image/jpeg', 0.9);
        return;
      }
      fit();
      confirmBtn.disabled = false;
    };
    img.onerror = () => {
      toast('图片加载失败，请换一张');
      cleanup();
      resolveFn(false);
    };
    img.src = objUrl;

    $('cropCancel').onclick = () => { cleanup(); resolveFn(false); };
    $('cropConfirm').onclick = () => {
      const { sx, sy, s } = cropRect();
      if (s < 8) return toast('选区太小');
      let canvas;
      try {
        canvas = document.createElement('canvas');
        canvas.width = s; canvas.height = s;
        canvas.getContext('2d').drawImage(img, sx, sy, s, s, 0, 0, s, s);
      } catch {
        cleanup();
        resolveFn(false);
        return toast('图片处理失败');
      }
      canvas.toBlob((blob) => {
        if (!blob) { cleanup(); resolveFn(false); return toast('裁剪失败'); }
        cleanup();
        resolveFn(new File([blob], 'avatar.jpg', { type: 'image/jpeg' }));
      }, 'image/jpeg', 0.9);
    };
  });
}

$('bgPicker').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  toast('上传背景中…');
  try {
    const small = await compressImage(f);
    const url = await uploadFile(small);
    localStorage.setItem(KEY.bg, url);
    applyBg();
  } catch {
    toast('背景上传失败');
  }
});
$('resetBgBtn').onclick = () => {
  localStorage.removeItem(KEY.bg);
  applyBg();
};

function applyBg() {
  const url = localStorage.getItem(KEY.bg);
  const list = $('msgList');
  list.classList.toggle('bg-custom', !!url);
  if (url) list.style.setProperty('--bg-url', `url('${url}')`);
}
applyBg();

// ================= 动态 =================
function showMoments(show) {
  $('momentsView').classList.toggle('hidden', !show);
  $('msgList').classList.toggle('hidden', show);
  $('inputbar').classList.toggle('hidden', show);
  if (show) renderMoments();
}
$('momentsBtn').onclick = () => showMoments($('momentsView').classList.contains('hidden'));

function renderMoments() {
  const list = $('momentList');
  list.innerHTML = '';
  for (const mo of moments) {
    remember({ id: mo.author, name: mo.authorName });
    const card = document.createElement('div');
    card.className = 'moment-card';
    card.innerHTML = `
      <div class="moment-head">
        <div class="avatar"></div>
        <div>
          <div class="moment-author"></div>
          <div class="moment-time">${fmtTime(mo.at)}</div>
        </div>
      </div>
      ${mo.text ? '<div class="moment-text-body"></div>' : ''}
      ${mo.images && mo.images.length ? '<div class="moment-grid"></div>' : ''}
      <div class="moment-like${mo.likes && mo.likes.includes(me.id) ? ' on' : ''}">
        <span class="heart">${ICON.heart}</span><span class="like-count"></span>
      </div>`;
    card.querySelector('.moment-author').textContent = nameOf(mo.author, mo.authorName);
    paintAvatar(card.querySelector('.moment-head .avatar'), mo.author, avatarOf(mo.author));
    if (mo.text) card.querySelector('.moment-text-body').textContent = mo.text;
    if (mo.images && mo.images.length) {
      const grid = card.querySelector('.moment-grid');
      for (const u of mo.images) {
        const img = document.createElement('img');
        img.src = u;
        img.loading = 'lazy';
        img.onclick = () => showImagePreview(u);
        grid.appendChild(img);
      }
    }
    card.querySelector('.like-count').textContent = mo.likes && mo.likes.length ? mo.likes.length : '点赞';
    card.querySelector('.moment-like').onclick = () => {
      if (peer) send({ type: 'momentLike', to: peer.id, id: mo.id });
    };
    list.appendChild(card);
  }
}

$('momentPicBtn').onclick = () => $('momentPicker').click();
$('momentPicker').addEventListener('change', async (e) => {
  const files = [...e.target.files].slice(0, 4 - momentImages.length);
  e.target.value = '';
  if (!files.length) return;
  toast('上传图片中…');
  for (const f of files) {
    try {
      const small = await compressImage(f);
      const url = await uploadFile(small);
      momentImages.push(url);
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
}
$('momentSend').onclick = () => {
  const text = $('momentText').value.trim();
  if (!text && !momentImages.length) return toast('写点内容或加张图吧');
  if (!peer) return;
  send({ type: 'moment', to: peer.id, text, images: momentImages });
  $('momentText').value = '';
  momentImages = [];
  renderMomentPics();
};

// ================= 入口 =================
function enter() {
  const name = ($('nameInput').value.trim() || '某人').slice(0, 16);
  me = { ...(me || {}), name };
  localStorage.setItem(KEY.name, name);
  $('lobby').classList.add('hidden');
  $('app').classList.remove('hidden');
  connect();
}

$('enterBtn').onclick = enter;
$('nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') enter(); });
$('nameInput').value = localStorage.getItem(KEY.name) || '';

updateNotifyUI();
updateNoiseUI();
updatePushUI();

// 推送注册尽早做: 让系统通知的点击事件能第一时间被接管
if (window.isSecureContext && 'serviceWorker' in navigator) ensureSW();

// 从推送通知点进来: /?peer=123456 直接落到对应会话
(function openFromQuery() {
  const p = new URLSearchParams(location.search).get('peer');
  if (p && /^[1-9]\d{5}$/.test(p)) {
    activePeerId = p;
    try { history.replaceState(null, '', location.pathname); } catch { /* 忽略 */ }
  }
})();

// 老用户直接进入: 已保存过名字就不必每次刷新都再点一遍「进入」
(function autoEnter() {
  const saved = (localStorage.getItem(KEY.name) || '').trim();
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
    try { send({ type: 'call', to: callPeer.id, action: 'hangup' }); } catch {}
  }
});
