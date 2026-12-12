/* lovechat service worker — 后台消息与来电推送
 * 页面关闭或退到后台时, 由系统推送通道送达; 通知点击回跳对应会话
 *
 * 关于 iPhone 收不到「新消息」而「来电」正常:
 * 旧版在这里做了「只要还有窗口报 visible 就不弹通知」的判断。
 * iOS 把主屏幕 Web App 切到后台时, 页面并不总会把 visibilityState 改成 hidden,
 * 于是消息通知被自己吞掉了(来电因为不参与这个判断所以正常)。
 * 现在只有「窗口可见且处于焦点」才跳过 — 那种情况服务端本来也不会推, 属于双保险。
 *
 * 另外 iOS 要求 userVisibleOnly 的推送必须真的弹出一条通知, 吞掉会被系统降权,
 * 所以这里宁可多弹一次, 也不静默丢弃。
 */
'use strict';

const ICON = '/icons/icon.svg';

function b64ToUint8Array(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// 页面是否真的被人盯着看: 可见 + 有焦点
async function isActivelyViewed() {
  try {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    return wins.some((w) => w.visibilityState === 'visible' && w.focused === true);
  } catch {
    return false;
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'lovechat', body: event.data ? event.data.text() : '' };
  }

  const isCall = data.type === 'call';
  const title = data.title || 'lovechat';
  const options = {
    body: data.body || '',
    icon: ICON,
    badge: ICON,
    // 来电与消息用不同 tag: 同一会话的新消息会替换旧消息, 但不会顶掉来电
    tag: data.tag || (isCall ? 'lc-call' : 'lc-msg'),
    renotify: true,
    requireInteraction: !!data.requireInteraction || isCall,
    silent: false,
    timestamp: data.at || Date.now(),
    // 震动(安卓有效): 来电是长节奏, 消息是两下短震
    vibrate: isCall ? [420, 180, 420, 180, 420] : [90, 70, 90],
    data: {
      peerId: data.peerId || '',
      type: data.type || 'message',
      unread: data.unread || 0,
      // 朋友圈通知没有会话可跳, 单独给一个入口
      url: data.peerId ? `/?peer=${data.peerId}` : data.type === 'moment' ? '/?moments=1' : '/',
    },
  };
  if (isCall) {
    options.actions = [
      { action: 'open', title: '接听' },
      { action: 'dismiss', title: '忽略' },
    ];
  } else {
    options.actions = [{ action: 'open', title: '查看' }];
  }

  event.waitUntil((async () => {
    // 页面在前台且有焦点时由页面自己提示, 避免重复弹两次; 来电一律弹
    if (!isCall && await isActivelyViewed()) return;
    try {
      await self.registration.showNotification(title, options);
    } catch (e) {
      // 极少数环境(如通知被系统禁用)会抛错, 静默忽略即可
      console.error('[sw] showNotification 失败', e);
    }
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') return;
  const d = (event.notification.data || {});
  const url = d.url || '/';

  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      try {
        await w.focus();
        w.postMessage({ type: 'push-open', peerId: d.peerId || '', kind: d.type || 'message' });
        return;
      } catch { /* 尝试下一个窗口 */ }
    }
    await self.clients.openWindow(url);
  })());
});

// 订阅被浏览器轮换时, 自动重新订阅并通知页面
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    try {
      const { key } = await fetch('/api/push/key').then((r) => r.json());
      const sub = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: b64ToUint8Array(key),
      });
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of wins) w.postMessage({ type: 'push-resubscribe', subscription: sub.toJSON() });
    } catch { /* 忽略 */ }
  })());
});
