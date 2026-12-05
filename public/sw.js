/*
 * Service Worker: プッシュ通知の受信・表示と、アプリシェルのキャッシュ。
 * - 画面(ナビゲーション): ネット優先。通信できなければ最後に開いた同じ画面、無ければホームを返す
 * - /_next/static: ファイル名にハッシュが付くので、キャッシュ優先
 * - /api: 触らない(一覧は画面側で localStorage に保存し、更新は送信待ちに積む)
 */

const CACHE = "todo-shell-v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function cacheable(res) {
  // リダイレクト(ログイン切れ)やエラーはキャッシュしない
  return res && res.ok && !res.redirected && res.type === "basic";
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (cacheable(res)) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(url.pathname, copy));
          }
          return res;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE);
          return (await cache.match(url.pathname)) || (await cache.match("/")) || Response.error();
        })
    );
    return;
  }

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (cacheable(res)) cache.put(req, res.clone());
        return res;
      })
    );
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // JSONでないペイロードは無視
  }
  const title = data.title || "my-todo";
  const options = {
    body: data.body || "",
    icon: "/icons/icon-192.png",
    tag: data.tag || undefined,
    // 急ぎの知らせ(#877)は、押すまで消さない(対応している端末だけ)
    requireInteraction: !!data.sticky,
    data: { url: data.url || "/" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

// 届け先が替わった時(ブラウザが鍵を入れ替えた時など)に、新しい届け先をサーバーへ送る(#1122)。
// 送らないと、端末は「通知: オン」のまま、サーバーは古い届け先へ送り続け、届かなくなっていた
function keyBytes(base64) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const res = await fetch("/api/push/key");
      const key = res.ok ? (await res.json()).key : null;
      if (!key) return;
      const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(sub.toJSON()),
      });
    })().catch(() => {
      // 送れなくても、次にアプリを開いた時に送り直す(components/PushResync.tsx)
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
