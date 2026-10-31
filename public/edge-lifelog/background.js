// 記録庫(#406)に、Edge の閲覧の記録を15分ごとに送る。
// 前回送った時刻より後の訪問を history API で読み、500件ずつ受け口に送る。送れなかった時は、次の回にもう一度送る
// (受け口は同じ訪問を1回だけ残すので、送り直しても増えない)。
// 受け口の URL と鍵は、オプションの画面で chrome.storage.local に入れる(同期はしない)

const ALARM = "lifelog-sync";
const EVERY_MIN = 15;
/** 初めて送る時は、この日数前から */
const FIRST_DAYS = 1;
const BATCH = 500;

function arm() {
  chrome.alarms.create(ALARM, { periodInMinutes: EVERY_MIN });
}
chrome.runtime.onInstalled.addListener(arm);
chrome.runtime.onStartup.addListener(arm);
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) void sync();
});
// オプションの画面の「今すぐ送る」
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg === "sync") {
    sync().then(reply);
    return true;
  }
  return false;
});

async function status(text) {
  await chrome.storage.local.set({ lastStatus: { text, at: Date.now() } });
  return text;
}

async function sync() {
  const { url, key, lastSync } = await chrome.storage.local.get(["url", "key", "lastSync"]);
  if (!url || !key) return status("受け口の URL と鍵が入っていません");
  const since = typeof lastSync === "number" ? lastSync : Date.now() - FIRST_DAYS * 86_400_000;
  const until = Date.now();
  try {
    const items = await chrome.history.search({ text: "", startTime: since, endTime: until, maxResults: 10000 });
    const events = [];
    for (const item of items) {
      if (!item.url || !/^https?:/.test(item.url)) continue;
      const visits = await chrome.history.getVisits({ url: item.url });
      for (const v of visits) {
        if (v.visitTime <= since || v.visitTime > until) continue;
        events.push({
          type: "web",
          at: Math.round(v.visitTime),
          url: item.url,
          ...(item.title ? { title: item.title } : {}),
          // 同期で届いた別の端末(iPhone など)の訪問は false。分からない版では付けない
          ...(typeof v.isLocal === "boolean" ? { local: v.isLocal } : {}),
        });
      }
    }
    events.sort((a, b) => a.at - b.at);
    let added = 0;
    for (let i = 0; i < events.length; i += BATCH) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Lifelog-Key": key },
        body: JSON.stringify({ events: events.slice(i, i + BATCH) }),
      });
      if (!res.ok) return status(`送れませんでした(HTTP ${res.status})。次の回にもう一度送ります`);
      added += (await res.json()).added ?? 0;
    }
    await chrome.storage.local.set({ lastSync: until });
    return status(`${events.length}件を送りました(新しく残ったのは${added}件)`);
  } catch (e) {
    return status(`送れませんでした(${e instanceof Error ? e.message : String(e)})。次の回にもう一度送ります`);
  }
}
