// オプションの画面: 受け口の URL と鍵を chrome.storage.local に入れ、今すぐ送れるようにする
const $ = (id) => document.getElementById(id);
const DEFAULT_URL = "https://sumiyoshi-todo.fly.dev/api/lifelog/in";

async function show() {
  const { url, key, lastStatus } = await chrome.storage.local.get(["url", "key", "lastStatus"]);
  $("url").value = url || DEFAULT_URL;
  $("key").value = key || "";
  $("status").textContent = lastStatus ? `${new Date(lastStatus.at).toLocaleString("ja-JP")}: ${lastStatus.text}` : "まだ送っていません";
}

$("save").addEventListener("click", async () => {
  await chrome.storage.local.set({ url: $("url").value.trim(), key: $("key").value.trim() });
  $("status").textContent = "保存しました";
});

$("sync").addEventListener("click", async () => {
  $("status").textContent = "送っています…";
  await chrome.runtime.sendMessage("sync");
  await show();
});

void show();
