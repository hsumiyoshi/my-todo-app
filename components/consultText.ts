import { actorInfo, STATUS_LABELS, type ApiActivity, type ApiTask } from "./types";

/**
 * タスクの中身を、チャットに貼って相談できる文にする(#435)。
 * 読む相手はこのアプリを知らない人やAIなので、欄の名前を添えて書く。空の欄は書かない。
 * 見出しは【】にする。Markdown を読まないチャット(Slack など)に貼っても崩れない
 */

/** 貼る文に入れるやりとりの数(新しい物から数える) */
export const CONSULT_COMMENTS = 10;

/** 2行目から先を字下げし、箇条書きの1項目に収める */
const indent = (text: string) => text.trim().replace(/\n/g, "\n  ");

const two = (n: number) => String(n).padStart(2, "0");
/** やりとりの時刻(端末の時刻で 11/2 09:05) */
function when(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

function commentOf(item: ApiActivity): string {
  try {
    return String((item.detail ? (JSON.parse(item.detail) as { text?: unknown }) : {}).text ?? "");
  } catch {
    return "";
  }
}

export function consultText({
  task,
  children = [],
  comments = [],
}: {
  task: ApiTask;
  /** サブタスク */
  children?: ApiTask[];
  /** コメント欄のやりとり(順は問わない) */
  comments?: ApiActivity[];
}): string {
  const head = `タスク${task.seq !== null ? ` #${task.seq}` : ""}: ${task.title}`;

  const assignee =
    task.assigneeType === "ai" ? (task.assigneeId ? actorInfo(`ai:${task.assigneeId}`).label : "AI(だれでも)") : "自分";
  const time =
    task.timeBlockStart && task.timeBlockEnd
      ? `${task.timeBlockStart.slice(0, 10)} ${task.timeBlockStart.slice(11, 16)}〜${task.timeBlockEnd.slice(11, 16)}`
      : null;
  const facts: [string, string | null][] = [
    ["状態", STATUS_LABELS[task.status] ?? task.status],
    ["担当", assignee],
    ["優先度", task.priority !== null ? `P${task.priority}` : null],
    ["プロジェクト", task.project],
    ["タグ", task.tags.length ? task.tags.join(", ") : null],
    ["やる日", task.scheduledDate],
    ["締切", task.dueDate],
    ["時間", time],
    ["見積り", task.estimateMin ? `${task.estimateMin}分` : null],
    ["待ち", task.waitingFor],
  ];
  const lines = [head, "", ...facts.filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`)];

  const section = (label: string, body: string | null | undefined) => {
    if (body?.trim()) lines.push("", `【${label}】`, body.trim());
  };
  section("説明", task.description);
  section("受け入れ条件", task.acceptance);
  section("AIの要約", task.aiDigest);
  if (task.links.length) lines.push("", "【リンク】", ...task.links.map((l) => `- ${l}`));

  if (children.length) {
    const done = children.filter((c) => c.status === "done").length;
    lines.push(
      "",
      `【サブタスク(${done}/${children.length} 済み)】`,
      ...children.map((c) => `- [${c.status === "done" ? "x" : " "}] ${c.seq !== null ? `#${c.seq} ` : ""}${c.title}`)
    );
  }

  // やりとりは新しい物から数えて、古い順に並べる(会話として上から読める)
  const said = comments
    .map((c) => ({ c, text: commentOf(c) }))
    .filter((x) => x.text.trim())
    .sort((a, b) => a.c.createdAt.localeCompare(b.c.createdAt));
  if (said.length) {
    const shown = said.slice(-CONSULT_COMMENTS);
    const left = said.length - shown.length;
    lines.push(
      "",
      `【やりとり(${left ? `新しい${shown.length}件。古い${left}件は省いた` : `${shown.length}件`})】`,
      ...shown.map(({ c, text }) => `- ${when(c.createdAt)} ${actorInfo(c.actor).label}: ${indent(text)}`)
    );
  }
  return lines.join("\n") + "\n";
}
