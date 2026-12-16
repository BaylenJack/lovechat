/* lovechat 端到端加密模块 (v1)
 *
 * 协议: X3DH 密钥协商 + Double Ratchet 双棘轮
 *   - 每条消息一把独立 AES-256-GCM 密钥, 用完即弃
 *   - 对称棘轮提供前向保密; DH 棘轮提供泄露后恢复
 *   - 消息头作为 AEAD 附加认证数据, 任何篡改都会导致解密失败
 * 原语: Web Crypto API (X25519 优先, 不支持时回退 P-256 ECDH)、
 *       ECDSA-P256 预密钥签名、HKDF-SHA256、HMAC-SHA256、AES-256-GCM、PBKDF2
 * 密钥: 只在设备本地生成与保存, 私钥永不上传服务器
 */
(function (root) {
  'use strict';

  const cryptoObj = root.crypto;
  const subtle = cryptoObj && cryptoObj.subtle;
  if (!subtle) throw new Error('当前浏览器不支持 Web Crypto，请在 HTTPS 或新版浏览器中打开');

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const I_RK = enc.encode('lovechat/rk/v1');
  const I_MSG = enc.encode('lovechat/msg/v1');
  const I_X3DH = enc.encode('lovechat/x3dh/v1');
  const I_BACKUP = enc.encode('lovechat/backup/v1');
  const ZERO = new Uint8Array(32);
  const MAX_SKIP = 100;
  const SPK_ID = 'spk1';

  // ---------- 基础工具 ----------
  const rand = (n) => cryptoObj.getRandomValues(new Uint8Array(n));
  function b64e(buf) {
    const u = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64d(s) {
    const raw = atob(s);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function BufferCompare(a, b) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return a.length - b.length;
  }
  function cat(...parts) {
    const n = parts.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  // ---------- 曲线适配 ----------
  let curve = null;
  async function pickCurve() {
    if (curve) return curve;
    try {
      const kp = await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
      if ((await subtle.exportKey('raw', kp.publicKey)).byteLength === 32) { curve = 'X25519'; return curve; }
    } catch (_) { /* 老 Safari 没有 X25519, 用 P-256 */ }
    curve = 'P-256';
    return curve;
  }
  const dhAlg = (c) => (c === 'X25519' ? { name: 'X25519' } : { name: 'ECDH', namedCurve: 'P-256' });
  const signAlg = { name: 'ECDSA', namedCurve: 'P-256' };

  async function genDH(c) { return subtle.generateKey(dhAlg(c), true, ['deriveBits']); }
  async function pubRaw(kp) { return new Uint8Array(await subtle.exportKey('raw', kp.publicKey)); }
  async function importDH(raw, c) { return subtle.importKey('raw', raw, dhAlg(c), true, []); }
  async function dh(priv, peerRaw, c) {
    return new Uint8Array(await subtle.deriveBits({ ...dhAlg(c), public: await importDH(peerRaw, c) }, priv, 256));
  }

  // ---------- KDF ----------
  async function hkdf(ikm, salt, info, bits) {
    const k = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, bits));
  }
  async function kdfRK(rk, dhOut) {
    const out = await hkdf(dhOut, rk, I_RK, 512);
    return [out.slice(0, 32), out.slice(32, 64)];
  }
  async function kdfCK(ck) {
    const hk = await subtle.importKey('raw', ck, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return [
      new Uint8Array(await subtle.sign('HMAC', hk, new Uint8Array([1]))),
      new Uint8Array(await subtle.sign('HMAC', hk, new Uint8Array([2]))),
    ];
  }
  async function msgParams(mk) {
    const bits = await hkdf(mk, ZERO, I_MSG, 384);
    return { key: bits.slice(0, 32), iv: bits.slice(32, 44) };
  }
  async function aesKey(raw, usages) {
    return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, usages);
  }
  async function seal(mk, plainBytes, aad) {
    const p = await msgParams(mk);
    const ct = await subtle.encrypt(
      { name: 'AES-GCM', iv: p.iv, additionalData: aad, tagLength: 128 },
      await aesKey(p.key, ['encrypt']), plainBytes);
    return new Uint8Array(ct);
  }
  async function open(mk, ct, aad) {
    const p = await msgParams(mk);
    return new Uint8Array(await subtle.decrypt(
      { name: 'AES-GCM', iv: p.iv, additionalData: aad, tagLength: 128 },
      await aesKey(p.key, ['decrypt']), ct));
  }

  // ---------- 存储 (可注入, 便于测试) ----------
  let store = null;
  function idbStore() {
    const DB = 'lovechat-e2ee', ST = 'kv';
    let dbp = null;
    function openDB() {
      if (dbp) return dbp;
      dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open(DB, 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(ST)) r.result.createObjectStore(ST); };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      return dbp;
    }
    function tx(mode, fn) {
      return openDB().then((db) => new Promise((resolve, reject) => {
        const t = db.transaction(ST, mode);
        const req = fn(t.objectStore(ST));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }));
    }
    return {
      get: (k) => tx('readonly', (s) => s.get(k)),
      set: (k, v) => tx('readwrite', (s) => s.put(v, k)),
      del: (k) => tx('readwrite', (s) => s.delete(k)),
      clear: () => tx('readwrite', (s) => s.clear()),
    };
  }
  function storage() {
    if (!store) {
      if (typeof indexedDB === 'undefined') throw new Error('当前环境没有 IndexedDB，无法保存加密密钥');
      store = idbStore();
    }
    return store;
  }
  const setStore = (s) => { store = s; };

  // ---------- 身份 ----------
  let identityPromise = null;
  async function genIdentity() {
    const c = await pickCurve();
    const ik = await genDH(c);
    const sign = await subtle.generateKey(signAlg, true, ['sign', 'verify']);
    const spkKp = await genDH(c);
    const spkPub = await pubRaw(spkKp);
    const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, sign.privateKey, spkPub));
    return { v: 1, curve: c, ik, sign, spk: { id: SPK_ID, kp: spkKp, pub: b64e(spkPub), sig: b64e(sig) } };
  }

  async function init() {
    if (identityPromise) return identityPromise;
    identityPromise = (async () => {
      let id = await storage().get('identity');
      if (!id || id.v !== 1) { id = await genIdentity(); await storage().set('identity', id); }
      await pickCurve();
      return id;
    })();
    return identityPromise;
  }

  // 只返回公钥材料, 私钥 CryptoKey 绝不出现在包里
  async function bundle() {
    const id = await init();
    return {
      v: 1,
      curve: id.curve,
      ik: b64e(await pubRaw(id.ik)),
      signPub: b64e(await pubRaw(id.sign)),
      spk: { id: id.spk.id, pub: id.spk.pub, sig: id.spk.sig },
    };
  }

  async function verifyBundle(b) {
    if (!b || b.v !== 1 || !b.ik || !b.signPub || !b.spk || !b.spk.pub || !b.spk.sig) throw new Error('对方的加密资料不完整');
    const signPub = await subtle.importKey('raw', b64d(b.signPub), signAlg, true, ['verify']);
    const ok = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, signPub, b64d(b.spk.sig), b64d(b.spk.pub));
    if (!ok) throw new Error('对方的加密资料校验失败，可能已被篡改');
    return true;
  }

  // 安全码: 双方身份公钥的哈希, 用于线下比对防服务器中间人
  async function safetyNumber(myBundle, theirBundle) {
    if (!theirBundle) return '';
    const a = b64d(myBundle.ik), b = b64d(theirBundle.ik);
    // 双方按字典序拼接, 保证 A 看 B 与 B 看 A 得到同一串安全码
    const first = BufferCompare(a, b) <= 0 ? a : b;
    const second = first === a ? b : a;
    const h = new Uint8Array(await subtle.digest('SHA-256', cat(first, second)));
    let s = '';
    for (let i = 0; i < 8; i++) {
      const n = ((h[i * 2] << 8) | h[i * 2 + 1]) % 10000;
      s += String(n).padStart(4, '0') + (i === 7 ? '' : ' ');
    }
    return s;
  }

  // ---------- 会话 ----------
  const skey = (peerId) => 'sess:' + peerId;
  const getSess = (peerId) => storage().get(skey(peerId));
  const putSess = (peerId, s) => storage().set(skey(peerId), s);
  const dropSess = (peerId) => storage().del(skey(peerId));
  const hasSess = async (peerId) => !!(await getSess(peerId));

  function blankState(id, peerId, peerIk) {
    return {
      v: 1, peerId, peerIk, curve: id.curve,
      RK: null, DHs: null, DHr: null, CKs: null, CKr: null,
      Ns: 0, Nr: 0, PN: 0, skipped: {}, outKeys: {},
    };
  }
  function cloneState(s) {
    return {
      ...s,
      RK: s.RK && s.RK.slice(), CKs: s.CKs && s.CKs.slice(), CKr: s.CKr && s.CKr.slice(),
      skipped: Object.fromEntries(Object.entries(s.skipped || {}).map(([k, v]) => [k, v.slice()])),
      outKeys: Object.fromEntries(Object.entries(s.outKeys || {}).map(([k, v]) => [k, v.slice()])),
    };
  }

  // Alice: 用 Bob 的预密钥包建立会话, 返回首条消息要带的 init 头
  async function establishOutbound(peerId, theirBundle) {
    await verifyBundle(theirBundle);
    const id = await init();
    const c = id.curve;
    if (theirBundle.curve !== c) throw new Error('加密曲线不一致，无法建立安全会话');
    const ek = await genDH(c);
    const dh1 = await dh(id.ik.privateKey, b64d(theirBundle.spk.pub), c);
    const dh2 = await dh(ek.privateKey, b64d(theirBundle.ik), c);
    const dh3 = await dh(ek.privateKey, b64d(theirBundle.spk.pub), c);
    const sk = await hkdf(cat(new Uint8Array(32).fill(0xff), dh1, dh2, dh3), ZERO, I_X3DH, 256);
    const s = blankState(id, peerId, theirBundle.ik);
    s.DHs = await genDH(c);
    s.DHr = theirBundle.spk.pub;
    [s.RK, s.CKs] = await kdfRK(sk, await dh(s.DHs.privateKey, b64d(s.DHr), c));
    await putSess(peerId, s);
    return { ik: b64e(await pubRaw(id.ik)), ek: b64e(await pubRaw(ek)), spkId: theirBundle.spk.id };
  }

  // Bob: 收到带 init 头的首条消息, 用本地私钥算出同一个 sk
  async function establishInbound(peerId, initHdr) {
    const id = await init();
    const c = id.curve;
    if (!initHdr || !initHdr.ik || !initHdr.ek || !initHdr.spkId) throw new Error('加密会话初始化数据缺失');
    if (initHdr.spkId !== id.spk.id) throw new Error('加密会话已更新，请重试');
    const dh1 = await dh(id.spk.kp.privateKey, b64d(initHdr.ik), c);
    const dh2 = await dh(id.ik.privateKey, b64d(initHdr.ek), c);
    const dh3 = await dh(id.spk.kp.privateKey, b64d(initHdr.ek), c);
    const sk = await hkdf(cat(new Uint8Array(32).fill(0xff), dh1, dh2, dh3), ZERO, I_X3DH, 256);
    const s = blankState(id, peerId, initHdr.ik);
    s.RK = sk;
    s.DHs = id.spk.kp; // Bob 侧 DHs 就是自己的签名预密钥
    s.DHr = null;
    s.initEk = initHdr.ek; // 记住这次协商的临时公钥, 对方重新协商时能识别
    await putSess(peerId, s);
    return s;
  }

  function aadOf(h) {
    return enc.encode(JSON.stringify({ v: h.v, dh: h.dh, pn: h.pn, n: h.n, init: h.init || null }));
  }

  async function encrypt(peerId, obj, initHdr) {
    const s = await getSess(peerId);
    if (!s || !s.CKs) throw new Error('尚未建立加密会话');
    const [ck, mk] = await kdfCK(s.CKs);
    s.CKs = ck;
    const n = s.Ns++; // 第一条消息编号为 0, 与接收方 skipKeys 的语义一致
    const header = { v: 1, dh: b64e(await pubRaw(s.DHs)), pn: s.PN, n };
    if (initHdr) header.init = initHdr;
    const ct = await seal(mk, enc.encode(JSON.stringify(obj)), aadOf(header));
    // 自己发的消息也要能解(服务器回显 + 多设备同步), 按 Signal 的做法留一份发送密钥
    s.outKeys[`${header.dh}:${n}`] = mk;
    const outList = Object.keys(s.outKeys);
    if (outList.length > 200) for (const k of outList.slice(0, outList.length - 200)) delete s.outKeys[k];
    await putSess(peerId, s);
    return { v: 1, header, ct: b64e(ct) };
  }

  async function skipKeys(s, until) {
    if (s.Nr + MAX_SKIP < until) throw new Error('消息序号跳跃过大');
    if (s.CKr == null) return;
    while (s.Nr < until) {
      const [ck, mk] = await kdfCK(s.CKr);
      s.CKr = ck;
      s.skipped[`${s.DHr}:${s.Nr}`] = mk;
      s.Nr++;
    }
  }
  async function dhRatchet(s, peerDh) {
    s.PN = s.Ns; s.Ns = 0; s.Nr = 0;
    s.DHr = peerDh;
    const [rk1, ckr] = await kdfRK(s.RK, await dh(s.DHs.privateKey, b64d(peerDh), s.curve));
    s.RK = rk1; s.CKr = ckr;
    s.DHs = await genDH(s.curve);
    const [rk2, cks] = await kdfRK(s.RK, await dh(s.DHs.privateKey, b64d(peerDh), s.curve));
    s.RK = rk2; s.CKs = cks;
    s.skipped = {};
  }

  async function decrypt(peerId, box) {
    if (!box || box.v !== 1 || !box.header || !box.ct) throw new Error('加密消息格式不合法');
    const h = box.header;
    let s = await getSess(peerId);
    const ct = b64d(box.ct);
    const aad = aadOf(h);
    const skKey = `${h.dh}:${h.n}`;

    // 0) 自己发出去的消息(回显/其它设备): 用发送时留存的密钥还原。
    //    必须先于 init 处理: 首条消息自己也会收到回显, 它的 init.ik 是本机身份公钥,
    //    若当成交对方的新协商会把刚建好的会话覆盖掉, 导致回显解不开。
    if (s && s.outKeys && s.outKeys[skKey]) {
      const mk = s.outKeys[skKey];
      delete s.outKeys[skKey];
      await putSess(peerId, s);
      return JSON.parse(dec.decode(await open(mk, ct, aad)));
    }

    // 1) 乱序到达: 命中之前跳过的消息密钥
    if (s && s.skipped && s.skipped[skKey]) {
      const mk = s.skipped[skKey];
      delete s.skipped[skKey];
      await putSess(peerId, s);
      return JSON.parse(dec.decode(await open(mk, ct, aad)));
    }

    // 2) 带 init 头 = 新一次 X3DH 协商。只认对方发起的, 本机回显再挡一道。
    if (h.init) {
      const me = await init();
      if (h.init.ik !== b64e(await pubRaw(me.ik))
        && (!s || s.peerIk !== h.init.ik || s.initEk !== h.init.ek)) {
        s = await establishInbound(peerId, h.init);
      }
    }
    if (!s || !s.RK) throw new Error('尚未建立加密会话');

    // 2) 新 DH 公钥 → DH 棘轮; 失败时不落盘任何状态变更
    const draft = cloneState(s);
    try {
      if (h.dh !== draft.DHr) {
        await skipKeys(draft, h.pn || 0);
        await dhRatchet(draft, h.dh);
      }
      await skipKeys(draft, h.n);
      const [ck, mk] = await kdfCK(draft.CKr);
      draft.CKr = ck; draft.Nr++;
      const plain = JSON.parse(dec.decode(await open(mk, ct, aad)));
      await putSess(peerId, draft);
      return plain;
    } catch (e) {
      // 认证失败 / 格式错误: 保持原状态, 不消耗棘轮
      if (/JSON|Unexpected|invalid/i.test(e.message)) throw new Error('消息内容校验失败');
      throw e;
    }
  }

  // ---------- 备份 / 恢复 ----------
  async function backup(passphrase) {
    const id = await init();
    const plain = JSON.stringify({
      curve: id.curve,
      ik: b64e(await subtle.exportKey('pkcs8', id.ik.privateKey)),
      sign: b64e(await subtle.exportKey('pkcs8', id.sign.privateKey)),
      spk: b64e(await subtle.exportKey('pkcs8', id.spk.kp.privateKey)),
    });
    const salt = rand(16), iv = rand(12);
    const key = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveBits']);
    const km = new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 250000 }, key, 256));
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: I_BACKUP, tagLength: 128 }, await aesKey(km, ['encrypt']), enc.encode(plain));
    return JSON.stringify({ v: 1, kind: 'lovechat-key-backup', curve: id.curve, salt: b64e(salt), iv: b64e(iv), ct: b64e(ct) });
  }

  async function restore(passphrase, text) {
    let d;
    try { d = JSON.parse(text); } catch (_) { throw new Error('备份文件格式不正确'); }
    if (d.v !== 1 || d.kind !== 'lovechat-key-backup') throw new Error('不是 lovechat 密钥备份文件');
    const key = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveBits']);
    const km = new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64d(d.salt), iterations: 250000 }, key, 256));
    let plain;
    try {
      plain = dec.decode(await subtle.decrypt({ name: 'AES-GCM', iv: b64d(d.iv), additionalData: I_BACKUP, tagLength: 128 }, await aesKey(km, ['decrypt']), b64d(d.ct)));
    } catch (_) { throw new Error('口令错误或备份文件已损坏'); }
    const p = JSON.parse(plain);
    const c = p.curve;
    const ikPriv = await subtle.importKey('pkcs8', b64d(p.ik), dhAlg(c), true, ['deriveBits']);
    const signPriv = await subtle.importKey('pkcs8', b64d(p.sign), signAlg, true, ['sign']);
    const spkPriv = await subtle.importKey('pkcs8', b64d(p.spk), dhAlg(c), true, ['deriveBits']);
    const dhPubType = c === 'X25519' ? 'X25519' : 'ECDH-P256';
    const ikPubKey = await makePub(ikPriv, dhPubType);
    const signPubKey = await makePub(signPriv, 'ECDSA-P256');
    const spkPubKey = await makePub(spkPriv, dhPubType);
    const ikPub = new Uint8Array(await subtle.exportKey('raw', ikPubKey));
    const signPub = new Uint8Array(await subtle.exportKey('raw', signPubKey));
    const spkPub = new Uint8Array(await subtle.exportKey('raw', spkPubKey));
    const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signPriv, spkPub));
    const id = {
      v: 1, curve: c,
      ik: { privateKey: ikPriv, publicKey: ikPubKey },
      sign: { privateKey: signPriv, publicKey: signPubKey },
      spk: { id: SPK_ID, kp: { privateKey: spkPriv, publicKey: spkPubKey }, pub: b64e(spkPub), sig: b64e(sig) },
    };
    await storage().set('identity', id);
    identityPromise = Promise.resolve(id);
    // 换钥匙后旧会话全部作废, 下次发消息会重新协商
    const keys = [];
    if (storage().keys) for await (const k of storage().keys()) if (String(k).startsWith('sess:')) keys.push(k);
    for (const k of keys) await storage().del(k);
    return id;
  }
  async function importPubRaw(raw, type) {
    if (type === 'X25519') return subtle.importKey('raw', raw, { name: 'X25519' }, true, []);
    if (type === 'ECDH-P256') return subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
    return subtle.importKey('raw', raw, signAlg, true, []);
  }
  // 从私钥导出对应公钥: pkcs8 导入的私钥没有 publicKey 属性, 用 JWK 去掉 d 再导入
  async function makePub(priv, type) {
    const jwk = await subtle.exportKey('jwk', priv);
    delete jwk.d;
    delete jwk.key_ops; // 私钥的 key_ops 是 ["sign"/"deriveBits"], 导入成公钥时必须清掉
    if (type === 'X25519') return subtle.importKey('jwk', jwk, { name: 'X25519' }, true, []);
    if (type === 'ECDH-P256') return subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
    return subtle.importKey('jwk', jwk, signAlg, true, []);
  }

  async function reset() {
    await storage().clear();
    identityPromise = null;
    curve = null;
  }

  // ---------- 独立文件加密 (媒体内容) ----------
  async function encryptBytes(bytes) {
    const key = rand(32), iv = rand(12);
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, await aesKey(key, ['encrypt']), bytes);
    return { ct: new Uint8Array(ct), key: b64e(key), iv: b64e(iv) };
  }
  async function decryptBytes(ct, keyB64, ivB64) {
    return new Uint8Array(await subtle.decrypt(
      { name: 'AES-GCM', iv: b64d(ivB64), tagLength: 128 },
      await aesKey(b64d(keyB64), ['decrypt']), ct));
  }

  root.LCCrypto = {
    supported: !!subtle,
    setStore,
    init,
    bundle,
    verifyBundle,
    safetyNumber,
    establishOutbound,
    dropSess,
    hasSess,
    encrypt,
    decrypt,
    backup,
    restore,
    reset,
    encryptBytes,
    decryptBytes,
    b64e,
    b64d,
  };
})(typeof window !== 'undefined' ? window : globalThis);
