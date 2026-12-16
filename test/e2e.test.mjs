// 端到端测试 — 好友制协议
// 自己拉起服务(独立端口 + 临时存档), 跑完自动清理
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { createECDH } from 'node:crypto';
import { loadVapid, decryptPayload, b64url } from '../src/push.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const PORT = process.env.E2E_PORT || 8127;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}`;

let server = null;
let tmpDir = '';

class Client {
  constructor(label) {
    this.label = label;
    this.msgs = [];
    this.waiters = [];
  }

  async connect(token, name) {
    this.token = token;
    this.ws = new WebSocket(WS_URL);
    await new Promise((res, rej) => {
      this.ws.on('open', res);
      this.ws.on('error', rej);
    });
    this.ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      this.msgs.push(m);
      const list = [...this.waiters];
      for (const w of list) {
        if (w.fn(m)) {
          this.waiters = this.waiters.filter((x) => x !== w);
          w.resolve(m);
        }
      }
    });
    this.send({ type: 'hello', token, name });
    return this.waitFor('welcome');
  }

  send(o) { this.ws.send(JSON.stringify(o)); }

  // 等待某类消息(先查历史, 再挂监听)
  waitFor(type, pred = () => true, ms = 4000) {
    const hit = this.msgs.filter((m) => m.type === type && pred(m)).pop();
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.resolve !== resolve);
        reject(new Error(`${this.label} 等待 ${type} 超时, 已收到: ${this.msgs.map((m) => m.type).join(',')}`));
      }, ms);
      this.waiters.push({
        fn: (m) => m.type === type && pred(m),
        resolve: (m) => { clearTimeout(timer); resolve(m); },
      });
    });
  }

  // 清空历史, 便于断言"后续"消息
  clear() { this.msgs = []; }

  close() { try { this.ws.close(); } catch {} }
}

const token = (seed) => seed.padEnd(24, 'a').slice(0, 24);

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lovechat-e2e-'));
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(import.meta.dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_FILE: path.join(tmpDir, 'messages.json'),
      FILES_DIR: path.join(tmpDir, 'files'),
      PUBLIC_HOST: 'chat.example.test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

  // 等健康检查通过
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/healthz`);
      if (r.ok) return;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('服务启动超时');
});

after(() => {
  if (server) server.kill('SIGTERM');
  if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} }
});

test('加载默认头像资源', async () => {
  for (const n of [1, 6]) {
    const r = await fetch(`${BASE}/avatars/av${n}.svg`);
    assert.equal(r.status, 200, `av${n}.svg 应可访问`);
    const text = await r.text();
    assert.match(text, /<svg/, '返回内容应为 SVG');
  }
});

test('身份: 首次分配 6 位 ID, 同 token 重连保持不变', async () => {
  const a = new Client('A');
  const welcome = await a.connect(token('alpha'), '小A');
  assert.match(welcome.me.id, /^[1-9]\d{5}$/, 'ID 应是 6 位数字');
  assert.equal(welcome.me.name, '小A');
  assert.deepEqual(welcome.friends, []);
  a.close();

  // 同一 token 换连接 → 同一个 ID
  const a2 = new Client('A2');
  const again = await a2.connect(token('alpha'), '小A');
  assert.equal(again.me.id, welcome.me.id, '同 token 应认领同一 ID');
  a2.close();

  // 不同 token → 不同 ID
  const b = new Client('B');
  const wb = await b.connect(token('beta'), '小B');
  assert.notEqual(wb.me.id, welcome.me.id, '不同用户 ID 不能重复');
  b.close();
});

test('好友: 按 ID 请求 → 同意 → 双方互为好友', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const wa = await a.connect(token('alpha'), '小A');
  const wb = await b.connect(token('beta'), '小B');

  a.send({ type: 'friendRequest', toId: wb.me.id });
  const req = await b.waitFor('friendRequest');
  assert.equal(req.from.id, wa.me.id);
  assert.equal(req.from.name, '小A');

  b.send({ type: 'friendAccept', fromId: wa.me.id });
  const added = await a.waitFor('friendAdded');
  assert.equal(added.user.id, wb.me.id);

  const social = await a.waitFor('socialUpdate', (m) => (m.friends || []).some((f) => f.id === wb.me.id));
  const f = social.friends.find((x) => x.id === wb.me.id);
  assert.equal(f.name, '小B');
  assert.equal(f.online, true, '在线好友应标记 online');
  assert.equal(f.unread, 0);

  a.close(); b.close();
});

test('好友: 自己/不存在/重复 的非法请求会被拒绝', async () => {
  const a = new Client('A');
  const wa = await a.connect(token('alpha'), '小A');

  a.clear();
  a.send({ type: 'friendRequest', toId: wa.me.id });
  const e1 = await a.waitFor('error');
  assert.match(e1.error, /自己/);

  a.clear();
  a.send({ type: 'friendRequest', toId: '000001' });
  const e2 = await a.waitFor('error');
  assert.match(e2.error, /6 位/);

  a.clear();
  a.send({ type: 'friendRequest', toId: '999999' });
  const e3 = await a.waitFor('error');
  assert.match(e3.error, /不存在/);

  a.close();
});

test('会话: 消息双向投递 + 未读数 + 已读清零', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const wa = await a.connect(token('alpha'), '小A');
  const wb = await b.connect(token('beta'), '小B');

  a.clear(); b.clear();
  a.send({ type: 'openChat', peerId: wb.me.id });
  const opened = await a.waitFor('chatOpened');
  assert.equal(opened.peer.id, wb.me.id);
  assert.ok(Array.isArray(opened.messages));

  b.send({ type: 'openChat', peerId: wa.me.id });
  await b.waitFor('chatOpened');

  a.clear(); b.clear();
  a.send({ type: 'chat', to: wb.me.id, text: '在吗' });
  const got = await b.waitFor('message', (m) => m.message?.text === '在吗');
  assert.equal(got.peerId, wa.me.id, '接收方应知道消息来自哪个会话');
  const echo = await a.waitFor('message', (m) => m.message?.text === '在吗');
  assert.equal(echo.self, true, '发送方回显应带 self 标记');

  // 未读: B 收到消息后 socialUpdate 里 unread = 1
  const social = await b.waitFor('socialUpdate', (m) => (m.friends || []).some((f) => f.id === wa.me.id && f.unread === 1));
  assert.equal(social.friends.find((f) => f.id === wa.me.id).unread, 1);

  b.clear();
  b.send({ type: 'read', peerId: wa.me.id });
  const cleared = await b.waitFor('socialUpdate', (m) => (m.friends || []).some((f) => f.id === wa.me.id && f.unread === 0));
  assert.equal(cleared.friends.find((f) => f.id === wa.me.id).unread, 0);

  a.close(); b.close();
});

test('会话: 非好友之间不能发消息, 也不能发起通话', async () => {
  const c = new Client('C');
  const wc = await c.connect(token('gamma'), '路人');
  const b = new Client('B');
  await b.connect(token('beta'), '小B');

  // 用 B 的 ID 猜不到? 直接让 C 给一个已存在的非好友发消息
  const a = new Client('A');
  const wa = await a.connect(token('alpha'), '小A');

  c.clear();
  c.send({ type: 'chat', to: wa.me.id, text: '你好' });
  const err = await c.waitFor('error');
  assert.match(err.error, /好友/);

  c.clear();
  c.send({ type: 'call', to: wa.me.id, action: 'invite' });
  const err2 = await c.waitFor('error');
  assert.match(err2.error, /好友/);

  assert.ok(wc.me.id);
  c.close(); a.close(); b.close();
});

test('通话: invite / signal / answer 定向投递, 不会漏给第三方', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const c = new Client('C');
  const wa = await a.connect(token('alpha'), '小A');
  const wb = await b.connect(token('beta'), '小B');
  await c.connect(token('gamma'), '路人');

  a.clear(); b.clear(); c.clear();
  a.send({ type: 'call', to: wb.me.id, action: 'invite' });
  const inv = await b.waitFor('call');
  assert.equal(inv.action, 'invite');
  assert.equal(inv.from, wa.me.id);

  a.send({ type: 'signal', to: wb.me.id, signal: { type: 'offer', sdp: { type: 'offer', sdp: 'fake' } } });
  const sig = await b.waitFor('signal');
  assert.equal(sig.signal.type, 'offer');

  b.send({ type: 'call', to: wa.me.id, action: 'accept' });
  const acc = await a.waitFor('call');
  assert.equal(acc.action, 'accept');

  // 第三方不应收到任何通话相关推送
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(c.msgs.filter((m) => m.type === 'call' || m.type === 'signal').length, 0);

  a.close(); b.close(); c.close();
});

// 让 a、b 互加好友
async function befriend(a, b, wa, wb) {
  a.send({ type: 'friendRequest', toId: wb.me.id });
  await b.waitFor('friendRequest', (m) => m.from.id === wa.me.id);
  b.send({ type: 'friendAccept', fromId: wa.me.id });
  await a.waitFor('friendAdded', (m) => m.user.id === wb.me.id);
}

test('朋友圈: 默认全部好友可见, 点赞与删除同步', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const wa = await a.connect(token('mom-a'), '小满');
  const wb = await b.connect(token('mom-b'), '阿眠');
  await befriend(a, b, wa, wb);

  a.send({ type: 'momentPost', text: '今天的月亮很好', images: [], scope: 'all' });
  const mo = await b.waitFor('momentNew', (m) => m.moment?.text === '今天的月亮很好');
  assert.equal(mo.moment.author, wa.me.id);
  assert.equal(mo.moment.authorName, '小满');
  assert.equal(mo.moment.scope, 'all');
  assert.deepEqual(mo.moment.likes, []);

  // 作者本人的其它设备也要收到
  const mine = await a.waitFor('momentNew', (m) => m.moment?.id === mo.moment.id);
  assert.ok(mine, '作者本人应收到 momentNew');

  b.send({ type: 'momentLike', id: mo.moment.id });
  const upd = await a.waitFor('momentUpdate', (m) => m.moment?.id === mo.moment.id);
  assert.deepEqual(upd.moment.likes, [wb.me.id]);

  b.clear();
  b.send({ type: 'momentsOpen' });
  const feed = await b.waitFor('momentsFeed');
  assert.ok(feed.moments.some((x) => x.id === mo.moment.id), '好友应能在时间线里看到');

  // 只能删自己的
  b.clear();
  b.send({ type: 'momentDelete', id: mo.moment.id });
  const err = await b.waitFor('error');
  assert.match(err.error, /自己/);

  a.send({ type: 'momentDelete', id: mo.moment.id });
  const rm = await b.waitFor('momentRemoved', (m) => (m.moment?.id || m.id) === mo.moment.id);
  assert.ok(rm, '删除后好友应收到 momentRemoved');

  a.close(); b.close();
});

test('朋友圈: 评论 / 回复 / 删除权限', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const c = new Client('C');
  const wa = await a.connect(token('cmt-a'), '小满');
  const wb = await b.connect(token('cmt-b'), '阿眠');
  const wc = await c.connect(token('cmt-c'), '知夏');
  await befriend(a, b, wa, wb);
  await befriend(a, c, wa, wc);

  a.send({ type: 'momentPost', text: '今晚吃什么', images: [], scope: 'all' });
  const mo = await b.waitFor('momentNew', (m) => m.moment?.text === '今晚吃什么');
  const id = mo.moment.id;

  // 1) 评论同步给所有看得到的人
  b.send({ type: 'momentComment', id, text: '吃火锅吧' });
  const upd = await a.waitFor('momentUpdate', (m) => m.moment?.id === id && m.moment.comments?.length === 1);
  assert.equal(upd.moment.comments[0].author, wb.me.id);
  assert.equal(upd.moment.comments[0].authorName, '阿眠');
  assert.equal(upd.moment.comments[0].text, '吃火锅吧');
  assert.equal(upd.moment.comments[0].replyTo, '');
  await c.waitFor('momentUpdate', (m) => m.moment?.id === id && m.moment.comments?.length === 1);

  // 2) 回复: 带上被回复的人
  a.clear();
  a.send({ type: 'momentComment', id, text: '好主意', replyTo: wb.me.id });
  const upd2 = await a.waitFor('momentUpdate', (m) => m.moment?.id === id && m.moment.comments?.length === 2);
  assert.equal(upd2.moment.comments[1].replyTo, wb.me.id);
  assert.equal(upd2.moment.comments[1].replyToName, '阿眠');

  // 3) 空评论被拒
  a.clear();
  a.send({ type: 'momentComment', id, text: '   ' });
  const err = await a.waitFor('error');
  assert.match(err.error, /不能为空/);

  // 4) 看不到这条动态的人不能评论(知夏先被屏蔽)
  a.send({ type: 'momentPost', text: '只给阿眠', images: [], scope: 'include', allow: [wb.me.id] });
  const mo2 = await b.waitFor('momentNew', (m) => m.moment?.text === '只给阿眠');
  c.clear();
  c.send({ type: 'momentComment', id: mo2.moment.id, text: '偷偷评论' });
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(c.msgs.filter((m) => m.type === 'momentUpdate' && m.moment?.id === mo2.moment.id).length, 0);

  // 5) 不能删别人的评论
  const cid = upd.moment.comments[0].id;
  c.clear();
  c.send({ type: 'momentCommentDelete', id, commentId: cid });
  const err2 = await c.waitFor('error');
  assert.match(err2.error, /自己/);

  // 6) 评论本人可以删
  b.clear();
  b.send({ type: 'momentCommentDelete', id, commentId: cid });
  const upd3 = await b.waitFor('momentUpdate', (m) => m.moment?.id === id && m.moment.comments?.length === 1);
  assert.ok(!upd3.moment.comments.some((x) => x.id === cid), '评论本人删除后应消失');

  // 7) 动态作者也能删别人留下的评论
  const last = upd3.moment.comments[0].id;
  a.clear();
  a.send({ type: 'momentCommentDelete', id, commentId: last });
  const upd4 = await a.waitFor('momentUpdate', (m) => m.moment?.id === id && m.moment.comments?.length === 0);
  assert.equal(upd4.moment.comments.length, 0);

  // 8) 删除动态后评论一起没了
  b.clear();
  b.send({ type: 'momentComment', id, text: '最后一条' });
  await b.waitFor('momentUpdate', (m) => m.moment?.id === id && m.moment.comments?.length === 1);
  a.send({ type: 'momentDelete', id });
  await b.waitFor('momentRemoved', (m) => (m.moment?.id || m.id) === id);

  a.close(); b.close(); c.close();
});

test('朋友圈: 不给谁看 / 只给谁看 / 非好友不可见', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const c = new Client('C');
  const d = new Client('D');
  const wa = await a.connect(token('perm-a'), '甲');
  const wb = await b.connect(token('perm-b'), '乙');
  const wc = await c.connect(token('perm-c'), '丙');
  await d.connect(token('perm-d'), '丁'); // 丁 不是任何人的好友
  await befriend(a, b, wa, wb);
  await befriend(a, c, wa, wc);

  // 1) 不给谁看: 屏蔽乙, 丙能看到, 乙看不到
  a.send({ type: 'momentPost', text: '屏蔽乙', images: [], scope: 'exclude', deny: [wb.me.id] });
  await c.waitFor('momentNew', (m) => m.moment?.text === '屏蔽乙');
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(b.msgs.filter((m) => m.type === 'momentNew' && m.moment?.text === '屏蔽乙').length, 0, '被屏蔽的好友不应收到');
  assert.equal(d.msgs.filter((m) => m.type === 'momentNew').length, 0, '非好友不应收到');

  b.clear();
  b.send({ type: 'momentsOpen' });
  const feedB = await b.waitFor('momentsFeed');
  assert.ok(!feedB.moments.some((x) => x.text === '屏蔽乙'), '被屏蔽的好友在时间线里也看不到');

  // 2) 只给谁看: 只给乙, 丙看不到
  a.send({ type: 'momentPost', text: '只给乙', images: [], scope: 'include', allow: [wb.me.id] });
  const m2 = await b.waitFor('momentNew', (m) => m.moment?.text === '只给乙');
  assert.deepEqual(m2.moment.allow, [wb.me.id]);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(c.msgs.filter((m) => m.type === 'momentNew' && m.moment?.text === '只给乙').length, 0);

  // 3) 作者自己永远看得到
  a.clear();
  a.send({ type: 'momentsOpen' });
  const feedA = await a.waitFor('momentsFeed');
  assert.ok(feedA.moments.some((x) => x.text === '屏蔽乙'));
  assert.ok(feedA.moments.some((x) => x.text === '只给乙'));

  // 4) 「只给谁看」一个都不选 → 拒绝
  a.clear();
  a.send({ type: 'momentPost', text: '空的', images: [], scope: 'include', allow: [] });
  const err = await a.waitFor('error');
  assert.match(err.error, /至少/);

  // 5) 权限名单里的非好友 / 自己 / 非法 id 会被丢掉
  a.send({ type: 'momentPost', text: '脏数据', images: [], scope: 'exclude', deny: [wb.me.id, wa.me.id, 'abc'] });
  const m5 = await c.waitFor('momentNew', (m) => m.moment?.text === '脏数据');
  assert.deepEqual(m5.moment.deny, [wb.me.id], '只保留真正的好友');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(b.msgs.filter((m) => m.type === 'momentNew' && m.moment?.text === '脏数据').length, 0, '被屏蔽的乙收不到');
  assert.equal(d.msgs.filter((m) => m.type === 'momentNew').length, 0, '非好友始终收不到');

  a.close(); b.close(); c.close(); d.close();
});

test('输入提示: typing 定向转发', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const wa = await a.connect(token('alpha'), '小A');
  const wb = await b.connect(token('beta'), '小B');

  b.clear();
  a.send({ type: 'typing', to: wb.me.id });
  const t = await b.waitFor('typing');
  assert.equal(t.from, wa.me.id);
  assert.equal(t.fromName, '小A');

  a.close(); b.close();
});

test('后台推送: VAPID 公钥可用, PWA 资源可访问', async () => {
  const res = await fetch(`${BASE}/api/push/key`);
  assert.equal(res.status, 200);
  const { key } = await res.json();
  const raw = Buffer.from(key.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  assert.equal(raw.length, 65, 'VAPID 公钥应为 65 字节未压缩点');
  assert.equal(raw[0], 4, '首字节应为 0x04');

  for (const p of ['/sw.js', '/manifest.json', '/icons/icon.svg', '/icons/icon-maskable.svg']) {
    const r = await fetch(`${BASE}${p}`);
    assert.equal(r.status, 200, `${p} 应可访问`);
  }
  const man = await fetch(`${BASE}/manifest.json`).then((r) => r.json());
  assert.equal(man.start_url, '/');
  assert.ok(man.icons.length >= 1, 'manifest 需要图标');
});

test('后台推送: 订阅写入存档, 退订后移除', async () => {
  const a = new Client('A');
  const wa = await a.connect(token('alpha'), '小A');

  // 构造一个形状合法的订阅(不会真的发到 push 服务)
  const sub = {
    endpoint: 'https://push.example.com/send/abc123',
    keys: {
      p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url'),
      auth: Buffer.alloc(16, 3).toString('base64url'),
    },
  };
  a.send({ type: 'pushSubscribe', subscription: sub });
  const ready = await a.waitFor('pushReady');
  assert.equal(ready.count, 1, '订阅应被记录');

  // 存档是 400ms 防抖落盘, 等它写完再核对
  const dataFile = path.join(tmpDir, 'messages.json');
  let saved = null;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (!fs.existsSync(dataFile)) continue;
    saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    if ((saved.users[wa.me.id]?.push || []).length) break;
  }
  assert.equal((saved.users[wa.me.id].push || []).length, 1, '存档里应保存订阅');
  assert.equal(saved.users[wa.me.id].push[0].endpoint, sub.endpoint);

  a.send({ type: 'pushUnsubscribe', endpoint: sub.endpoint });
  const ready2 = await a.waitFor('pushReady', (m) => m.count === 0);
  assert.equal(ready2.count, 0, '退订后应清空');

  a.close();
});

test('后台推送: 载荷加密可被浏览器端解密(VAPID/RFC8291)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lovechat-vapid-'));
  try {
    const svc = loadVapid(path.join(dir, 'vapid.json'));
    assert.match(svc.publicKey, /^[A-Za-z0-9_-]{80,}$/, 'VAPID 公钥应为 base64url');

    // 模拟浏览器: P-256 密钥对 + 16 字节 auth secret
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    const uaPub = ua.getPublicKey();
    const auth = Buffer.alloc(16, 9);
    const payload = JSON.stringify({ type: 'message', title: '阿眠', body: '在吗' });

    const body = svc.encrypt(payload, b64url(uaPub), b64url(auth));
    const out = decryptPayload(body, ua.getPrivateKey(), uaPub, auth);
    assert.equal(out, payload, '浏览器侧应能解出原文');

    const jwt = svc.jwt('https://push.example.com');
    const parts = jwt.split('.');
    assert.equal(parts.length, 3);
    const head = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    assert.equal(head.alg, 'ES256');
    assert.equal(claims.aud, 'https://push.example.com');
    assert.ok(claims.exp > Math.floor(Date.now() / 1000));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('后台推送: 非法订阅被忽略', async () => {
  const a = new Client('A');
  await a.connect(token('alpha'), '小A');
  a.clear();
  a.send({ type: 'pushSubscribe', subscription: { endpoint: 'http://insecure/x', keys: {} } });
  a.send({ type: 'presence', visible: false });
  a.send({ type: 'presence', visible: true });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(a.msgs.filter((m) => m.type === 'pushReady').length, 0, 'http 端点不应被接受');
  a.close();
});

// fetch 不允许覆盖 Host 头, 这里用 http.request 直接发原始请求
function raw(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: PORT, path, method: 'GET', headers },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('HTTPS: 非规范地址(IP / 明文 http)被 302 到加密站点', async () => {
  // 用 IP 直连 → 跳
  const r1 = await raw('/', { Host: '114.132.229.58:8100' });
  assert.equal(r1.status, 302);
  assert.equal(r1.location, 'https://chat.example.test/');

  // 域名对了但不是 https(没有 X-Forwarded-Proto) → 仍然跳
  const r2 = await raw('/style.css', { Host: 'chat.example.test' });
  assert.equal(r2.status, 302);
  assert.equal(r2.location, 'https://chat.example.test/style.css');

  // 规范站点 + https → 正常放行
  const r3 = await raw('/healthz', { Host: 'chat.example.test', 'X-Forwarded-Proto': 'https' });
  assert.equal(r3.status, 200);
  assert.equal(r3.body, 'ok');

  // 本机自测不受影响
  const r4 = await raw('/healthz', {});
  assert.equal(r4.status, 200);
});

test('HTTPS: /api/info 返回规范地址', async () => {
  const r = await fetch(`${BASE}/api/info`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.canonical, 'https://chat.example.test/');
  assert.equal(j.push, true);
});

test('文件: 语音按文件头给类型, 且支持 Range(iOS 播放的前提)', async () => {
  // 造一个最小的 MP4 头(ftyp 在偏移 4), 扩展名故意写成 .webm 模拟「名不副实」
  const body = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypM4A '), Buffer.alloc(64, 7)]);

  const up = await fetch(`${BASE}/api/upload`, {
    method: 'POST',
    body,
    headers: { 'X-File-Ext': '.webm' },
  });
  assert.equal(up.status, 200);
  const j = await up.json();
  assert.equal(j.mime, 'audio/mp4', '应按文件头识别出真实容器');

  const full = await fetch(`${BASE}${j.url}`);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'audio/mp4', '不能回 octet-stream');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');

  // iOS Safari 播放前会先发 Range: bytes=0-1 探测
  const part = await fetch(`${BASE}${j.url}`, { headers: { Range: 'bytes=0-1' } });
  assert.equal(part.status, 206, '必须回 206, 否则 iPhone 上语音点了没声音');
  assert.equal(part.headers.get('content-range'), `bytes 0-1/${body.length}`);
  const buf = Buffer.from(await part.arrayBuffer());
  assert.equal(buf.length, 2);

  // 后缀范围: 最后 4 字节
  const tail = await fetch(`${BASE}${j.url}`, { headers: { Range: 'bytes=-4' } });
  assert.equal(tail.status, 206);
  assert.equal(Buffer.from(await tail.arrayBuffer()).length, 4);

  // 越界范围 → 416
  const bad = await fetch(`${BASE}${j.url}`, { headers: { Range: `bytes=${body.length + 10}-` } });
  assert.equal(bad.status, 416);
});

test('已读回执: 对方打开会话后, 我收到 readReceipt 并能据此判断已读', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const wa = await a.connect(token('alpha'), '小A');
  const wb = await b.connect(token('beta'), '小B');

  a.clear(); b.clear();
  a.send({ type: 'chat', to: wb.me.id, text: '看看这条' });
  await b.waitFor('message', (m) => m.message?.text === '看看这条');

  // B 打开会话 → A 收到回执
  b.send({ type: 'openChat', peerId: wa.me.id });
  const rc = await a.waitFor('readReceipt', (m) => m.peerId === wb.me.id);
  assert.ok(rc.at > 0, '回执应带时间戳');

  // A 再打开会话时, chatOpened 里带着「对方读到哪一刻」
  a.clear();
  a.send({ type: 'openChat', peerId: wb.me.id });
  const opened = await a.waitFor('chatOpened');
  assert.ok(opened.peerReadAt >= rc.at, 'chatOpened 应带 peerReadAt');
  assert.equal(typeof opened.lastSeen, 'number', 'chatOpened 应带对方最近在线时间');

  a.close(); b.close();
});

test('在线状态: 好友项带 lastSeen, 对方下线后更新', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const wa = await a.connect(token('alpha'), '小A');
  const wb = await b.connect(token('beta'), '小B');

  // 连上时可能还有「B 尚未上线」的旧推送在队列里, 必须等到明确报在线的那条
  const s1 = await a.waitFor('socialUpdate', (m) => (m.friends || []).some((f) => f.id === wb.me.id && f.online === true));
  const f1 = s1.friends.find((x) => x.id === wb.me.id);
  assert.equal(f1.online, true);
  assert.ok(f1.lastSeen > 0, '好友项应带最近在线时间');

  b.close();
  const s2 = await a.waitFor('socialUpdate', (m) => (m.friends || []).some((f) => f.id === wb.me.id && f.online === false));
  const f2 = s2.friends.find((x) => x.id === wb.me.id);
  assert.ok(f2.lastSeen >= f1.lastSeen, '下线时应刷新最近在线时间');
  assert.ok(wa.me.id);

  a.close();
});

// 已是好友就直接用, 否则现加
async function ensureFriends(a, b, wa, wb) {
  if ((wa.friends || []).some((f) => f.id === wb.me.id)) return;
  await befriend(a, b, wa, wb);
}

test('未接来电留言: 记录未接来电 → 留言挂上去 → 双方同步', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const wa = await a.connect(token('alpha'), '小A');
  const wb = await b.connect(token('beta'), '小B');
  await ensureFriends(a, b, wa, wb);

  a.clear(); b.clear();
  a.send({ type: 'callMiss', to: wb.me.id, reason: 'noanswer' });
  const mine = await a.waitFor('message', (m) => m.self && m.message.kind === 'call');
  const theirs = await b.waitFor('message', (m) => m.message.kind === 'call');
  assert.equal(mine.message.reason, 'noanswer');
  assert.equal(theirs.message.id, mine.message.id, '双方应是同一条未接来电');
  assert.equal(theirs.message.url, undefined, '此时还没有留言');

  // 短时间内又打不通: 只刷新那一条, 不往聊天里刷一串
  a.clear(); b.clear();
  a.send({ type: 'callMiss', to: wb.me.id, reason: 'offline' });
  const upd = await b.waitFor('messageUpdate');
  assert.equal(upd.message.id, mine.message.id);
  assert.equal(upd.message.reason, 'offline');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(b.msgs.filter((m) => m.type === 'message').length, 0, '不应新增未接来电');

  // 留言挂在最近那条未接来电上
  a.clear(); b.clear();
  a.send({ type: 'callNote', to: wb.me.id, url: '/api/file/note-e2e.m4a', mime: 'audio/mp4', name: 'note.m4a', duration: 7 });
  const upA = await a.waitFor('messageUpdate');
  const upB = await b.waitFor('messageUpdate');
  assert.equal(upA.message.id, mine.message.id, '留言应挂在未接来电上, 而不是新发一条');
  assert.equal(upB.message.url, '/api/file/note-e2e.m4a');
  assert.equal(upB.message.duration, 7);
  assert.equal(upB.peerId, wa.me.id);

  // 对方打开会话: 历史里只有这一条, 且带留言
  b.send({ type: 'openChat', peerId: wa.me.id });
  const opened = await b.waitFor('chatOpened');
  const calls = opened.messages.filter((m) => m.kind === 'call');
  assert.equal(calls.length, 1, '聊天里应只有一条未接来电卡片');
  assert.equal(calls[0].url, '/api/file/note-e2e.m4a');

  a.close(); b.close();
});

test('未接来电留言: 非好友 / 非法地址被拒绝, 时长封顶 60 秒', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const c = new Client('C');
  const wa = await a.connect(token('alpha'), '小A');
  const wb = await b.connect(token('beta'), '小B');
  const wc = await c.connect(token('gamma'), '路人');
  await ensureFriends(a, b, wa, wb);

  c.clear();
  c.send({ type: 'callMiss', to: wa.me.id, reason: 'offline' });
  const e1 = await c.waitFor('error');
  assert.match(e1.error, /好友/);

  c.clear();
  c.send({ type: 'callNote', to: wa.me.id, url: '/api/file/x.m4a', duration: 5 });
  const e2 = await c.waitFor('error');
  assert.match(e2.error, /好友/);

  a.clear();
  a.send({ type: 'callNote', to: wb.me.id, url: 'https://evil.example/x.m4a' });
  const e3 = await a.waitFor('error');
  assert.match(e3.error, /不合法/);

  // 没有可挂的未接来电时, 留言单独成一条; 时长按 60 秒封顶
  a.clear();
  a.send({ type: 'callNote', to: wb.me.id, url: '/api/file/long-note.m4a', duration: 600 });
  const m = await a.waitFor('message', (x) => x.self && x.message.kind === 'call');
  assert.equal(m.message.duration, 60, '留言时长应封顶 60 秒');
  assert.ok(wc.me.id);

  a.close(); b.close(); c.close();
});

// ---- 端到端加密协议: 服务端只是密文搬运工 ----
test('E2EE: 公钥包发布/获取仅限好友, 密文原样转发且推送与预览不含明文', async () => {
  const a = new Client('A'), b = new Client('B'), c = new Client('C');
  const wa = await a.connect(token('e2ee-a'), '加密A');
  const wb = await b.connect(token('e2ee-b'), '加密B');
  const wc = await c.connect(token('e2ee-c'), '路人C');
  await ensureFriends(a, b, wa, wb);

  const bundleA = {
    v: 1, curve: 'X25519',
    ik: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    signPub: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=',
    spk: { id: 'spk1', pub: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC=', sig: 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD=' },
  };

  a.clear();
  a.send({ type: 'e2eePublish', bundle: bundleA });
  await a.waitFor('e2eePublished');

  // 好友能拿到公钥包
  b.clear();
  b.send({ type: 'e2eeFetch', to: wa.me.id });
  const got = await b.waitFor('e2eeBundle');
  assert.equal(got.bundle.ik, bundleA.ik);
  assert.equal(got.bundle.spk.sig, bundleA.spk.sig);

  // 非好友拿不到
  c.clear();
  c.send({ type: 'e2eeFetch', to: wa.me.id });
  const err = await c.waitFor('error');
  assert.match(err.error, /好友/);

  // 密文原样转发: 服务端看不懂也不改一个字节
  const box = {
    v: 1,
    header: { v: 1, dh: 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE=', pn: 0, n: 0,
      init: { ik: bundleA.ik, ek: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF=', spkId: 'spk1' } },
    ct: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
  };
  b.clear(); a.clear();
  a.send({ type: 'e2eeSend', to: wb.me.id, box });
  const delivered = await b.waitFor('message', (m) => m.message.kind === 'e2ee');
  assert.equal(delivered.message.box.ct, box.ct, '密文必须逐字节转发');
  assert.equal(delivered.message.box.header.dh, box.header.dh);
  assert.equal(JSON.stringify(delivered.message).includes('明文'), false);

  // 好友列表预览只显示「加密消息」, 不泄露内容
  const social = await b.waitFor('socialUpdate', (m) => m.friends.some((f) => f.id === wa.me.id && f.last?.kind === 'e2ee'));
  const friend = social.friends.find((f) => f.id === wa.me.id);
  assert.equal(friend.last.text, '[加密消息]');
  assert.equal(JSON.stringify(friend).includes('明文'), false);

  // 打开历史拿到的仍是同一份密文
  b.clear();
  b.send({ type: 'openChat', peerId: wa.me.id });
  const opened = await b.waitFor('chatOpened');
  const last = opened.messages[opened.messages.length - 1];
  assert.equal(last.kind, 'e2ee');
  assert.equal(last.box.ct, box.ct);

  a.close(); b.close(); c.close();
});

test('E2EE: 非法公钥包与畸形密文被拒绝', async () => {
  const a = new Client('A'), b = new Client('B');
  const wa = await a.connect(token('bad-a'), '甲');
  const wb = await b.connect(token('bad-b'), '乙');
  await ensureFriends(a, b, wa, wb);

  a.clear();
  a.send({ type: 'e2eePublish', bundle: { v: 1, curve: 'X25519', ik: 'x' } });
  let e = await a.waitFor('error');
  assert.match(e.error, /公钥格式/);

  a.clear();
  a.send({ type: 'e2eePublish', bundle: {
    v: 1, curve: 'X25519', ik: 'not base64!!', signPub: 'AA==',
    spk: { id: 'spk1', pub: 'AA==', sig: 'AA==' },
  } });
  e = await a.waitFor('error');
  assert.match(e.error, /非法字符/);

  a.clear();
  a.send({ type: 'e2eeSend', to: wb.me.id, box: { v: 1, header: {}, ct: '!!!' } });
  e = await a.waitFor('error');
  assert.match(e.error, /格式不合法/);

  a.clear();
  a.send({ type: 'e2eeSend', to: wb.me.id, box: {
    v: 1, header: { v: 1, dh: 'AA==', pn: 0, n: 0, init: { ik: 'x' } }, ct: 'AA==',
  } });
  e = await a.waitFor('error');
  assert.match(e.error, /初始化数据/);

  a.close(); b.close();
});
