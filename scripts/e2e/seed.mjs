// E2E テスト(リポジトリ外から取り込んだ物)。scripts/e2e/run.sh から起動する。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD / E2E_TOKEN / E2E_DB(直接書き換える物だけ)
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  db: process.env.E2E_DB ?? "",
  out: new URL("./out", import.meta.url).pathname,
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

// 現実的なタスク台帳を投入する(人間/AI混在・各ステータス・期限・タグ・質問・検収待ち・claim)
const B = __E2E.base;
const H = (actor) => ({
  Authorization: `Bearer ${__E2E.token}`,
  "X-Actor-Id": actor,
  "content-type": "application/json",
});
const SEED = "claude-code:seed";
const AI1 = "claude-code:haruki";
const AI2 = "claude-code:session_7f2a";

const fmt = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const day = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return fmt(d);
};

async function post(path, body, actor = SEED) {
  const r = await fetch(B + path, { method: "POST", headers: H(actor), body: JSON.stringify(body) });
  if (!r.ok) console.error("POST", path, r.status, await r.text());
  return r.ok ? r.json() : null;
}
async function patch(path, body, actor = SEED) {
  const r = await fetch(B + path, { method: "PATCH", headers: H(actor), body: JSON.stringify(body) });
  if (!r.ok) console.error("PATCH", path, r.status, await r.text());
  return r.ok ? r.json() : null;
}
async function add(quick, actor = "human") {
  // 人間起票はクッキーが要るので、ここでは actor をヘッダーで名乗る(表示上は AI 起票になる点に注意)
  const res = await post("/api/tasks", { quick }, actor);
  return res?.task;
}

const tasks = {};

// ---- Inbox(未整理) ----
tasks.i1 = await add("歯医者の予約を取り直す #home");
tasks.i2 = await add("Fly.io の請求額を確認する #ops");
tasks.i3 = await add("読書: 『Shape Up』の要約をメモする #learn");
tasks.i4 = await add("プリンタのトナーを注文");
tasks.i5 = await add("週次レビューの時間を固定する #meta");

// ---- Backlog ----
tasks.b1 = await add("Googleカレンダー同期の最小形を検討する #dev status:backlog");
tasks.b2 = await add("タスクのCSVエクスポート #dev status:backlog @ai ac: /api/export?format=csv で全タスクをUTF-8 BOM付きCSVで返す");
tasks.b3 = await add("家計簿アプリの移行先を調べる #home status:backlog");
tasks.b4 = await add("API ドキュメントを OpenAPI で書き直す #dev status:backlog due:" + day(20));
tasks.b5 = await add("浮上待ち: 年末調整の書類準備 #home status:backlog sched:" + day(30));

// ---- Todo(人間) ----
tasks.t1 = await add("経費精算を提出する #work due:" + day(0) + " p1");
tasks.t2 = await add("クライアントA向け提案書の構成案を書く #work due:" + day(1) + " p1");
tasks.t3 = await add("ジムの契約更新 #home due:" + day(3));
tasks.t4 = await add("社内勉強会の発表スライド #work due:" + day(5));
tasks.t5 = await add("MCP サーバーの README を更新 #dev due:" + day(-2));
tasks.t6 = await add("引越し見積りを3社に依頼 #home due:" + day(-5) + " p0");

// ---- Todo(AI委任・未着手) ----
tasks.a1 = await add("@ai 検収ビューのカードにサブタスク進捗を出す #dev due:" + day(2) + " ac: 検収カードの見出し横に 2/5 形式の進捗チップを表示。サブタスクなしでは非表示");
tasks.a2 = await add("@ai 統計ページのKPIにタップ領域44pxを確保 #dev due:" + day(7) + " ac: モバイルでKPIタイルの高さが44px以上。Playwrightで確認");
tasks.a3 = await add("@ai コメント本文のURL自動リンク化 #dev ac: http(s)で始まる文字列をaタグに変換。既存のMarkdownリンクと二重にしない");
tasks.a4 = await add("@ai 期限超過タスクを朝9時にプッシュ通知 #dev due:" + day(-1) + " ac: /api/cron で超過分をまとめて1通送る");

// ---- Doing ----
tasks.d1 = await add("@ai ログイン画面にパスワード表示トグルを追加 #dev due:" + day(1) + " ac: 目アイコンで表示/非表示。aria-pressed を付ける");
await patch(`/api/tasks/${tasks.d1.id}`, { status: "doing" }, AI1);
await post(`/api/tasks/${tasks.d1.id}/claim`, {}, AI1);
await post(`/api/tasks/${tasks.d1.id}/comments`, { text: "着手しました。`app/login/page.tsx` にトグルを追加し、aria-pressed を付与する方針です。" }, AI1);

tasks.d2 = await add("提案書のドラフトを書く #work due:" + day(1) + " p1");
await patch(`/api/tasks/${tasks.d2.id}`, { status: "doing" });

tasks.d3 = await add("@ai 週次レビューの対象にwaiting_extを含める #dev ac: 他者待ちも棚卸し対象にし、1=このまま で次に進める");
await patch(`/api/tasks/${tasks.d3.id}`, { status: "doing" }, AI2);
await post(`/api/tasks/${tasks.d3.id}/claim`, {}, AI2);

// ---- 判断待ち(AIからの質問) ----
tasks.q1 = await add("@ai タイムラインの30分スナップを15分に変更 #dev due:" + day(2) + " ac: ドラッグ配置が15分刻みになる。既存ブロックは壊さない");
await patch(`/api/tasks/${tasks.q1.id}`, { status: "doing" }, AI1);
await post("/api/questions", {
  taskId: tasks.q1.id,
  text: "15分刻みにすると1時間あたりの行が4本になり、モバイルでは文字が重なります。行の高さを 20px→28px に広げてよいですか?",
  options: ["28pxに広げる", "15分刻みはデスクトップのみ", "やめる(30分のまま)"],
}, AI1);

tasks.q2 = await add("@ai タグ一覧ページの並び順を件数順にする #dev ac: /tags/* のサイドバー表示が件数降順になる");
await post("/api/questions", {
  taskId: tasks.q2.id,
  text: "同数のタグはアルファベット順と更新日順のどちらにしますか?",
  options: ["アルファベット順", "最終更新が新しい順"],
}, AI2);

// ---- 他者待ち ----
tasks.w1 = await add("税理士からの決算資料の返答待ち #work status:waiting_ext due:" + day(4));
await patch(`/api/tasks/${tasks.w1.id}`, { waitingFor: "税理士: 10/6までに返答予定" });
tasks.w2 = await add("マンション管理組合の総会日程 #home status:waiting_ext");
await patch(`/api/tasks/${tasks.w2.id}`, { waitingFor: "理事長からの連絡" });

// ---- Done(AI完了・検収待ち) ----
tasks.r1 = await add("@ai 行のホバー時にrescheduleボタンを出す #dev ac: ホライズンの各行で 今日/明日/+1w を1クリックで設定できる");
await patch(`/api/tasks/${tasks.r1.id}`, { status: "doing" }, AI1);
await post(`/api/tasks/${tasks.r1.id}/comments`, { text: "完了報告\n\n- `components/HorizonView.tsx` に `.resched` ボタン群を追加\n- hover時のみ表示(`@media (hover: hover)`)。タッチ環境では常時表示\n- 動作確認: デスクトップ1280px / iPhone 390px\n\n受け入れ条件の「1クリックで設定」は満たしています。" }, AI1);
await patch(`/api/tasks/${tasks.r1.id}`, { status: "done" }, AI1);

tasks.r2 = await add("@ai 質問箱の選択肢を2段階確定にする #dev ac: 選択肢を2回押すと確定。1回目は選択状態の表示のみ");
await patch(`/api/tasks/${tasks.r2.id}`, { status: "doing" }, AI2);
await post(`/api/tasks/${tasks.r2.id}/comments`, { text: "実装しました。`QuestionBell.tsx` の `pickOption` で `selectedOpt` を持ち、同じ選択肢をもう一度押したときだけ `answer` を呼びます。\n\n```ts\nif (selectedOpt === i) answer(q, q.options[i]);\nelse setSelectedOpt(i);\n```\n\nキーボードは同じ数字キー2回、または Enter で確定します。" }, AI2);
await patch(`/api/tasks/${tasks.r2.id}`, { status: "done" }, AI2);

tasks.r3 = await add("@ai 停滞レーダーから期限が先のAI委任を外す #dev ac: due が3日以上先の AI委任todo は停滞扱いにしない");
await patch(`/api/tasks/${tasks.r3.id}`, { status: "done" }, AI1);

// ---- Done(人間・AI検収済み) ----
tasks.o1 = await add("保険の見直し面談 #home");
await patch(`/api/tasks/${tasks.o1.id}`, { status: "done" });
tasks.o2 = await add("請求書を送付 #work");
await patch(`/api/tasks/${tasks.o2.id}`, { status: "done" });

// ---- サブタスク・人間コメント付きの詳細用タスク ----
tasks.s1 = await add("@ai モバイルのビュー切替シートを下スワイプで閉じる #dev due:" + day(3) + " p1 ac: シートのつまみを80px以上引き下げると閉じる。中身スクロール中は反応しない");
await post(`/api/tasks/${tasks.s1.id}/comments`, { text: "参考: iOS Safari では touchmove の passive 指定に注意。既存の TaskModal.tsx の実装を踏襲してください。" }, "human-proxy");
for (const t of ["touchstart/move/end を sheet に付ける", "閾値と速度判定を決める", "iPhone実機で確認"]) {
  await post("/api/tasks", { title: t, parentId: tasks.s1.id, status: "todo" }, SEED);
}
await patch(`/api/tasks/${tasks.s1.id}`, { links: ["https://github.com/example/my-todo-app/pull/41", "components/MobileNav.tsx"], estimateMin: 90, description: "右下の＋ボタンと同じく、親指で閉じられるようにする。\n\n- つまみ(`.sheet-handle`)の見た目どおりの挙動\n- **外側タップ** でも閉じる(既存どおり)" });

console.log(JSON.stringify(Object.fromEntries(Object.entries(tasks).map(([k, v]) => [k, v && { id: v.id, seq: v.seq }])), null, 1));
