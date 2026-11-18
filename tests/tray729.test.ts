/**
 * #729: タイムラインの「未スケジュール」の一覧を選びやすくする。
 * 人間は「探す・絞る」と「まとまりに分ける」の両方を選んだ(前は 64件のうち 62件が「そのほか」に並ぶだけだった)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesTray, soonestDate, trayChips, trayGroups } from "../components/trayFilter";
import type { ApiTask } from "../components/types";

let n = 0;
const task = (title: string, extra: Partial<ApiTask> = {}): ApiTask =>
  ({
    id: `t${++n}`,
    seq: 100 + n,
    title,
    description: null,
    status: "todo",
    dueDate: null,
    scheduledDate: null,
    timeBlockStart: null,
    timeBlockEnd: null,
    estimateMin: null,
    actualMin: null,
    project: null,
    tags: [],
    priority: null,
    parentId: null,
    acceptance: null,
    links: [],
    assigneeType: "human",
    assigneeId: null,
    waitingFor: null,
    sortOrder: null,
    createdBy: "human",
    updatedBy: "human",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    completedAt: null,
    completedBy: null,
    reviewedAt: null,
    reviewedBy: null,
    reportedAt: null,
    reportedBy: null,
    claimedBy: null,
    claimedAt: null,
    recur: null,
    recurFrom: null,
    aiDigest: null,
    aiDigestAt: null,
    sourceTaskId: null,
    steps: [],
    pinnedAt: null,
    ...extra,
  }) as ApiTask;

const LABELS = ["締切超過", "この日", "作業中", "そのほか"] as const;
const DAY = "2026-11-18";
const rankOf = (t: ApiTask) => (t.dueDate && t.dueDate < DAY ? 0 : t.scheduledDate === DAY ? 1 : t.status === "doing" ? 2 : 3);

test("絞るボタン: 2件以上ある計画とタグだけを、計画を先に・件数の多い順に出す", () => {
  const list = [
    task("【家族NISA】T5 口座を申し込む", { tags: ["家族"] }),
    task("【家族NISA】T6 こども口座を申し込む", { tags: ["家族"] }),
    task("【家族NISA】T7 積立を設定する"),
    task("【ロボット】R1 アームを注文する", { tags: ["ロボット"] }),
    task("【ロボット】R2 部品を組む", { tags: ["ロボット", "ロボット"] }),
    task("【一回だけ】ひとつ"),
    task("美容院へ行く", { tags: ["ひとり"] }),
  ];
  const chips = trayChips(list);
  assert.deepEqual(
    chips.map((c) => `${c.kind}:${c.label}:${c.count}`),
    ["plan:家族NISA:3", "plan:ロボット:2", "tag:ロボット:2", "tag:家族:2"]
  );
  assert.ok(!chips.some((c) => c.label === "一回だけ" || c.label === "ひとり"), "1件だけの物はボタンにしない");
});

test("探す: 空白で区切った語をすべて含む物。全角と半角・大文字と小文字は見ない。番号でも当てる", () => {
  const t = task("【家族NISA】T5 楽天証券でNISA口座を申し込む", { seq: 158 });
  assert.equal(matchesTray(t, "", null), true);
  assert.equal(matchesTray(t, "nisa 口座", null), true);
  assert.equal(matchesTray(t, "ＮＩＳＡ", null), true, "全角でも当たる");
  assert.equal(matchesTray(t, "nisa 美容院", null), false, "すべての語を含む時だけ");
  assert.equal(matchesTray(t, "#158", null), true);
  assert.equal(matchesTray(t, "158", null), true);
  assert.equal(matchesTray(t, "#15", null), false, "番号は全部が合う時だけ");
});

test("絞るボタン: 計画は題名の頭の【】で、タグは付いたタグで当てる。探す語と一緒にも効く", () => {
  const a = task("【家族NISA】T5 口座", { tags: ["家族"] });
  const b = task("NISA の本を読む(【家族NISA】ではない)", { tags: ["本"] });
  assert.equal(matchesTray(a, "", "plan:家族NISA"), true);
  assert.equal(matchesTray(b, "", "plan:家族NISA"), false, "題名の途中の【】は計画ではない");
  assert.equal(matchesTray(a, "", "tag:家族"), true);
  assert.equal(matchesTray(b, "", "tag:家族"), false);
  assert.equal(matchesTray(a, "口座", "tag:家族"), true);
  assert.equal(matchesTray(a, "本", "tag:家族"), false);
  assert.equal(matchesTray(task("【a:b】x"), "", "plan:a:b"), true, "名前に : があっても当てる");
});

test("まとまり: 締切超過・この日・作業中はそのまま。そのほかは計画ごとの見出しと「単発」に分ける", () => {
  const over = task("出欠票を出す", { dueDate: "2026-11-10" });
  const today = task("会議の資料を読む", { scheduledDate: DAY });
  const doing = task("【家族NISA】T4 書類を探す", { status: "doing" });
  const n7 = task("【家族NISA】T7 積立を設定する", { seq: 167 });
  const n5 = task("【家族NISA】T5 口座を申し込む", { seq: 158 });
  const r1 = task("【ロボット】R1 アームを注文する", { seq: 568, priority: 3 });
  const r2 = task("【ロボット】R2 部品を組む", { seq: 569 });
  const lone = task("【一回だけ】ひとつ", { seq: 900 });
  const plain = task("美容院へ行く", { priority: 1 });
  const groups = trayGroups([plain, r2, n7, lone, over, r1, doing, today, n5], rankOf, LABELS, false);
  assert.deepEqual(
    groups.map((g) => `${g.kind}:${g.label}:${g.tasks.map((t) => t.title).join("/")}`),
    [
      "rank:締切超過:出欠票を出す",
      "rank:この日:会議の資料を読む",
      "rank:作業中:【家族NISA】T4 書類を探す",
      "plan:【ロボット】:【ロボット】R1 アームを注文する/【ロボット】R2 部品を組む",
      "plan:【家族NISA】:【家族NISA】T5 口座を申し込む/【家族NISA】T7 積立を設定する",
      "single:単発:美容院へ行く/【一回だけ】ひとつ",
    ]
  );
  assert.equal(groups.find((g) => g.kind === "plan")?.plan, "ロボット", "見出しの計画名をカードの題名から外すために渡す");
  assert.equal(groups.find((g) => g.kind === "single")?.plan, null);
});

test("計画の並び: 中のいちばん高い優先度 → いちばん早い日 → 名前の順。中は番号の順", () => {
  const a1 = task("【い】1", { seq: 2, scheduledDate: "2026-12-01" });
  const a2 = task("【い】2", { seq: 1 });
  const b1 = task("【ろ】1", { seq: 3, dueDate: "2026-11-20" });
  const b2 = task("【ろ】2", { seq: 4 });
  const c1 = task("【は】1", { seq: 5, priority: 0 });
  const c2 = task("【は】2", { seq: 6 });
  const groups = trayGroups([a1, a2, b1, b2, c1, c2], rankOf, LABELS, false);
  assert.deepEqual(groups.map((g) => g.label), ["【は】", "【ろ】", "【い】"]);
  assert.deepEqual(groups[2].tasks.map((t) => t.seq), [1, 2]);
});

test("計画が無い時は、前と同じ「そのほか」1つにまとめる。単発は優先度 → 日の順", () => {
  const x = task("あ", { priority: 2 });
  const y = task("い", { priority: 2, dueDate: "2026-11-25" });
  const z = task("う", { priority: 0 });
  const groups = trayGroups([x, y, z], rankOf, LABELS, false);
  assert.deepEqual(groups.map((g) => `${g.kind}:${g.label}`), ["single:そのほか"]);
  assert.deepEqual(groups[0].tasks.map((t) => t.title), ["う", "い", "あ"]);
});

test("絞っている時は、計画の見出しを作らない(当たった物を、たたんだ中に隠さない)", () => {
  const a = task("【家族NISA】T5");
  const b = task("【家族NISA】T6");
  const groups = trayGroups([a, b], rankOf, LABELS, true);
  assert.deepEqual(groups.map((g) => `${g.kind}:${g.label}:${g.tasks.length}`), ["rank:そのほか:2"]);
  assert.deepEqual(trayGroups([], rankOf, LABELS, false), [], "空なら何も出さない");
});

test("いちばん早い日: 締切・予定日・置いた時刻のうち早い物", () => {
  assert.equal(soonestDate(task("x")), null);
  assert.equal(soonestDate(task("x", { dueDate: "2026-11-30", scheduledDate: "2026-11-21" })), "2026-11-21");
  assert.equal(soonestDate(task("x", { dueDate: "2026-11-30", timeBlockStart: "2026-11-19T10:00:00" })), "2026-11-19");
});
