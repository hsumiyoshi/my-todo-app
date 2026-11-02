/**
 * #435: タスクの中身を、チャットに貼って相談できる文にまとめてコピーする。
 * 入れるのは相談に要る所だけ(題名・説明・受け入れ条件・サブタスク)。人間が「相談に要る所だけに絞る」を選んだ
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { consultText } from "../components/consultText";
import type { ApiTask } from "../components/types";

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

test("相談用の文: 題名だけのタスクは、題名の1行だけにする。空の欄の見出しは出さない", () => {
  assert.equal(consultText({ task: task({ title: "  引っ越しの見積りを取る " }) }), "タスク: 引っ越しの見積りを取る\n");
  // 空白だけの説明・受け入れ条件も、空として扱う
  assert.equal(consultText({ task: task({ description: " \n ", acceptance: "  " }) }), "タスク: 引っ越しの見積りを取る\n");
});

test("相談用の文: 題名・説明・受け入れ条件・サブタスクを、この順に入れる", () => {
  const text = consultText({
    task: task({ description: "  3社に頼む\n平日の昼に電話する\n", acceptance: "見積りが3通そろう" }),
    children: [
      task({ id: "c1", seq: 436, title: "A社に電話", status: "done" }),
      task({ id: "c2", seq: null, title: "B社に電話" }),
      task({ id: "c3", seq: 437, title: "C社に電話", status: "doing" }),
    ],
  });
  assert.equal(
    text,
    [
      "タスク: 引っ越しの見積りを取る",
      "",
      "【説明】",
      "3社に頼む\n平日の昼に電話する",
      "",
      "【受け入れ条件】",
      "見積りが3通そろう",
      "",
      "【サブタスク(1/3 済み)】",
      "- [x] A社に電話",
      "- [ ] B社に電話",
      "- [ ] C社に電話",
      "",
    ].join("\n")
  );
});

test("相談用の文: 状態・担当・日付などの管理の欄と、番号・要約・リンクは入れない", () => {
  const text = consultText({
    task: task({
      status: "doing",
      priority: 0,
      project: "暮らし",
      tags: ["引っ越し"],
      scheduledDate: "2026-11-03",
      dueDate: "2026-11-10",
      timeBlockStart: "2026-11-03T10:00:00",
      timeBlockEnd: "2026-11-03T10:30:00",
      estimateMin: 30,
      waitingFor: "大家さん",
      assigneeType: "ai",
      assigneeId: "claude-code:app-dev",
      aiDigest: "1社から返事あり",
      links: ["https://example.com/a"],
    }),
  });
  assert.equal(text, "タスク: 引っ越しの見積りを取る\n");
});
