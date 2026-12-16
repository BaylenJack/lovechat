// 服务端 — 好友制双人聊天
// 身份: 首次进入分配 6 位数字 ID, 凭设备 token 认领
// 关系: 按 ID 添加好友(请求/同意), 好友之间一对一会话, 不再依赖房间
// 传输: WebSocket(消息/信令) + HTTP(文件上传下载)

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { loadVapid } from './push.js';

const uuidv4 = randomUUID;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PORT = process.env.PORT || 8100;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'messages.json');
const FILES_DIR = process.env.FILES_DIR || path.join(__dirname, '..', 'data', 'files');
const MAX_MSG = 5 * 1024 * 1024; // 单条消息 5MB 上限
const MAX_UPLOAD = 10 * 1024 * 1024; // 上传上限 10MB
const MAX_CONV_HISTORY = 300; // 每个会话保留最近 300 条
const MAX_MOMENTS = 300; // 朋友圈时间线保留最近 300 条
const MAX_COMMENTS = 200; // 每条动态最多保留 200 条评论
const MAX_FRIENDS = 200;
// 端到端加密: 服务端只保存/转发公钥包与密文, 永远看不到明文
const MAX_BUNDLE = 4096; // 单个公钥包 JSON 长度上限
const MAX_CIPHER = 5 * 1024 * 1024; // 单条密文上限(与消息上限一致)
// 未接来电 / 通话留言
const MAX_NOTE_SEC = 60; // 留言最长 60 秒
const CALL_MISS_REASONS = new Set(['offline', 'noanswer', 'rejected', 'busy', 'note']);
const MISS_DEDUPE_MS = 3 * 60 * 1000; // 3 分钟内反复打不通, 只留一条未接来电
const NOTE_ATTACH_MS = 15 * 60 * 1000; // 15 分钟内录的留言, 挂在最近那条未接来电上

// 规范访问地址: 手机端必须走 HTTPS 才能开通知 / 拍照 / 后台推送。
// 通过 IP 或 http 直接访问时, 一律 302 到规范地址, 避免用户卡在「不支持通知」的非安全上下文。
const PUBLIC_HOST = (process.env.PUBLIC_HOST || 'chat.htyiybb.top').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1', 'lovechat']);

/** 这次请求是否已经处于规范 HTTPS 站点上 */
function isCanonical(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const host = String(req.headers.host || '').toLowerCase();
  const name = host.replace(/:\d+$/, '');
  if (LOCAL_HOSTS.has(name)) return true; // 本机自测 / 健康检查
  if (!PUBLIC_HOST) return true;
  return name === PUBLIC_HOST && proto === 'https';
}

// ---------- 持久化 ----------
// users: userId -> { id, name, avatar, createdAt, lastSeen, friends[], incoming[], outgoing[], unread{} }
// keys:  sha256(设备 token) -> userId
// convs: "小id_大id" -> { messages[], read{}, moments[] (旧版按会话隔离的动态, 已迁移不再使用) }
// moments: 全局朋友圈时间线 -> { id, author, authorName, text, images[], at, likes[], scope, allow[], deny[] }
// e2ee: userId -> 公钥包 { v, curve, ik, signPub, spk:{id,pub,sig}, at } —— 只有公钥, 无私钥
// rooms: 旧版房间数据, 只保留不再使用(迁移时原样留在存档里, 不销毁)
const store = { users: {}, keys: {}, convs: {}, rooms: {}, moments: [], e2ee: {} };

try {
  if (fs.existsSync(DATA_FILE)) {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    Object.assign(store, raw || {});
    store.users = store.users || {};
    store.keys = store.keys || {};
    store.convs = store.convs || {};
    store.rooms = store.rooms || {};
    store.moments = Array.isArray(store.moments) ? store.moments : [];
    store.e2ee = store.e2ee && typeof store.e2ee === 'object' ? store.e2ee : {};
    const legacyRooms = Object.keys(store.rooms).length;
    console.log(`[store] 已恢复 ${Object.keys(store.users).length} 个用户 / ${Object.keys(store.convs).length} 个会话` +
      (legacyRooms ? ` (另有 ${legacyRooms} 个旧版房间数据, 已保留但不再使用)` : ''));
  }
} catch (e) {
  console.error('[store] 存档损坏, 从空白开始:', e.message);
}

// 旧版「动态」按会话隔离存在 convs[k].moments, 只有会话双方能看到。
// 迁移到全局时间线时把可见范围固定为「只给原会话里的另一个人看」, 既不丢数据也不会突然对别人公开。
// (真正的迁移函数 migrateLegacyMoments 定义在 markDirty 之后, 避免 TDZ)
function migrateLegacyMoments() {
  let moved = 0;
  for (const [k, c] of Object.entries(store.convs)) {
    if (!c || !Array.isArray(c.moments) || !c.moments.length) continue;
    const [a, b] = k.split('_');
    for (const mo of c.moments) {
      if (!mo || !mo.id || store.moments.some((x) => x.id === mo.id)) continue;
      store.moments.push({
        id: mo.id,
        author: mo.author,
        authorName: mo.authorName || '',
        text: mo.text || '',
        images: Array.isArray(mo.images) ? mo.images : [],
        at: mo.at || Date.now(),
        likes: Array.isArray(mo.likes) ? mo.likes : [],
        comments: [],
        scope: 'include',
        allow: [a, b].filter((id) => id && id !== mo.author),
        deny: [],
      });
      moved++;
    }
  }
  if (moved) {
    console.log(`[store] 已迁移 ${moved} 条旧版动态到朋友圈(可见范围保持原样)`);
    markDirty();
  }
}

let saveTimer = null;
function markDirty() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      const tmp = DATA_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(store), 'utf8');
      fs.renameSync(tmp, DATA_FILE);
    } catch (e) {
      console.error('[store] 写盘失败:', e.message);
    }
  }, 400);
}

function flushSync() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(store), 'utf8');
  } catch (e) { console.error('[store] 保存失败:', e.message); }
}

migrateLegacyMoments();

// ---------- 朋友圈: 可见性 ----------
// 默认对所有好友可见; 发布时可选「不给谁看」(exclude) 或「只给谁看」(include)。
const MOMENT_SCOPES = new Set(['all', 'include', 'exclude']);

function canSeeMoment(m, viewerId) {
  if (!m || !viewerId) return false;
  if (m.author === viewerId) return true;
  const author = store.users[m.author];
  if (!author || !isFriend(author, viewerId)) return false; // 不是好友一律看不到
  if (m.scope === 'include') return (m.allow || []).includes(viewerId);
  if (m.scope === 'exclude') return !(m.deny || []).includes(viewerId);
  return true;
}

// 下发前补上作者当前的昵称/头像(改名换头像后旧动态也要跟着变)
function decorateMoment(m) {
  const a = store.users[m.author];
  const nameOf = (id, fallback) => (store.users[id] ? store.users[id].name : (fallback || '用户'));
  return {
    ...m,
    authorName: a ? a.name : (m.authorName || '用户'),
    authorAvatar: a ? (a.avatar || '') : '',
    // 评论人改名后, 旧评论也要跟着变
    comments: (m.comments || []).map((c) => ({
      ...c,
      authorName: nameOf(c.author, c.authorName),
      replyToName: c.replyTo ? nameOf(c.replyTo, c.replyToName) : '',
    })),
  };
}

function momentsFeedFor(userId) {
  return store.moments
    .filter((m) => canSeeMoment(m, userId))
    .slice(-MAX_MOMENTS)
    .reverse()
    .map(decorateMoment);
}

// 把一条动态的变更推给「作者本人 + 所有看得到它的人」
function broadcastMoment(type, m, extra = {}) {
  const author = store.users[m.author];
  const targets = new Set([m.author, ...((author && author.friends) || [])]);
  for (const uid of targets) {
    if (uid !== m.author && !canSeeMoment(m, uid)) continue;
    deliver(uid, type, { ...extra, moment: decorateMoment(m) });
  }
}

// ---------- HTTP 服务 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
  // 音频: 浏览器录音产物的扩展名常常与真实容器不一致(iOS 录出来是 audio/mp4),
  // 所以这些扩展名的最终类型一律以文件头嗅探为准
  '.webm': 'audio/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.amr': 'audio/amr',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
};
const AUDIO_EXT = new Set(['.webm', '.mp3', '.m4a', '.aac', '.wav', '.ogg', '.opus', '.amr']);

/**
 * 按文件头判断真实类型。
 * 语音播放不出来的最常见原因就是「容器和声明的类型对不上」:
 * iOS 录的是 MP4 容器却可能带着 .webm 扩展名, 或者服务端直接回了 octet-stream。
 */
function sniffMime(head) {
  if (!head || head.length < 12) return '';
  const ascii = (s, e) => head.slice(s, e).toString('latin1');
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'audio/webm'; // EBML
  if (ascii(0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(0, 3) === 'ID3') return 'audio/mpeg';
  if (head[0] === 0xff) {
    if ((head[1] & 0xf6) === 0xf0) return 'audio/aac'; // ADTS
    if ((head[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  }
  if (ascii(4, 8) === 'ftyp') return 'audio/mp4';
  if (ascii(0, 5) === '#!AMR') return 'audio/amr';
  return '';
}

function contentTypeOf(id, head) {
  const ext = path.extname(id).toLowerCase();
  const sniffed = sniffMime(head);
  if (sniffed && (!MIME[ext] || AUDIO_EXT.has(ext))) return sniffed;
  return MIME[ext] || sniffed || 'application/octet-stream';
}

function readHead(file, len = 4096) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(len);
      const n = fs.readSync(fd, buf, 0, len, 0);
      return buf.slice(0, n);
    } finally { fs.closeSync(fd); }
  } catch { return Buffer.alloc(0); }
}

/**
 * 发送上传的文件。
 * 必须支持 Range: iOS Safari 的媒体播放器先发 `Range: bytes=0-1` 探测,
 * 服务端若只回 200 整包, 语音/视频在 iPhone 上会「点了没声音」。
 */
function serveUploadedFile(req, res, id) {
  const file = path.join(FILES_DIR, id);
  if (!file.startsWith(FILES_DIR + path.sep) || !fs.existsSync(file)) {
    res.writeHead(404); return res.end('not found');
  }
  let size = 0;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) throw new Error('not a file');
    size = st.size;
  } catch { res.writeHead(404); return res.end('not found'); }

  const headers = {
    'Content-Type': contentTypeOf(id, readHead(file)),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'max-age=86400',
    'Content-Disposition': 'inline',
  };

  let start = 0;
  let end = Math.max(0, size - 1);
  let status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  if (m && (m[1] || m[2])) {
    if (m[1]) {
      start = parseInt(m[1], 10);
      if (m[2]) end = Math.min(parseInt(m[2], 10), size - 1);
    } else {
      start = Math.max(0, size - parseInt(m[2], 10)); // 后缀范围: 最后 N 字节
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = String(end - start + 1);
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || size === 0) return res.end();
  fs.createReadStream(file, { start, end }).pipe(res);
}

const server = http.createServer();

function saveFile(buf, ext) {
  fs.mkdirSync(FILES_DIR, { recursive: true });
  const name = `${uuidv4()}${ext}`;
  fs.writeFileSync(path.join(FILES_DIR, name), buf);
  return name;
}

// 在静态服务之前插入上传/下载路由
server.on('request', (req, res) => {
  // 非规范地址(IP / 明文 http)一律跳到 HTTPS 站点, 保证手机端处于安全上下文
  if (!isCanonical(req)) {
    const target = `https://${PUBLIC_HOST}${req.url || '/'}`;
    res.writeHead(302, { Location: target, 'Cache-Control': 'no-store' });
    return res.end(`Redirecting to ${target}`);
  }

  if (req.method === 'GET' && req.url === '/api/info') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({
      canonical: PUBLIC_HOST ? `https://${PUBLIC_HOST}/` : '',
      push: !!pushService,
    }));
  }

  if (req.method === 'POST' && req.url === '/api/upload') {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_UPLOAD) { tooBig = true; req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) { res.writeHead(413); return res.end('too large'); }
      const ext = (req.headers['x-file-ext'] || '').slice(0, 10).replace(/[^\w.]/g, '');
      const buf = Buffer.concat(chunks);
      const id = saveFile(buf, ext);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // 把嗅探出的真实类型一并回给前端, 语音气泡可以按真实类型播放
      res.end(JSON.stringify({ url: '/api/file/' + id, mime: sniffMime(buf.slice(0, 4096)) }));
    });
    req.on('error', () => { try { res.writeHead(400); res.end(); } catch {} });
    return;
  }
  if (req.method === 'GET' && req.url === '/api/push/key') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ key: pushService.publicKey }));
  }
  if (req.method === 'POST' && req.url === '/api/push/test') {
    const token = req.headers['x-token'];
    const uid = validToken(token) ? store.keys[sha(token)] : null;
    const u = uid ? store.users[uid] : null;
    if (!u) { res.writeHead(403); return res.end('forbidden'); }
    sendPush(u, { type: 'message', title: 'lovechat 测试', body: '后台推送已接通', tag: 'lovechat-test', at: Date.now() })
      .then((n) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sent: n, subs: (u.push || []).length }));
      })
      .catch(() => { res.writeHead(500); res.end('error'); });
    return;
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && req.url.startsWith('/api/file/')) {
    const id = decodeURIComponent(req.url.slice('/api/file/'.length)).replace(/[^\w.-]/g, '');
    return serveUploadedFile(req, res, id);
  }
  // 继续默认处理
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('ok');
    }
    if (pathname === '/') pathname = '/index.html';
    const safe = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
    const file = path.join(PUBLIC_DIR, safe);
    if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404);
        return res.end('not found');
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        // 代码更新后浏览器要能拿到新版本: html/js/css 不缓存, 其余走短缓存
        'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'max-age=3600',
      });
      res.end(buf);
    });
  } catch (e) {
    console.error('[http] 处理请求出错:', e);
    res.writeHead(500);
    res.end('server error');
  }
});

// ---------- Web Push (VAPID 与加密见 src/push.js) ----------
const VAPID_FILE = process.env.VAPID_FILE || path.join(path.dirname(DATA_FILE), 'vapid.json');
const pushService = loadVapid(VAPID_FILE, process.env.PUSH_SUBJECT || 'htyiybb.top');
if (pushService.created) console.log('[push] 已生成 VAPID 密钥:', VAPID_FILE);

function dropSubscription(user, endpoint) {
  if (!user || !Array.isArray(user.push)) return;
  const before = user.push.length;
  user.push = user.push.filter((s) => s.endpoint !== endpoint);
  if (user.push.length !== before) markDirty();
}

async function sendPush(user, payload) {
  if (!user || !Array.isArray(user.push) || !user.push.length) return 0;
  const body = JSON.stringify(payload);
  let ok = 0;
  for (const sub of user.push.slice(-5)) {
    if (!sub || !sub.endpoint || !sub.keys) continue;
    let aud = '';
    try { aud = new URL(sub.endpoint).origin; } catch { continue; }
    try {
      const encrypted = pushService.encrypt(body, sub.keys.p256dh, sub.keys.auth);
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          TTL: String(payload.ttl || 43200),
          Urgency: payload.urgency || 'normal',
          Authorization: `vapid t=${pushService.jwt(aud)}, k=${pushService.publicKey}`,
        },
        body: encrypted,
      });
      if (res.status === 404 || res.status === 410) {
        dropSubscription(user, sub.endpoint); // 订阅已失效, 清掉
      } else if (res.ok) {
        ok++;
      } else {
        const text = await res.text().catch(() => '');
        console.error('[push] 推送被拒', res.status, text.slice(0, 160));
      }
    } catch (e) {
      console.error('[push] 发送失败:', e.message);
    }
  }
  return ok;
}

// 用户当前是否"看不见"页面: 没有连接, 或所有连接都不可见
function shouldPush(userId) {
  const set = userSockets.get(userId);
  if (!set || !set.size) return true;
  for (const ws of set) {
    const info = sockets.get(ws);
    if (info && info.visible) return false;
  }
  return true;
}

const previewOf = (m) => {
  if (!m) return '';
  if (m.kind === 'e2ee') return '[加密消息]'; // 服务端没有密钥, 看不到内容
  if (m.kind === 'text') return m.text.slice(0, 60);
  if (m.kind === 'voice') return '[语音]';
  if (m.kind === 'call') return m.url ? '[未接来电留言]' : '[未接来电]';
  if (m.kind === 'image') return '[图片]';
  return `[文件] ${m.name || ''}`;
};

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server, maxPayload: MAX_MSG });
const sockets = new Map(); // ws -> { userId }
const userSockets = new Map(); // userId -> Set<ws>

function send(ws, type, payload = {}) {
  if (ws.readyState !== WebSocket.OPEN) return;
  try { ws.send(JSON.stringify({ type, ...payload })); } catch {}
}

// 投递给某个用户的全部连接(手机+电脑可同时在线)
function deliver(userId, type, payload = {}) {
  const set = userSockets.get(userId);
  if (!set) return false;
  for (const ws of set) send(ws, type, payload);
  return set.size > 0;
}

const isOnline = (id) => (userSockets.get(id)?.size || 0) > 0;

const sha = (s) => createHash('sha256').update(s).digest('hex');
const validToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(t);
const validId = (id) => typeof id === 'string' && /^[1-9]\d{5}$/.test(id);
const validUrl = (u) => typeof u === 'string' && /^\/api\/file\/[\w.-]+$/.test(u);
const clip = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

// 6 位数字 ID — 100000~999999, 不可与已有用户重复
function newUserId() {
  for (let i = 0; i < 200; i++) {
    const id = String(randomInt(100000, 1000000));
    if (!store.users[id]) return id;
  }
  // 极端情况(几乎占满)兜底: 顺序找空位
  for (let id = 100000; id < 1000000; id++) {
    if (!store.users[String(id)]) return String(id);
  }
  throw new Error('用户 ID 已耗尽');
}

const convKey = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);

function convOf(a, b, create = false) {
  const k = convKey(a, b);
  let c = store.convs[k];
  if (!c && create) c = store.convs[k] = { messages: [], moments: [], read: {} };
  if (c) {
    c.messages = c.messages || [];
    c.moments = c.moments || [];
    c.read = c.read || {}; // userId -> 该用户「读到哪一刻」的时间戳(已读回执)
  }
  return c;
}

const profileOf = (u) => ({ id: u.id, name: u.name, avatar: u.avatar || '' });
const isFriend = (u, id) => Array.isArray(u.friends) && u.friends.includes(id);

// 记录"我已读到这一刻", 并把回执推给对方(对方界面上的消息会从「未读」变「已读」)
function markRead(userId, peerId) {
  const c = convOf(userId, peerId, true);
  const at = Date.now();
  c.read[userId] = at;
  markDirty();
  deliver(peerId, 'readReceipt', { peerId: userId, at });
  return at;
}

// 记录最近一次在线时间: 好友列表上显示「x 分钟前在线」
function touchLastSeen(userId, persist = true) {
  const u = store.users[userId];
  if (!u) return;
  u.lastSeen = Date.now();
  if (persist) markDirty();
}

function lastMessage(a, b) {
  const c = store.convs[convKey(a, b)];
  if (!c || !c.messages || !c.messages.length) return null;
  const m = c.messages[c.messages.length - 1];
  return {
    kind: m.kind,
    text: m.kind === 'e2ee' ? '[加密消息]'
      : m.kind === 'text' ? m.text.slice(0, 40)
      : m.kind === 'voice' ? '[语音]'
      : m.kind === 'call' ? (m.url ? '[未接来电留言]' : '[未接来电]')
      : m.kind === 'image' ? '[图片]' : '[文件]',
    at: m.at,
    mine: m.from === a,
  };
}

// 我打给对方的最近一条「未接来电」(留言要挂在它上面)
function lastCallMessage(fromId, toId) {
  const c = store.convs[convKey(fromId, toId)];
  if (!c || !Array.isArray(c.messages)) return null;
  for (let i = c.messages.length - 1; i >= 0; i--) {
    const m = c.messages[i];
    if (m && m.kind === 'call' && m.from === fromId) return m;
  }
  return null;
}

// 好友列表 + 待处理好友请求(任何关系变化都整包下发, 前端无需增量合并)
function socialPayload(userId) {
  const u = store.users[userId];
  if (!u) return { friends: [], requests: [] };
  const friends = (u.friends || [])
    .map((id) => store.users[id])
    .filter(Boolean)
    .map((f) => ({
      ...profileOf(f),
      online: isOnline(f.id),
      lastSeen: f.lastSeen || 0,
      unread: (u.unread || {})[f.id] || 0,
      last: lastMessage(u.id, f.id),
    }))
    .sort((x, y) => (y.last?.at || 0) - (x.last?.at || 0) || x.id.localeCompare(y.id));
  const requests = (u.incoming || [])
    .map((r) => {
      const from = store.users[r.from];
      return from ? { ...profileOf(from), at: r.at, online: isOnline(from.id) } : null;
    })
    .filter(Boolean);
  return { friends, requests };
}

function pushSocial(userId) {
  deliver(userId, 'socialUpdate', socialPayload(userId));
}

// 好友可见的资料/在线状态变化
function pushSocialToFriends(userId) {
  const u = store.users[userId];
  if (!u) return;
  for (const fid of u.friends || []) if (store.users[fid]) pushSocial(fid);
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  sockets.set(ws, {});
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws, 'error', { error: '消息格式错误' }); }
    if (!msg || typeof msg.type !== 'string') return;
    try { handle(ws, msg); } catch (e) {
      console.error('[ws] 处理出错:', e);
      send(ws, 'error', { error: '服务器处理出错' });
    }
  });

  ws.on('close', () => {
    const info = sockets.get(ws) || {};
    sockets.delete(ws);
    if (!info.userId) return;
    const set = userSockets.get(info.userId);
    if (!set) return;
    set.delete(ws);
    if (set.size === 0) {
      userSockets.delete(info.userId);
      touchLastSeen(info.userId); // 下线时间, 好友界面显示「x 分钟前在线」
      pushSocialToFriends(info.userId); // 下线广播
    }
  });

  ws.on('error', () => {});
});

// 握手: 认领身份(首次则创建 6 位 ID)
function doHello(ws, msg) {
  if (!validToken(msg.token)) return send(ws, 'error', { error: '身份令牌不合法' });
  const key = sha(msg.token);
  let userId = store.keys[key];
  let u = userId ? store.users[userId] : null;

  if (!u) {
    userId = newUserId();
    u = store.users[userId] = {
      id: userId,
      name: clip(msg.name, 16) || `用户${userId}`,
      avatar: '',
      createdAt: Date.now(),
      lastSeen: Date.now(),
      friends: [],
      incoming: [],
      outgoing: [],
      unread: {},
    };
    store.keys[key] = userId;
    markDirty();
  } else if (clip(msg.name, 16) && clip(msg.name, 16) !== u.name) {
    // 允许改名, 好友侧会收到资料更新
    u.name = clip(msg.name, 16);
    markDirty();
  }

  const info = sockets.get(ws);
  // 同一条连接重复握手(前端重连逻辑异常时会出现): 先从旧身份里摘掉, 避免残留在线状态
  if (info.userId && info.userId !== userId) {
    const old = userSockets.get(info.userId);
    if (old) { old.delete(ws); if (!old.size) userSockets.delete(info.userId); }
  }
  info.userId = userId;
  info.visible = true; // 握手即视为前台
  if (!userSockets.has(userId)) userSockets.set(userId, new Set());
  userSockets.get(userId).add(ws);
  touchLastSeen(userId);

  send(ws, 'welcome', {
    me: profileOf(u),
    ...socialPayload(userId),
    config: { maxUpload: MAX_UPLOAD },
  });
  pushSocialToFriends(userId); // 上线广播
}

function handle(ws, msg) {
  const info = sockets.get(ws) || {};

  if (msg.type === 'hello') return doHello(ws, msg);
  if (msg.type === 'ping') return send(ws, 'pong', {});

  // 前台/后台状态: 决定是走站内提示还是系统推送
  if (msg.type === 'presence') {
    const cur = sockets.get(ws);
    if (cur) cur.visible = msg.visible !== false;
    return;
  }

  const me = info.userId ? store.users[info.userId] : null;
  if (!me) return send(ws, 'error', { error: '尚未登录' });

  switch (msg.type) {
    // ---- 好友 ----
    case 'friendRequest': {
      const toId = msg.toId;
      if (!validId(toId)) return send(ws, 'error', { error: '请输入 6 位数字 ID' });
      if (toId === me.id) return send(ws, 'error', { error: '不能添加自己' });
      const target = store.users[toId];
      if (!target) return send(ws, 'error', { error: '该 ID 不存在' });
      if (isFriend(me, toId)) return send(ws, 'error', { error: '对方已经是你的好友' });
      if ((me.friends || []).length >= MAX_FRIENDS || (target.friends || []).length >= MAX_FRIENDS) {
        return send(ws, 'error', { error: '好友数量已达上限' });
      }
      if ((target.incoming || []).some((r) => r.from === me.id)) {
        return send(ws, 'error', { error: '已发送过请求，等对方同意' });
      }
      // 对方也在等我的同意 → 直接互加, 免去二次确认
      if ((me.incoming || []).some((r) => r.from === toId)) {
        return acceptFriend(me, target);
      }
      target.incoming = target.incoming || [];
      target.incoming.push({ from: me.id, at: Date.now() });
      me.outgoing = me.outgoing || [];
      if (!me.outgoing.includes(toId)) me.outgoing.push(toId);
      markDirty();
      send(ws, 'friendRequestSent', { to: toId });
      deliver(toId, 'friendRequest', { from: profileOf(me) });
      pushSocial(toId);
      pushSocial(me.id);
      if (shouldPush(toId)) {
        sendPush(target, {
          type: 'friend',
          title: '好友请求',
          body: `${me.name} 想加你为好友`,
          peerId: me.id,
          tag: `lc-friend-${me.id}`,
          ttl: 86400,
        }).catch(() => {});
      }
      break;
    }

    case 'friendAccept': {
      const fromId = msg.fromId;
      if (!validId(fromId)) return send(ws, 'error', { error: '参数不合法' });
      if (!(me.incoming || []).some((r) => r.from === fromId)) {
        return send(ws, 'error', { error: '该请求已失效' });
      }
      const from = store.users[fromId];
      if (!from) {
        me.incoming = me.incoming.filter((r) => r.from !== fromId);
        markDirty();
        return send(ws, 'error', { error: '该用户不存在' });
      }
      acceptFriend(from, me);
      break;
    }

    case 'friendReject': {
      const fromId = msg.fromId;
      me.incoming = (me.incoming || []).filter((r) => r.from !== fromId);
      const other = store.users[fromId];
      if (other) other.outgoing = (other.outgoing || []).filter((id) => id !== me.id);
      markDirty();
      send(ws, 'friendRequestRejected', { fromId });
      pushSocial(me.id);
      if (other) pushSocial(other.id);
      break;
    }

    case 'friendRemove': {
      const id = msg.id;
      if (!validId(id)) return send(ws, 'error', { error: '参数不合法' });
      me.friends = (me.friends || []).filter((f) => f !== id);
      const other = store.users[id];
      if (other) other.friends = (other.friends || []).filter((f) => f !== me.id);
      markDirty();
      pushSocial(me.id);
      if (other) pushSocial(other.id);
      break;
    }

    // ---- 会话 ----
    case 'openChat': {
      const peerId = msg.peerId;
      if (!validId(peerId) || !isFriend(me, peerId)) return send(ws, 'error', { error: '对方还不是你的好友' });
      const c = convOf(me.id, peerId, true);
      const peerUser = store.users[peerId];
      if (me.unread) me.unread[peerId] = 0;
      const peerReadAt = c.read[peerId] || 0;
      markRead(me.id, peerId); // 打开即已读, 对方会收到回执
      send(ws, 'chatOpened', {
        peerId,
        peer: profileOf(peerUser),
        online: isOnline(peerId),
        lastSeen: peerUser.lastSeen || 0,
        peerReadAt,
        messages: c.messages.slice(-200),
      });
      // 未读清零同步给本人的其它设备(手机/电脑)
      deliver(me.id, 'unreadCleared', { peerId });
      pushSocial(me.id);
      break;
    }

    case 'read': {
      const peerId = msg.peerId;
      if (!validId(peerId) || !isFriend(me, peerId)) return;
      if (me.unread) me.unread[peerId] = 0;
      markRead(me.id, peerId);
      pushSocial(me.id);
      break;
    }

    case 'chat': {
      const to = msg.to;
      if (!validId(to) || !isFriend(me, to)) return send(ws, 'error', { error: '对方还不是你的好友' });
      const text = clip(msg.text, 2000);
      if (!text) return;
      const m = { id: uuidv4(), from: me.id, fromName: me.name, kind: 'text', text, at: Date.now() };
      pushMessage(me.id, to, m);
      break;
    }

    case 'file': {
      const to = msg.to;
      if (!validId(to) || !isFriend(me, to)) return send(ws, 'error', { error: '对方还不是你的好友' });
      const kind = ['image', 'file', 'voice'].includes(msg.kind) ? msg.kind : 'file';
      const base = {
        id: uuidv4(), from: me.id, fromName: me.name, kind,
        name: clip(msg.name, 128) || 'file',
        mime: clip(msg.mime, 64),
        duration: msg.duration ? Math.min(parseInt(msg.duration, 10) || 0, 600) : 0,
        at: Date.now(),
      };
      let m;
      if (validUrl(msg.url)) {
        m = { ...base, url: msg.url };
      } else if (typeof msg.data === 'string' && msg.data.length <= 2 * 1024 * 1024) {
        m = { ...base, data: msg.data }; // 旧格式/语音条 base64 兼容
      } else {
        return send(ws, 'error', { error: '文件地址不合法或文件过大' });
      }
      pushMessage(me.id, to, m);
      break;
    }

    case 'typing': {
      const to = msg.to;
      if (!validId(to) || !isFriend(me, to)) return;
      deliver(to, 'typing', { from: me.id, fromName: me.name });
      break;
    }

    // ---- 后台推送订阅 ----
    case 'pushSubscribe': {
      const sub = msg.subscription;
      if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint)) return;
      const keys = sub.keys || {};
      if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return;
      me.push = (me.push || []).filter((s) => s.endpoint !== sub.endpoint);
      me.push.push({
        endpoint: sub.endpoint.slice(0, 500),
        keys: { p256dh: keys.p256dh.slice(0, 200), auth: keys.auth.slice(0, 100) },
        at: Date.now(),
      });
      if (me.push.length > 8) me.push = me.push.slice(-8);
      markDirty();
      send(ws, 'pushReady', { count: me.push.length });
      break;
    }

    case 'pushUnsubscribe': {
      const ep = typeof msg.endpoint === 'string' ? msg.endpoint : '';
      if (!ep) return;
      me.push = (me.push || []).filter((s) => s.endpoint !== ep);
      markDirty();
      send(ws, 'pushReady', { count: (me.push || []).length });
      break;
    }

    // ---- 资料 ----
    case 'setAvatar': {
      if (!validUrl(msg.url)) return send(ws, 'error', { error: '文件地址不合法' });
      me.avatar = msg.url;
      markDirty();
      send(ws, 'profileUpdate', { me: profileOf(me) });
      pushSocialToFriends(me.id);
      break;
    }

    // ---- 语音通话信令(仅好友之间, 定向投递) ----
    case 'call': {
      const to = msg.to;
      if (!validId(to) || !isFriend(me, to)) return send(ws, 'error', { error: '对方还不是你的好友' });
      const action = ['invite', 'accept', 'reject', 'hangup', 'busy'].includes(msg.action) ? msg.action : '';
      if (!action) return;
      const ok = deliver(to, 'call', { from: me.id, fromName: me.name, action });
      if (action === 'invite') {
        const target = store.users[to];
        if (target && shouldPush(to)) {
          sendPush(target, {
            type: 'call',
            title: `${me.name} 来电`,
            body: '邀请你语音通话',
            peerId: me.id,
            tag: `lc-call-${me.id}`,
            at: Date.now(),
            requireInteraction: true,
            urgency: 'high',
            ttl: 90,
          }).catch(() => {});
        }
        // 既不在线、也没有推送订阅, 才判定为"不在线"
        if (!ok && !((target && target.push) || []).length) send(ws, 'callOffline', { to });
      }
      break;
    }

    case 'signal': {
      const to = msg.to;
      if (!validId(to) || !isFriend(me, to)) return;
      deliver(to, 'signal', { from: me.id, signal: msg.signal });
      break;
    }

    // ---- 端到端加密 ----
    // 公钥目录: 只存公钥, 私钥从不上传。发布前做形状与长度校验, 防止有人塞垃圾数据。
    case 'e2eePublish': {
      const b = msg.bundle;
      const ok = b && b.v === 1 && ['X25519', 'P-256'].includes(b.curve)
        && typeof b.ik === 'string' && typeof b.signPub === 'string'
        && b.spk && b.spk.id === 'spk1'
        && typeof b.spk.pub === 'string' && typeof b.spk.sig === 'string';
      if (!ok) return send(ws, 'error', { error: '加密公钥格式不合法' });
      const raw = JSON.stringify(b);
      if (raw.length > MAX_BUNDLE) return send(ws, 'error', { error: '加密公钥过大' });
      const isB64 = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && /^[A-Za-z0-9+/]+={0,2}$/.test(s);
      if (!isB64(b.ik, 128) || !isB64(b.signPub, 128) || !isB64(b.spk.pub, 128) || !isB64(b.spk.sig, 128)) {
        return send(ws, 'error', { error: '加密公钥含非法字符' });
      }
      store.e2ee[me.id] = { ...b, at: Date.now() };
      markDirty();
      send(ws, 'e2eePublished', { at: store.e2ee[me.id].at });
      break;
    }

    case 'e2eeFetch': {
      const to = msg.to;
      if (!validId(to) || !isFriend(me, to)) return send(ws, 'error', { error: '对方还不是你的好友' });
      send(ws, 'e2eeBundle', { peerId: to, bundle: store.e2ee[to] || null });
      break;
    }

    // 密文消息: 服务端只校验信封形状和好友关系, 内容原样落盘/转发。
    // 注意这里绝不能解析 box 里的 plaintext —— 服务端本来也没有密钥。
    case 'e2eeSend': {
      const to = msg.to;
      if (!validId(to) || !isFriend(me, to)) return send(ws, 'error', { error: '对方还不是你的好友' });
      const box = msg.box;
      const ok = box && box.v === 1 && box.header && typeof box.header.dh === 'string'
        && Number.isInteger(box.header.n) && box.header.n >= 0 && Number.isInteger(box.header.pn)
        && typeof box.ct === 'string';
      if (!ok) return send(ws, 'error', { error: '加密消息格式不合法' });
      if (JSON.stringify(box).length > MAX_CIPHER) return send(ws, 'error', { error: '加密消息过大' });
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(box.ct) || box.ct.length > MAX_CIPHER) {
        return send(ws, 'error', { error: '密文含非法字符' });
      }
      // header.init 是 X3DH 的临时公钥, 结构必须固定, 否则接收方解不出来
      if (box.header.init) {
        const h = box.header.init;
        if (typeof h.ik !== 'string' || typeof h.ek !== 'string' || typeof h.spkId !== 'string'
          || h.ik.length > 128 || h.ek.length > 128 || h.spkId.length > 64) {
          return send(ws, 'error', { error: '加密会话初始化数据不合法' });
        }
      }
      // 媒体: url 指向的是已加密的文件, 密钥只放在密文 box 里
      const m = { id: uuidv4(), from: me.id, fromName: me.name, kind: 'e2ee', box, at: Date.now() };
      if (validUrl(msg.url)) m.url = msg.url;
      pushMessage(me.id, to, m);
      break;
    }

    // ---- 未接来电 / 通话留言 ----
    // 打过去没接通(不在线 / 无人接听 / 被拒 / 忙线)时记一条「未接来电」,
    // 之后录的留言直接挂在这条记录上, 对方看到的是一张「未接来电 + 留言」的卡片。
    case 'callMiss': {
      const to = msg.to;
      if (!validId(to) || !isFriend(me, to)) return send(ws, 'error', { error: '对方还不是你的好友' });
      const reason = CALL_MISS_REASONS.has(msg.reason) ? msg.reason : 'noanswer';
      const now = Date.now();
      const prev = lastCallMessage(me.id, to);
      // 短时间内反复打不通: 只把时间刷新一下, 不往聊天里刷一串未接来电
      if (prev && !prev.url && now - prev.at < MISS_DEDUPE_MS) {
        prev.at = now;
        prev.reason = reason;
        markDirty();
        deliver(me.id, 'messageUpdate', { peerId: to, message: prev });
        deliver(to, 'messageUpdate', { peerId: me.id, message: prev });
        break;
      }
      const m = { id: uuidv4(), from: me.id, fromName: me.name, kind: 'call', reason, at: now };
      pushMessage(me.id, to, m, {
        type: 'missedcall',
        title: `${me.name} 未接来电`,
        body: '给你打了语音通话，没接通',
        peerId: me.id,
        tag: `lc-miss-${me.id}`,
        at: m.at,
        ttl: 43200,
      });
      break;
    }

    // 加密留言: 语音字节与时长/文件名都放在密文 box 里, 服务端只看到加密文件地址
    case 'e2eeNote': {
      const to = msg.to;
      if (!validId(to) || !isFriend(me, to)) return send(ws, 'error', { error: '对方还不是你的好友' });
      if (!validUrl(msg.url)) return send(ws, 'error', { error: '留言文件地址不合法' });
      const box = msg.box;
      if (!box || box.v !== 1 || !box.header || typeof box.ct !== 'string' || JSON.stringify(box).length > MAX_CIPHER) {
        return send(ws, 'error', { error: '加密留言格式不合法' });
      }
      const note = { url: msg.url, box, noteAt: Date.now() };
      const push = {
        type: 'voicemail', title: `${me.name} 的未接来电留言`, body: '给你留了一段语音，点开就能听',
        peerId: me.id, tag: `lc-miss-${me.id}`, at: Date.now(), ttl: 43200,
      };
      const prev = lastCallMessage(me.id, to);
      if (prev && !prev.url && Date.now() - prev.at < NOTE_ATTACH_MS) {
        Object.assign(prev, note);
        markDirty();
        const target = store.users[to];
        if (target) {
          target.unread = target.unread || {};
          target.unread[me.id] = (target.unread[me.id] || 0) + 1;
        }
        deliver(me.id, 'messageUpdate', { peerId: to, message: prev });
        deliver(to, 'messageUpdate', { peerId: me.id, message: prev });
        pushSocial(to); pushSocial(me.id);
        if (target && shouldPush(to)) sendPush(target, { ...push, unread: target.unread[me.id] || 1 }).catch(() => {});
        break;
      }
      const m = { id: uuidv4(), from: me.id, fromName: me.name, kind: 'call', reason: 'note', at: Date.now(), ...note };
      pushMessage(me.id, to, m, push);
      break;
    }

    case 'callNote': {
      const to = msg.to;
      if (!validId(to) || !isFriend(me, to)) return send(ws, 'error', { error: '对方还不是你的好友' });
      if (!validUrl(msg.url)) return send(ws, 'error', { error: '留言文件地址不合法' });
      const note = {
        url: msg.url,
        mime: clip(msg.mime, 64),
        name: clip(msg.name, 128) || '留言',
        duration: msg.duration ? Math.min(parseInt(msg.duration, 10) || 0, MAX_NOTE_SEC) : 0,
      };
      const push = {
        type: 'voicemail',
        title: `${me.name} 的未接来电留言`,
        body: '给你留了一段语音，点开就能听',
        peerId: me.id,
        tag: `lc-miss-${me.id}`,
        at: Date.now(),
        ttl: 43200,
      };
      const prev = lastCallMessage(me.id, to);
      if (prev && !prev.url && Date.now() - prev.at < NOTE_ATTACH_MS) {
        // 挂到最近那条未接来电上: 聊天里只有一张卡片, 不会一左一右两条
        Object.assign(prev, note, { noteAt: Date.now() });
        markDirty();
        const target = store.users[to];
        if (target) {
          target.unread = target.unread || {};
          target.unread[me.id] = (target.unread[me.id] || 0) + 1;
        }
        deliver(me.id, 'messageUpdate', { peerId: to, message: prev });
        deliver(to, 'messageUpdate', { peerId: me.id, message: prev });
        pushSocial(to);
        pushSocial(me.id);
        if (target && shouldPush(to)) {
          sendPush(target, { ...push, unread: target.unread[me.id] || 1 }).catch(() => {});
        }
        break;
      }
      // 没有可挂的未接来电(比如隔了很久才录): 单独发一条带留言的记录
      const m = { id: uuidv4(), from: me.id, fromName: me.name, kind: 'call', reason: 'note', at: Date.now(), ...note };
      pushMessage(me.id, to, m, push);
      break;
    }

    // ---- 朋友圈(全局时间线, 好友关系 + 发布权限双重过滤) ----
    case 'momentsOpen': {
      send(ws, 'momentsFeed', { moments: momentsFeedFor(me.id) });
      break;
    }

    case 'momentPost': {
      const text = clip(msg.text, 1000);
      const images = Array.isArray(msg.images) ? msg.images.filter(validUrl).slice(0, 9) : [];
      if (!text && images.length === 0) return send(ws, 'error', { error: '写点内容或加张图吧' });
      const scope = MOMENT_SCOPES.has(msg.scope) ? msg.scope : 'all';
      const pickFriends = (v) => (Array.isArray(v) ? v : [])
        .filter((id) => validId(id) && isFriend(me, id))
        .slice(0, MAX_FRIENDS);
      const allow = scope === 'include' ? pickFriends(msg.allow) : [];
      const deny = scope === 'exclude' ? pickFriends(msg.deny) : [];
      if (scope === 'include' && !allow.length) return send(ws, 'error', { error: '「只给谁看」至少要选一位好友' });

      const m = {
        id: uuidv4(),
        author: me.id,
        authorName: me.name,
        text,
        images,
        at: Date.now(),
        likes: [],
        comments: [],
        scope,
        allow,
        deny,
      };
      store.moments.push(m);
      if (store.moments.length > MAX_MOMENTS) store.moments.splice(0, store.moments.length - MAX_MOMENTS);
      markDirty();
      broadcastMoment('momentNew', m);

      // 看得见的人如果不在前台, 用系统推送提醒一下
      for (const fid of me.friends || []) {
        const u = store.users[fid];
        if (!u || !canSeeMoment(m, fid) || !shouldPush(fid)) continue;
        sendPush(u, {
          type: 'moment',
          title: `${me.name} 发布了朋友圈`,
          body: text ? text.slice(0, 60) : '[图片]',
          tag: `lc-moment-${m.id}`,
          at: m.at,
          ttl: 43200,
        }).catch(() => {});
      }
      break;
    }

    case 'momentLike': {
      const m = store.moments.find((x) => x.id === msg.id);
      if (!m || !canSeeMoment(m, me.id)) return;
      const i = m.likes.indexOf(me.id);
      if (i >= 0) m.likes.splice(i, 1); else m.likes.push(me.id);
      markDirty();
      broadcastMoment('momentUpdate', m);
      break;
    }

    case 'momentComment': {
      const m = store.moments.find((x) => x.id === msg.id);
      if (!m || !canSeeMoment(m, me.id)) return;
      const text = clip(msg.text, 200);
      if (!text) return send(ws, 'error', { error: '评论不能为空' });
      if (!Array.isArray(m.comments)) m.comments = [];
      if (m.comments.length >= MAX_COMMENTS) return send(ws, 'error', { error: '评论太多了' });
      // 回复对象必须是「看得到这条动态」的人, 否则会出现「回复了一个看不见的人」
      const replyTo = validId(msg.replyTo) && msg.replyTo !== me.id && canSeeMoment(m, msg.replyTo) ? msg.replyTo : '';
      const c = { id: uuidv4(), author: me.id, authorName: me.name, text, at: Date.now(), replyTo };
      m.comments.push(c);
      markDirty();
      broadcastMoment('momentUpdate', m);

      // 提醒动态作者和被回复的人
      const targets = new Set();
      if (m.author !== me.id) targets.add(m.author);
      if (replyTo) targets.add(replyTo);
      for (const uid of targets) {
        const u = store.users[uid];
        if (!u || !shouldPush(uid)) continue;
        sendPush(u, {
          type: 'moment',
          title: uid === m.author ? `${me.name} 评论了你的朋友圈` : `${me.name} 回复了你`,
          body: text.slice(0, 60),
          tag: `lc-moment-${m.id}`,
          at: c.at,
          ttl: 43200,
        }).catch(() => {});
      }
      break;
    }

    case 'momentCommentDelete': {
      const m = store.moments.find((x) => x.id === msg.id);
      if (!m || !canSeeMoment(m, me.id)) return;
      const i = (m.comments || []).findIndex((x) => x.id === msg.commentId);
      if (i < 0) return;
      const c = m.comments[i];
      // 评论本人和动态作者都能删
      if (c.author !== me.id && m.author !== me.id) return send(ws, 'error', { error: '只能删除自己的评论' });
      m.comments.splice(i, 1);
      markDirty();
      broadcastMoment('momentUpdate', m);
      break;
    }

    case 'momentDelete': {
      const i = store.moments.findIndex((x) => x.id === msg.id);
      if (i < 0) return;
      const m = store.moments[i];
      if (m.author !== me.id) return send(ws, 'error', { error: '只能删除自己发布的内容' });
      store.moments.splice(i, 1);
      markDirty();
      broadcastMoment('momentRemoved', m, { id: m.id });
      break;
    }

    default:
      send(ws, 'error', { error: '未知指令' });
  }
}

function acceptFriend(a, b) {
  a.friends = a.friends || [];
  b.friends = b.friends || [];
  if (!a.friends.includes(b.id)) a.friends.push(b.id);
  if (!b.friends.includes(a.id)) b.friends.push(a.id);
  // 请求状态清理(双向)
  a.incoming = (a.incoming || []).filter((r) => r.from !== b.id);
  b.incoming = (b.incoming || []).filter((r) => r.from !== a.id);
  a.outgoing = (a.outgoing || []).filter((id) => id !== b.id);
  b.outgoing = (b.outgoing || []).filter((id) => id !== a.id);
  convOf(a.id, b.id, true); // 先建空会话, 双方列表立刻可用
  markDirty();
  deliver(a.id, 'friendAdded', { user: profileOf(b) });
  deliver(b.id, 'friendAdded', { user: profileOf(a) });
  pushSocial(a.id);
  pushSocial(b.id);
}

// push: 可选, 自定义推送内容(未接来电 / 留言用更明确的标题和 tag)
function pushMessage(fromId, toId, m, push = null) {
  const c = convOf(fromId, toId, true);
  c.messages.push(m);
  if (c.messages.length > MAX_CONV_HISTORY) c.messages.splice(0, c.messages.length - MAX_CONV_HISTORY);
  const to = store.users[toId];
  if (to) {
    to.unread = to.unread || {};
    to.unread[fromId] = (to.unread[fromId] || 0) + 1;
  }
  markDirty();
  // 发送方本机回显(self: true 便于多设备同步, 也只对真正发的那个 ws 去重)
  deliver(fromId, 'message', { peerId: toId, message: m, self: true });
  deliver(toId, 'message', { peerId: fromId, message: m });
  pushSocial(toId); // 未读角标 + 会话预览
  pushSocial(fromId);

  // 对方看不见页面(关掉/后台)时用系统推送兜底
  if (to && shouldPush(toId)) {
    sendPush(to, push || {
      type: 'message',
      title: store.users[fromId]?.name || '新消息',
      body: previewOf(m),
      peerId: fromId,
      tag: `lc-msg-${fromId}`,
      at: m.at,
      unread: to.unread[fromId] || 1,
      ttl: 43200,
    }).catch(() => {});
  }
}

// 心跳: 30 秒一次, 连续一次没回就断开(移动端后台会被系统冻结, 必须服务端主动清掉)
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      const info = sockets.get(ws);
      if (info && info.userId) touchLastSeen(info.userId);
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* 忽略 */ }
  }
}, 30000);

// 优雅退出
function shutdown(sig) {
  console.log(`[server] ${sig}, 保存退出...`);
  clearInterval(heartbeat);
  flushSync();
  for (const ws of wss.clients) { try { ws.close(1001, 'restart'); } catch {} }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
// 未处理的 Promise 拒绝不应该让整个服务退出(推送/网络抖动都会走到这里)
process.on('unhandledRejection', (e) => { console.error('[server] 未处理的 Promise 拒绝:', e); });
process.on('uncaughtException', (e) => { console.error(e); try { flushSync(); } catch {} process.exit(1); });

server.listen(PORT, process.env.HOST || '0.0.0.0', () => {
  console.log(`[server] lovechat 已启动 http://${process.env.HOST || '0.0.0.0'}:${PORT}`);
  console.log(`[server] 存档: ${DATA_FILE}`);
});
