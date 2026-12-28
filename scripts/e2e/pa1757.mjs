import { chromium } from "playwright-core";
// #1757: 道筋。なぜ今これをやっているかを、考えた順に読む。書くのは AI(MCP の write_path)、読むのは人間(/paths/番号)。話は作り物
// 確かめる事:
// - AI が書くと、頭の地図の計画の枝と、タスクの窓から開ける。タスクの窓からは、そのタスクの段へ動く
// - 30秒で読む欄を押すと、その段へ動く。今読んでいる段の番号が変わる(スマホと、右の欄が出ている PC は上、もっと広い画面は左に留まる)
// - 案には「何の事か」と訳が出る。訳の無い物は「訳は残っていません」。あなたの言葉と元のタスクは、押すと出る
// - あなたが答えると「まだ入っていない答え」の数が出て、担当の AI に知らせる
// - 「この話が分からない」で、担当の AI に書き直しを頼める
// - スマホの幅(320・390)と暗い画面で、横にはみ出さない。押す所は高さ44px以上
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, ok ? "" : info);
};
const errors = [];
const ME = "claude-code:app-dev";
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return await r.json().catch(() => ({}));
};
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const res = JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const made = [];
const mk = async (title, extra = {}) => {
  const t = (await human("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: ME, ...extra })).task;
  made.push(t.id);
  await wait(5);
  return t;
};
// 棚の大きさは作り物
const what = "窓の下に置く、奥行き30センチの浅い棚です。文庫本なら、前後に重ねずに並びます。";
const browser = await chromium.launch();
try {
  const place = await mk("【PA1757棚】置く場所を決める");
  const kind = await mk("【PA1757棚】棚の形を選ぶ");
  const bulb = await mk("PA1757 電球を替える");
  await human("POST", `/api/tasks/${kind.id}/comments`, { text: "深い棚だと、奥の本を忘れる。浅い方がいい" });
  const lie = await mcp("write_path", { title: "x", purpose: "x", steps: [{ line: "x", ask: "x", from: "2026-12-01", story: ["x"], tasks: [kind.seq], said: [{ task: kind.seq, text: "深い棚がいい" }] }] });
  check("記録に無い言葉を、あなたの言葉として書けない", /人間の言葉/.test(lie.error ?? ""), JSON.stringify(lie));
  const made1 = await mcp("write_path", {
    title: "なぜ今、浅い棚を2つから選んでいるのか",
    purpose: "床に積んだ本を片付けて、掃除を10分で終える",
    steps: [
      {
        line: "本が床に積まれ、掃除で困った",
        ask: "本を減らすか、しまう場所を作るか",
        from: "2026-12-01",
        story: ["掃除のたびに、床の本を全部どかしていました。毎回20分かかります。", "数えると、本は80冊ありました。"],
        ideas: [
          { fate: "chosen", name: "しまう場所を作る", what: "壁際に棚を置いて、床の本を全部そこへ移します。", why: "読み返す本が半分より多かったため。" },
          { fate: "dropped", name: "本を半分に減らす", what: "読み終わった本を、近くの古本屋へまとめて持っていく案です。" },
          { fate: "rest", name: "別の部屋へ移す", what: "寝室の空いている壁に、今ある箱のまま積んでおく案です。", why: "寝室の模様替えが先に決まらないため。", back: "模様替えの日が決まったら" },
        ],
        decided: "本は減らさず、しまう場所を作る。",
        next: "どの壁なら置けるかを、測って決める事にしました。",
        tasks: [place.seq],
        aside: { title: "箱を買い足す話", story: "同じころ、箱を3つ買い足す事も考えました。", ideas: [{ fate: "elsewhere", name: "ふた付きの箱", what: "季節の服をしまう、ふたの付いた布の箱です。", why: `電球の件(#${bulb.seq})と一緒に買います。` }] },
      },
      {
        line: "窓の下だけ、壁が空いていた",
        ask: "どの壁に置くか",
        from: "2026-12-05",
        to: "2026-12-08",
        story: ["部屋の4つの壁を測りました。空いているのは、窓の下の幅90センチだけでした。"],
        ideas: [{ fate: "dropped", name: "天井までの高い棚", what: "一度に200冊入る、天井に突っ張って留める棚です。", why: "窓をふさいで、部屋が暗くなるため。" }],
        decided: "窓の下に置く。高さは70センチまで。",
        next: "その大きさで、本を忘れない形を探しました。",
        tasks: [place.seq, kind.seq],
      },
      {
        line: "浅い棚の2つに絞った",
        ask: "2つのうち、どちらの棚にするか",
        from: "2026-12-20",
        story: ["幅90センチ・高さ70センチに入る棚を、3つの店で探しました。残ったのは2つです。"],
        ideas: [
          { fate: "open", name: "浅い木の棚", what, why: "本を立てると、上の5センチがはみ出します。" },
          { fate: "open", name: "浅い鉄の棚", what: "同じ大きさの、黒い鉄の棚です。棚板の高さを、1センチごとに変えられます。" },
        ],
        tasks: [kind.seq],
        said: [{ task: kind.seq, text: "深い棚だと、奥の本を忘れる" }],
      },
    ],
    ahead: [{ when: "1/12・あなた", what: "2つから1つに決める", detail: "店で、本を1冊入れて確かめます。" }],
  });
  check("AI が道筋を書ける", made1.steps === 3 && made1.waiting === 0, JSON.stringify(made1));
  const other = await mcp("write_path", {
    title: "電球を替える話",
    purpose: "夜に本を読めるようにする",
    steps: [{ line: "明かりが暗くなった", ask: "何色の電球にするか", from: "2026-12-10", story: ["夜になると、字が読みにくくなりました。"], tasks: [bulb.seq] }],
  });
  check("段が1つの道筋も書ける", other.steps === 1, JSON.stringify(other));

  const open = async (path, viewport, dark = false) => {
    const small = viewport.width < 800;
    const ctx = await browser.newContext({ viewport, colorScheme: dark ? "dark" : "light", hasTouch: small, isMobile: small, timezoneId: "Asia/Tokyo" });
    const [name, value] = cookie.split("=");
    await ctx.addCookies([{ name, value, url: B }]);
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(`${B}${path}`);
    return p;
  };
  const top = (p, no) => p.locator(`#step-${no}`).evaluate((e) => Math.round(e.getBoundingClientRect().top));
  const reading = (p, sel) => p.locator(`${sel} a[aria-current="step"]`).innerText();
  const arrived = async (p, no) => {
    await p.waitForFunction((n) => { const t = document.getElementById(`step-${n}`)?.getBoundingClientRect().top ?? 9999; return (t >= 0 && t < 90) || innerHeight + scrollY >= document.documentElement.scrollHeight - 2; }, no, { timeout: 5000 }).catch(() => {});
    await wait(120);
  };

  for (const [w, h, dark] of [[1600, 900, false], [1280, 900, false], [390, 844, false], [320, 640, true]]) {
    const p = await open(`/paths/${made1.path}`, { width: w, height: h }, dark);
    const tag = `${w}px`;
    await p.locator(".path-step").first().waitFor({ timeout: 15_000 });
    const map = p.locator(".path-map");
    const lines = (await map.innerText()).replace(/\s+/g, " ");
    check(`${tag}: 頭に、段ごとの1行と、選ばなかった案の枝`, ["本が床に積まれ、掃除で困った", "本を半分に減らす", "別の部屋へ移す", "いまここ: 浅い棚の2つに絞った"].every((t) => lines.includes(t)) && !lines.includes("しまう場所を作る") && !lines.includes("浅い木の棚"), lines);
    const s1 = await p.locator("#step-1").innerText();
    check(`${tag}: 段に、困っていた事・案・何の事か・訳・決めた事・次が出る`, ["毎回20分かかります", "古本屋へまとめて持っていく案", "訳は残っていません", "戻す時", "本は減らさず", "だから、次は"].every((t) => s1.includes(t)), s1);
    const s3 = await p.locator("#step-3").innerText();
    check(`${tag}: 最後の段に「いまここ」と、この先`, s3.includes("いまここ") && s3.includes("この先") && s3.includes("2つから1つに決める") && !s3.includes("だから、次は"), s3);
    check(`${tag}: 考え中の案に、訳が無いとは書かない`, !s3.includes("訳は残っていません"), s3);
    const m = await p.evaluate(() => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      out: [...document.querySelectorAll(".path-page *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 0.5; }).length,
      low: [...document.querySelectorAll(".path-map a, .path-bar a, .path-more summary, .path-ask")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height < 44; }).length,
      fab: document.querySelectorAll(".add-fab, .capture-fab").length,
      bar: getComputedStyle(document.querySelector(".path-bar")).display,
    }));
    check(`${tag}: 横にはみ出さない。押す所は高さ44px以上`, m.page <= 0 && m.out === 0 && m.low === 0, JSON.stringify(m));
    check(`${tag}: 文に重なる、丸い追加のボタンを出さない`, m.fab === 0, String(m.fab));
    await p.screenshot({ path: `${SP}/pa1757-${w}.png`, fullPage: true });
    await map.locator("a").nth(1).click();
    await arrived(p, 2);
    const y = await top(p, 2);
    check(`${tag}: 30秒で読む欄を押すと、その段が上に来る`, y >= 0 && y < 90, String(y));
    if (w === 1600) {
      check("広い画面: 上の番号は出さず、左の欄が付いて来る", m.bar === "none" && (await map.evaluate((e) => Math.round(e.getBoundingClientRect().top))) >= 0);
      check("広い画面: 左の欄に、読んでいる段が出る", (await reading(p, ".path-map")).includes("窓の下だけ"), await reading(p, ".path-map"));
    } else {
      const bar = await p.locator(".path-bar").evaluate((e) => Math.round(e.getBoundingClientRect().top));
      check(`${tag}: 番号の帯が上に留まり、読んでいる段を指す`, bar >= 0 && bar < 4 && (await reading(p, ".path-bar")).trim() === "2", `${bar} ${await reading(p, ".path-bar")}`);
      const hit = await p.locator("#step-2 h3").evaluate((e) => e.getBoundingClientRect().top - document.querySelector(".path-bar").getBoundingClientRect().bottom);
      check(`${tag}: 段の見出しが、帯の下に隠れない`, hit >= 0, String(hit));
      await p.screenshot({ path: `${SP}/pa1757-${w}-step.png` });
    }
    if (w === 390) {
      const more = p.locator("#step-3 .path-more");
      check("あなたの言葉は、押すまで畳む", !(await more.locator("blockquote").isVisible()));
      await more.locator("summary").tap();
      const said = await more.innerText();
      check("押すと、あなたの言葉と日時と元のタスクが出る", said.includes("深い棚だと、奥の本を忘れる") && /\d+\/\d+ \d+:\d\d・#\d+/.test(said) && said.includes("棚の形を選ぶ"), said);
      await more.locator(".map-leaf").tap();
      await p.locator(".task-modal .title-input").waitFor({ timeout: 10_000 });
      const link = p.locator(".task-modal .path-links a");
      check("元のタスクが開き、そこにも道筋のリンクがある", (await link.innerText()).includes("話の区切り3個のうち3番目"), await link.innerText().catch(() => ""));
      await p.locator(".task-modal .modal-close").tap();
      await p.locator(".task-modal").waitFor({ state: "detached", timeout: 10_000 });
      const aside = p.locator("#step-1 .path-more", { hasText: "別の話" });
      await aside.locator("summary").tap();
      check("同じころの別の話は、押すと開く", (await aside.innerText()).includes("ふた付きの箱"));
      await p.locator("#step-2 .path-ask").tap();
      await p.locator("#step-2 .path-ask", { hasText: "書き直しを頼みました" }).waitFor({ timeout: 10_000 });
      const log = (await human("GET", `/api/tasks/${kind.id}`)).activity.filter((a) => a.actor === "human" && a.action === "comment").map((a) => JSON.stringify(a.detail));
      check("「この話が分からない」が、担当の AI のタスクに届く", log.some((d) => d.includes("2番目の話「どの壁に置くか」が分かりません")), log.join(" | "));
    }
    await p.context().close();
  }

  // 頼んだ言葉と、その後の答えは、AI が見直すまで「まだ入っていない」と出る
  let p = await open(`/paths/${made1.path}`, { width: 390, height: 844 });
  await p.locator(".path-waiting").waitFor({ timeout: 10_000 }).catch(() => {});
  check("まだ入っていない答えの数が出る", (await p.locator(".path-waiting").innerText().catch(() => "")).includes("1件"));
  await p.context().close();
  const start = await mcp("start_session", {});
  check("担当の AI に、書き足す道筋を知らせる", (start.paths ?? []).some((x) => x.path === made1.path && x.tasks.includes(`#${kind.seq}`)), JSON.stringify(start.paths));
  const read = await mcp("get_path", { task: `#${place.seq}` });
  check("AI は、タスクの番号で道筋を読める", read.paths?.length === 1 && read.paths[0].steps[0].ideas[1].fate === "dropped", JSON.stringify(read).slice(0, 200));
  await mcp("write_path", { path: made1.path, steps: [{ ...read.paths[0].steps[1], no: 2, tasks: read.paths[0].steps[1].seqs, story: ["部屋の壁は4つあります。3つは家具で埋まっていて、空いているのは窓の下だけでした。"], to: "2026-12-08", said: [], aside: undefined, decided: "窓の下に置く。高さは70センチまで。", next: "その大きさで、本を忘れない形を探しました。", ideas: [] }] });
  const after = await mcp("start_session", {});
  check("書き直すと、知らせが消える", !(after.paths ?? []).some((x) => x.path === made1.path), JSON.stringify(after.paths));

  // 頭の地図と、タスクの窓から開く
  p = await open("/themes", { width: 390, height: 844 });
  const branch = p.locator(".map-branch", { hasText: "PA1757棚" });
  await branch.locator(".map-branch-head").tap();
  await branch.locator(".path-links a").tap();
  await p.waitForURL(new RegExp(`/paths/${made1.path}$`), { timeout: 10_000 });
  check("頭の地図の計画から開ける。直した段が出る", (await p.locator("#step-2").innerText()).includes("3つは家具で埋まって"));
  await p.locator(".path-head .link-btn").tap();
  await p.waitForURL(/\/themes$/, { timeout: 10_000 });
  const rest = p.locator("section", { hasText: "計画の外の道筋" }).last();
  await rest.waitFor({ timeout: 10_000 });
  check("計画に入っていないタスクの道筋は、下にまとめて出る", (await rest.innerText()).includes("電球を替える話") && !(await rest.innerText()).includes("浅い棚"), await rest.innerText());
  await p.context().close();

  for (const width of [390, 1280]) {
    p = await open(`/tasks/${place.id}`, { width, height: 844 });
    await p.locator(".path-links a").first().waitFor({ timeout: 15_000 });
    await p.locator(".path-links a").first().click();
    await p.waitForURL(new RegExp(`/paths/${made1.path}#step-2$`), { timeout: 10_000 });
    await p.locator("#step-2").waitFor({ timeout: 10_000 });
    await arrived(p, 2);
    const y = await top(p, 2);
    check(`${width}px: タスクから開くと、そのタスクが最後に出てくる段が上に来る`, y >= 0 && y < 90, String(y));
    await p.context().close();
  }
  p = await open("/paths/99999", { width: 390, height: 844 });
  await p.getByText("この道筋はありません").waitFor({ timeout: 10_000 }).catch(() => {});
  check("無い道筋は、無いと出る", (await p.getByText("この道筋はありません").count()) === 1);
  await p.context().close();
  const key = await fetch(`${B}/api/paths/${made1.path}`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME } });
  check("AI の鍵では、人間の画面の口を読めない", key.status === 403, String(key.status));
} finally {
  for (const id of made) await human("PATCH", `/api/tasks/${id}`, { status: "archived" });
  await browser.close();
}
check("画面の失敗が無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
