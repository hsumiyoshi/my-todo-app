/**
 * 受付のチャット(#1156)で、受付の AI が使える道具。
 *
 * - propose_task: タスクの札を出す。作るのは人間が押した時だけ(受付は作らない)
 * - search_tasks・get_task: タスクを読むだけ。書き換えない
 *
 * 見せるのはタスクだけにする。聞き取り・ライフログ・家計・トレードの中身は読ませない。
 * 道具の一覧は、話の途中で変えない(変えると、前の考えた跡とキャッシュが消える)。並びも名前の順で決める
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db";
import { getAiAliases } from "../aliases";
import { STATUS_LABEL_JA } from "../labels";
import { listTasks, type Task } from "../tasks";
import { addProposal, ASSIGNEE_KEYS, assigneeLabel, type Assignee } from "./store";
import { nowLabel } from "./time";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const ProposeInput = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4000).optional(),
  assignee: z.enum(ASSIGNEE_KEYS as [Assignee, ...Assignee[]]),
  scheduled_date: z.string().regex(DATE).optional(),
  due_date: z.string().regex(DATE).optional(),
});

export const SearchInput = z.object({
  query: z.string().max(200).optional(),
  scope: z.enum(["open", "done", "all"]).optional(),
  date: z.string().regex(DATE).optional(),
});

export const GetInput = z.object({ seq: z.number().int().positive() });

/** API に渡す道具の定義(名前の順)。strict で、決めた形の入力だけを受ける */
export const CHAT_TOOLS = [
  {
    name: "get_task",
    description:
      "番号(#の後の数)で、タスク1件の中身を読む。題名・状態・担当・日付・説明と、新しいコメント5件を返す。人間がタスクの番号を出した時や、検索で見つけたタスクの続きを聞かれた時に使う。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: { seq: { type: "integer", description: "タスクの番号(例: 1155)" } },
      required: ["seq"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_task",
    description:
      "タスクの札を1枚、画面に出す。人間が札を押した時だけタスクになる(この道具ではタスクを作らない)。1つの用事に1枚。複数の用事なら、この道具を何回か呼ぶ。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "タスクの題名。何をするかが1行で分かる短い文(40字くらいまで)" },
        description: {
          type: "string",
          description: "説明。何を・どこまでやれば終わりか、話の中で決まった条件や期限の訳。担当が AI の時は、AI が読んで作業を始められる詳しさで書く",
        },
        assignee: {
          type: "string",
          enum: ["human", "business", "private", "dev"],
          description: "誰がやるか。human=人間本人、business=事業AI、private=プライベートAI、dev=開発AI",
        },
        scheduled_date: { type: "string", format: "date", description: "やる日(YYYY-MM-DD)。決まっている時だけ" },
        due_date: { type: "string", format: "date", description: "期限(YYYY-MM-DD)。決まっている時だけ" },
      },
      required: ["title", "assignee"],
      additionalProperties: false,
    },
  },
  {
    name: "search_tasks",
    description:
      "タスクを探す(読むだけ)。言葉で探すか、日付でその日の予定と期限を探す。最大20件を、番号・題名・状態・担当・日付の1行ずつで返す。既にあるタスクを聞かれた時と、同じ札を二重に出さないための確かめに使う。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        query: { type: "string", description: "探す言葉(空白で区切ると全部を含む物)。番号なら #1155 の形" },
        scope: { type: "string", enum: ["open", "done", "all"], description: "open=終わっていない物(既定)、done=終わった物、all=全部" },
        date: { type: "string", format: "date", description: "この日(YYYY-MM-DD)に予定か期限がある物を探す" },
      },
      required: [],
      additionalProperties: false,
    },
  },
];

export interface ToolContext {
  conversationId: number;
  messageId: number;
  now: Date;
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
  /** propose_task で出した札の番号 */
  proposalId?: number;
}

const OPEN = ["inbox", "backlog", "todo", "doing", "waiting", "waiting_ext"];
const CLOSED = ["done", "archived"];
const MAX_LIST = 20;

function who(t: Task, aliases: Record<string, string>): string {
  if (t.assigneeType !== "ai") return "人間";
  return t.assigneeId ? (aliases[t.assigneeId] ?? "AI") : "AI(名指しなし)";
}

function line(t: Task, aliases: Record<string, string>): string {
  const parts = [`#${t.seq} ${t.title}`, `[${STATUS_LABEL_JA[t.status] ?? t.status}]`, `担当: ${who(t, aliases)}`];
  if (t.waitingFor) parts.push(`待ち: ${clip(t.waitingFor, 40)}`);
  if (t.scheduledDate) parts.push(`予定日 ${t.scheduledDate}`);
  if (t.dueDate) parts.push(`期限 ${t.dueDate}`);
  return parts.join(" / ");
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

function searchTasks(input: z.infer<typeof SearchInput>): string {
  const aliases = getAiAliases();
  const scope = input.scope ?? "open";
  const statuses = scope === "open" ? OPEN : scope === "done" ? CLOSED : [...OPEN, ...CLOSED];
  const q = input.query?.trim() || undefined;
  let list = input.date ? listTasks({ view: "timeline", date: input.date, q }) : listTasks({ statuses, q, limit: scope === "done" ? MAX_LIST : undefined });
  if (input.date) list = list.filter((t) => statuses.includes(t.status));
  if (list.length === 0) return "見つかりませんでした。";
  const shown = list.slice(0, MAX_LIST).map((t) => line(t, aliases));
  const more = list.length > MAX_LIST ? `\n(ほかに ${list.length - MAX_LIST}件。言葉を足して絞ってください)` : "";
  return `${shown.join("\n")}${more}`;
}

function getTaskBySeq(seq: number): string {
  const t = listTasks({ q: `#${seq}` }).find((x) => x.seq === seq);
  if (!t) return `#${seq} のタスクは見つかりませんでした。`;
  const aliases = getAiAliases();
  const out = [line(t, aliases)];
  if (t.description) out.push(`説明:\n${clip(t.description, 1500)}`);
  if (t.acceptance) out.push(`終わりの条件: ${clip(t.acceptance, 300)}`);
  const comments = getDb().all<{ actor: string; detail: string | null; created_at: string }>(
    sql`SELECT actor, detail, created_at FROM activity_log WHERE task_id = ${t.id} AND action = 'comment' ORDER BY id DESC LIMIT 5`
  );
  if (comments.length) {
    out.push("新しいコメント(新しい順):");
    for (const c of comments) {
      let text = "";
      try {
        text = String((JSON.parse(c.detail ?? "{}") as { text?: unknown }).text ?? "");
      } catch {
        // 読めないコメントは飛ばす
      }
      const by = c.actor === "human" ? "人間" : c.actor === "system" ? "アプリ" : (aliases[c.actor.replace(/^ai:/, "")] ?? "AI");
      out.push(`- ${nowLabel(new Date(c.created_at))} ${by}: ${clip(text, 500)}`);
    }
  }
  return out.join("\n");
}

/**
 * 道具を1つ動かす。入力が決めた形でない時は、受付が直せるように訳を返す(is_error)
 */
export function runChatTool(name: string, input: unknown, ctx: ToolContext): ToolOutcome {
  if (name === "propose_task") {
    const p = ProposeInput.safeParse(input);
    if (!p.success) return { content: `札を出せませんでした。入力が決まりと違います: ${p.error.issues.map((i) => i.path.join(".")).join(", ")}`, isError: true };
    const id = addProposal(ctx.conversationId, ctx.messageId, p.data, ctx.now);
    return { content: `札を出しました(担当: ${assigneeLabel(p.data.assignee)})。人間が押すとタスクになります。まだタスクではありません。`, isError: false, proposalId: id };
  }
  if (name === "search_tasks") {
    const p = SearchInput.safeParse(input ?? {});
    if (!p.success) return { content: "探せませんでした。入力が決まりと違います。", isError: true };
    return { content: searchTasks(p.data), isError: false };
  }
  if (name === "get_task") {
    const p = GetInput.safeParse(input);
    if (!p.success) return { content: "読めませんでした。seq に番号(数)を入れてください。", isError: true };
    return { content: getTaskBySeq(p.data.seq), isError: false };
  }
  return { content: `${name} という道具はありません。`, isError: true };
}
