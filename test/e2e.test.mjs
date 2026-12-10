// 端到端测试 — 好友制协议
// 自己拉起服务(独立端口 + 临时存档), 跑完自动清理
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
    env: { ...process.env, PORT: String(PORT), DATA_FILE: path.join(tmpDir, 'messages.json') },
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

test('动态: 发布 / 点赞 在会话内双向同步', async () => {
  const a = new Client('A');
  const b = new Client('B');
  const wa = await a.connect(token('alpha'), '小A');
  const wb = await b.connect(token('beta'), '小B');

  a.send({ type: 'moment', to: wb.me.id, text: '今天的月亮很好', images: [] });
  const mo = await b.waitFor('moment', (m) => m.moment?.text === '今天的月亮很好');
  assert.equal(mo.moment.author, wa.me.id);
  assert.equal(mo.moment.authorName, '小A');

  b.send({ type: 'momentLike', to: wa.me.id, id: mo.moment.id });
  const upd = await a.waitFor('momentUpdate', (m) => m.id === mo.moment.id);
  assert.deepEqual(upd.likes, [wb.me.id]);

  a.close(); b.close();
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
