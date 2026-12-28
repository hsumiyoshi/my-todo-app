/**
 * 道筋(#1757)。なぜ今これをやっているかを、考えた順に読める話として残す。話は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as mapGET } from "../app/api/themes/map/route";
import { GET as taskGET } from "../app/api/tasks/[id]/route";
import { GET, POST } from "../app/api/paths/[id]/route";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { buildBriefing } from "../lib/briefing";
import { getDb } from "../lib/db";
import { mindMap } from "../lib/mindMap";
import { parseAhead, parseStep, PATH_LIMITS as L, pathHref, pathWhen, saysNoWhy, twigs } from "../lib/pathRules";
import { askAboutStep, getPath, PATH_FRESH_DAYS, PATH_REST_HOURS, PATH_WORTH, pathLinks, pathNudge, pathsDue, pathsOfTask, pathWanted, writePath, type PathWrite } from "../lib/paths";
import { answerQuestion, askQuestion } from "../lib/questions";
import { addComment, createTask, getTask, updateTask } from "../lib/tasks";

const BIZ = "ai:claude-code:haruki";
const DEV = "ai:claude-code:app-dev";
/** 答えを全部見た後 / まだ何も見ていない */
const LATER = new Date(Date.now() + 3600_000);
const EARLY = new Date("2026-01-01T00:00:00Z");

const mk = (title: string, extra = {}) => createTask({ title, status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki", ...extra }, "human");
const what = "窓の下に置く、奥行き30センチの浅い棚です。";
const step = (tasks: number[], extra: Record<string, unknown> = {}) => ({
  line: "棚を置く場所を探した",
  ask: "どこに置くか",
  from: "2026-12-01",
  story: ["本が床に積まれて、掃除の時に毎回どかしていました。"],
  tasks,
  ...extra,
});
const base = (tasks: number[], extra: Partial<PathWrite> = {}): PathWrite => ({ title: "なぜ今、棚を選んでいるのか", purpose: "床に積んだ本を片付ける", steps: [step(tasks)], ...extra });
const say = (seq: number, text: string) => addComment(getDb().get<{ id: string }>(sql`SELECT id FROM tasks WHERE seq = ${seq}`)!.id, text, "human");
const bad = (f: () => unknown, re: RegExp) => assert.throws(f, (e: Error) => re.test(e.message) || assert.fail(`違う訳: ${e.message}`));

beforeEach(() => {
  process.env.NIGHT_HOLD = "off";
  for (const t of ["paths", "chief_bottlenecks", "plan_notes", "task_deps", "questions", "activity_log", "tasks"]) getDb().run(sql`DELETE FROM ${sql.raw(t)}`);
});

test("段の形: 要る欄が無い・長すぎる・日付の形が違う物を、直し方が分かる文で断る", () => {
  const ok = parseStep(step([1], { to: "2026-12-01", ideas: [{ fate: "dropped", name: "吊り棚", what }] }));
  assert.equal(ok.to, null, "同じ日なら、終わりの日は持たない");
  assert.deepEqual([ok.decided, ok.next, ok.aside, ok.said], [null, null, null, []]);
  assert.deepEqual(parseStep(step([1], { story: "1つの\n文" })).story, ["1つの 文"], "1つなら文字のままでよい。改行は1行にする");
  assert.deepEqual(parseStep(step(["#3", 3, "4"] as never)).seqs, [3, 4]);
  bad(() => parseStep(step([1], { line: "" })), /30秒で読む1行.*書いてください/);
  bad(() => parseStep(step([1], { line: "あ".repeat(L.line + 1) })), new RegExp(`${L.line}字まで.*今は${L.line + 1}字`));
  assert.equal(parseStep(step([1], { line: "あ".repeat(L.line) })).line.length, L.line);
  bad(() => parseStep(step([1], { story: [] })), /何に困っていたか/);
  bad(() => parseStep(step([1], { story: Array(L.stories + 1).fill("困った") })), /3件まで/);
  bad(() => parseStep(step([])), /1件から/);
  bad(() => parseStep(step([0])), /1件から/);
  for (const from of ["12/1", "2026-02-30", ""]) bad(() => parseStep(step([1], { from })), /YYYY-MM-DD/);
  bad(() => parseStep(step([1], { to: "2026-11-30" })), /from より後/);
  bad(() => parseStep(step([1], { said: [{ text: "狭い" }] })), /task の番号/);
});

test("案には、必ず「何の事か」を書く。戻す時は、今は休みの案だけ", () => {
  const ideas = (i: Record<string, unknown>) => () => parseStep(step([1], { ideas: [{ fate: "rest", name: "吊り棚", what, ...i }] }));
  bad(ideas({ what: "" }), /1件目の「何の事か」.*書いてください/);
  bad(ideas({ what: "吊る棚" }), /短すぎます/);
  bad(ideas({ fate: "やめた" }), /fate は chosen/);
  bad(ideas({ fate: "dropped", back: "春に" }), /今は休み\(rest\)の案にだけ/);
  assert.equal(ideas({ back: "壁を直したら" })().ideas[0].back, "壁を直したら");
  assert.equal(ideas({})().ideas[0].why, null);
  const all = (["chosen", "dropped", "rest", "elsewhere", "open"] as const).map((fate) => ({ fate, name: fate, what, why: null, back: null }));
  assert.deepEqual(all.filter(saysNoWhy).map((i) => i.fate), ["chosen", "dropped", "rest"], "決めた物だけ「訳は残っていません」と書く");
  assert.deepEqual(twigs({ ideas: all }).map((i) => i.fate), ["dropped", "rest", "elsewhere"], "選んだ案と考え中の案は、枝にしない");
});

test("段の日付は、年をまたぐ時と今年でない時だけ、年も出す", () => {
  assert.equal(pathWhen({ from: "2026-12-05", to: null }, 2026), "12/5");
  assert.equal(pathWhen({ from: "2026-12-05", to: "2026-12-27" }, 2026), "12/5〜12/27");
  assert.equal(pathWhen({ from: "2026-12-05", to: null }, 2027), "2026年 12/5");
  assert.equal(pathWhen({ from: "2026-12-05", to: "2026-12-27" }, 2027), "2026年 12/5〜12/27");
  assert.equal(pathWhen({ from: "2026-12-27", to: "2027-01-12" }, 2026), "12/27〜2027年 1/12");
  assert.equal(pathWhen({ from: "2026-12-27", to: "2027-01-12" }, 2027), "2026年 12/27〜2027年 1/12");
  assert.equal(pathHref({ id: 3 }), "/paths/3");
  assert.equal(pathHref({ id: 3, no: 2 }), "/paths/3#step-2");
});

test("この先は、いつ・何をするかの組で3つまで", () => {
  assert.deepEqual(parseAhead([{ when: "1/12・あなた", what: "棚を1つに決める" }]), [{ when: "1/12・あなた", what: "棚を1つに決める", detail: null }]);
  assert.deepEqual(parseAhead(undefined), []);
  bad(() => parseAhead([{ what: "決める" }]), /いつ・だれが/);
  bad(() => parseAhead(Array(L.ahead + 1).fill({ when: "1/12", what: "決める" })), /3件まで/);
  bad(() => parseAhead("1/12"), /配列/);
});

test("人間の言葉は、記録に有る物だけを載せる。答え・説明からも探し、時刻は記録から取る", () => {
  const t = mk("棚を選ぶ", { description: "本を片付けたい。\n> 床が見えない" });
  say(t.seq!, "浅い棚がいい。\n深いと、奥の本を忘れるから");
  const q = askQuestion(t.id, "色はどうするか", ["白", "木"], BIZ, { purpose: "本を片付けるため" });
  answerQuestion(q.id, "木", "human");
  addComment(t.id, "AI が書いた言葉", BIZ);
  const write = (text: string) => writePath(base([t.seq!], { steps: [step([t.seq!], { said: [{ task: `#${t.seq}`, text }] })] }), BIZ);
  for (const text of ["AI が書いた言葉", "深い棚がいい", "忘れるから…浅い棚", "…"]) bad(() => write(text), /人間の言葉.*ありません/);
  const p = write("浅い棚がいい。深いと…忘れるから");
  assert.equal(p.steps[0].said[0].text, "浅い棚がいい。深いと…忘れるから");
  assert.match(p.steps[0].said[0].at, /^20\d\d-/);
  const again = (text: string) => writePath({ path: p.id, steps: [step([t.seq!], { no: 1, said: [{ task: t.seq, text }] })] }, BIZ).steps[0].said[0].at;
  assert.equal(again("木"), getDb().get<{ at: string }>(sql`SELECT answered_at AS at FROM questions`)!.at);
  assert.equal(again("床が見えない"), getTask(t.id)!.createdAt);
  // AI が作ったタスクの説明は、人間の言葉ではない
  const ai = createTask({ title: "板を測る", description: "幅は90センチ", assigneeType: "ai" }, BIZ);
  bad(() => writePath({ path: p.id, steps: [step([ai.seq!], { said: [{ task: ai.seq, text: "幅は90センチ" }] })] }, BIZ), /ありません/);
});

test("言葉を引いたタスクも、道筋に出てくるタスクに数える。無いタスクは断る", () => {
  const a = mk("棚を選ぶ");
  const b = mk("板を買う");
  say(b.seq!, "木の色で");
  const p = writePath(base([], { steps: [step([a.seq!], { said: [{ task: b.seq, text: "木の色で" }] })] }), BIZ);
  assert.deepEqual(p.steps[0].seqs, [a.seq, b.seq]);
  assert.deepEqual(p.tasks.map((t) => [t.seq, t.label]), [[a.seq, "AIの番"], [b.seq, "AIの番"]]);
  bad(() => writePath({ path: p.id, steps: [step([a.seq!, 99999])] }, BIZ), /#99999 のタスクがありません/);
});

test("段は終わりに足し、番号を付けると書き直し、drop で消す。間違った番号では何も変えない", () => {
  const t = mk("棚を選ぶ");
  const p = writePath(base([t.seq!]), BIZ, EARLY);
  assert.deepEqual([p.title, p.purpose, p.steps.length, p.open, p.updatedAt], ["なぜ今、棚を選んでいるのか", "床に積んだ本を片付ける", 1, true, EARLY.toISOString()]);
  const two = writePath({ path: p.id, steps: [step([t.seq!], { ask: "何色にするか" }), step([t.seq!], { no: 1, ask: "どの壁に置くか" })], ahead: [{ when: "1/12", what: "買う" }] }, DEV);
  assert.deepEqual(two.steps.map((s) => s.ask), ["どの壁に置くか", "何色にするか"]);
  assert.deepEqual(two.ahead.map((a) => a.what), ["買う"]);
  for (const w of [{ steps: [step([t.seq!], { no: 3 })] }, { drop: [0] }, { drop: [3] }, { drop: [1, 2] }]) bad(() => writePath({ path: p.id, ...w }, BIZ), /区切りがありません|1つから/);
  assert.equal(getPath(p.id)!.steps.length, 2);
  const one = writePath({ path: p.id, drop: [1], title: "棚の色の話" }, BIZ);
  assert.deepEqual([one.title, one.steps.map((s) => s.ask), one.ahead.length], ["棚の色の話", ["何色にするか"], 1]);
  assert.deepEqual(writePath({ path: p.id, ahead: [] }, BIZ).ahead, []);
  bad(() => writePath({ path: 999 }, BIZ), /道筋 999 がありません/);
  bad(() => writePath({ ...base([t.seq!]), purpose: "" }, BIZ), /目的/);
  const many = Array(L.steps).fill(step([t.seq!]));
  bad(() => writePath({ path: p.id, steps: many }, BIZ), /20個まで/);
});

test("同じ話の道筋を、2本作らない", () => {
  const [a, b, c, d] = ["棚を選ぶ", "板を買う", "机を選ぶ", "椅子を選ぶ"].map((t) => mk(t).seq!);
  const p = writePath(base([a, b]), BIZ);
  bad(() => writePath(base([a, b, c], { title: "別の題" }), DEV), new RegExp(`path: ${p.id}`));
  // 半分までの重なりは、別の話
  assert.notEqual(writePath(base([a, c], { title: "机の話" }), DEV).id, p.id);
  assert.ok(writePath(base([d], { title: "椅子の話" }), DEV));
});

test("人間の答えが来ると、担当の AI に知らせる。見直すと消える。AI の言葉と、秘書の答えと、注記は数えない", () => {
  const t = mk("棚を選ぶ");
  const p = writePath(base([t.seq!]), DEV, EARLY);
  assert.deepEqual(pathsDue(BIZ), []);
  addComment(t.id, "幅を測りました", BIZ);
  const q = askQuestion(t.id, "色はどうするか", ["白", "木"], BIZ, { purpose: "本を片付けるため" });
  // 秘書の答えは、記録の「答えた人」が秘書になる
  answerQuestion(q.id, "木", "human");
  getDb().run(sql`UPDATE questions SET answered_by = 'clone' WHERE id = ${q.id}`);
  assert.equal(getPath(p.id)!.waiting, 0);
  assert.equal(pathNudge(t.seq), null);
  say(t.seq!, "浅い棚にして");
  assert.equal(getPath(p.id)!.waiting, 1);
  assert.deepEqual(pathsDue(BIZ), [{ path: p.id, title: p.title, tasks: [`#${t.seq}`] }]);
  assert.deepEqual(pathsDue(`${BIZ}-shelf`).length, 1, "作業用の子にも知らせる");
  assert.deepEqual(pathsDue(DEV), [], "書いた AI でなく、タスクの担当に知らせる");
  assert.match(pathNudge(t.seq)!, new RegExp(`path: ${p.id}.*1件`));
  const seen = writePath({ path: p.id }, BIZ, LATER);
  assert.deepEqual([seen.waiting, seen.updatedAt], [0, EARLY.toISOString()], "見直しただけなら、直した日は変わらない");
  assert.deepEqual([pathsDue(BIZ), pathNudge(t.seq)], [[], null]);
  assert.equal(getDb().get<{ by: string }>(sql`SELECT updated_by AS by FROM paths`)!.by, DEV);
});

test("担当の分からないタスクの答えは、道筋を書いた AI に知らせる", () => {
  const t = createTask({ title: "棚を選ぶ", status: "todo", assigneeType: "human" }, "human");
  writePath(base([t.seq!]), DEV, EARLY);
  say(t.seq!, "浅い棚にする");
  assert.deepEqual([pathsDue(BIZ).length, pathsDue(DEV).length], [0, 1]);
});

test("やりとりが重なった話のうち、道筋の無い物を1つだけ、担当の AI に頼む", () => {
  const talk = (seq: number, n: number) => Array.from({ length: n }, (_, i) => say(seq, `返事 ${i}`));
  const a = mk("【棚】幅を測る");
  const b = mk("【棚】板を買う");
  mk("【棚】組み立てる");
  talk(a.seq!, 2);
  talk(b.seq!, PATH_WORTH - 3);
  assert.equal(pathWanted(BIZ), null, "まだ少ない");
  talk(b.seq!, 1);
  assert.deepEqual(pathWanted(BIZ), { name: "棚", tasks: [`#${a.seq}`, `#${b.seq}`], words: PATH_WORTH }, "計画は、段のやりとりを足して見る。やりとりの無い段は並べない");
  assert.equal(pathWanted(DEV), null, "担当でない AI には頼まない");
  // 計画に入っていないタスクは、1件で見る。いちばん多い物が先
  const c = mk("机を選ぶ");
  talk(c.seq!, PATH_WORTH + 1);
  assert.deepEqual(pathWanted(BIZ)!.tasks, [`#${c.seq}`]);
  writePath(base([c.seq!]), `${BIZ}-desk`, EARLY);
  assert.equal(pathWanted(BIZ)!.name, "棚", "書いた話は外れる");
  // 動いていない話は、頼まない
  const day = 86400_000;
  assert.ok(pathWanted(BIZ, Date.now() + (PATH_FRESH_DAYS - 1) * day));
  assert.equal(pathWanted(BIZ, Date.now() + (PATH_FRESH_DAYS + 1) * day), null);
  // 続けては頼まない。作業用の子が書いた物も、同じ AI が書いた物と数える
  const other = mk("壁を塗る");
  writePath(base([other.seq!], { title: "壁の話" }), `${BIZ}-wall`);
  assert.equal(pathWanted(BIZ), null, "さっき1本書いた");
  assert.ok(pathWanted(BIZ, Date.now() + (PATH_REST_HOURS + 1) * 3600_000));
  getDb().run(sql`UPDATE paths SET created_by = ${DEV}`);
  assert.ok(pathWanted(BIZ), "ほかの AI が書いた物は、数えない");
  writePath(base([a.seq!], { title: "棚の話" }), BIZ, EARLY);
  assert.equal(pathWanted(BIZ), null, "計画の段が1つでも道筋に入っていれば、外れる");
  const d = mk("椅子を選ぶ");
  talk(d.seq!, PATH_WORTH);
  updateTask(d.id, { status: "done" }, "human");
  const e = mk("植木に水をやる", { recur: "day" });
  talk(e.seq!, PATH_WORTH);
  assert.equal(pathWanted(BIZ), null, "済んだタスクと、繰り返しのタスクは数えない");
});

test("頭の地図では、段のタスクが入っている計画の枝に出る。どこにも出ない物は、計画の外に出る", async () => {
  const a = mk("【棚】幅を測る");
  mk("【棚】板を買う");
  mk("【机】色を選ぶ");
  mk("【机】組み立てる");
  const single = mk("電球を替える");
  const shelf = writePath(base([a.seq!]), BIZ, EARLY);
  const lamp = writePath(base([single.seq!], { title: "電球の話" }), BIZ, LATER);
  // 済んだ段だけが出てくる道筋も、計画が続いていれば枝に出る
  updateTask(a.id, { status: "done" }, "human");
  const of = (name: string) => mindMap().flatMap((t) => t.branches).find((b) => b.name === name)!.paths;
  assert.deepEqual(of("棚"), [{ id: shelf.id, title: shelf.title, steps: 1, no: null }]);
  assert.deepEqual(of("机"), []);
  assert.deepEqual(pathLinks().map((l) => l.id), [lamp.id, shelf.id], "新しく直した物が先");
  const res = await mapGET(new NextRequest("http://x/api/themes/map", { headers: { cookie: `${SESSION_COOKIE}=${issueSession()}` } }));
  assert.deepEqual(((await res.json()) as { paths: { id: number }[] }).paths.map((l) => l.id), [lamp.id]);
});

test("タスクの詳細と作業指示書から、そのタスクが最後に出てくる段へ行ける", async () => {
  const [a, b] = [mk("棚を選ぶ"), mk("板を買う")];
  const p = writePath(base([], { steps: [step([a.seq!]), step([a.seq!, b.seq!]), step([b.seq!])] }), BIZ);
  assert.deepEqual([pathsOfTask(a.seq).map((l) => l.no), pathsOfTask(b.seq).map((l) => l.no), pathsOfTask(null), pathsOfTask(9999)], [[2], [3], [], []]);
  const res = await taskGET(new NextRequest(`http://x/api/tasks/${a.id}`, { headers: { cookie: `${SESSION_COOKIE}=${issueSession()}` } }), { params: Promise.resolve({ id: a.id }) });
  assert.deepEqual(((await res.json()) as { paths: unknown }).paths, [{ id: p.id, title: p.title, steps: 3, no: 2 }]);
  assert.match(buildBriefing(a.id)!.markdown, new RegExp(`get_path の path: ${p.id}`));
  assert.doesNotMatch(buildBriefing(mk("机").id)!.markdown, /get_path/);
});

test("全部のタスクが済むと、「いまここ」を出さない", () => {
  const t = mk("棚を選ぶ");
  const p = writePath(base([t.seq!]), BIZ);
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(getPath(p.id)!.open, false);
  assert.equal(getPath(999), null);
});

test("「この話が分からない」は、動いている AI のタスクに、人間のコメントとして届く", () => {
  const [a, b, c] = [mk("棚を選ぶ"), mk("板を買う"), mk("壁を塗る", { assigneeType: "human", assigneeId: null })];
  const p = writePath(base([], { steps: [step([a.seq!, c.seq!]), step([b.seq!])] }), BIZ, EARLY);
  assert.deepEqual(askAboutStep(p.id, 1), { task: `#${a.seq}` }, "人間の担当のタスクには書かない");
  const row = getDb().get<{ actor: string; text: string }>(sql`SELECT actor, json_extract(detail, '$.text') AS text FROM activity_log WHERE task_id = ${a.id} AND action = 'comment'`)!;
  assert.equal(row.actor, "human");
  assert.match(row.text, new RegExp(`1番目の話「どこに置くか」が分かりません.*path: ${p.id}・no: 1`));
  assert.equal(pathsDue(BIZ).length, 1, "道筋の知らせにも出る");
  updateTask(a.id, { status: "done" }, "human");
  assert.deepEqual(askAboutStep(p.id, 1), { task: `#${b.seq}` }, "段のタスクが済んでいれば、話の中の動いている物へ");
  updateTask(b.id, { status: "done" }, "human");
  assert.equal(askAboutStep(p.id, 1), null);
  bad(() => askAboutStep(p.id, 3), /話がありません/);
  bad(() => askAboutStep(999, 1), /話がありません/);
});

test("API は人間の画面だけ。無い物は404、間違った段は400、届く先が無ければ409", async () => {
  const t = mk("棚を選ぶ");
  const p = writePath(base([t.seq!]), BIZ);
  const call = async (id: number | string, headers: Record<string, string>, body?: unknown) => {
    const req = new NextRequest(`http://localhost/api/paths/${id}`, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined });
    return (await (body ? POST : GET)(req, { params: Promise.resolve({ id: String(id) }) })).status;
  };
  process.env.API_TOKEN = "sk-1757";
  process.env.APP_PASSWORD = "pw-1757";
  try {
    const cookie = `${SESSION_COOKIE}=${issueSession()}`;
    const ai = { authorization: "Bearer sk-1757", "x-actor-id": BIZ };
    assert.deepEqual([await call(p.id, {}), await call(p.id, {}, { ask: 1 })], [401, 401]);
    assert.deepEqual([await call(p.id, ai), await call(p.id, ai, { ask: 1 })], [403, 403]);
    assert.deepEqual([await call(p.id, { cookie }), await call(999, { cookie }), await call("abc", { cookie })], [200, 404, 404]);
    assert.deepEqual([await call(p.id, { cookie }, { ask: 1 }), await call(p.id, { cookie }, { ask: "x" })], [200, 400]);
    updateTask(t.id, { status: "done" }, "human");
    assert.equal(await call(p.id, { cookie }, { ask: 1 }), 409);
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
});
