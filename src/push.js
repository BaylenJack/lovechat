// Web Push — 自签 VAPID 与 RFC8291(aes128gcm) 载荷加密
// 不依赖第三方库, 只用 node:crypto; 可被测试直接引用来做 UA 侧解密验证
import fs from 'node:fs';
import path from 'node:path';
import {
  randomBytes, createECDH, createPrivateKey, createCipheriv, createDecipheriv, hkdfSync, sign,
} from 'node:crypto';

export const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// 生成一对 VAPID 密钥(JWK 形式, P-256)
export function generateVapidJwk() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const priv = ecdh.getPrivateKey();
  const pub = ecdh.getPublicKey();
  return {
    kty: 'EC',
    crv: 'P-256',
    x: b64url(pub.slice(1, 33)),
    y: b64url(pub.slice(33, 65)),
    d: b64url(priv),
  };
}

// 载入或生成 VAPID 密钥; 公钥以 65 字节未压缩点形式对外
export function loadVapid(vapidFile, subject = 'htyiybb.top') {
  let jwk = null;
  try {
    if (fs.existsSync(vapidFile)) jwk = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
  } catch { jwk = null; }

  let created = false;
  if (!jwk || !jwk.d || !jwk.x || !jwk.y) {
    jwk = generateVapidJwk();
    created = true;
    try {
      fs.mkdirSync(path.dirname(vapidFile), { recursive: true });
      const tmp = vapidFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(jwk), 'utf8');
      fs.renameSync(tmp, vapidFile);
    } catch { /* 落盘失败时退化为内存密钥 */ }
  }

  const publicKey = b64url(Buffer.concat([Buffer.from([4]), unb64url(jwk.x), unb64url(jwk.y)]));
  const keyObject = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d }, format: 'jwk' });
  const tokens = new Map();

  // VAPID JWT(ES256), 按 aud 缓存 12 小时
  function jwt(aud) {
    const now = Math.floor(Date.now() / 1000);
    const hit = tokens.get(aud);
    if (hit && hit.exp - now > 600) return hit.token;
    const exp = now + 12 * 3600;
    const head = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const body = b64url(JSON.stringify({ aud, exp, sub: `mailto:lovechat@${subject}` }));
    const data = `${head}.${body}`;
    const sig = sign('sha256', Buffer.from(data), { key: keyObject, dsaEncoding: 'ieee-p1363' });
    const token = `${data}.${b64url(sig)}`;
    tokens.set(aud, { token, exp });
    return token;
  }

  // RFC8291: 单条 aes128gcm 记录
  function encrypt(payloadStr, p256dh, auth) {
    return encryptPayload(payloadStr, p256dh, auth);
  }

  return { jwk, publicKey, created, jwt, encrypt };
}

// 纯函数: 明文 → aes128gcm 密文(含头)
export function encryptPayload(payloadStr, p256dh, auth) {
  const uaPublic = unb64url(p256dh); // 65 字节
  const authSecret = unb64url(auth); // 16 字节
  const ecdh = createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);

  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret,
    Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  const plain = Buffer.concat([Buffer.from(payloadStr, 'utf8'), Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);
  return Buffer.concat([header, ct]);
}

// 仅供测试/调试: 模拟浏览器侧解密
export function decryptPayload(body, uaPrivateKeyBuf, uaPublicBuf, authSecret) {
  const salt = body.slice(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body.readUInt8(20);
  const asPublic = body.slice(21, 21 + idlen);
  const ciphertext = body.slice(21 + idlen);
  if (rs !== 4096) throw new Error('记录长度不符合预期');

  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivateKeyBuf);
  const shared = ecdh.computeSecret(asPublic);

  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret,
    Buffer.concat([Buffer.from('WebPush: info\0'), uaPublicBuf, asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  const tag = ciphertext.slice(ciphertext.length - 16);
  const data = ciphertext.slice(0, ciphertext.length - 16);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(data), decipher.final()]);
  // 去掉尾部填充: 最后一个非 0x00 的 0x02 之前即为载荷
  let end = plain.length - 1;
  while (end > 0 && plain[end] === 0) end--;
  if (plain[end] !== 0x02) throw new Error('缺少填充分隔符');
  return plain.slice(0, end).toString('utf8');
}
