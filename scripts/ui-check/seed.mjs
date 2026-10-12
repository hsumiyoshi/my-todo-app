// 画面確認用の台帳を投入する。空のDBで起動したサーバーに対して1回だけ実行する。
// 人間起票はクッキー、AI起票は Bearer で行う(画面上の「誰の番」表示を実運用に近づける)
//   UI_CHECK_BASE=http://127.0.0.1:4024 UI_CHECK_PASSWORD=... UI_CHECK_TOKEN=... node scripts/ui-check/seed.mjs
const B = process.env.UI_CHECK_BASE ?? "http://127.0.0.1:3000";
const PASSWORD = process.env.UI_CHECK_PASSWORD ?? "";
const TOKEN = process.env.UI_CHECK_TOKEN ?? "";
const SEED = "claude-code:seed";
const AI1 = "claude-code:haruki";
const AI2 = "claude-code:session_7f2a";

const loginRes = await fetch(B + "/api/login", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ password: PASSWORD }),
});
const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0];
if (!cookie) throw new Error("login failed " + loginRes.status);

const H = (actor) =>
  actor === "human"
    ? { cookie, "content-type": "application/json" }
    : { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "content-type": "application/json" };

const fmt = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const day = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return fmt(d);
};

async function req(method, path, body, actor = "human") {
  const r = await fetch(B + path, { method, headers: H(actor), body: JSON.stringify(body) });
  if (!r.ok) console.error(method, path, r.status, await r.text());
  return r.ok ? r.json() : null;
}
const post = (p, b, a) => req("POST", p, b, a);
const patch = (p, b, a) => req("PATCH", p, b, a);
async function add(quick, actor = "human", status = null) {
  const res = await post("/api/tasks", status ? { quick, status } : { quick }, actor);
  return res?.task;
}

const t = {};

// ---- Inbox(未整理) 6件 ----
t.i1 = await add("歯医者の予約を取り直す #home");
t.i2 = await add("Fly.io の請求額を確認する #ops");
t.i3 = await add("読書: 『Shape Up』の要約をメモする #learn");
t.i4 = await add("プリンタのトナーを注文");
t.i5 = await add("週次レビューの時間を固定する #meta");
t.i6 = await add("電車で思いついた: 通知のまとめ送りを検討");

// ---- Backlog ----
t.b1 = await add("Googleカレンダー同期の最小形を検討する #dev ", "human", "backlog");
t.b2 = await add("タスクのCSVエクスポート #dev  @ai ac: /api/export?format=csv で全タスクをUTF-8 BOM付きCSVで返す", "human", "backlog");
t.b3 = await add("家計簿アプリの移行先を調べる #home ", "human", "backlog");
t.b4 = await add("API ドキュメントを OpenAPI で書き直す #dev  due:" + day(20));
t.b5 = await add("浮上待ち: 年末調整の書類準備 #home  sched:" + day(30));
t.b6 = await add("本棚を整理する #home ", "human", "backlog");

// ---- Todo(人間) 期限切れ・今日・予定持ち越し ----
t.t1 = await add("経費精算を提出する #work due:" + day(0) + " p1");
t.t2 = await add("クライアントA向け提案書の構成案を書く #work due:" + day(1) + " p1");
t.t3 = await add("ジムの契約更新 #home due:" + day(3));
t.t4 = await add("社内勉強会の発表スライド #work due:" + day(5));
t.t5 = await add("MCP サーバーの README を更新 #dev due:" + day(-2));
t.t6 = await add("引越し見積りを3社に依頼 #home due:" + day(-5) + " p0");
t.t7 = await add("銀行の住所変更 #home sched:" + day(-3)); // 予定日持ち越し
t.t8 = await add("子どもの保育園の提出物 #home sched:" + day(-1) + " due:" + day(2)); // 持ち越し+締切
t.t9 = await add("図書館の本を返す #home sched:" + day(0));
t.t10 = await add("週報を書く #work sched:" + day(0) + " every:week"); // 繰り返し
t.t11 = await add("植物に水やり #home sched:" + day(0) + " every:3d");
t.t12 = await add("ゴミ出し(資源) #home sched:" + day(1) + " every:week");
t.t13 = await add("来週の出張の新幹線を取る #work sched:" + day(4));

// ---- Todo(AI委任・未着手) ----
t.a1 = await add("@ai 検収ビューのカードにサブタスク進捗を出す #dev due:" + day(2) + " ac: 検収カードの見出し横に 2/5 形式の進捗チップを表示。サブタスクなしでは非表示");
t.a2 = await add("@ai 統計ページのKPIにタップ領域44pxを確保 #dev due:" + day(7) + " ac: モバイルでKPIタイルの高さが44px以上。Playwrightで確認");
t.a3 = await add("@ai コメント本文のURL自動リンク化 #dev ac: http(s)で始まる文字列をaタグに変換。既存のMarkdownリンクと二重にしない");
t.a4 = await add("@ai 期限超過タスクを朝9時にプッシュ通知 #dev due:" + day(-1) + " ac: /api/cron で超過分をまとめて1通送る");

// ---- Doing ----
t.d1 = await add("@ai ログイン画面にパスワード表示トグルを追加 #dev due:" + day(1) + " ac: 目アイコンで表示/非表示。aria-pressed を付ける");
await patch(`/api/tasks/${t.d1.id}`, { status: "doing" }, AI1);
await post(`/api/tasks/${t.d1.id}/claim`, {}, AI1);
await post(`/api/tasks/${t.d1.id}/comments`, { text: "着手しました。`app/login/page.tsx` にトグルを追加し、aria-pressed を付与する方針です。" }, AI1);

t.d2 = await add("提案書のドラフトを書く #work due:" + day(1) + " p1");
await patch(`/api/tasks/${t.d2.id}`, { status: "doing" });

t.d3 = await add("@ai 週次レビューの対象にwaiting_extを含める #dev ac: 他者待ちも棚卸し対象にし、1=このまま で次に進める");
await patch(`/api/tasks/${t.d3.id}`, { status: "doing" }, AI2);
await post(`/api/tasks/${t.d3.id}/claim`, {}, AI2);

// ---- 判断待ち(AIからの質問) 3件 ----
t.q1 = await add("@ai タイムラインの30分スナップを15分に変更 #dev due:" + day(2) + " ac: ドラッグ配置が15分刻みになる。既存ブロックは壊さない");
await patch(`/api/tasks/${t.q1.id}`, { status: "doing" }, AI1);
await post("/api/questions", {
  taskId: t.q1.id,
  text: "15分刻みにすると1時間あたりの行が4本になり、モバイルでは文字が重なります。行の高さを 20px→28px に広げてよいですか?",
  options: ["28pxに広げる", "15分刻みはデスクトップのみ", "やめる(30分のまま)"],
}, AI1);

t.q2 = await add("@ai タグ一覧ページの並び順を件数順にする #dev ac: /tags/* のサイドバー表示が件数降順になる");
await post("/api/questions", {
  taskId: t.q2.id,
  text: "同数のタグはアルファベット順と更新日順のどちらにしますか?",
  options: ["アルファベット順", "最終更新が新しい順"],
}, AI2);

t.q3 = await add("@ai 検収カードの長い完了報告を折りたたむ #dev ac: 10行を超える報告は「続きを読む」で開く");
await post("/api/questions", {
  taskId: t.q3.id,
  text: "折りたたみの閾値は行数(10行)と文字数(600字)のどちらで判定しますか? モバイルでは行数が環境で変わります。",
  options: ["行数(10行)", "文字数(600字)", "両方(どちらか超えたら)"],
}, AI1);

// ---- 他者待ち ----
t.w1 = await add("税理士からの決算資料の返答待ち #work  due:" + day(4));
await patch(`/api/tasks/${t.w1.id}`, { waitingFor: "税理士: 10/6までに返答予定" });
// 24回目: 他者待ちは「Todo + 待ち相手」で持つ(待ち相手を入れると待ちになる)
t.w2 = await add("マンション管理組合の総会日程 #home ", "human", "todo");
await patch(`/api/tasks/${t.w2.id}`, { waitingFor: "理事長からの連絡" });
t.w3 = await add("ベンダーBの見積り #work ", "human", "todo");
await patch(`/api/tasks/${t.w3.id}`, { waitingFor: "営業担当からのメール(先週依頼)" });

// ---- Done(AI完了・検収待ち) report必須 ----
t.r1 = await add("@ai 行のホバー時にrescheduleボタンを出す #dev ac: ホライズンの各行で 今日/明日/+1w を1クリックで設定できる");
await patch(`/api/tasks/${t.r1.id}`, { status: "doing" }, AI1);
await patch(`/api/tasks/${t.r1.id}`, { status: "done", report: "- `components/HorizonView.tsx` に `.resched` ボタン群を追加\n- hover時のみ表示(`@media (hover: hover)`)。タッチ環境では常時表示\n- 動作確認: デスクトップ1280px / iPhone 390px\n\n受け入れ条件の「1クリックで設定」は満たしています。" }, AI1);

t.r2 = await add("@ai 質問箱の選択肢を2段階確定にする #dev ac: 選択肢を2回押すと確定。1回目は選択状態の表示のみ");
await patch(`/api/tasks/${t.r2.id}`, { status: "doing" }, AI2);
await patch(`/api/tasks/${t.r2.id}`, { status: "done", report: "実装しました。`QuestionBell.tsx` の `pickOption` で `selectedOpt` を持ち、同じ選択肢をもう一度押したときだけ `answer` を呼びます。\n\n```ts\nif (selectedOpt === i) answer(q, q.options[i]);\nelse setSelectedOpt(i);\n```\n\nキーボードは同じ数字キー2回、または Enter で確定します。\n\n確認項目:\n1. 1回目のタップで「もう一度押して確定」が出る\n2. 別の選択肢を押すと選択が移る\n3. 2回目で回答が送られ、確認表示が出る\n4. 質問が0件なら「閉じる」\n5. Esc で閉じる\n6. 390px幅で崩れない\n7. ダークモードで色が反転しない\n8. 連打で二重回答しない(busy)\n9. 既回答の409を表示する\n10. オフライン時の文言\n11. 以上" }, AI2);

t.r3 = await add("@ai 停滞レーダーから期限が先のAI委任を外す #dev ac: due が3日以上先の AI委任todo は停滞扱いにしない");
await patch(`/api/tasks/${t.r3.id}`, { status: "done", report: "`lib/stats.ts` の radar 判定に `dueDate >= today+3` の除外を追加。テストは手動で 3件確認。" }, AI1);

// ---- Done(人間) ----
t.o1 = await add("保険の見直し面談 #home");
await patch(`/api/tasks/${t.o1.id}`, { status: "done" });
t.o2 = await add("請求書を送付 #work");
await patch(`/api/tasks/${t.o2.id}`, { status: "done" });

// ---- サブタスク付き ----
t.s1 = await add("@ai モバイルのビュー切替シートを下スワイプで閉じる #dev due:" + day(3) + " p1 ac: シートのつまみを80px以上引き下げると閉じる。中身スクロール中は反応しない");
await post(`/api/tasks/${t.s1.id}/comments`, { text: "参考: iOS Safari では touchmove の passive 指定に注意。既存の TaskModal.tsx の実装を踏襲してください。" });
for (const s of ["touchstart/move/end を sheet に付ける", "閾値と速度判定を決める", "iPhone実機で確認"]) {
  await post("/api/tasks", { title: s, parentId: t.s1.id, status: "todo" }, SEED);
}
await patch(`/api/tasks/${t.s1.id}`, { links: ["https://github.com/example/my-todo-app/pull/41", "components/MobileNav.tsx"], estimateMin: 90, description: "右下の＋ボタンと同じく、親指で閉じられるようにする。\n\n- つまみ(`.sheet-handle`)の見た目どおりの挙動\n- **外側タップ** でも閉じる(既存どおり)" });


// ---- 長いタイトル・タグ多数・今日のAI完了(検収待ち) ----
t.l1 = await add("取引先の請求書の宛名と振込先が前回と違うので経理に確認して再発行を依頼し、受領後に社内の経費精算システムへ登録する #work #finance #urgent sched:" + day(0));
t.l2 = await add("@ai ホームの各グループ見出しを折りたためるようにする #dev #mobile sched:" + day(0) + " ac: 見出しタップでグループを畳める。畳んだ状態は端末に記憶");
t.r4 = await add("@ai 行の長押しシートに「待ち」行を加える #dev ac: 他者待ちを選ぶと相手を聞く");
await patch(`/api/tasks/${t.r4.id}`, { status: "doing" }, AI1);
await patch(`/api/tasks/${t.r4.id}`, { status: "done", report: "`StatusPicker.tsx` に waiting_ext の行を追加。相手は prompt() で聞く暫定実装。" }, AI1);
console.log(`seeded ${Object.values(t).filter(Boolean).length} tasks`);
