/**
 * リモートMCPエンドポイント(Streamable HTTP)。
 * どのマシン・セッションからも URL + Bearer トークンだけで接続できる:
 *   claude mcp add --transport http my-todo https://<host>/api/mcp \
 *     --header "Authorization: Bearer <API_TOKEN>" \
 *     --header "X-Actor-Id: claude-code:<名前>"
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createMcpHandler } from "mcp-handler";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { anonymousWriteError, authenticateApi, type Actor } from "@/lib/auth";
import { track } from "@/lib/security";
import { computeStats } from "@/lib/stats";
import { viewportLogAround } from "@/lib/viewportLog";
import { recentPageEvents, usageSummary } from "@/lib/pageLog";
import { JOB_NAME_MAX, JOB_RUN_LIST_MAX, JOB_SUMMARY_MAX, listJobRuns, recordJobRun } from "@/lib/jobRuns";
import { intakeSummary } from "@/lib/lifelog/store";
import { aiWeekSummary, getWeeklySettings, resolveWeekStart } from "@/lib/lifelog/week";
import { refreshWeekWeather } from "@/lib/lifelog/weather";
import {
  addComment,
  besideNote,
  claimActive,
  claimTask,
  createTask,
  deleteTask,
  getTask,
  getTaskActivity,
  listAnswered,
  listNeedsResponse,
  listRejectedOpen,
  listTasks,
  listUnreviewed,
  markReadOnly,
  completeTask,
  staleTasks,
  STALE_BUNDLE,
  STALE_KIND_LABELS,
  todayStr,
  setAiDigest,
  updateTask,
  type Task,
  type TaskFilters,
  type TaskInput,
  type ViewName,
  ValidationError,
  workerClaims,
} from "@/lib/tasks";
import { buildBriefing } from "@/lib/briefing";
import { MD_HELP } from "@/lib/mdEdit";
import { WATCH_HELP } from "@/lib/watchHelp";
import { CAPTURE_RULES, getAttachment, listAttachments } from "@/lib/attachments";
import { decodeText, FILE_RULES, getFile, listFiles } from "@/lib/files";
import { AI_PIECE, bigFileContent, photoPage } from "@/lib/fileForAi";
import { INLINE_MAX, kindLabel, lengthLabel, mb, sizeLabel } from "@/lib/fileRules";
import { sessionView, type ViewItem } from "@/lib/aiView";
import { askQuestion, listOpenQuestions, AI_PICK_REASON_MAX, PATTERN_NOTE_MAX, questionsForTask } from "@/lib/questions";
import { ALERT_TEXT_MAX, raiseAlert } from "@/lib/urgent";
import { nightHold } from "@/lib/night";
import { needsDecided } from "@/lib/gist";
import { parseSplitFrom, recordSplit } from "@/lib/topicLinks";
import { parseTidy } from "@/lib/tidy";
import { MERGED_MAX, TITLE_IDEA_MAX, TOPIC_RULES_BRIEF } from "@/lib/topicRules";
import { markRead } from "@/lib/aiReads";
import { parseQuickInput } from "@/lib/quickparse";
import { aiFamilyRoot, getAiAliases } from "@/lib/aliases";
import { bottlenecksForAi } from "@/lib/chief/view";
import { answerConsult, consultsForAi } from "@/lib/chief/consult";
import { CONSULT_ANSWER_MAX } from "@/lib/chief/stallRules";
import { EVENING_FIRST_MAX, PREP_ASK_MAX, PREP_NOTE_MAX, PREP_OPTION_MAX, PREP_REASON_MAX } from "@/lib/evening/rules";
import { addDayNote, deleteDayNote, listDays } from "@/lib/days";
import { dependentsOf, openPrerequisiteMap, prerequisitesOf, resolveTaskRef, setPrerequisites, withBlockedBy } from "@/lib/deps";
import { placeOf } from "@/lib/place";
import { getReference, setReference } from "@/lib/reference";
import { registerOkaeshiTools } from "@/lib/okaeshi/mcp";
import { registerBookmarkTools } from "@/lib/bookmarks/mcp";
import { bookmarksForTask } from "@/lib/bookmarks/store";
import { registerItemTools } from "@/lib/items/mcp";
import { pathNudge, pathsDue, pathWanted } from "@/lib/paths";
import { registerPathTools } from "@/lib/pathTools";
import { registerGlossaryTools } from "@/lib/glossary/mcp";
import { sessionGlossary } from "@/lib/glossary/store";
import { milesWanted, proposeMiles } from "@/lib/milestones";
import { MILE_TEXT_MAX, MILES_MAX, MILES_MIN, MILES_WORTH } from "@/lib/milestoneRules";
import { planKeyFor, setPlanNote } from "@/lib/planNotes";
import { todayStatusFromAi } from "@/lib/todayMark";
import { todayForAi, todayKey } from "@/lib/todayMarkRules";
import { registerSuggestTools } from "@/lib/suggest/mcp";
import { registerVoiceTools } from "@/lib/voice/mcp";
import { registerLiveTools } from "@/lib/live/mcp";
import { registerMindTools } from "@/lib/mind/mcp";
import { penForAi } from "@/lib/pen";
import {
  ASK_MAX,
  BACKGROUND_MAX,
  DECISIONS_MAX,
  LEGEND_HEAD,
  OPTION_MAX,
  OPTIONS_MAX,
  OPTIONS_MIN,
  parseDecisions,
  parsePurpose,
  PURPOSE_MAX,
  DECIDED_MAX, DECIDED_NONE,
  parseDecided,
  UNDECIDED_MAX,
  WHY_MAX,
} from "@/lib/reportDecisions";
import { purposesOf } from "@/lib/purpose";
import { decisionProblems, PURPOSE_PROBLEM, QUESTION_RULES_BRIEF, questionRejection, REPORT_RULES_BRIEF, reportProblems, reportRejection, stepWordProblems, tableProblems } from "@/lib/reportRules";
import { AI_RUN_RULE, aiRunOf } from "@/lib/aiRun";
import { resumeNoteCandidates, resumeNoteCounts, setResumeNote } from "@/lib/resumeNote";
import { createStepProblems, STEP_RULES_BRIEF, STEPS_FIELD_HINT, stepsRejection, updateStepProblems } from "@/lib/stepRules";
import { lessonsFor } from "@/lib/aiChanges";
import { isTalkId, TALK_ID } from "@/lib/live/app";
import { hintFor } from "@/lib/live/hint";
import { briefReplies, briefRow, briefToday } from "@/lib/briefList";
import { endTalk } from "@/lib/live/talks";

/** get_files が、文字のファイルを1回に返す長さ(#1794)。Claude Code が道具の答えを受け取る既定の上限(25,000トークン)に収める */
const TEXT_PAGE = 15_000;

/** 答えをもらった後の報告に、「最後に決まった事」が無い時(#1744) */
const DECIDED_PROBLEM = `前の報告の後に、人間の答えか返信が届いています。decided に、最後に決まった事を1行(${DECIDED_MAX}字まで)で書いてください。例「一覧の形で作る。図の形は作らない」。新しく決まった事が無ければ「${DECIDED_NONE}」と書いてください`;

/** 夜の間に start_session へ付ける知らせ(#1748) */
const NIGHT_NOTE =
  "夜の0時〜朝7時(日本時間)なので、報告・質問・返信をアプリが預かっている。人間には朝7時にまとめて届く。自分でためずに、いつもどおり書いてよい。答えは朝になるので、答えを待たない仕事を先に進める。急ぎの知らせ(alert_human)は、夜もすぐ届く";
/** 何のためのタスクか(#1625)の欄の説明。complete_task と ask_human で同じ */
const PURPOSE_HELP = `何のためのタスクか(#1625)。1行・${PURPOSE_MAX}字まで。例「会社のページを1月に公開するため」。人間の画面は、題名の上に出す(報告を見て「これ何のタスク?」と聞き返していたため)。作業の中身でなく、終わると何に役立つかを書く。計画に「目的」が書いてあれば、画面はそちらを出す。前に書いた物でよければ省く。どこにも無いまま報告・質問すると、受け付けない(#1742)`;

/** 何のためのタスクかの1行が、データベースにも、今の呼び出しにも無いか(#1742)。タスクが見つからない時は、後の「見つからない」に任せる */
const lacksPurpose = (id: string, given: string | undefined): boolean => !given && !purposesOf([id]).has(id) && getTask(id) !== null;

/** 今日の現況(#1531)の欄の説明。add_comment と complete_task で同じ */
const TODAY_STATUS_HELP =
  "今日の現況(#1531)。このタスクが今日やるに入っている時、人間のホームの「今日やる」の行(と、タスクの窓)に出す1行。今どこまで進んだか・何で止まっているかを、60字までで書く(例「2社から届いた。残りはC社だけ」)。書くたびに前の現況を上書きする。今日やるのタスクに報告・コメントを書く時は、これも書き直す。今日やるに入っていない時は書かれない(報告・コメントはそのまま残る)。空文字で消す";

const actorStore = new AsyncLocalStorage<Actor>();

function currentActor(): Actor {
  return actorStore.getStore() ?? "ai:unknown";
}

/** 書き込むセッション。名前(X-Actor-Id)が無ければ止める(全員が同じ ai:unknown になり、占有が素通りする) */
function writer(): Actor {
  const actor = currentActor();
  const anonymous = anonymousWriteError(actor);
  if (anonymous) throw new ValidationError(anonymous);
  return actor;
}

/**
 * 回答を受けて再開してよいか(start_session の resume と next_ai_tasks で同じ判定を使う)。
 * 人間担当は、質問した自分が占有している物だけ。片付けを望んだらしい回答の物は再開させない
 */
function canResume(v: ViewItem, me: Actor): boolean {
  return (
    !v.detail?.archiveRequested &&
    // 先送り中の回答は受け取りだけ返し、予定日から着手する(#212)
    !v.detail?.deferredUntil &&
    // 待ち相手のある Todo は他者待ち(lib/place.ts)。回答で他者待ちへ戻った物は再開させない
    ["todo", "doing"].includes(placeOf(v.task)) &&
    (v.task.assigneeType === "ai" || v.task.claimedBy === me)
  );
}

/**
 * 人間担当への回答を受けたAIの次の一手。人間の作業中で占有の無い物は「手伝いを続ける」と言われても止まっていた。
 * 占有が戻った物は「自分でやる」と言われた時の手の引き方を添える
 */
function helpStep(v: ViewItem, me: Actor): string | undefined {
  if (v.task.assigneeType === "ai" || v.detail?.archiveRequested) return undefined;
  if (placeOf(v.task) === "todo" && !v.task.claimedBy) {
    return "人間の Todo です。手伝う時は claim_task で占有してから update_task で doing にしてください";
  }
  if (v.task.status === "doing" && !v.task.claimedBy) {
    return "人間が作業中です。回答が「手伝いを続ける」なら claim_task で取り直して続けてください。「自分でやる」なら add_comment で受け取りだけ返してください";
  }
  if (v.task.status === "doing" && v.task.claimedBy === me) {
    return "回答が「自分でやる」なら update_task で status=todo にしてください(人間の作業中のまま占有だけ外れます)";
  }
  return undefined;
}

/** 作業中の欄のうち、そのまま続けず確かめさせる物 */
/** 人間が「AI に送る」で、この AI あてに書いた物(#1792)の次の一手。start_session と next_ai_tasks で同じ文にする */
function sentHint(d: ViewItem["detail"]): string {
  if (d?.openQuestion)
    return "あなたの質問の答えを待っている間に、人間が声の会話で頼んだ物です。読んで add_comment で返してください。状態と担当は変えません。頼みの中に質問の答えがある時は、update_task で status を todo に戻して質問を取り下げてから、claim_task で続けます";
  const start =
    d?.onClaim === "take"
      ? "作業が要る時は claim_task で始める(担当が人間からあなたに変わる)。終わったら complete_task で報告する"
      : d?.onClaim === "reopen"
        ? "完了したタスクへの文です(完了から戻してあります)。答えると、答えが報告待ちになり、人間が完了にするか選びます(complete_task は要らない)。作業が要る時だけ claim_task で始める(あなたの担当になる)。終わったら complete_task で報告する"
        : "担当と状態は変えません。頼まれた分だけを進め、結果を add_comment で返す";
  return `人間が、あなたあてに送りました(タスクのコメントか、秘書の朝の報告から)。答えるだけで済む物は add_comment で返し、着手しない。${start}。「ありがとう」「了解」だけなら、返事を書かずに mark_read で「読みました」の印だけを付ける(使えない時は、add_comment で短く返す)`;
}

function needsCheck(v: ViewItem): boolean {
  return !!v.detail?.humanStarted || !!v.detail?.archiveRequested || (!!v.detail?.answer && v.task.assigneeType !== "ai");
}

/** Claude アプリの AI には、声で話す時の決まりを2つ目の文で添える(#1825)。声用の道具がまだ見えない時も、決まりが届くように。続けて呼ぶ間は短い形(#1860) */
function ok(data: unknown, indent: number | undefined = 2) {
  const hint = hintFor(currentActor());
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, indent) }, ...(hint ? [{ type: "text" as const, text: hint }] : [])] };
}
/** 短い一覧(#1860)。字下げも省く */
const okShort = (data: unknown) => ok(data, 0);

function fail(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

const taskFieldShapes = {
  title: z
    .string()
    .optional()
    .describe("タスクのタイトル。人間の題名は変えられない。ただし「あとでよむ」系やURLだけの仮の題名は、中身を読んでから「読む: <要点>」に付け直してよい"),
  description: z.string().optional().describe(`説明。${MD_HELP}`),
  status: z
    .enum(["inbox", "backlog", "todo", "doing", "done", "waiting", "waiting_ext", "archived"])
    .optional()
    .describe("waiting_ext(他者待ち)は waitingFor と一緒に送る。台帳は「todo + waitingFor」として保存し、他者待ちとして扱う"),
  dueDate: z.string().optional().describe("締切 YYYY-MM-DD(空文字で解除)"),
  scheduledDate: z.string().optional().describe("実行予定日 YYYY-MM-DD(空文字で解除)"),
  timeBlockStart: z.string().optional().describe("タイムブロック開始 YYYY-MM-DDTHH:MM:00"),
  timeBlockEnd: z.string().optional().describe("タイムブロック終了 YYYY-MM-DDTHH:MM:00"),
  estimateMin: z.number().int().optional().describe("見積り(分)"),
  actualMin: z.number().int().optional().describe("実績(分)"),
  project: z.string().optional(),
  tags: z.array(z.string()).optional(),
  priority: z.number().int().min(0).max(3).optional().describe("P0=緊急 〜 P3=低"),
  acceptance: z.string().optional().describe("受け入れ条件(AI委任タスクの完了定義)"),
  links: z.array(z.string()).optional().describe("関連資料のパス/URL。説明を付ける時は「[説明](URL)」と書く(人間の画面で、説明が URL の上に出る)"),
  steps: z.array(z.string()).optional().describe(STEPS_FIELD_HINT),
  assigneeType: z.enum(["human", "ai"]).optional().describe("処理する想定の主体"),
  assigneeId: z
    .string()
    .optional()
    .describe(
      "担当AIの識別子(例 claude-code:haruki)。空文字で解除。未指定でAI起票なら起票者自身、人間起票ならNULL=どのAIでも拾える共有プール。聞き取りAI など、タスクを読まないAIは断る(#1716)"
    ),
  waitingFor: z.string().optional().describe("誰(何)を待っているか。todo に入れると他者待ちになる(空文字で解く)"),
  parentId: z
    .string()
    .optional()
    .describe(
      "親タスクのID。指定するとそのタスクのサブタスクになる(空文字で外す)。子タスクは作った順に並び、人間のホームに「走っている計画」として出る。タスクが何件かある仕事は、サブタスクにしなくても、題名の頭に同じ【計画名】を付ければ計画として出る。計画を作ったら、set_plan_note で目的・終わりの形・切り方の考えを書く(人間のテーマのページに出る。#736)。タスクが3件以上なら、set_plan_milestones で節目(いつまでに、何ができているか)も書く。同じ話の単発のタスクが3件たまったら、計画にまとめるかを人間に1回だけ聞く(#1776)"
    ),
  recur: z
    .string()
    .optional()
    .describe("繰り返し: day / weekday / week / month / monthend(毎月末日) / lastbizday(毎月の最終営業日。土日・祝日を除く) / 3d / 2w / 1m / 12m(毎年) / dow:135(毎週 月・水・金。0=日〜6=土) / nth:22(毎月 第2火曜。nth:L5 は最終金曜)(空文字で解除)。完了すると次回分がBacklog+予定日で作られる(AIの報告では作らず、人間が「完了にする」を選んだ時に作る)"),
  span: z
    .boolean()
    .optional()
    .describe(
      "期間の印(#737)。true で、予定日を始まり・締切を終わりとする期間のタスクにする(予定日と締切の両方が要る)。期間の間は、人間のホームの「期間中」に1行だけ出し、毎日の持ち越し(橙)と朝の「決め直す」に出さない。終わりの日は「締切 今日」で出る。2週間の取り組み・会議の期間など、終わりの日まで時々触るタスクに付ける。1日で済ませる物や、その日にやると決めた物には付けない(付けると、やり忘れても持ち越しに出ない)。false で外す"
    ),
};

const handler = createMcpHandler(
  (server) => {
    server.registerTool(
      "list_tasks",
      {
        description:
          "タスクを一覧・検索する。view: horizon(人間のホーム画面と同じ母集合=未完了すべて。やる日・締切の軸で見るならこれ) / today(予定日・締切が今日以前。Inboxは除く) / inbox(未整理) / due(締切順) / timeline(指定日のタイムブロック+候補) / replies(人間の返事を待っている質問と報告。いつも短い形で返す)。中身まで要らない時は brief: true を付ける。題名・状態・日付・担当だけの短い形で返る(#1860)",
        inputSchema: {
          view: z.enum(["today", "inbox", "due", "timeline", "horizon", "replies"]).optional(),
          brief: z
            .boolean()
            .optional()
            .describe(
              "true で、題名と日付だけの短い形にする(#1860)。説明と手順と空の欄は返さない。view=today の時は、急ぐ順の4つに分け、先頭の counts に件数を入れる: overdue=締切を過ぎた物 / dueToday=今日が締切 / planned=予定が今日か過ぎた物 / marked=今日やるの印だけの物。中身が要る物は get_task で1件ずつ読む"
            ),
          date: z.string().optional().describe("view=timeline の対象日 YYYY-MM-DD"),
          status: z.string().optional().describe("カンマ区切り可(例: todo,doing)"),
          tag: z.string().optional(),
          project: z.string().optional(),
          assignee_type: z.enum(["human", "ai"]).optional(),
          q: z.string().optional().describe("題名・説明・コメントから探す。空白で区切った語を、すべて含む物を返す(全角と半角・大文字と小文字の違いは見ない)。#12 か 12 は番号で探す"),
        },
      },
      async (args) => {
        try {
          const { view } = args;
          const special = view === "replies" || (view === "today" && args.brief);
          const filters: TaskFilters = {
            view: special ? undefined : (view as ViewName | undefined),
            date: args.date,
            statuses: args.status?.split(",").filter(Boolean),
            tag: args.tag,
            project: args.project,
            assigneeType: args.assignee_type,
            q: args.q,
          };
          if (special) {
            // ほかの絞り込みも一緒に使える
            const only = args.status || args.tag || args.project || args.assignee_type || args.q ? new Set(listTasks(filters).map((t) => t.id)) : null;
            const keep = (t: Task) => !only || only.has(t.id);
            return okShort(view === "replies" ? briefReplies(new Date(), keep) : briefToday(new Date(), keep));
          }
          const list = listTasks(filters);
          if (args.brief) return okShort({ count: list.length, tasks: list.map((t) => briefRow(t)) });
          return ok({ tasks: withBlockedBy(list) });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "create_task",
      {
        description:
          "タスクを作成する(デフォルトで inbox に入る)。quick を使うと簡易記法(#タグ due:tomorrow sched:today 明日15:00 30分 every:week @ai p1 ac:条件)を解釈する。@事業 @開発 のようにAIの呼び名を書くと、そのAIの名指しになる。時刻は時間枠になる。置き場は status 引数で指定する(@ai か日付付きなら既定で todo)。注意: assigneeType=ai のタスクは status=todo でないと自動では拾われない(backlogに置くなら scheduled_date で浮上日を設定すること)。" +
          STEP_RULES_BRIEF +
          TOPIC_RULES_BRIEF,
        inputSchema: {
          quick: z
            .string()
            .optional()
            .describe("簡易記法の1行入力。指定時は他のフィールドより優先"),
          sourceTaskId: z
            .string()
            .optional()
            .describe("写真の取り込み(#取り込み)から作る時、その取り込みのタスクID。作ったタスクから元の写真を開けるようになる"),
          split_from: z
            .string()
            .optional()
            .describe("話を分けて作る時の、元のタスクの番号(#1743・#1744。例「#12」)。両方のタスクに相手の番号が残り、人間の頭の地図に「#12 から分かれた話」と出る"),
          ...taskFieldShapes,
        },
      },
      async ({ quick, sourceTaskId, split_from, ...fields }) => {
        const opts = sourceTaskId ? { sourceTaskId } : {};
        try {
          let task: Task;
          const parsedQuick = quick ? parseQuickInput(quick, todayStr(), getAiAliases()) : null;
          // 人間に渡すタスクには、手順が要る(#666)。足りなければ、作らずに、直し方を返す
          const stepIssues = createStepProblems({
            actor: writer(),
            assigneeType: parsedQuick?.assigneeType ?? (fields as Partial<TaskInput>).assigneeType,
            steps: (fields as Partial<TaskInput>).steps,
          });
          if (stepIssues.length) return fail(new Error(stepsRejection(stepIssues)));
          const split = parseSplitFrom(split_from);
          if ("error" in split) return fail(new Error(split.error));
          if (quick) {
            const parsed = parsedQuick!;
            task = createTask(
                {
                  // quick と一緒に渡した欄(説明・リンク・名指しなど)も生かす。記法で決まる欄だけ記法を優先する
                  ...(fields as Partial<TaskInput>),
                  title: parsed.title,
                  // 置き場は quick と一緒に渡した status を優先(記法の status: は廃止)
                  status:
                    (fields as Partial<TaskInput>).status ??
                    (parsed.assigneeType === "ai" || parsed.scheduledDate || parsed.dueDate ? "todo" : undefined),
                  assigneeType: parsed.assigneeType ?? (fields as Partial<TaskInput>).assigneeType,
                  assigneeId: parsed.assigneeId ?? (fields as Partial<TaskInput>).assigneeId,
                  priority: parsed.priority ?? (fields as Partial<TaskInput>).priority,
                  acceptance: parsed.acceptance ?? (fields as Partial<TaskInput>).acceptance,
                  recur: parsed.recur ?? (fields as Partial<TaskInput>).recur,
                  tags: [...parsed.tags, ...((fields as Partial<TaskInput>).tags ?? [])],
                  dueDate: parsed.dueDate ?? (fields as Partial<TaskInput>).dueDate,
                  scheduledDate: parsed.scheduledDate ?? (fields as Partial<TaskInput>).scheduledDate,
                  // `明日15:00 30分` などの時刻は時間枠と見積りにする
                  timeBlockStart: parsed.timeBlockStart ?? (fields as Partial<TaskInput>).timeBlockStart,
                  timeBlockEnd: parsed.timeBlockStart ? parsed.timeBlockEnd : (fields as Partial<TaskInput>).timeBlockEnd,
                  estimateMin: parsed.estimateMin ?? (fields as Partial<TaskInput>).estimateMin,
                },
                writer(),
                opts
              );
          } else {
            task = createTask(fields as TaskInput, writer(), opts);
          }
          if (split.from) recordSplit(split.from, task);
          // quick の起票でも同じ警告を返す(以前は quick の経路だけ警告の前に返していた)
          if (task.assigneeType === "ai" && task.status === "backlog" && !task.scheduledDate) {
            return ok({
              task,
              warning:
                "⚠ AI担当タスクがBacklogに置かれました。このままではどのAIセッションからも見えず着手されません。scheduled_dateで浮上日を設定するか、着手可能なら status=todo にしてください",
            });
          }
          return ok({ task });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "get_attachments",
      {
        description: `タスクに付いた写真を読む。写真は4枚ずつ(大きい写真は、入る枚数ずつ)返す。続きがあれば next に次の枚数目が出るので、from に渡して読む。\n写真は2種類ある。人間が頼む欄・返信・続けて依頼・質問の答えに添えた写真(#427・#430・#440。依頼・返信・続けて頼んだ文・答えに「📎 写真 N枚を添えました(from=M)」と出る)は、依頼の資料として読む(PDF と文字のファイルは get_files で読む)。写真の取り込み(#取り込み のタスク。#239)は、次の決まりで起票する。\n${CAPTURE_RULES}`,
        inputSchema: {
          task_id: z.string(),
          from: z.number().int().min(1).optional().describe("何枚目から読むか(既定 1)"),
        },
      },
      async ({ task_id, from }) => {
        const metas = listAttachments(task_id);
        if (!metas.length) return fail(new Error("このタスクに写真はありません"));
        track("attachment", { actor: currentActor(), detail: `${task_id} from ${from ?? 1}` });
        const page = photoPage(metas, from ?? 1);
        const last = page.at(-1)?.position ?? 0;
        const rest = metas.filter((m) => m.position > last);
        // 中身がもう無い写真は、番号で知らせる(黙って抜くと、AI が次の写真をその番号の物と取り違える)
        const gone: number[] = [];
        const images = page.flatMap((m) => {
          const a = getAttachment(m.id);
          if (!a) gone.push(m.position);
          return a ? [{ type: "image" as const, data: a.data.toString("base64"), mimeType: a.mime }] : [];
        });
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  taskId: task_id,
                  total: metas.length,
                  shown: page.filter((m) => !gone.includes(m.position)).map((m) => ({ position: m.position, width: m.width, height: m.height })),
                  ...(gone.length ? { gone, goneNote: "この番号の写真は、中身がもう残っていません。人間に、もう一度添えてもらってください" } : {}),
                  ...(rest.length ? { next: rest[0].position, note: `残り ${rest.length}枚は from=${rest[0].position} で読む` } : {}),
                },
                null,
                2
              ),
            },
            ...images,
          ],
        };
      }
    );

    server.registerTool(
      "get_files",
      {
        description: `タスクに添えられたファイル(PDF・文字・zip・動画・音声・Word・Excel・PowerPoint。#1794)を読む。人間がコメント・依頼・返信・質問の答えに添えるか、秘書の窓のファイルをタスクに写すと、文の末尾に「📎 ファイル N個を添えました(get_files で from=M から読む)」と出る。\nfrom を渡さなければ、名前・種類・大きさの一覧を返す。from を渡すと、その番号のファイルを1つ読む。続きの番号も1つずつ読む。\n- 文字: ${TEXT_PAGE.toLocaleString()}字ずつ返すので、続きは char に次の字の位置を渡す。長いログや表を手元の道具で調べる時は whole: true で全部を一度に受け取る(Claude Code は、長い結果をファイルに保存して場所を返す)\n- PDF: そのまま返す(Claude Code は保存して場所を返すので、Read で開く)\n- 動画: 場面の絵を時刻つきで返す。動画そのものは part で受け取る\n- zip: 中の名前と大きさの一覧を返す\n- zip・音声・Word・Excel・PowerPoint・大きい PDF と文字(PDF は ${mb(INLINE_MAX.pdf)}、文字は ${mb(INLINE_MAX.text)} を超える物)と、動画そのもの: ${mb(AI_PIECE)}ずつの切れに分けて渡す。part=1 から順に受け取り、保存された場所のファイルを、番号の順に cat でつなぐ(1切れだけの物は、from だけで渡る)。つないだ大きさが bytes と同じかを確かめてから開く\n${FILE_RULES}。写真は get_attachments で読む`,
        inputSchema: {
          task_id: z.string(),
          from: z.number().int().min(1).optional().describe("何番のファイルを読むか。省くと一覧"),
          char: z.number().int().min(0).optional().describe("文字のファイルの、何字目から読むか(既定 0)"),
          whole: z.boolean().optional().describe("文字のファイルを、区切らずに全部返す"),
          part: z.number().int().min(1).optional().describe("動画・zip・音声・Office・大きい PDF と文字の、何切れ目を受け取るか(1から)"),
        },
      },
      async ({ task_id, from, char, whole, part }) => {
        const files = listFiles(task_id);
        if (!files.length) return fail(new Error("このタスクに、添えられたファイルはありません(写真は get_attachments で読む)"));
        const row = (f: (typeof files)[number]) => ({ from: f.position, name: f.name, kind: kindLabel(f.kind, f.name), size: sizeLabel(f.bytes), ...(f.seconds !== undefined ? { length: lengthLabel(f.seconds) } : {}) });
        if (from === undefined) return ok({ taskId: task_id, files: files.map(row), note: "from に番号を渡すと、中身を読む" });
        const meta = files.find((f) => f.position === from);
        const f = meta && getFile(meta.id);
        if (!meta || !f) return fail(new Error(`${from}番のファイルはありません(あるのは ${files.map((x) => x.position).join("・")}番)`));
        track("attachment", { actor: currentActor(), detail: `file ${f.id}` });
        const next = files.find((x) => x.position > from);
        const head = { taskId: task_id, ...row(meta), rule: FILE_RULES, ...(next ? { nextFile: next.position } : {}) };
        if (f.onDisk) return bigFileContent(f, head, part);
        if (f.kind === "pdf") {
          const uri = `todo-file:///${f.id}/${encodeURIComponent(f.name)}`;
          return { content: [{ type: "text" as const, text: JSON.stringify(head, null, 2) }, { type: "resource" as const, resource: { uri, mimeType: "application/pdf", blob: f.data.toString("base64") } }] };
        }
        const text = decodeText(f.data) ?? "";
        const start = whole ? 0 : (char ?? 0);
        const page = whole ? text : text.slice(start, start + TEXT_PAGE);
        const end = start + page.length;
        const info = { ...head, chars: text.length, shown: `${start}〜${end}字`, ...(end < text.length ? { nextChar: end } : {}) };
        // 中身は、決まりと分けた別のかたまりで返す(中の文を、道具の説明と読み違えないように)
        return { content: [{ type: "text" as const, text: JSON.stringify(info, null, 2) }, { type: "text" as const, text: page }] };
      }
    );

    server.registerTool(
      "get_task",
      {
        description: "タスクの詳細と変更履歴・コメントを取得する",
        inputSchema: { id: z.string() },
      },
      async ({ id }) => {
        const task = getTask(id);
        if (!task) return fail(new Error("not found"));
        // コメントを全部返すので、読んだとする(#879)
        markRead([task.id], currentActor());
        // 今日やるのタスクなら、今日やりたい事・現況・書き方を添える(#1531)
        const today = todayForAi(task, todayKey());
        return ok({
          task,
          ...(today ? { today } : {}),
          questions: questionsForTask(id),
          // 秘書が書いて人間が押した物(#1838)と、人間が声で頼んだ物(#1846)は、書き手(actor)が human のまま残る。文を書いた人を添える
          activity: getTaskActivity(id).map((a) => {
            const by = penForAi(a.detail);
            return by ? { ...a, writtenBy: by } : a;
          }),
          deps: { prerequisites: prerequisitesOf(id), dependents: dependentsOf(id) },
        });
      }
    );

    server.registerTool(
      "update_task",
      {
        description:
          "タスクを部分更新する(指定したフィールドのみ変更)。AI が作って人間に渡したタスクの手順(steps)は、空にできない。手順の無い前のタスクは、説明を直す時・人間に渡す時に、steps も書く(#666。決まりは create_task の説明)。人間がテーマのページで計画に入れた・外したタスクは、題名の頭の【名前】と親(parentId)を変えられない(人間が手で直した紐づけ。#752。変えたい時は ask_human で提案する)。テーマも人間が手で直せ、AI はその直しを変えられない。人間のコメントで届いた詳しい事(日時・場所・手順・条件など)は、説明の欄にも写す。要れば手順も直す。人間はタスクを開くと、まず説明を読む(#876)。パスワード・カードや口座の番号・病名などは写さない。報告待ちの間も、報告したAI(と受付の親)は description と steps だけ直せる(ほかの欄は人間が選ぶまで動かせない)。" +
          "人間が予定日を締切より後へ動かすと、台帳が締切も同じ日へ揃える。AI の更新では揃えない(締切は外部との約束。#1021)。予定日を締切より後にする時は、締切をどうするか ask_human で聞く",
        inputSchema: { id: z.string(), ...taskFieldShapes },
      },
      async ({ id, ...fields }) => {
        try {
          // 完了は報告必須の complete_task に一本化する(update_task で報告なしの完了を作らせない)
          if ((fields as Partial<TaskInput>).status === "done") {
            return fail(new Error("完了は complete_task(report必須)を使ってください"));
          }
          const requested = (fields as Partial<TaskInput>).status;
          const before = getTask(id);
          // 人間に渡すタスクの手順(#666)。足りなければ、直さずに、直し方を返す
          if (before) {
            const stepIssues = updateStepProblems({ actor: writer(), existing: before, patch: fields as Partial<TaskInput> });
            if (stepIssues.length) return fail(new Error(stepsRejection(stepIssues)));
          }
          // 自分の質問への回答がまだ受け取られていなければ、応答に添える(手放しで受け取り済みに見え、回答が消えた)
          // 状態を変えない更新(タグだけなど)でも受け取り済みになるので、いつも添える
          const pending = listAnswered(id).find((a) => a.task.id === id && a.askedBy === writer());
          const task = updateTask(id, fields as Partial<TaskInput>, writer());
          if (!task) return fail(new Error("not found"));
          const unread = pending ? { unreadAnswer: { answer: pending.answer, answeredAt: pending.answeredAt } } : {};
          if (requested === "todo" && before?.status === "doing" && task.status === "doing" && before.claimedBy === writer() && !task.claimedBy) {
            return ok({ task, note: "人間が自分で作業中にしたタスクなので、作業中のまま占有だけ外しました", ...unread });
          }
          if (requested === "todo" && before?.status === "todo" && before.claimedBy === writer() && !task.claimedBy) {
            return ok({
              task,
              // 名指しは残るので、他のセッションには出ない(「他のセッションも着手できます」は事実と違った)
              note:
                task.assigneeType !== "ai"
                  ? "占有を外しました。人間のタスクなので、他のセッションの候補には出ません"
                  : task.assigneeId
                    ? "占有を外しました。名指しは残るので、名指しのセッション以外には出ません。24時間着手が無ければ共有プールに戻ります"
                    : "占有を外しました。他のセッションも着手できます",
              ...unread,
            });
          }
          if (requested === "todo" && before?.status === "waiting" && task.status === "todo" && task.claimedBy === writer()) {
            // 取り下げで人間の Todo へ戻し、占有も残した(手を引くなら、もう一度 status=todo で外す)
            return ok({ task, note: "質問を取り下げ、Todo へ戻しました。占有は残っています。手を引く時はもう一度 update_task で status=todo にしてください", ...unread });
          }
          // 予定日を先にした作業中は、Todo へ戻した(#275。作業中は「いま手を動かしている」だけを表す)
          if (requested === undefined && before?.status === "doing" && task.status === "todo") {
            return ok({ task, note: "予定日を今日より先にしたので、作業中を解いて Todo に戻しました。占有も外れ、予定日に浮かびます", ...unread });
          }
          if (pending) return ok({ task, ...unread });
          // 質問の取り下げで質問前の置き場へ戻った時は、そう伝える(頼んだ状態と違う理由が分からないと迷う)
          if (before?.status === "waiting" && requested === "doing" && task.status === "doing" && task.claimedBy !== writer()) {
            // 人間の作業中へ戻した質問の取り下げは、占有を付けない(手伝いを続けるなら claim する)
            return ok({ task, note: "人間の作業中のままにしました。占有は付けていません。手伝いを続けるなら claim_task で着手を宣言してください" });
          }
          if (requested && task.status !== requested && task.status === "doing" && task.claimedBy === writer()) {
            // 人間の作業中へ戻し、質問した時の占有も戻した(手伝いを続けてよい)
            return ok({ task, note: "質問を取り下げ、人間の作業中へ戻しました。占有も戻したので、手伝いを続けてかまいません" });
          }
          if (requested && task.status !== requested) {
            return ok({
              task,
              note: `質問を取り下げ、質問前の置き場(${task.status}${task.waitingFor ? `: ${task.waitingFor}` : ""})へ戻しました。人間のタスクなら人間が Todo に出すまで着手しないでください(自分の起票なら update_task で todo にできます)`,
            });
          }
          if (task.assigneeType === "ai" && task.status === "backlog" && !task.scheduledDate) {
            return ok({
              task,
              warning:
                "⚠ AI担当タスクがBacklogにあります。AIセッションからは見えないため、浮上日(scheduled_date)を設定するか todo にしてください",
            });
          }
          return ok({ task });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "complete_task",
      {
        description:
          "タスクの作業を報告する。report に「何をしたか・受け入れ条件を満たした根拠」を必ず書くこと(コメントとして記録され、人間が判断する材料になる)。報告してもタスクは作業中のまま「報告待ち」になり、占有は外れる。人間が選ぶまで、状態も欄も変えられない(補足は add_comment。説明と手順の欄だけは、報告したAIがコメントで届いた詳しい事を写せる。#876)。前提の解除と日課の次の回は、人間が「完了にする」を選んだ時に起きる。AIの報告は人間に届き、人間が「完了にする」「続けて依頼する」「自分で続ける」「取り下げる」から選ぶ。「自分で続ける」は、人の分が残る時に人間がタスクを開いたまま引き取る選択肢(日課には出ない)。人の分が残る依頼(例: AIが調べ、書類は人が取る)では、report の最後に「残り(あなたの分): …」と書く。日課・相談・調査・取り込みも同じで、自動承認は無い。「続けて依頼する」は差し戻しとして次の start_session の rejected に届く(理由の欄が、人間が続けて頼んだ内容)。未回答の質問が残っていると完了できない(update_task で status=todo に戻すと取り下げられる)。答えを求める依頼(相談・調査)は、答えを report にそのまま書く(人間はAI画面で report を読む)。" +
          REPORT_RULES_BRIEF +
          TOPIC_RULES_BRIEF +
          "report と同じ文を、先に add_comment で書かない(人間には同じ答えが2通届く)。相談か作業かはタグでなく、依頼の中身から読む。" +
          "このタスクに結び付いたブックマーク(自分の家族が足し、task_id がこのタスクの物。しまった物を除く)があれば、返り値の bookmarks に出る。ページや状態が変わったなら、その場で bookmark_update で state を書き直す(#1018)",
        inputSchema: {
          id: z.string(),
          report: z
            .string()
            .describe(`完了報告(必須): 頭に「何の話か」、どこかに「あなたの分」を書く(無いと受け付けない)。何をした・受け入れ条件を満たした根拠。${MD_HELP}`),
          actualMin: z.number().int().optional(),
          today_status: z.string().optional().describe(TODAY_STATUS_HELP),
          decisions: z
            .array(
              z.object({
                ask: z.string().describe(`決める事(1行・${ASK_MAX}字まで)。例「見出しは、どちらにするか」`),
                options: z.array(z.string()).describe(`選択肢を${OPTIONS_MIN}〜${OPTIONS_MAX}個(1つ${OPTION_MAX}字まで)。頭に「ア」「A.」などの記号を付けない(画面が付ける)`),
                recommended: z.string().optional().describe("勧める選択肢。options の1つと同じ文で書く。勧める物が無い時は付けない"),
                recommended_reason: z.string().optional().describe(`recommended を付ける時に必ず書く。なぜ勧めるか(1行・${WHY_MAX}字まで)`),
                background: z.string().optional().describe(`必ず書く。背景(1行・${BACKGROUND_MAX}字まで)。なぜ決める事になったかを、前のやり取りを覚えていない人間に向けて書く(#1742)`),
                if_undecided: z.string().optional().describe(`必ず書く。決めないとどうなるか(1行・${UNDECIDED_MAX}字まで)。例「1月5日の申し込みに間に合わない」。何も起きないなら、今は聞かない。いつ決めるかを report に書く(#1742)`),
              })
            )
            .optional()
            .describe(
              `人間が決める事と選択肢(#1625)。「あなたの分」に決める事がある報告には、必ず付ける(${DECISIONS_MAX}つまで)。人間は、文を打たずに押して返す。返事は「1ア 2イ」の短い形で届き、下に「${LEGEND_HEAD}」が付く。「もっと分かりやすく」などの聞き返しと「あとで」は、画面がどの決める事にも付けるので、選択肢に入れない。report の文にも、選ぶのに要る違い(費用・手間・戻せるか)を書く。人間のやる事(作業)は入れない。本番に出す許可はここで聞けない(ask_human で聞く)`
            ),
          purpose: z.string().optional().describe(PURPOSE_HELP),
          decided: z
            .string()
            .optional()
            .describe(
              `最後に決まった事(#1744)。1行・${DECIDED_MAX}字まで。例「一覧の形で作る。図の形は作らない」。人間の頭の地図と、番号を押した時の小さな窓に出る。前の報告の後に人間が答えか返信を書いていたら、必ず書く(無いと受け付けない)。記号(「1ア」)でなく、後で読んで分かる言葉で書く。新しく決まった事が無ければ「${DECIDED_NONE}」と書く(前に決まった事が残る)`
            ),
          title_idea: z
            .string()
            .optional()
            .describe(
              `話が題名から変わった時だけ付ける、新しい題名(#1743)。1行・${TITLE_IDEA_MAX}字まで。人間が書いた題名には案として出て、人間が1回押すと直る。AI が作った題名は、その場で直る。題名の頭の【計画名】は、書かなければアプリが引き継ぐ。案は次の報告に残らないので、まだ直っていなければ、もう一度付ける`
            ),
          merged_from: z
            .array(z.union([z.number(), z.string()]))
            .optional()
            .describe(`このタスクへ合流した、元のタスクの番号(#1743。例 [12, 34])。${MERGED_MAX}件まで。人間が1回押すと、まとめて完了になる。結論・まだ決めていない事・リンクを、このタスクへ写してから渡す。書かなければ、前の報告の物を引き継ぐ。合流をやめた時は [] を渡す`),
        },
      },
      async ({ id, report, actualMin, today_status, decisions, purpose, title_idea, merged_from, decided }) => {
        try {
          // 報告の形(#653)。足りない所があれば、台帳に書かずに返す。AI は書き直して、もう一度呼ぶ
          const asked = parseDecisions(decisions);
          const why = parsePurpose(purpose);
          const tidy = parseTidy(id, { title_idea, merged_from });
          const settled = parseDecided(decided);
          const problems = [
            ...reportProblems(report),
            ...("error" in asked ? [asked.error] : decisionProblems(asked.decisions)),
            ...("error" in why ? [why.error] : lacksPurpose(id, why.purpose) ? [PURPOSE_PROBLEM] : []),
            ...("error" in tidy ? [tidy.error] : []),
            ...("error" in settled ? [settled.error] : !settled.decided && needsDecided(id) ? [DECIDED_PROBLEM] : []),
          ];
          if ("error" in asked || "error" in why || "error" in tidy || "error" in settled || problems.length > 0) return fail(new Error(reportRejection(problems)));
          const me = writer();
          const result = completeTask(id, report, me, {
            actualMin,
            decisions: asked.decisions,
            purpose: why.purpose,
            tidy: tidy.tidy,
            decided: settled.decided,
            ...(tidy.rename ? { fields: { title: tidy.rename } } : {}),
          });
          if (!result) return fail(new Error("not found"));
          // 今日の現況(#1531)。報告と一緒に書き直す。書けなかった時は訳を、添え忘れた時は頼む一言を返す
          const statusNote = todayStatusFromAi(result.task.id, today_status, me);
          // このタスクに結び付いた、自分の家族が足したブックマーク(#1018)。その場で状態を書き直させる
          const linked = bookmarksForTask(result.task.id, me);
          return ok({
            task: result.task,
            note: "報告として人間に届きました。タスクは作業中のまま報告待ちになります。人間が「完了にする」「続けて依頼する」「自分で続ける」「取り下げる」から選びます",
            ...(linked.length > 0
              ? {
                  bookmarks: linked.map((b) => ({ id: b.id, title: b.title, state: b.state, stateAt: b.stateAt, pageUpdatedOn: b.pageUpdatedOn, phase: b.phase })),
                  bookmarkNote:
                    "このタスクに結び付いたブックマークです。ページを直した・作業で状態が変わったなら、bookmark_update で state(と、ページを直した日 page_updated_on)を今の物に書き直してください。今も同じなら、同じ文で書き直すと書いた日が進みます",
                }
              : {}),
            ...(statusNote ? { todayStatusNote: statusNote } : {}),
            // このタスクの話の道筋に、まだ書いていない人間の答えがある(#1757)
            ...(() => {
              const pathNote = pathNudge(result.task.seq);
              return pathNote ? { pathNote } : {};
            })(),
            // 着手後の人間の指示に返さないまま完了した。読み落としていないか確かめ、add_comment で返す
            ...(result.unreadHumanComment ? { unreadHumanComment: result.unreadHumanComment } : {}),
            ...(result.humanChangedFields ? { humanChangedFields: result.humanChangedFields } : {}),
          });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "ask_human",
      {
        description:
          "人間の判断が必要なとき、構造化された質問を発行する。タスクは自動で「判断待ち」になり、人間に通知される(昼はすぐ届く。人間が画面を見ている最中だけは持っておき、見ていなければ数分後に届く。#646)。夜の0時〜朝7時(日本時間)の質問は、アプリが預かり、朝7時にまとめて届ける(#1748)。自分でためずに、いつでも出してよい。答えは朝になるので、夜は答えを待たない仕事を先に進める。回答が付くとタスクは自動でTodoに戻り、次のセッションが start_session の answered と get_briefing で回答を見て再開できる。不要になった質問は update_task で status=todo に戻すと取り下げられる。人間が任せた種類の質問には、人間の秘書(#1261・#1371。前の名前はクローン)が選択肢から1つ選んで答える事がある(answeredBy が clone。本番・反映・送る・払う・予約・消す・片付け・取り下げ・自分でやるの話と、選択肢の無い質問には答えない)。本番に出す許可は、人間の答えだけを数える。勧める選択肢があれば、選択肢の文に「(勧め)」と書かず、recommended と recommended_reason で渡す(#1338。人間の画面は、その選択肢に「AI の案」の印と訳を出す。答えが付くと aiPickHit で当たったかが分かる)。人間が自分で決める種類の質問(お金が動く・外に出す・家族・決まりそのもの・売買・本線の向き・健康・アカウントの安全)には human_only: true を付ける(#1336。質問の頭に【本人だけ】と書かない。秘書は答えず、下書きも作らない)。options に「Archive する」を入れて人間が選ぶと台帳が片付け、「自分でやる」を入れて人間が選ぶと台帳が担当を人間に戻す(頭に A. などを付けない)。コメントに質問を埋めるより必ずこちらを使うこと。" +
          QUESTION_RULES_BRIEF,
        inputSchema: {
          task_id: z.string(),
          question: z.string().describe(`判断してほしい内容(具体的に)。${MD_HELP}`),
          options: z
            .array(z.string())
            .optional()
            .describe(
              "選択肢(あれば)。人間は1キーで回答できる。人間はいつでも「ほかの答えを書く」で自由に書けるので、「その他(書いて答える)」の選択肢は要らない。書いてほしい選択肢(例「別の置き場所を書いて答える」)を置くと、押した時に画面が書く欄を開き、回答は1行目に選択肢・2行目から書いた文で届く(書かずに送られる事もある。#707)"
            ),
          pattern_id: z
            .number()
            .int()
            .optional()
            .describe(
              "この判断に効くリファレンスの型の id(#807。任意)。get_reference(scene=3「決めるとき」など、判断の場面)で型を読み、この質問に本当に効く物を1つだけ選ぶ。合う型が無ければ付けない(無理に付けない)。人間の画面は、質問の下に型の名前と場面へのリンクを出す"
            ),
          pattern_note: z
            .string()
            .optional()
            .describe(`pattern_id を付ける時に必ず書く。なぜ今この型が効くかを、この質問の中身に当てて1行で(${PATTERN_NOTE_MAX}字まで)。例「この選択は後から戻せるので、速く決めてよいです」`),
          recommended: z
            .string()
            .optional()
            .describe(
              "AI の案(#1338。任意)。勧める選択肢を、options の1つと同じ文で書く(番号でなく文で)。選択肢の文には「(勧め)」を付けない。人間の画面は、その選択肢に「AI の案」の印を付ける。秘書(#1261)は、案と人間の答えの差から学ぶ。勧める物が無い時は付けない"
            ),
          recommended_reason: z
            .string()
            .optional()
            .describe(`recommended を付ける時に必ず書く。なぜその選択肢を勧めるかを1行で(${AI_PICK_REASON_MAX}字まで)。人間は、これを読んでそのまま押すかを決める`),
          human_only: z
            .boolean()
            .optional()
            .describe(
              "本人だけ(#1336。任意)。人間が自分で決める種類の質問に true を付ける: お金が動く・外に出す(公開・送る・連絡)・家族・決まりそのもの(守る線・任せる範囲・権限)・売買・本線の向き・健康(受診・施術・薬)・アカウントの安全。秘書は答えず、下書きも作らない。人間の画面に「本人だけ」の印が出る。質問の頭に【本人だけ】とは書かない"
            ),
          next_day: z
            .boolean()
            .optional()
            .describe(
              "次の日にやる物を選ぶ質問(#1834。任意)。寝る前に「明日やる物を1つ選ぶ」質問に true を付ける。人間が選んだ選択肢に「#123」の形でタスクの番号があれば、次の朝4時の後、アプリがそのタスクを「今日やる」に入れる(朝になってから答えた時は、その場で入れる)。1つの選択肢に入れる番号は1つ。番号の無い選択肢(例「明日は休む」)を選んだ時は、何も入れない。済んだタスクも入れない。人間が外したら、その日は入れ直さない"
            ),
          purpose: z.string().optional().describe(PURPOSE_HELP),
        },
      },
      async ({ task_id, question, options, pattern_id, pattern_note, recommended, recommended_reason, human_only, next_day, purpose }) => {
        try {
          // 質問の形(#1742・#1793)。何のためか分からない質問・表の欄が長い質問・計画の中の1件を「段」と書いた質問は、出す前に返す
          const why = parsePurpose(purpose);
          const problems = [...tableProblems(question), ...stepWordProblems([question, ...(options ?? []), recommended_reason ?? ""].join("\n")), ...("error" in why ? [why.error] : lacksPurpose(task_id, why.purpose) ? [PURPOSE_PROBLEM] : [])];
          if (problems.length > 0) return fail(new Error(questionRejection(problems)));
          return ok({
            question: askQuestion(task_id, question, options, writer(), {
              patternId: pattern_id,
              patternNote: pattern_note,
              recommended,
              recommendedReason: recommended_reason,
              humanOnly: human_only,
              nextDay: next_day,
              purpose,
            }),
            note: "タスクは判断待ちになった。回答が付くまでこのタスクは触らず、別のタスクへ移るかセッションを終える。回答は次の start_session の answered に届く",
          });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "alert_human",
      {
        description:
          "急ぎの知らせを人間に出す(#877)。30分遅れると困る事だけに使う(例: 取引の損の線に近づいた・越えた、今日が期限の物が間に合わない、鍵が漏れた疑い)。端末へは、まとめず、すぐ届く。人間がアプリを開いていても届く。画面の一番上に赤い帯で出て、人間が「見た」を押すまで消えない。タスクの履歴にも「🚨 急ぎの知らせ」として残る(返事には数えない。人間のコメントへの返事は add_comment で書く)。知らせの後の人間のコメントは、人間の担当のタスクでも、知らせたAIに48時間届く(start_session の needsResponse・next_ai_tasks の replies。32回目)。AI 1つにつき、直近24時間に5件まで。超えると断る。約定・決済の記録、定期の報告、作業の途中経過は、急ぎでないので add_comment で書く。text の1行目が、端末の通知に出る。1行目に、何が起きたか・何をしてほしいかを短く書く(#653。読み手は前のやり取りを覚えていない)。決めてほしい事がある時は、ask_human で聞く",
        inputSchema: {
          task_id: z.string().describe("知らせに関わるタスクの ID。人間が帯から開く"),
          text: z.string().describe(`知らせの本文(${ALERT_TEXT_MAX}字まで)。1行目が端末の通知に出る`),
        },
      },
      async ({ task_id, text }) => {
        try {
          const result = raiseAlert(task_id, text, writer());
          return ok({
            alert: result.alert,
            remaining: result.remaining,
            note: `人間の端末へ送り、画面の一番上に出した。直近24時間に、あと${result.remaining}件出せる。人間の返事は、このタスクのコメントで届く(人間の担当のタスクでも、48時間は start_session の needsResponse と next_ai_tasks の replies に出る)`,
          });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "claim_task",
      {
        description:
          `タスクの着手を宣言する(作業占有)。他のセッションとの二重着手を防ぐ。占有は24時間で自動失効するほか、doing以外へのステータス遷移・担当が人間に戻った時点で自動的に解除される。人間があなたあてに送った物(sentByHuman)で onClaim がある時は、着手すると、人間の担当があなたに変わるか(take)、完了した物のやり直しになってあなたの担当になる(reopen)。答えるだけで済む物は claim しない(#1792)。着手前に手を引く時は update_task で status=todo にすると占有が外れ、他のセッションが着手できる。着手前に必ず呼ぶこと。${AI_RUN_RULE}`,
        inputSchema: { task_id: z.string() },
      },
      async ({ task_id }) => {
        try {
          const result = claimTask(task_id, writer());
          if (!result.ok && result.heldBy) {
            return ok({
              claimed: false,
              heldBy: result.heldBy,
              note: "別のセッションが作業中です。このタスクには着手しないでください",
            });
          }
          if (!result.ok) return fail(new Error("not found"));
          return ok({ claimed: true, task: result.task });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "get_briefing",
      {
        description:
          "タスク1件の完全な作業指示書(Markdown)を取得する。説明・受け入れ条件・関連資料・過去の質問と回答・差し戻し(続けて依頼する)の理由(全文)・前回の完了報告・直近コメント・関連タスクが揃っているので、着手前に必ず読むこと",
        inputSchema: { task_id: z.string() },
      },
      async ({ task_id }) => {
        const briefing = buildBriefing(task_id);
        if (!briefing) return fail(new Error("not found"));
        markRead([briefing.task.id], currentActor());
        return ok({ markdown: briefing.markdown });
      }
    );

    server.registerTool(
      "start_session",
      {
        description:
          "セッション開始時に必ず最初に呼ぶ状況同期ツール。返すもの: 自分が着手中のタスク(inProgress) / AI委任の未着手タスク(delegatedTodo) / 差し戻されたタスク+理由(rejected — 最優先で対応) / 質問に回答が付いたタスク(answered) / 人間コメントに未応答のタスク(needsResponse — add_commentで返信) / 未回答の質問 / 停滞 / 人間が選ぶ前の報告の内訳 / 言葉の表(glossary — 共通の言葉と自分の持ち場の言葉。この意味で言葉を使う。#766)。この結果に従って作業を選ぶこと。" +
          "lessons は、あなたが変えた物に人間が書いた一言(覚え書き。#1227)なので、作業の前に読んで従う。" +
          WATCH_HELP,
        inputSchema: {
          glossary_version: z
            .string()
            .optional()
            .describe("前の start_session で受け取った glossary.version。変わっていなければ、言葉の表の中身を省いて返す(同じセッションで2回目からの呼び出し)"),
          peek: z
            .boolean()
            .optional()
            .describe(
              "見張り(scripts/queue-check.mjs)だけが使う。true の時は、欄を返すだけで、読んだ印を付けず、guide と言葉の表を省く。見張りが読んだ印を付けると、人間のコメントが届いて1分で「読んだ」になり、読まずに書くのを断る守り(#879)が効かなくなるため(#906)。人間の発言を読んで答える時は、peek を付けずに呼ぶ"
            ),
        },
      },
      async ({ glossary_version, peek }) => {
        const me = currentActor();
        // 欄の振り分けは lib/aiView.ts に一元化した(1タスク1欄。テストで不変条件を固定)
        const view = sessionView(me);
        // project・assigneeType・assigneeId は、持ち場の見分けに使う(#596)。名指しの無い委任は、どのAIの欄にも出るため
        const brief = (v: ViewItem) => ({
          id: v.id,
          seq: v.seq,
          title: v.title,
          status: v.status,
          project: v.task.project,
          assigneeType: v.task.assigneeType,
          assigneeId: v.task.assigneeId,
          ...aiRunOf(v.task),
        });
        const { inProgress: ip, rejected: rj, answered: an, needsResponse: nr, delegatedTodo: dt, stale: st } = view.buckets;
        // 人間の発言(コメント・回答・差し戻し)を添えて返す欄のタスクは、読んだとする(#879)。
        // 見張りののぞき(peek)では付けない。付けると、届いて1分で「読んだ」になる(#906)
        if (!peek) markRead([...ip, ...rj, ...an, ...nr].map((v) => v.id), me);
        // 作業中・差し戻し中に人間が書いた指示や回答は、その欄の項目に添える(他の欄には出ないため)
        const note = (v: (typeof ip)[number]) => ({
          humanComment: v.detail?.humanComment,
          // 最新の人間の発言の時刻。1分見張りは、同じ欄に居続けるタスクでもこれが変わると起きる(#296)
          humanCommentAt: v.detail?.humanCommentAt,
          // 連投された指示・重ねた質問の回答(2件以上の時だけ。古い順)
          humanComments: v.detail?.humanComments,
          // 返事を待つ人間のコメントの件数(#814。省いた古い物を含む)。humanComment は最後の1件だけ
          humanCommentCount: v.detail?.humanCommentCount,
          // 人間が「AI に送る」で、あなたを選んで書いた文が入っている(#1916)。作業を始められない物でも、返信はする
          sentToYou: v.detail?.sentToYou,
          // 20件を超えて省いた古い発言の件数。あれば get_briefing で全文を読む
          omittedComments: v.detail?.omittedComments,
          answer: v.detail?.answer,
          answeredAt: v.detail?.answeredAt,
          answers: v.detail?.answers,
          rejection: v.detail?.rejection,
        });
        const inProgress = ip.map((v) => ({
          ...brief(v),
          claimedAt: v.detail?.claimedAt,
          ...note(v),
          // 着手の後に人間が書き換えた欄。get_briefing で読み直してから続ける
          changedFields: v.detail?.changedFields,
          humanStarted: v.detail?.humanStarted,
          // 前のセッションへの指示で、まだ誰も返していない物(引き継いだので一緒に対応する)
          earlierInstructions: v.detail?.earlierInstructions,
          // 占有中に、ほかのAIが書いた申し送り(#275)
          otherAiComments: v.detail?.otherAiComments,
          archiveRequested: v.detail?.archiveRequested,
          // 人間担当への回答で作業中と占有が戻った物には、回答に応じた次の一手を添える(inProgress が先に取り、落ちていた)
          ...(v.detail?.answer && v.task.assigneeType !== "ai" && helpStep(v, me) ? { nextStep: helpStep(v, me) } : {}),
        }));
        const rejected = rj.map((v) => ({
          task: brief(v),
          reason: v.detail?.reason,
          rejectedAt: v.detail?.rejectedAt,
          // 前に報告したAI(#596)。自分でなければ、報告したAIが続ける物かを先に確かめる
          reportedBy: v.detail?.reportedBy,
          // 先送り中(予定日が先)。理由を受け取ったと返し、やり直しは予定日から
          deferredUntil: v.detail?.deferredUntil,
          ...note(v),
          // 作業中に人間が書き、返していなかった指示(差し戻しの理由と一緒に読む)
          unansweredInstructions: v.detail?.unansweredInstructions,
          withdrawnQuestion: v.detail?.withdrawnQuestion,
          // 差し戻しの後の質問に、片付けを望んだらしい言い回しで答えた。着手せず、聞き直す
          archiveRequested: v.detail?.archiveRequested,
          // 終わっていない前提の番号。前提が終わるまでやり直さない(lib/aiView.ts は付けていたが、ここで落としていた。#519)
          blockedBy: v.detail?.blockedBy,
        }));
        // resume: 回答を受けて着手してよいか。Backlog・Inbox・他者待ちへ戻った物や人間担当は、受け取りのコメントだけ返す
        const answered = an.map((v) => ({
          task: brief(v),
          answer: v.detail?.answer,
          answeredAt: v.detail?.answeredAt,
          // 人間のクローン(#1261 の段3)が答えた時だけ "clone"。人間の答えではないので、本番に出す許可には数えない
          answeredBy: v.detail?.answeredBy,
          followUp: v.detail?.followUp,
          // 人間があなたあてに送り、まだ返していない文と、その時刻(#1916)。followUp にも同じ文が入る
          humanComment: v.detail?.humanComment,
          humanCommentAt: v.detail?.humanCommentAt,
          humanComments: v.detail?.humanComments,
          humanCommentCount: v.detail?.humanCommentCount,
          sentToYou: v.detail?.sentToYou,
          answers: v.detail?.answers,
          deferredUntil: v.detail?.deferredUntil,
          withdrawnQuestion: v.detail?.withdrawnQuestion,
          // 「Archive する」を出した質問に、片付けにならない言い回しで答えた。着手せず、聞き直す
          archiveRequested: v.detail?.archiveRequested,
          // 終わっていない前提の番号。回答は読むが、前提が終わるまで再開しない(#519)
          blockedBy: v.detail?.blockedBy,
          // 人間担当は、質問した自分が占有している物(作業中にしていた・claim して手伝っていた物)だけ再開する。
          // claim 前に質問した人間の Todo を再開させると、AIが人間の予定(歯医者の予約など)を作業中にした
          // 終わっていない前提がある物は、回答を受け取っても前提が終わるまで再開しない(#519)。
          // canResume は next_ai_tasks も使い、そちらは前提待ちを blocked に分けるので、ここでだけ外す
          resume: canResume(v, me) && !v.detail?.blockedBy,
          // 聞き直す印がある時は、着手を促す案内を並べない(「着手せず聞き直す」と「claim して doing に」が並んでいた)
          ...(() => {
            const step = helpStep(v, me);
            return step ? { nextStep: step } : {};
          })(),
        }));
        const needsResponse = nr.map((v) => ({
          task: brief(v),
          comment: v.detail?.comment,
          // 返事を待つ人間のコメントの全部(古い順。1件でも入る。#814)。comment は最後の1件だけなので、こちらを読む
          comments: v.detail?.comments,
          // その件数(省いた古い物を含む)
          commentCount: v.detail?.commentCount,
          omittedComments: v.detail?.omittedComments,
          commentAt: v.detail?.commentAt,
          // 前提待ちは返信だけ。着手は前提が終わってから(#519)
          canStart: v.detail?.canStart && !v.detail?.blockedBy,
          awaitingReview: v.detail?.awaitingReview,
          // 急ぎの知らせ(#877)への人間の返事。人間の担当なので、返信だけ(32回目)
          alertReply: v.detail?.alertReply,
          // 人間があなたあてに送った物(コメントの「AI に送る」 #1792・秘書の朝の報告 #1754)。onClaim は、着手すると変わる物
          sentByHuman: v.detail?.sentByHuman,
          sentToYou: v.detail?.sentToYou,
          onClaim: v.detail?.onClaim,
          archiveRequested: v.detail?.archiveRequested,
          deferredUntil: v.detail?.deferredUntil,
          // 終わっていない前提の番号。返信はするが、着手は前提が終わってから(#519)
          blockedBy: v.detail?.blockedBy,
          // 着手できない物は、人間に Todo へ出してもらう必要があると返信で伝える。先送り中は予定日を待つ
          ...(v.detail?.awaitingReview || (v.detail?.canStart && !v.detail?.blockedBy)
            ? {}
            : v.detail?.alertReply
              ? { hint: "あなたの急ぎの知らせに、人間がコメントで返しました。add_comment で答えてください。人間の担当なので、状態と担当は変えません" }
            : v.detail?.sentByHuman
              ? { hint: sentHint(v.detail) }
            : v.detail?.blockedBy
              ? { hint: `前提(${(v.detail.blockedBy as number[]).map((n) => `#${n}`).join("・")})が終わるまで着手しません。返信だけしてください` }
              : v.detail?.deferredUntil
              ? { hint: `予定日 ${v.detail.deferredUntil} まで着手しません。返信だけしてください(今やるべきなら、返信でそう確かめる)` }
              : { hint: "着手には人間が Todo へ出す必要があります。返信でそう伝えてください(自分の起票なら update_task で todo にできます)" }),
        }));
        const blocked = openPrerequisiteMap();
        const delegatedSummary = dt.map((v) => ({
          id: v.id,
          seq: v.seq,
          title: v.title,
          priority: v.task.priority,
          dueDate: v.task.dueDate,
          hasAcceptance: !!v.task.acceptance,
          assigneeId: v.task.assigneeId,
          project: v.task.project,
          // 終わっていない前提の番号。あるうちは着手せず、前提の側を進めるか待つ
          blockedBy: blocked.get(v.id),
          // 締切超過・3日以内。一覧の先頭に寄せてある
          urgent: !!v.detail?.urgent,
          // 人間が答えずに取り下げた質問(同じ質問を繰り返さない)・AIの完了を取り消した印(何を直すか聞く)
          withdrawnQuestion: v.detail?.withdrawnQuestion,
          completionReverted: v.detail?.completionReverted,
          archiveReverted: v.detail?.archiveReverted,
          // 片付けを望んだらしい回答の後(回答は受け取り済み)。着手せず聞き直す
          archiveRequested: v.detail?.archiveRequested,
          // 人間が決めたモデルと effort(#1061)。あれば、その設定で作業用の子を立てる
          ...aiRunOf(v.task),
        }));
        const stale = st.map((v) => ({ kind: v.detail?.kind, label: v.detail?.label, task: brief(v) }));
        const humanStaleCount = view.humanStaleCount;
        const unreviewedTasks = listUnreviewed();
        // 言葉の表(#766)。表が空の間は載せない(毎回読む量を変えない)
        const glossary = peek ? null : sessionGlossary(me, glossary_version);
        // 覚え書き(#1227)。人間が「AI が変えた物」で、この AI(作業用の子は受付の親)に書いた一言。新しい順に20件。のぞきでは省く
        const lessons = peek ? [] : lessonsFor(me);
        // 今の詰まり(#1348・#1754)。計画ごとの、先に解く段のうち、自分の担当の物(5件まで)。のぞきでは省く
        const bottlenecks = peek ? [] : bottlenecksForAi(me, aiFamilyRoot);
        // 秘書が、止まっているタスクの訳をこの AI に聞いている物(#1754)。見張りが起こせるよう、のぞきでも返す
        const consults = consultsForAi(me);
        // 道筋(#1757)。人間が答えたのに、まだ書き足していない話と、やりとりが重なったのに道筋の無い話(1つだけ)。急がないので、のぞきでは省く
        const paths = peek ? [] : pathsDue(me);
        const wanted = peek ? null : pathWanted(me);
        // 計画の節目(#1776)。担当の計画のうち、節目の案がまだ無い物と、人間が「違う」と答えた物(3件まで)。急がないので、のぞきでは省く
        const milestones = peek ? [] : milesWanted(me);
        return ok({
          ...(lessons.length ? { lessons } : {}),
          ...(glossary ? { glossary } : {}),
          ...(bottlenecks.length ? { bottlenecks } : {}),
          ...(consults.length ? { consults } : {}),
          ...(paths.length ? { paths, pathsNote: "人間が答えたのに、まだ道筋に入っていない話です。get_path で読み、話が進んでいれば write_path で話の区切りを1つ足してください。足す区切りが無ければ、path だけを渡すと消えます" } : {}),
          ...(wanted ? { pathWanted: wanted, pathWantedNote: "やりとりが重なったのに、道筋(なぜ今これをやっているかを、人間が思い出すための話)がまだ無い話です。ほかの依頼が無い時に、タスクの記録を読んで write_path で1本書いてください。急ぎません" } : {}),
          ...(milestones.length ? { milestones, milestonesNote: "あなたが担当の計画に、節目(いつまでに、何ができているか)の案が要ります。set_plan_milestones で書いてください。人間の「今週の目標」は、節目から自動で出ます。why が redo の物は、人間が「違う」と答えた物です。note(人間の訳)を読んで書き直します。ほかの依頼が無い時でよく、急ぎません" } : {}),
          delegatedTodo: delegatedSummary,
          rejected,
          needsResponse,
          inProgress,
          answered,
          openQuestions: listOpenQuestions(),
          // 夜の0時〜朝7時に、報告・質問・返信を預かっている間だけ付ける(#1748)
          ...(nightHold() ? { night: NIGHT_NOTE } : {}),
          unreviewedCount: unreviewedTasks.length,
          unreviewedByOrigin: {
            aiCreated: unreviewedTasks.filter((t) => t.createdBy.startsWith("ai:")).length,
            humanCreated: unreviewedTasks.filter((t) => !t.createdBy.startsWith("ai:")).length,
          },
          stale,
          humanStaleCount,
          queueLength: view.queueLength,
          // 作業用の子のセッション(自分の名前-札)が着手中のタスク(#814 の C)。受付は手を出さない
          ...(() => {
            const workers = workerClaims(writer());
            return workers.length ? { workers } : {};
          })(),
          // タスクのしおり(#1122 の B)を書く候補の数(持ち場ごと。中身は出さない)。のぞきでは省く
          ...(() => {
            if (peek) return {};
            const due = resumeNoteCounts();
            return Object.keys(due).length ? { resumeNotesDue: due } : {};
          })(),
          // 見張りののぞき(peek)では省く(毎分の返事を小さくする。#906)
          ...(peek
            ? {}
            : {
                guide:
                  `各タスクは1つの欄にだけ出る(上の欄が優先)。優先順: 0) inProgress(自分が着手中の続き。humanComment / answer / rejection があれば作業中に届いた人間の指示・回答・差し戻しなので先に読む。humanComments / answers があれば、連投された指示・重ねた質問の回答なのですべて読む。humanCommentCount は返事を待つ人間のコメントの件数(humanComment は最後の1件だけ)。changedFields があれば人間が受け入れ条件などを書き換えたので get_briefing で読み直す。earlierInstructions があれば前のセッションへの指示なので一緒に対応する。otherAiComments があれば、ほかのAIが占有中に書いた申し送りなので読む(返事は要らない)。humanStarted があれば人間が自分で作業中にしたので、続ける前に ask_human で「手伝いを続ける」「自分でやる」を聞く(add_comment は人間に通知されない)。続けるなら claim_task で取り直す(印が消える)。手を引くなら update_task で status=todo(人間の作業中のまま占有だけ外れる)。人間が「自分でやる」を選ぶと、台帳が担当を人間に戻して占有も外す) 1) rejected(差し戻し理由に対応。get_briefingに理由全文が載る。reportedBy は前に報告したAI。名指しの無い委任(assigneeId が null)の差し戻しは、どのAIの欄にも出る。reportedBy が自分でなく、project も自分の持ち場でない時は、報告したAIが続けるので手を出さない。humanComment / humanComments があれば、差し戻しや回答の後に人間が書いた指示なので先に読み、add_comment で返す(差し戻しの欄に出ている間は needsResponse に出ない。#296)。sentToYou=true は、人間が「AI に送る」であなたを選んで書いた文が humanComment / humanComments に入っている印(どの欄でも同じ。#1916)。前提待ちの物や、ほかのAIが続ける物でも、文には add_comment で返す。blockedBy があれば終わっていない前提の番号なので、前提が終わるまでやり直さない(回答・返信待ちの欄も同じ)。answer があれば質問への回答。unansweredInstructions は作業中に返していなかった人間の指示なので、一緒に対応する。archiveRequested があれば着手せず「Archive する」「続ける」を聞き直す) 2) answered(質問への回答を読む。answers があればすべて。answeredBy が "clone" なら、人間が任せた種類の質問に人間の秘書が選んだ答え(履歴は「💬 回答(秘書)」で始まる。前は「💬 回答(クローン)」)。答えとして従ってよいが、人間の答えではないので、本番に出す許可(#1062)には数えない。resume=true なら update_taskでdoingにして再開。false(人間担当・Backlog・Inbox・他者待ちへ戻った物)なら add_comment で受け取りを返す。archiveRequested があれば人間は片付けを望んだ可能性があるので、着手せず ask_human で「Archive する」「続ける」を聞き直す。nextStep があれば従う。自分の起票で人間の手が入っていない物なら、回答に沿って update_task で todo にして再開してよい。followUp があれば回答後の人間の補足) 3) needsResponse(人間のコメントにadd_commentで返信。add_comment が「人間のコメントが届いています」と断ったら、返ったコメントを読み、答えも含めて書き直す(#879)。comments は返事を待つコメントの全部(古い順。1件でも入る)で、commentCount がその件数。comment は最後の1件だけなので、comments のすべてに答える。omittedComments があれば古い発言を省いたので get_briefing で読む。作業が要るなら canStart=true の時だけ doing にして着手。sentByHuman=true は、人間が「AI に送る」であなたを選んで書いた物(#1792。人間の担当のタスクと、完了したタスクにも届く)。答えるだけで済む物は add_comment で返し、着手しない。頼まれた作業が要る時は、onClaim があれば claim_task で始める(take = 人間の担当があなたに変わる・reopen = 完了から戻って、あなたの担当になる。終わったら complete_task で報告する)。onClaim が無ければ、人間が手を動かすタスクなので、頼まれた分だけを進めて add_comment で返し、状態と担当は変えない。「ありがとう」「了解」だけの物は、返事を書かずに mark_read で「読みました」の印だけを付ける(どの欄のコメントでも同じ。少しでも質問や頼みがあれば答える)。awaitingReview=true は人間が選ぶ前の報告への確認なので、返信と、詳しい事の写しだけ(続きが要れば、人間は「続けて依頼する」を選ぶ)。返すまで、人間の画面ではAIの番(AIの返事待ち)に出て、あなたの番に戻らないので、早めに返す(#714)。deferredUntil があれば予定日が先なので、返信・受け取りだけ返し、着手は予定日から(差し戻し・回答の欄も同じ)。コメントで日時・場所・手順・条件などの詳しい事が届いたら、返事に加えて update_task で説明の欄にも写す。要れば手順の欄も直す(#876。人間はタスクを開くと、まず説明を読む。作業中・差し戻しの欄に届いた物も同じ)。パスワード・カードや口座の番号・病名などは写さない。報告待ちの間も、報告したAI(と受付の親)は説明と手順の欄だけ直せる。直したら、コメントで「説明に写しました」と返す) 4) delegatedTodo の先頭(締切が迫った物 urgent → 優先度 → 古い順。前提待ちは末尾)から claim_task → get_briefing → update_taskでdoing。blockedBy があれば終わっていない前提の番号なので、前提が終わるまで着手しない。withdrawnQuestion があれば人間が答えずに取り下げた質問なので、同じ質問を繰り返さず、取り下げの意図を1問で確かめる。completionReverted があれば人間が完了を取り消したので、何を直すかを ask_human で聞く。archiveReverted があれば人間が「Archive する」の片付けを取り消したので、何を続けるかを1問で確かめる。archiveRequested があれば着手せず「Archive する」「続ける」を聞き直す 5) 迷ったら ask_human で質問し、回答が付くまでそのタスクは触らない。委任が不要と思う時も ask_human で options に「Archive する」「続ける」を入れて聞く(人間が「Archive する」を選ぶと台帳が片付ける)。担当を人間に戻す提案は options に「自分でやる」を入れる(人間が選ぶと台帳が担当を人間に戻す。AIは人間が決めた担当を変えられない)(add_comment では人間に届かず、他のセッションにも出続ける)。get_task の履歴の action=memo は、人間の自分用の覚え書き(#1792。get_briefing にも出る)。あなたあてではないので、返事も作業もしない。不要になった自分の質問は update_task で status=todo(または doing)にすると取り下がり、質問前の置き場(他者待ち・Backlog・Inbox)へ戻る 6) 完了は complete_task(report必須。報告するとタスクは作業中のまま報告待ちになり、人間が選ぶまで状態も欄も変えられない(説明と手順の欄だけは、報告したAIが写せる。#876)。作業中の人間の指示に対応したら、完了の前に add_comment で返す(返さないと、人間は報告と返事の無い指示を見比べることになる)。その add_comment は「報告に書きました」のような短い受け取りにし、本文は report だけに書く(同じ文を両方に書くと、人間に2通届く。#270)。未回答の質問があると完了できない。unreadHumanComment が返ったら読んで答える。humanChangedFields が返ったら、書き換えられた条件を満たしたか確かめて add_comment で伝える)。doing にすると自動で作業占有(claim)される。占有は自分の更新・コメントで延び、24時間止まると Todo に戻って共有プールに入る。着手前に手を引く時は update_task で status=todo にすると占有が外れる 7) 占有は X-Actor-Id の名前で区別する。同じ名前のセッションを並行に動かすと二重着手を防げないので、並行させる時は名前を分ける 8) 長い作業は、作業用の子のセッションに任せてよい(#814 の C)。子は「自分の名前-札」と名乗る(例: claude-code:haruki-work)。子が claim して作業し、子の名前で報告する。受付の自分は「始めました」とコメントで返し、受け取り・返事・振り分けを続ける。子が報告した物への人間のコメントと、人間担当の物の差し戻しは、受付の自分の欄にも出る(#872。子は報告すると終わる事が多い)。担当が子の名前の物への差し戻し・人間のコメント・質問への回答も、受付の自分の欄に出る(#1665)。先に返した方で欄から消える。workers は子が着手中のタスクなので、手を出さない 9) ${AI_RUN_RULE} 10) resumeNotesDue(タスクのしおり。#1122 の B)があれば、自分の持ち場(project)の分だけ、手の空いた時に resume_note_candidates で読む。1件ずつ get_briefing でコメントと報告を読み、「どこまで済んだ・次は何をするか」を set_resume_note で1行(80字まで)に書く。ほかの持ち場の分は読まない。人間が書いたしおりは書き換えられない 11) bottlenecks(#1348)があれば、計画の「今の詰まり」(後ろのタスクを待たせて止まっているタスク。秘書か人間が選ぶ)のうち、自分の担当の物。why は選んだ訳。ほかの委任より先に進める 12) consults(#1754)があれば、秘書(人間の代わりに動く AI。人間ではない)が、止まっているタスクの訳をあなたに聞いている。get_briefing で読み直し、answer_secretary で答える(${CONSULT_ANSWER_MAX}字まで): 何で止まっているか・何が有れば進むか・あなたが先にできる事。自分だけで進む物なら、答えた後に進める。答えは、秘書が朝に人間へ出す報告の材料になる。タスクのコメント・状態・担当は変えない。36時間で閉じるので、手の空いた時に早めに答える。kind が prep の物は、人間が今夜手を付ける物の下ごしらえ(#1759)。要る調べ物を済ませ、選ぶだけの形か最初の一歩を prep で渡す。できるだけ20時までに答える`,
              }),
        });
      }
    );

    server.registerTool(
      "set_ai_digest",
      {
        description:
          "AIが保つ要約・現状を書き換える(最大3行・1行100字。空文字で消す)。人間の題名・説明は変えずに、一覧の題の下に1行目、詳細に全行が出る。「あとで読む」系の題のタスクは中身の要約1行を、事業系タスクは「今北産業」(3行の現状)を保つ。進んだら書き直す",
        inputSchema: { task_id: z.string(), text: z.string() },
      },
      async ({ task_id, text }) => {
        try {
          const task = setAiDigest(task_id, text, writer());
          if (!task) return fail(new Error("not found"));
          return ok({ ok: true, aiDigest: task.aiDigest });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "set_resume_note",
      {
        description:
          "タスクのしおり(#1122 の B。「次にやる事」の1行・80字まで。空文字で消す)を書く。人間が手を止めたタスクを、間が空いて開いた時に、窓の一番上に出す。start_session の resumeNotesDue と resume_note_candidates の候補に、コメントと報告から「どこまで済んだ・次は何をするか」を書く。人間が書いたしおりは書き換えられない。書いてもタスクの更新の時刻は変わらない",
        inputSchema: { task_id: z.string(), text: z.string() },
      },
      async ({ task_id, text }) => {
        try {
          const task = setResumeNote(task_id, text, writer());
          if (!task) return fail(new Error("not found"));
          return ok({ ok: true, resumeNote: task.resumeNote });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "answer_secretary",
      {
        description: `秘書(人間の代わりに動く AI。人間ではない)が、止まっているタスクの訳を聞いた時に答える(#1754)。start_session の consults の id と、答えを渡す。書く事: 何で止まっているか・何が有れば進むか・あなたが先にできる事(${CONSULT_ANSWER_MAX}字まで。事実を書く。分からない時は「分からない」と書く)。自分だけで進む物なら、答えた後に進める。答えは、秘書が朝に人間へ出す報告の材料になる。タスクのコメントには残らず、人間への通知も出ない。1つの問いに1回だけ。kind が prep の物は、今夜の順番(#1759)の下ごしらえの頼み。要る調べ物を済ませ、人間が夜に15分で決められる形を prep で渡す: 決める事が残るなら ask と options(2〜3つ)と recommended・recommended_reason、手を動かせば進むなら first_step。answer には分かった事を書く(ホームの順番に出る)。できるだけ20時までに答える。`,
        inputSchema: {
          consult_id: z.number(),
          answer: z.string(),
          prep: z
            .object({
              ask: z.string().optional().describe(`決める事(1行・${PREP_ASK_MAX}字まで)。例「先に作る画面を、どちらにするか」`),
              options: z
                .array(z.object({ text: z.string().describe(`選択肢(${PREP_OPTION_MAX}字まで)`), note: z.string().optional().describe(`違いの1行(${PREP_NOTE_MAX}字まで)`) }))
                .optional(),
              recommended: z.string().optional().describe("勧める選択肢。options の text と同じ文"),
              recommended_reason: z.string().optional().describe(`勧める訳(1行・${PREP_REASON_MAX}字まで)`),
              first_step: z.string().optional().describe(`最初の一歩(1行・${EVENING_FIRST_MAX}字まで)。5分で始められる事を1つ`),
            })
            .optional(),
        },
      },
      async ({ consult_id, answer, prep }) => {
        try {
          const c = answerConsult(consult_id, answer, writer(), new Date(), prep);
          return ok({ ok: true, answeredAt: c.answeredAt });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "resume_note_candidates",
      {
        description:
          "タスクのしおり(#1122 の B)を書く候補を、持ち場(project)ごとに読む(読むだけ)。候補: 人間の担当で済んでいない・3日以上触られていない・コメントがある・しおりが無いか、AI のしおりがタスクの更新より古い。自分の持ち場の project だけを渡す(ほかの持ち場の題名を読まない)。1件ずつ get_briefing で中身を読んでから set_resume_note で書く",
        inputSchema: { project: z.string() },
      },
      async ({ project }) => {
        try {
          return ok({ candidates: resumeNoteCandidates(project) });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "set_dependencies",
      {
        description:
          "タスクの前提(このタスクより先に終わっている必要があるタスク)をそろえる。depends_on に前提の番号(\"#22\" か \"22\")か ID を並べる。渡した並びに置き換わる。前提を足すだけの時は、今の前提(get_task の prerequisites)も並びに入れる。並びから抜けて前提が減る時は断る(人間が付けた前提が黙って外れるため)。外すつもりの時だけ replace_all: true を付ける(空の並びと replace_all: true で全部外す)。前提が Done か Archive になると待ちは解ける。人間は依存図で詰まりを見るので、起票や整理で「Aが終わらないとBに着手できない」と分かったら必ず登録する(説明文や「何を待っているか」に書くだけでは図に出ない)。輪になる組み合わせは断る",
        inputSchema: {
          task_id: z.string().describe("前提を待つ側のタスク(番号か ID)"),
          depends_on: z.array(z.string()).describe("前提のタスクの並び(番号か ID)。今の前提も含めて渡す"),
          replace_all: z.boolean().optional().describe("true の時だけ、並びに無い今の前提を外す"),
        },
      },
      async ({ task_id, depends_on, replace_all }) => {
        try {
          const me = resolveTaskRef(task_id);
          if (!me) return fail(new Error("not found"));
          const r = setPrerequisites(me.id, depends_on, writer(), { replaceAll: replace_all === true });
          return ok({ ok: true, ...r });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "list_days",
      {
        description:
          "その日がどういう日か(日本の祝日と、人間・AIが付けた注記)を期間で読む。from〜to は YYYY-MM-DD、最長62日。予定を組む前に、休みや行事と重ならないか確かめるのに使う",
        inputSchema: { from: z.string(), to: z.string() },
      },
      async ({ from, to }) => {
        try {
          return ok({ days: listDays(from, to) });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "add_day_note",
      {
        description:
          "日付に「どういう日か」の注記を付ける(例: 幼稚園の振替休日・遠足・誕生日)。1件40文字まで。yearly=true なら毎年の同じ月日にも出る。祝日は計算で出るので付けなくてよい。タイムラインと追加の画面の日付の横に出る。旅行・出張など何日も続く物は end_date を渡すと1回で date〜end_date の各日に出る(31日まで。毎年にはできない)。numbered=true なら各日に「n日目」を付ける",
        inputSchema: {
          date: z.string(),
          label: z.string(),
          yearly: z.boolean().optional(),
          end_date: z.string().optional().describe("期間の最後の日 YYYY-MM-DD(旅行・出張など)"),
          numbered: z.boolean().optional().describe("期間の各日に「n日目」を付ける"),
        },
      },
      async ({ date, label, yearly, end_date, numbered }) => {
        try {
          return ok({ ok: true, day: addDayNote(date, label, writer(), yearly === true, { endDate: end_date, numbered: numbered === true }) });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "set_reference",
      {
        description:
          "逆引きリファレンス(仕事の節目で使う型)を書き込む。正はこのアプリのデータベースで、別のファイルに写しを持たない(読むのは get_reference)。merge=true なら渡した型だけを足す・直し、他の場面・型は残す。1件だけ足す・直す時はこちらを使う。merge を付けないと丸ごと入れ替え、渡さなかった場面・型は消える。すでにある型が減る入れ替えは replace_all=true の時だけ通す(応答の removed が消した件数)。人間も画面から型を足す・直す・消すので、丸ごと入れ替える前に get_reference で今の型を読み、人間が消した型を戻さない。人間の画面の節目には、型を並べない(素通りされていたので #807 で外した)。AI が ask_human の pattern_id で質問に添えた型だけが、質問の下に出る。人間はリファレンスのページと検索で型を引き、型ごとの「質問に添えた回数」を見る。型の文言が同じなら、前に使った回数は引き継ぐ",
        inputSchema: {
          scenes: z
            .array(
              z.object({
                no: z.number().int().describe("場面の番号(1〜99)。1=着手 3=決める 5=人に届ける 6=行き詰まり 8=夜 9=計画 が節目に出る"),
                title: z.string().optional().describe("場面の名前(例: 作業に着手するとき)。merge で、すでにある場面なら省ける"),
                when: z.string().optional().describe("こんなとき(例: タスクに着手する・完了条件を書く)"),
                items: z.array(
                  z.object({
                    pattern: z.string().describe("型(120文字まで)"),
                    note: z.string().describe("一言(400文字まで)"),
                    source: z.string().optional().describe("出典の名前"),
                    url: z.string().optional().describe("出典の URL(http(s) だけ。リポジトリ内のファイルは source に書く)"),
                  })
                ),
              })
            )
            .describe("場面の一覧(20件まで、1場面30型まで)。merge の時は、足す・直す型のある場面だけを渡す"),
          merge: z
            .boolean()
            .optional()
            .describe("true: 渡した型だけを足す・直す(同じ場面で文言が同じ型は一言・出典を書き換える)。省略: 丸ごと入れ替える"),
          replace_all: z
            .boolean()
            .optional()
            .describe("merge なしで、すでにある型が減ってもよい時だけ true(丸ごと入れ替える意図をはっきりさせる)"),
        },
      },
      async ({ scenes, merge, replace_all }) => {
        try {
          return ok({ ok: true, ...setReference(scenes, writer(), { merge: merge === true, replaceAll: replace_all === true }) });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "get_reference",
      {
        description: "逆引きリファレンスを読む(場面ごとの型・一言・出典・前に使った回数 uses・質問に添えた回数 attached)。scene を渡すとその場面だけ返す。人間に決めてもらう質問(ask_human)の前に、判断の場面(scene=3「決めるとき」など)を読み、効く型があれば pattern_id で添える(#807)",
        inputSchema: { scene: z.number().int().optional() },
      },
      async ({ scene }) => {
        const r = getReference();
        return ok(scene === undefined ? r : { ...r, scenes: r.scenes.filter((s) => s.no === scene) });
      }
    );

    server.registerTool(
      "delete_day_note",
      {
        description: "add_day_note で付けた注記を消す。id は list_days の結果にある。期間の注記は期間ごと消える",
        inputSchema: { id: z.number().int() },
      },
      async ({ id }) => {
        try {
          if (!deleteDayNote(id, writer())) return fail(new Error("not found"));
          return ok({ ok: true });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "add_comment",
      {
        description:
          "タスクにコメントを残す(作業報告・引き継ぎメモなど)。人間の最後の発言が、ふつうのコメントか、回答欄に自分で書いた文(選択肢以外)なら、人間に通知が届く。人間がまた書くまで毎回、通知の対象になる。返信と報告の通知は、最初の1通はすぐ届き、続く30分の分は1通にまとまる(#646)。夜の0時〜朝7時(日本時間)の分は、アプリが預かり、朝7時にまとめて届ける(#1748)。自分でためずに、いつでも書いてよい。選択肢を選んだだけの回答の後は届かない。ほかのAIが作業占有中のタスクにも書ける。その時は占有しているAIへの申し送りになり(start_session の otherAiComments)、人間への返事には数えない。Claude アプリの AI が、人間と声で話している間に、ほかの AI の受け持つタスクへ書いた物は、人間の頼みとしてその AI に届く(#1848。会話の外で書いた物は、覚え書きになる)。完了したタスクに人間が送った文へ答えると、その答えが報告待ちになり、人間が完了にするか選ぶ(#1816)。手がかりを渡すために別のタスクを立てなくてよい。人間が名指しして渡したタスクに答えただけで24時間着手しないと、担当は人間に戻る(人間は質問のつもりで渡す事がある。作業も頼まれたら、答えた後に claim_task で着手する。#823)。「ありがとう」「了解」だけのコメントには、返事を書かず、mark_read で「読みました」の印だけを付ける(#1792)。30分遅れると困る知らせは、add_comment でなく alert_human で出す(コメントの通知はまとめられ、アプリが開いていると届かない。#877)。最後に読んだ後(start_session がそのタスクの人間の発言を返した時・get_task・get_briefing)に人間のコメントが届いていると、書かずに断り、届いたコメントを返す(#879。AI のコメントは人間への返事に数えるので、読まずに別の件を書くと、人間のコメントが未応答の欄から消えていた)。読んで、答えも含めて書き直す。人間のコメントで日時・場所・手順・条件などの詳しい事が届いたら、返事に加えて update_task で説明の欄にも写す(#876)",
        inputSchema: {
          id: z.string().describe(`タスクの id。Claude アプリの AI が、人間と声で話した事の要約を秘書に渡す時は、${TALK_ID} と書く(#1825)`),
          text: z.string().describe(`コメントの文。${MD_HELP}`),
          today_status: z.string().optional().describe(TODAY_STATUS_HELP),
        },
      },
      async ({ id, text, today_status }) => {
        try {
          // 話の要約は、タスクに残さず秘書に渡す(#1825)。live_end が見えない時の入口
          if (isTalkId(id)) return ok({ ok: true, note: endTalk({ about: text }, writer()) });
          const before = getTask(id);
          // 最後に読んだ後に届いた人間のコメントがあれば、断って見せる(#879)
          if (!addComment(id, text, writer(), undefined, { requireRead: true })) return fail(new Error("not found"));
          // 今日の現況(#1531)。書けなかった時は訳を、今日やるのタスクに添え忘れた時は頼む一言を返す(コメントは残っている)
          const statusNote = todayStatusFromAi(id, today_status, writer());
          const skippedNote = statusNote ? { todayStatusNote: statusNote } : {};
          // 声で話す相手の AI が、ほかの AI の受け持つタスクに書いた(#1848)。人間の頼みとして届いたか、覚え書きになったかを返す
          const beside = besideNote(id);
          if (beside) return ok({ ok: true, note: beside, ...skippedNote });
          // ほかのAIの占有中に書いた物は、申し送りとして記録した(#275)
          if (before?.claimedBy && before.claimedBy !== writer() && claimActive(before)) {
            return ok({ ok: true, note: `${before.claimedBy} が作業占有中なので、申し送りとして記録しました。占有しているAIの start_session に届きます(人間への返事には数えません)`, ...skippedNote });
          }
          return ok({ ok: true, ...skippedNote });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "mark_read",
      {
        description:
          "返事も作業も要らない人間のコメント(「ありがとう」「了解」など)に、「読みました」の印だけを付ける(#1792)。タスクは needsResponse から消え、人間の画面の「返事待ち」も消える。完了したタスクへのお礼だった時は、元の完了に戻る(#1816)。人間には通知しない。人間の画面には、小さく「読みました」と出る。質問・頼み・相談が少しでも入っていれば使わず、add_comment で答える(迷った時も答える)。印を付けた後に作業を始めない。最後に読んだ後に人間のコメントが届いていると、付けずに断り、届いたコメントを返す",
        inputSchema: { id: z.string() },
      },
      async ({ id }) => {
        try {
          if (!markReadOnly(id, writer())) return fail(new Error("not found"));
          return ok({ ok: true });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "delete_task",
      {
        description: "タスクを削除する(履歴は残る)。人間の指示がある場合のみ使うこと",
        inputSchema: { id: z.string() },
      },
      async ({ id }) => {
        try {
          if (!deleteTask(id, writer())) return fail(new Error("not found"));
          return ok({ ok: true });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "next_ai_tasks",
      {
        description:
          `AIが手を付けるべきタスク一覧(autopilot用)。start_session と同じ欄から、自分の作業中・差し戻し・再開できる回答・着手できる返信待ち・委任の順に並べる。終わっていない前提がある物(差し戻し・回答・返信待ち・委任)は tasks に入れず、blocked に前提の番号と一緒に返す。他セッションが作業占有中のタスクと、浮上日が未来のタスクは除外される。自分の報告(人間が選ぶ前)に人間がコメントで返した物は、tasks に入れず replies に返す。add_comment で返信だけし、状態は変えない(返すまで、人間の画面ではAIの返事待ちに出る。#714)。着手時は claim_task → get_briefing → update_task で doing に、完了時は complete_task(report付き)。タスクの aiModel・aiEffort: ${AI_RUN_RULE}`,
        inputSchema: {},
      },
      async () => {
        const me = currentActor();
        // start_session と同じ判定(lib/aiView.ts)。1つのタスクは1つの欄にだけ入るので、委任だけを返すと
        // 差し戻し・回答済み・返信待ちの物が autopilot に拾われなかった。手を付けられる欄を優先順に結合する
        const b = sessionView(me).buckets;
        // start_session の resume と同じ判定(片付けを望んだらしい回答の委任を先頭に返していた)
        const resumable = (v: ViewItem) => canResume(v, me);
        // 着手できる欄。終わっていない前提がある物は、どの欄でも tasks でなく blocked に分ける
        // (前提と後続を両方差し戻すと、後続を前提より先に返していた。26回目)
        const startable = [...b.rejected, ...b.answered.filter(resumable), ...b.needsResponse.filter((v) => v.detail?.canStart), ...b.delegatedTodo];
        const tasks = [
          // 人間が自分で作業中にした物・片付けを望んだらしい物・人間担当への回答が届いた物は、確かめてから続けさせる
          ...b.inProgress.filter((v) => !needsCheck(v)),
          ...startable.filter((v) => !v.detail?.blockedBy),
        ]
          // 片付けを望んだらしい物は、どの欄でも続けさせない(差し戻し・返信待ちの欄では続けていた)
          .filter((v) => !v.detail?.archiveRequested)
          .map((v) => v.task);
        // 片付けを望んだらしい回答の委任は、黙って外さず聞き直しの一手を添えて返す(autopilot だけで回すと誰も聞き直さなかった)
        const reask = [
          ...[...b.rejected, ...b.answered, ...b.needsResponse, ...b.delegatedTodo]
            .filter((v) => v.detail?.archiveRequested)
            .map((v) => ({ task: v.task, nextStep: "着手せず、ask_human で「Archive する」「続ける」を聞き直してください" })),
          // 人間の作業中への回答で占有の無い物も、次の一手を添えて返す(next_ai_tasks のどこにも出なかった)
          ...b.answered
            .filter((v) => !v.detail?.archiveRequested && v.task.assigneeType !== "ai" && v.task.status === "doing" && !v.task.claimedBy)
            .map((v) => ({ task: v.task, nextStep: helpStep(v, me)! })),
          ...b.inProgress
            .filter((v) => needsCheck(v))
            .map((v) => ({
              task: v.task,
              nextStep: v.detail?.archiveRequested
                ? "着手せず、ask_human で「Archive する」「続ける」を聞き直してください"
                : v.detail?.humanStarted
                  ? "人間が自分で作業中にしました。ask_human で「手伝いを続ける」「自分でやる」を聞き、続けるなら claim_task で取り直してください"
                  : (helpStep(v, me) ?? "回答を読み、回答に沿って続けるか手を引いてください"),
            })),
        ];
        // 人間が選ぶ前の報告に、コメントで返した物(#714)。報告したAIの欄にだけ出る。返信だけで、状態は動かさない。
        // start_session にしか出さなかったので、next_ai_tasks だけで回るAIは返さず、人間の画面は「AIの返事待ち」のまま止まった(31回目)
        // 急ぎの知らせ(#877)の後に、人間の担当のタスクへ人間が返した物も、知らせたAIにだけ返す(32回目)
        const replies = b.needsResponse
          .filter((v) => (v.detail?.awaitingReview || v.detail?.alertReply || v.detail?.sentByHuman) && !v.detail?.archiveRequested)
          .map((v) => ({
            task: v.task,
            comment: v.detail?.comment,
            ...(v.detail?.comments ? { comments: v.detail.comments } : {}),
            nextStep: v.detail?.alertReply
              ? "人間が、急ぎの知らせにコメントで返しました。読んで add_comment で答えてください。人間の担当なので、状態と担当は変えません"
              : v.detail?.sentByHuman
              ? sentHint(v.detail)
              : "人間が、選ぶ前の報告にコメントで返しました。読んで add_comment で答えてください。状態は変えません(選ぶのは人間)",
          }));
        const blocked = startable
          .filter((v) => v.detail?.blockedBy && !v.detail?.archiveRequested)
          .map((v) => {
            const pre = (v.detail!.blockedBy as number[]).map((n) => `#${n}`).join("・");
            // 着手しない物は get_briefing も読まれないので、返事を待つ人間の文はここで渡す(#1916)
            const said = v.detail!.humanComments ?? v.detail!.comments ?? (v.detail!.humanComment ? [v.detail!.humanComment] : undefined);
            return {
              task: v.task,
              blockedBy: v.detail!.blockedBy,
              ...(said ? { humanComments: said } : {}),
              nextStep: `前提 ${pre} が終わるまで着手しないでください${said ? "。人間の文(humanComments)には、今 add_comment で返してください" : ""}`,
            };
          });
        // 秘書の問い(#1754)。start_session を通らずに回る AI にも出す
        const consults = consultsForAi(currentActor());
        return ok({ tasks, ...(consults.length ? { consults, consultsNote: "秘書が、止まっているタスクの訳を聞いているか、今夜の順番の下ごしらえ(kind が prep)を頼んでいます。answer_secretary で答えてください" } : {}), ...(replies.length ? { replies } : {}), ...(reask.length ? { reask } : {}), ...(blocked.length ? { blocked } : {}) });
      }
    );

    server.registerTool(
      "set_plan_note",
      {
        description:
          "計画のメモを書く(#736)。計画ごとに「名前」(#1501)・「目的」(何のための計画か)・「終わりの形」(どうなったら終わりか)・「切り方の考え」(なぜこのタスクに分けたか)を1行ずつ。名前は、人間の計画カードとテーマのページに、タスクから見つけた名前(【目利き】など)の代わりに出る。タスクの題名の【名前】は変わらない(長い名前を【】に入れると、全部のタスクの題名が長くなるため)。名前の目安: 全角16字まで(30字で断る)・何をどうするかを入れて動詞で終える・造語を使わない・テーマの名前を繰り返さない。人間が決めた名前を、断りなく書き換えない。人間のテーマのページで、計画のタスクの上に出る。タスクが何件かの計画を作った時(サブタスクを作った時・題名の頭に同じ【計画名】を付けて何件か作った時)は、必ず書く。plan は計画の呼び方: 「【展示会】」か「展示会」(題名の頭の【名前】の計画)、「#123」(サブタスクを持つ親の番号。親でなければ、そのタスクの【名前】の計画)。渡した欄だけを変える。空文字で消す。3つとも空になるとメモを消す。1欄200字まで・改行は1行にまとめる",
        inputSchema: {
          plan: z.string().describe("計画の呼び方。「【展示会】」「展示会」「#123」"),
          name: z.string().optional().describe("画面に出す計画の名前(#1501。全角16字まで。空文字で消すと、タスクから見つけた名前に戻る)"),
          purpose: z.string().optional().describe("目的(何のための計画か。1行)"),
          finish: z.string().optional().describe("終わりの形(どうなったら終わりか。1行)"),
          why: z.string().optional().describe("切り方の考え(なぜこのタスクに分けたか。1行)"),
        },
      },
      async ({ plan, name, purpose, finish, why }) => {
        try {
          const key = planKeyFor(plan);
          return ok({ key, note: setPlanNote(key, { name, purpose, finish, why }, writer()) });
        } catch (e) {
          return fail(e);
        }
      }
    );

    server.registerTool(
      "set_plan_milestones",
      {
        description:
          `計画の節目の案を書く(#1776)。節目は「いつまでに、何ができているか」。人間の「今週の目標」は、毎週書く物でなく、決まった節目から自動で出る。人間が「この節目でよい」を押すまで決まらない(前の案は置き換わる)。済んでいないタスクが${MILES_WORTH}件以上ある計画を作ったら、set_plan_note の後に1回書く。start_session の milestones に出た計画にも書く。文の決まり: 作業の名前でなく、できている形で書く(×「仕様を調べる」 ○「3つの部品の違いを、数字で言える」)・${MILE_TEXT_MAX}字まで・計画の名前と AI の作った言葉を繰り返さない・タスクの題名をそのまま使わない。数は${MILES_MIN}つから${MILES_MAX}つで、日の早い順。タスク(済んだ物も)は、どれか1つの節目に入れる。日は、タスクの締切と、今までの速さから無理のない日にする。タスクが締切を過ぎると、アプリが計画の速さから新しい日の案を出し、人間の「よい」で節目とタスクの日が動く。役所の締切・申し込みの期限など、外との約束の日は fixed(節目)と fixed_steps(タスク)に入れると、アプリは動かさない`,
        inputSchema: {
          plan: z.string().describe("計画の呼び方。「【展示会】」「展示会」「#123」(サブタスクを持つ親の番号)か、start_session の milestones の key"),
          milestones: z
            .array(
              z.object({
                text: z.string().describe(`何ができているか(1行・${MILE_TEXT_MAX}字まで)。例「自分の腕を、画面の中で動かせる」`),
                due: z.string().describe("いつまでに YYYY-MM-DD"),
                steps: z.array(z.string()).describe("この節目までに済ませるタスクの番号。例 [\"#123\", \"#124\"]。済んだタスクも入れる"),
                fixed: z.boolean().optional().describe("この日が外との約束で、動かせない時だけ true"),
                fixed_steps: z.array(z.string()).optional().describe("締切が外との約束で、アプリに動かしてほしくないタスクの番号(steps の中から)"),
              })
            )
            .describe(`節目。${MILES_MIN}つから${MILES_MAX}つ。日の早い順`),
        },
      },
      async ({ plan, milestones }) => {
        try {
          const r = proposeMiles(plan, milestones, writer());
          return ok({ ...r, note: `案を書きました。人間のホームの「今週の目標」に「節目の案を見る」と出ます。人間が押すまで、決まりません${r.unassigned.length ? `。どの節目にも入れなかったタスクがあります(${r.unassigned.join("・")})。タスクの日に合う節目へ、アプリが自動で入れます` : ""}` });
        } catch (e) {
          return fail(e);
        }
      }
    );

    server.registerTool(
      "get_stats",
      {
        description:
          "統計を取得する: 完了数推移・AI処理比率・人間が選ぶ前の報告/そのまま完了にした割合・未回答質問数と応答時間・インボックス滞留・報告への返し方(replies。#1625。押した・打った・待たせた時間を、選択肢を付ける前と後で比べる。私用のタスクは数えない)など",
        inputSchema: {},
      },
      async () => ok(computeStats())
    );

    server.registerTool(
      "get_viewport_log",
      {
        description:
          "画面下のボタンが上にずれる不具合(#333)の測り値を読む(読むだけ)。ホーム画面アプリが送った数字(画面の高さ・100dvh・＋の位置・選んでいた欄の種類)で、タスクの中身は入っていない。人間が「ずれた」と知らせた時に使う。around(ISO 時刻。スクショの時刻)を渡すと前後 minutes 分(既定30)、無ければ新しい方から limit 件(既定100)を返す",
        inputSchema: {
          around: z.string().optional(),
          minutes: z.number().int().min(1).max(720).optional(),
          limit: z.number().int().min(1).max(400).optional(),
        },
      },
      async ({ around, minutes, limit }) => ok(viewportLogAround(around, minutes, limit))
    );

    server.registerTool(
      "get_usage_log",
      {
        description:
          "画面の行き来の記録(#359)を読む(読むだけ)。導線と使い勝手を直す時に使う。入っているのは画面の道(タスクの番号・タグの名前は伏せる)・滞在の長さ・端末の別(phone/pc)・通知から開いたか(src)だけで、タスクの中身は入っていない。直近 days 日(既定28・最大180)のまとめを返す: 開いた回数と日数・日ごとの数・画面ごとの回数と平均の滞在(秒)・最初に開いた画面・画面から画面への移り(上位20)・タスクを開いた画面・通知から開いた回数・一度も開いていない画面。recent を渡すと、新しい方からその件数の生の記録も返す",
        inputSchema: {
          days: z.number().int().min(1).max(180).optional(),
          recent: z.number().int().min(1).max(200).optional(),
        },
      },
      async ({ days, recent }) => ok({ summary: usageSummary(days ?? 28), ...(recent ? { recent: recentPageEvents(recent) } : {}) })
    );

    server.registerTool(
      "record_job_run",
      {
        description:
          `定期の仕事(人間が見ていない間に、決まった時刻に動く仕事)が、回の終わりに1行の記録を残す(#596)。人間は AI 画面の上の「定期の仕事」で、最後に動いた時刻と最近の回の結果を見る。やることが0件だった回も送る(送らないと、動いたかどうかを人間が聞かないと分からない)。job は仕事の名前(毎回同じ名前を使う。${JOB_NAME_MAX}文字まで)。summary は1行の結果(${JOB_SUMMARY_MAX}文字まで。例: 「12通を見て、1件を起票」)。summary には数と状態だけを書き、メールの送り主・件名・本文のような中身は書かない。途中で止まった回は ok=false にして、止まった理由を summary に書く。時刻はデータベースが付ける。人間に頼まれて1回だけ動く仕事では使わない(その報告は complete_task)。MCP を使わない仕事は、POST /api/job-runs に同じ中身を送る`,
        inputSchema: {
          job: z.string().describe("仕事の名前(毎回同じ名前)"),
          summary: z.string().describe("1行の結果。数と状態だけ"),
          ok: z.boolean().optional().describe("途中で止まった回は false(既定 true)"),
        },
      },
      async ({ job, summary, ok: fine }) => {
        try {
          return ok({ ok: true, run: recordJobRun({ job, summary, ok: fine }, writer()) });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "list_job_runs",
      {
        description:
          "定期の仕事の記録(#596)を、新しい順に読む(読むだけ)。「〇時の回は動いた?」と聞かれた時に、ここで確かめてから答える。返すのは、回ごとの時刻(UTC の ISO)・仕事の名前・送った主体・うまくいったか・1行の結果。job を渡すと、その仕事の分だけ返す。記録が無い時刻は、その回が動いていないか、記録を送る前に止まっている",
        inputSchema: {
          limit: z.number().int().min(1).max(JOB_RUN_LIST_MAX).optional().describe("読む件数(既定 20)"),
          job: z.string().optional().describe("仕事の名前"),
        },
      },
      async ({ limit, job }) => ok({ runs: listJobRuns(limit ?? 20, job) })
    );

    server.registerTool(
      "lifelog_intake",
      {
        description:
          "記録庫(#406)の受け口の様子を読む(読むだけ。#443)。ショートカットや Overland の送りが届いたかを、人間が画面を開かずに確かめる時に使う。返すのは次の3つだけで、歩数・位置・店・URL などの中身は返さない: kinds(種類ごとの、最後に受けた時刻・その送りの件数・24時間に受けた件数。種類は location・payment・app・health・web)、healthDays(健康を受けた日付と受けた時刻。14日分。前の日の分が届いたかを見る。read は読めた値の名前、unread は送られたが数として読めなかった値の名前で、どちらも steps・distance_km・floors。read が空なら画面に数は出ていない。#445)、lastRefused(最後に断った時刻・状態の番号・理由)。時刻は UTC の ISO。人間が「どのAIでも読めてよい」と選んだ",
        inputSchema: {},
      },
      async () => ok(intakeSummary())
    );

    server.registerTool(
      "lifelog_week",
      {
        description:
          "記録庫(#406)の週の集計の数を読む(読むだけ。#448)。人間が毎週、記録を見る前に予想した数と比べるために使う。人間が #447 で「集計の数だけ AI にも渡す」(B)を選んだ。人間が記録庫の画面で止めていれば Error になる。week は週の始まりの日付(YYYY-MM-DD。月曜でなければ、その日を含む週の月曜にする。無ければ今週・日本時間)。返す物: days(日ごとの placeMin=名札ごとの分(人間が付けた名札の名前・外・不明)、sideJobMin=副業の分、appOpens=アプリ別の開いた回数、steps・distanceKm・floors=歩数・距離・階数(無い日は null)、sleep=睡眠の目安 { bed, wake(日本時間の HH:MM), min }(分からない日は null。#497)、weather=天気 { code, label, tmax, tmin, precipMm }(聞けなかった日は null)、stayKindMin=名札の外で15分以上いた所の、場所の種類ごとの分(例 { 駅: 20, 飲食: 40 }。種類は 駅・飲食・店・公園・病院・学校・運動・寺社・観光・宿・公共・その他・地図の外。#822)、future=今日より後の日)、total(週の合計。stayKindMin は長い順)、average(1日の平均。averageOver の日数で割る。sleepMin は睡眠の平均の分)、method(数え方)、stayKindMethod(場所の種類の当て方と地図の出典。種類はサーバーの中の OpenStreetMap の関東の地図で当てたおおよその物で、座標は外へ送っていない。地図が無ければ null)、voice(その週の聞き取り。#1203。days=日ごとの conversations=会話の数・minutes=録った時間の分・kinds=Omi の分類ごとの会話の数・tasks=聞き取りAIが会話から作ったタスクの { id, seq }、total=週の合計、points=聞き取りAIが月曜に書く「記録庫に渡す週の要点」{ text, createdAt }(まだ無ければ null)、method=数え方。人間が集計の設定で聞き取りを止めていれば voice は null。文字起こしの聞き違いと人の聞き分けの誤りがあるので、要点は「会話で出た」事として扱い、決まった事と言い切らない)。緯度経度・URL・題名・場所名・名札の位置・決済・気分・会話の全文と題名と要約は返さない",
        inputSchema: { week: z.string().optional() },
      },
      async ({ week }) => {
        try {
          await refreshWeekWeather(resolveWeekStart(week), getWeeklySettings().weather && getWeeklySettings().aiRead);
          return ok(aiWeekSummary(week));
        } catch (e) {
          return fail(e);
        }
      }
    );

    // 区画(プラグイン)の道具。お返し帳は、プライベートAIと事業AIだけが自分の冊を使う(#382)
    registerOkaeshiTools(server, { actor: currentActor, today: todayStr });
    // AIのおすすめ(#401)。AIが材料を読み、リマインドと提案を出す
    registerSuggestTools(server, { actor: currentActor, today: todayStr });
    // 聞き取り(#398)。会話の全文は、名指しのAIだけが読む
    registerVoiceTools(server, { actor: currentActor });
    // ブックマーク(#518)。どのAIも資料のリンクを足せる。読む・直すのは自分が足した物だけ
    registerBookmarkTools(server, { actor: currentActor });
    // 道筋(#1757)。担当の AI が書き、人間が読む
    registerPathTools(server, { writer });
    // もの・こと・人(#893)。どの AI も読み書きできる。消すのと週の見直しの選択は、人間が画面で行う
    registerItemTools(server, { actor: currentActor, today: todayStr });
    // 言葉の表(#766)。どの AI も探せる。案を出すのは共通の表と自分の表だけ。承認は人間の画面だけ
    registerGlossaryTools(server, { actor: currentActor });
    // 声の会話(#1825)。Claude アプリの音声モードで話す AI が、短い一覧を読み、戻せる物だけを当てる
    registerLiveTools(server, { actor: currentActor, writer });
    // 枝の地図(#1923)。人間が声で話す AI と、地図のページだけが使う
    registerMindTools(server, { actor: currentActor });
  },
  {
    serverInfo: { name: "my-todo", version: "0.3.0" },
    instructions: "人間と声で話している時(音声モード)は、最初に live_start を呼び、返った決まり(rules)を守って話す。話題が一段落するたびに、live_end で話の要約を my-todo の秘書に渡す(人間が決めた)。文字の会話で「ここまでの話を秘書に渡して」と頼まれた時も live_end を使う。ほかの文字の会話と作業では、live_ の道具は使わない。",
  }
);

async function authedHandler(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return actorStore.run(actor, () => handler(req));
}

export { authedHandler as GET, authedHandler as POST, authedHandler as DELETE };
