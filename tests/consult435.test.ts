/**
 * #435: タスクの中身を、チャットに貼って相談できる文にまとめてコピーする。
 * 読む相手はこのアプリを知らない人やAIなので、欄の名前を添え、空の欄は書かない
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONSULT_COMMENTS, consultText } from "../components/consultText";
import type { ApiActivity, ApiTask } from "../components/types";

const base: ApiTask = {
  id: "t1",
  seq: 435,
  title: "引っ越しの見積りを取る",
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
  claimedBy: null,
  claimedAt: null,
};
const task = (extra: Partial<ApiTask> = {}): ApiTask => ({ ...base, ...extra });
let nextId = 1;
const comment = (actor: string, text: string, createdAt: string): ApiActivity => ({
  id: nextId++,
  taskId: "t1",
  actor,
  action: "comment",
  detail: JSON.stringify({ text }),
  createdAt,
});
/** テストを動かす端末の時刻で、やりとりの時刻を書く(consultText と同じ形) */
const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

test("相談用の文: 番号と題名を先頭に置き、欄の名前を添える。空の欄は書かない", () => {
  const text = consultText({ task: task() });
  assert.equal(text, "タスク #435: 引っ越しの見積りを取る\n\n- 状態: Todo\n- 担当: 自分\n");
  assert.ok(!text.includes("【"), "空の説明・受け入れ条件・リンクの見出しは出さない");
});

test("相談用の文: 埋まった欄はすべて入れる(優先度・置き場・日付・時間・見積り・待ち・説明・受け入れ条件・要約・リンク)", () => {
  const text = consultText({
    task: task({
      status: "doing",
      priority: 1,
      project: "暮らし",
      tags: ["引っ越し", "電話"],
      scheduledDate: "2026-11-03",
      dueDate: "2026-11-10",
      timeBlockStart: "2026-11-03T10:00:00",
      timeBlockEnd: "2026-11-03T10:30:00",
      estimateMin: 30,
      waitingFor: "大家さん",
      description: "3社に頼む\n平日の昼に電話する",
      acceptance: "  見積りが3通そろう  ",
      aiDigest: "1社から返事あり",
      links: ["https://example.com/a", "https://example.com/b"],
    }),
  });
  for (const line of [
    "- 状態: Doing",
    "- 優先度: P1",
    "- プロジェクト: 暮らし",
    "- タグ: 引っ越し, 電話",
    "- やる日: 2026-11-03",
    "- 締切: 2026-11-10",
    "- 時間: 2026-11-03 10:00〜10:30",
    "- 見積り: 30分",
    "- 待ち: 大家さん",
    "【説明】\n3社に頼む\n平日の昼に電話する",
    "【受け入れ条件】\n見積りが3通そろう\n",
    "【AIの要約】\n1社から返事あり",
    "【リンク】\n- https://example.com/a\n- https://example.com/b",
  ]) {
    assert.ok(text.includes(line), `${line}\n---\n${text}`);
  }
  // 欄は、状態 → 日付 → 文 の順に並ぶ
  assert.ok(text.indexOf("- 状態:") < text.indexOf("- 締切:") && text.indexOf("- 締切:") < text.indexOf("【説明】"));
});

test("相談用の文: 番号の無いタスク・優先度P0・見積り0分", () => {
  const text = consultText({ task: task({ seq: null, priority: 0, estimateMin: 0 }) });
  assert.ok(text.startsWith("タスク: 引っ越しの見積りを取る\n"), text);
  assert.ok(text.includes("- 優先度: P0"), "P0 も書く");
  assert.ok(!text.includes("- 見積り:"), "0分は書かない");
});

test("相談用の文: 担当がAIなら名前を、名指しが無ければ「だれでも」と書く", () => {
  assert.ok(consultText({ task: task({ assigneeType: "ai", assigneeId: "claude-code:app-dev" }) }).includes("- 担当: AI app-dev"));
  assert.ok(consultText({ task: task({ assigneeType: "ai", assigneeId: null }) }).includes("- 担当: AI(だれでも)"));
});

test("相談用の文: サブタスクは済んだ数と、済み・未済の印を付けて並べる", () => {
  const text = consultText({
    task: task(),
    children: [
      task({ id: "c1", seq: 436, title: "A社に電話", status: "done" }),
      task({ id: "c2", seq: null, title: "B社に電話" }),
      task({ id: "c3", seq: 437, title: "C社に電話", status: "doing" }),
    ],
  });
  assert.ok(text.includes("【サブタスク(1/3 済み)】\n- [x] #436 A社に電話\n- [ ] B社に電話\n- [ ] #437 C社に電話\n"), text);
});

test("相談用の文: やりとりは古い順に、だれが・いつ書いたかを添える。複数行は字下げし、空のコメントは入れない", () => {
  const a = comment("ai:claude-code:app-dev", "見積りの候補を3社挙げました\nA社・B社・C社", "2026-11-01T03:00:00.000Z");
  const b = comment("human", "A社はやめておく", "2026-11-01T05:30:00.000Z");
  const empty = comment("human", "   ", "2026-11-01T06:00:00.000Z");
  const text = consultText({ task: task(), comments: [b, empty, a] });
  assert.ok(
    text.endsWith(
      `【やりとり(2件)】\n- ${when(a.createdAt)} AI app-dev: 見積りの候補を3社挙げました\n  A社・B社・C社\n- ${when(b.createdAt)} 自分: A社はやめておく\n`
    ),
    text
  );
});

test("相談用の文: やりとりは新しい物から決まった数だけ入れ、省いた数を書く", () => {
  const many = Array.from({ length: CONSULT_COMMENTS + 2 }, (_, i) =>
    comment("human", `コメント${i + 1}`, `2026-11-01T${String(i).padStart(2, "0")}:00:00.000Z`)
  );
  const text = consultText({ task: task(), comments: many });
  assert.ok(text.includes(`【やりとり(新しい${CONSULT_COMMENTS}件。古い2件は省いた)】`), text);
  assert.ok(!text.includes("コメント1\n") && !text.includes("コメント2\n"), "古い2件は入れない");
  assert.ok(text.includes("コメント3\n") && text.trimEnd().endsWith(`コメント${CONSULT_COMMENTS + 2}`));
  // ちょうど上限の数なら、省いたとは書かない
  assert.ok(consultText({ task: task(), comments: many.slice(2) }).includes(`【やりとり(${CONSULT_COMMENTS}件)】`));
});

test("相談用の文: 読めないコメントの中身は飛ばす", () => {
  const broken: ApiActivity = { id: 999, taskId: "t1", actor: "human", action: "comment", detail: "{壊れた", createdAt: "2026-11-01T00:00:00.000Z" };
  assert.ok(!consultText({ task: task(), comments: [broken] }).includes("【やりとり"));
});
