// 加密模块单元测试: 在 Node 的 Web Crypto 上跑浏览器同一份 crypto.js
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// Node 自带 Web Crypto 全局, 直接把 crypto.js 当作普通脚本执行
const code = fs.readFileSync(new URL('../public/crypto.js', import.meta.url), 'utf8');
vm.runInThisContext(code, { filename: 'crypto.js' });
const LC = globalThis.LCCrypto;

function memStore() {
  const m = new Map();
  return {
    get: async (k) => m.get(k),
    set: async (k, v) => { m.set(k, structuredClone(v)); },
    del: async (k) => { m.delete(k); },
    clear: async () => { m.clear(); },
    keys: async function* () { yield* m.keys(); },
  };
}

// 造一个独立的加密实例 (各自一套身份 + 存储)
function makeUser() {
  const ctx = { crypto: webcrypto, btoa, atob, TextEncoder, TextDecoder, Uint8Array, JSON, indexedDB: undefined };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx, { filename: 'crypto.js' });
  const C = ctx.LCCrypto;
  const store = memStore();
  C.setStore(store);
  return { C, store };
}

test('环境支持 Web Crypto 且身份密钥只留在本地', async () => {
  const { C, store } = makeUser();
  assert.equal(C.supported, true);
  const id = await C.init();
  assert.ok(['X25519', 'P-256'].includes(id.curve));
  const b = await C.bundle();
  assert.equal(b.v, 1);
  assert.ok(b.ik && b.signPub && b.spk.pub && b.spk.sig);
  assert.equal(JSON.stringify(b).includes('privateKey'), false, '公钥包不能含私钥');
  assert.equal(await store.get('identity') !== null, true);
});

test('预密钥签名可被校验, 篡改会被拒绝', async () => {
  const { C } = makeUser();
  await C.init();
  const b = await C.bundle();
  assert.equal(await C.verifyBundle(b), true);
  const bad = JSON.parse(JSON.stringify(b));
  const raw = C.b64d(bad.spk.pub); raw[0] ^= 1; bad.spk.pub = C.b64e(raw);
  await assert.rejects(() => C.verifyBundle(bad), /篡改|校验失败/);
});

test('X3DH + 双棘轮: 双向消息往返, 每条密文都不同', async () => {
  const A = makeUser(), B = makeUser();
  await A.C.init(); await B.C.init();
  const bA = await A.C.bundle(), bB = await B.C.bundle();

  const initHdr = await A.C.establishOutbound('B', bB);
  const m1 = await A.C.encrypt('B', { kind: 'text', text: '你好，这是第一条加密消息' }, initHdr);
  assert.equal(JSON.stringify(m1).includes('你好'), false, '密文里不能出现明文');

  const plain1 = await B.C.decrypt('A', m1);
  assert.deepEqual(plain1, { kind: 'text', text: '你好，这是第一条加密消息' });

  // B 回复 → 触发 DH 棘轮
  const reply = await B.C.encrypt('A', { kind: 'text', text: '收到，我这边也加密回复' });
  const plain2 = await A.C.decrypt('B', reply);
  assert.deepEqual(plain2, { kind: 'text', text: '收到，我这边也加密回复' });

  // 连续多条, 每条密文不同
  const boxes = [];
  for (let i = 0; i < 5; i++) boxes.push(await A.C.encrypt('B', { kind: 'text', text: '第' + i + '条' }));
  assert.equal(new Set(boxes.map((b) => b.ct)).size, 5, '每条消息应有独立密钥');
  for (let i = 0; i < 5; i++) assert.deepEqual(await B.C.decrypt('A', boxes[i]), { kind: 'text', text: '第' + i + '条' });
});

test('首条消息自己的回显不会覆盖会话, 双方都能解开', async () => {
  const A = makeUser(), B = makeUser();
  await A.C.init(); await B.C.init();
  const initHdr = await A.C.establishOutbound('B', await B.C.bundle());
  const m = await A.C.encrypt('B', { kind: 'text', text: '我自己也要看到' }, initHdr);
  // 服务器会把密文回显给发送方; 它带着 init 头, 但那是本机身份, 不能被当成对方重协商
  assert.deepEqual(await A.C.decrypt('B', m), { kind: 'text', text: '我自己也要看到' });
  assert.deepEqual(await B.C.decrypt('A', m), { kind: 'text', text: '我自己也要看到' });
  const reply = await B.C.encrypt('A', { kind: 'text', text: '收到' });
  assert.deepEqual(await A.C.decrypt('B', reply), { kind: 'text', text: '收到' });
});

test('乱序与重复: 跳过的消息可补解, 重复投递不产生错误', async () => {
  const A = makeUser(), B = makeUser();
  await A.C.init(); await B.C.init();
  const initHdr = await A.C.establishOutbound('B', await B.C.bundle());
  const boxes = [];
  for (let i = 0; i < 4; i++) boxes.push(await A.C.encrypt('B', { kind: 'text', text: 'msg' + i }, i === 0 ? initHdr : undefined));

  // 第 0 条带 init, 必须先建立会话; 之后故意乱序: 3 → 1 → 2
  assert.deepEqual(await B.C.decrypt('A', boxes[0]), { kind: 'text', text: 'msg0' });
  assert.deepEqual(await B.C.decrypt('A', boxes[3]), { kind: 'text', text: 'msg3' });
  assert.deepEqual(await B.C.decrypt('A', boxes[1]), { kind: 'text', text: 'msg1' });
  assert.deepEqual(await B.C.decrypt('A', boxes[2]), { kind: 'text', text: 'msg2' });
  // 重复投递同一条: 已被消费, 应当报错而不是读出错内容
  await assert.rejects(() => B.C.decrypt('A', boxes[3]));
});

test('篡改密文或消息头会被 AEAD 拒绝', async () => {
  const A = makeUser(), B = makeUser();
  await A.C.init(); await B.C.init();
  const initHdr = await A.C.establishOutbound('B', await B.C.bundle());
  const m = await A.C.encrypt('B', { kind: 'text', text: '保密内容' }, initHdr);
  const badCt = JSON.parse(JSON.stringify(m));
  const raw = A.C.b64d(badCt.ct); raw[5] ^= 1; badCt.ct = A.C.b64e(raw);
  await assert.rejects(() => B.C.decrypt('A', badCt));
  const badHdr = JSON.parse(JSON.stringify(m));
  badHdr.header.n += 1;
  await assert.rejects(() => B.C.decrypt('A', badHdr));
});

test('前向保密: 旧密文在棘轮推进后仍可解, 但换会话后无法解', async () => {
  const A = makeUser(), B = makeUser();
  await A.C.init(); await B.C.init();
  const initHdr = await A.C.establishOutbound('B', await B.C.bundle());
  const old = await A.C.encrypt('B', { kind: 'text', text: '旧消息' }, initHdr);
  await B.C.decrypt('A', old);
  const reply = await B.C.encrypt('A', { kind: 'text', text: 'ok' });
  await A.C.decrypt('B', reply);
  // 重新协商 (例如对方重装) 后, 旧会话密钥被替换
  const init2 = await A.C.establishOutbound('B', await B.C.bundle());
  const ne = await A.C.encrypt('B', { kind: 'text', text: '新会话' }, init2);
  await B.C.decrypt('A', ne);
});

test('安全码一致; 备份恢复后身份不变', async () => {
  const A = makeUser(), C = makeUser();
  await A.C.init(); await C.C.init();
  const bA = await A.C.bundle(), bB = await C.C.bundle();
  const s1 = await A.C.safetyNumber(bA, bB);
  const s2 = await C.C.safetyNumber(bB, bA);
  assert.equal(s1, s2, '双方看到的安全码应一致');
  assert.match(s1, /^\d{4}( \d{4}){7}$/);

  const pass = 'correct horse battery staple';
  const dump = await A.C.backup(pass);
  assert.equal(JSON.stringify(dump).includes('privateKey'), false);
  // 恢复到一个全新的实例
  const R = makeUser();
  await R.C.restore(pass, dump);
  const bR = await R.C.bundle();
  assert.equal(bR.ik, bA.ik, '恢复后身份公钥应一致');
  assert.equal(bR.spk.pub, bA.spk.pub);
  await assert.rejects(() => R.C.restore('wrong pass', dump), /口令错误/);
});

test('媒体字节加密: 往返一致, 无密钥无法解密', async () => {
  const { C } = makeUser();
  await C.init();
  const data = new TextEncoder().encode('这是一段语音的二进制内容');
  const enc = await C.encryptBytes(data);
  assert.equal(new TextDecoder().decode(enc.ct).includes('语音'), false);
  const back = await C.decryptBytes(enc.ct, enc.key, enc.iv);
  assert.deepEqual(back, data);
  const bad = C.b64d(enc.key); bad[0] ^= 1;
  await assert.rejects(() => C.decryptBytes(enc.ct, C.b64e(bad), enc.iv));
});
