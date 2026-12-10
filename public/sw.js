/* lovechat service worker — 后台消息与来电推送
 * 页面关闭或退到后台时, 由系统推送通道送达; 通知点击回跳对应会话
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
    tag: data.tag || 'lovechat',
    renotify: true,
    requireInteraction: !!data.requireInteraction || isCall,
    silent: false,
    timestamp: data.at || Date.now(),
    vibrate: isCall ? [420, 180, 420, 180, 420] : [80, 60, 80],
    data: {
      peerId: data.peerId || '',
      type: data.type || 'message',
      url: data.peerId ? `/?peer=${data.peerId}` : '/',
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
    // 页面在前台可见时由页面自己提示, 避免重复弹两次
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visible = wins.some((w) => w.visibilityState === 'visible');
    if (visible && !isCall) return;
    await self.registration.showNotification(title, options);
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
        w.postMessage({ type: 'push-open', peerId: d.peerId || '' });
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
