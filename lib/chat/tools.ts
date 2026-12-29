/**
 * 受付のチャット(#1156)で、受付の AI が使える道具。
 *
 * - propose_task: タスクの札を出す。作るのは人間が押した時だけ(受付は作らない)。
 *   説明は必ず書く。同じ題名の札(この話の中)と、終わっていない同じ題名のタスクがあれば断る(#1165)
 *   添えた写真・ファイルから読んだ用事は with_attachments を付け、押した時に、それをタスクに写す(#1177・#1794)
 * - propose_change: タスクを直す札を出す(#1161)。直すのは人間が押した時だけ
 * - propose_estimates: 見積もりをまとめて付ける札を出す(#1245)。付くのは、人間が選んで押した行だけ。
 *   propose_task・propose_change にも見積もり(estimate_min)を1つ添えられる
 * - 札の時刻(#1510): propose_task・propose_change の time に「10:00-11:00」か「10:00」。押すと時間枠が付く(lib/chat/slot.ts)。
 *   欄は1つ(始まりと終わりを分けると、省ける欄が上限の24を超える。#1163)
 * - search_tasks・get_task・get_day: タスクとその日の予定を読むだけ。書き換えない
 *   人間が AI の画面で「あとで」にしまった物(#998)は、印を付けて返す。scope=aside で、しまった物だけを読む(#1226)
 *   見積もりのある物は、行に「見積もり N分」と書く。scope=no_estimate で、見積もりの無い人間の分を読む(#1245)
 * - search_voice・get_voice・get_lifelog・get_kakei・get_trade: タスクの外の物を読むだけ(#1160。lib/chat/reads.ts)
 * - get_skill: 人間が登録した頼み(#1225。lib/chat/skills.ts)の手順を、名前で読む。言い換えで頼まれた時に使う
 * - propose_skill: 頼みの札を出す(#1225)。登録するのは人間が押した時だけ。既にある名前なら、手順を直す札になる
 * - get_mind・propose_note・propose_judgment: 秘書長(#1336)の道具。定義はここに置き(一覧は1つ)、動かすのは lib/chat/chief.ts。
 *   クローンの表(lib/clone/store.ts)を読むため。store はここの題名の比べ方を読むので、ここから読むと輪になる
 * - propose_route・propose_order: 秘書長の振り分けと順番の札(#1348)。動かすのは lib/chat/chief.ts、当てるのは lib/chief/cards.ts
 * - propose_status: 今日の現況(#1531)を書く札。今日やるのタスクだけ。押すと、秘書の名で1行を上書きする(直す札の1つ。kind は update)
 *
 * 道具の一覧は、話の途中で変えない(変えると、前の考えた跡とキャッシュが消える)。並びも名前の順で決める。
 * 一覧を変えた時は、次の話しかけで新しい話にする(lib/chat/turn.ts の promptHash)
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db";
import { getAiAliases } from "../aliases";
import { STATUS_LABEL_JA } from "../labels";
import { listTasks, type Task } from "../tasks";
import { asideItems } from "../aside";
import { isReportPending } from "../transitions";
import {
  ASSIGNEE_KEYS,
  assigneeLabel,
  buildChange,
  CHANGE_STATUSES,
  ESTIMATE_MAX,
  ESTIMATE_MIN,
  ESTIMATE_STEP,
  ESTIMATES_MAX,
  hasEstimate,
  type Assignee,
  type ChangeProposal,
  type ChangeStatus,
  type EstimateItem,
  type ProposalInput,
  type SkillProposal,
} from "./store";
import { checkSkillName, checkSkillSteps, findSkill, listSkills, SKILL_MAX, skillForTool, skillKey } from "./skills";
import { getDay, getKakei, getLifelog, getTrade, getVoice, searchVoice } from "./reads";
import { nowLabel } from "./time";
import { assertEstimateFits, blockText, parseSlot, slotBlock } from "./slot";
import { bottleneckOfTask } from "../chief/bottleneck";
import type { JudgmentCard, NoteCard, OrderCard, RouteCard } from "./store";
import { isTodayOn, todayKey, todayStatusOf, TODAY_STATUS_MAX } from "../todayMarkRules";
import { MEMO_BY } from "../sendRules";
import { isPenned, PEN_FOR_SELF } from "../pen";
import { CHIEF_WHY_MAX, JUDGE_PICK_MAX, JUDGE_WHAT_MAX, JUDGE_WHY_MAX, NOTE_TEXT_MAX, NOTE_WHY_MAX, ORDER_ITEMS_MAX } from "../clone/chiefRules";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** 見積もり(分。#1245)。5分刻みで、5分から8時間まで */
const MINUTES = z.number().int().min(ESTIMATE_MIN).max(ESTIMATE_MAX).multipleOf(ESTIMATE_STEP);

export const ProposeInput = z.object({
  title: z.string().trim().min(1).max(200),
  // 説明の無い札は、担当の AI が何をすればよいか分からない(#1165。#1160・#1161・#1164 が題名だけで届いた)
  description: z.string().trim().min(1).max(4000),
  assignee: z.enum(ASSIGNEE_KEYS as [Assignee, ...Assignee[]]),
  scheduled_date: z.string().regex(DATE).optional(),
  due_date: z.string().regex(DATE).optional(),
  with_attachments: z.boolean().optional(),
  estimate_min: MINUTES.optional(),
  time: z.string().trim().min(1).max(20).optional(),
});

export const SearchInput = z.object({
  query: z.string().max(200).optional(),
  scope: z.enum(["open", "done", "all", "aside", "no_estimate"]).optional(),
  date: z.string().regex(DATE).optional(),
});

export const GetInput = z.object({ seq: z.number().int().positive() });
export const SkillGetInput = z.object({ name: z.string().max(200) });
export const SkillProposeInput = z.object({ name: z.string(), steps: z.string() });
export const DayInput = z.object({ date: z.string().regex(DATE) });
export const ChangeInput = z.object({
  seq: z.number().int().positive(),
  title: z.string().trim().min(1).max(200).optional(),
  status: z.enum(CHANGE_STATUSES as unknown as [ChangeStatus, ...ChangeStatus[]]).optional(),
  scheduled_date: z.string().regex(DATE).optional(),
  due_date: z.string().regex(DATE).optional(),
  assignee: z.enum(ASSIGNEE_KEYS as [Assignee, ...Assignee[]]).optional(),
  estimate_min: MINUTES.optional(),
  time: z.string().trim().min(1).max(20).optional(),
  comment: z.string().trim().min(1).max(2000).optional(),
});
/** 現況の札(#1531)。1行に揃えてから長さを見る(書く時と同じ決まり。lib/todayMark.ts) */
export const StatusInput = z.object({
  seq: z.number().int().positive(),
  text: z
    .string()
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1).max(TODAY_STATUS_MAX)),
});
export const EstimatesInput = z.object({
  items: z
    .array(z.object({ seq: z.number().int().positive(), minutes: MINUTES }))
    .min(1)
    .max(ESTIMATES_MAX),
});
export const VoiceSearchInput = z.object({ query: z.string().max(100).optional(), from: z.string().regex(DATE).optional(), to: z.string().regex(DATE).optional() });
export const VoiceGetInput = z.object({ id: z.number().int().positive(), from_char: z.number().int().min(0).optional() });
export const LifelogInput = z
  .object({ day: z.string().regex(DATE).optional(), week: z.string().regex(DATE).optional() })
  .refine((v) => !!v.day !== !!v.week, "day か week のどちらか1つ");
export const TradeInput = z.object({ part: z.enum(["summary", "trades", "equity", "notes"]), days: z.number().int().min(1).max(365).optional() });
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY_OR_YM = /^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/;
const WORD = z.string().trim().min(1).max(60).optional();
export const KakeiInput = z.object({
  part: z.enum(["summary", "transactions", "card_lines", "categories", "month", "daily"]),
  from: z.string().regex(DAY_OR_YM).optional(),
  to: z.string().regex(DAY_OR_YM).optional(),
  q: WORD,
  category: WORD,
  card: WORD,
  pay_month: z.string().regex(YM).optional(),
  month: z.string().regex(YM).optional(),
  day: z.string().regex(DATE).optional(),
});

const DATE_PROP = (description: string) => ({ type: "string", format: "date", description });

/**
 * API に渡す道具の定義(名前の順)。strict で、決めた形の入力だけを受ける。
 * strict の道具には、API の上限がある(#1163)。省ける欄は全部の道具で合わせて24まで、道具は20まで。
 * 超えると、話しかけのたびに 400 で断られる(v278 で get_kakei に8欄を足して27になり、受付が止まった)。
 * get_kakei は欄が多いので strict にせず、入力はここ(KakeiInput)で確かめる
 */
export const CHAT_TOOLS = [
  {
    name: "get_day",
    description:
      "その日の予定を読む。タスク(時間枠があれば時刻つき。予定日か期限がその日の物)・祝日と日の注記(旅行など)・繰り返しの先の回を返す。今日なら、あなたが朝の報告で人間に聞いた事も返す。その日に人間が Claude アプリの AI と声で話した事の要約も返す。「きのう何を話したっけ?」「明日の予定は?」「来週の月曜は空いてる?」に使う。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: { date: DATE_PROP("読む日(YYYY-MM-DD)") },
      required: ["date"],
      additionalProperties: false,
    },
  },
  {
    name: "get_kakei",
    description:
      "家計(家計アプリ)を読む。part: summary=直近12か月の収入・支出の合計と残高、transactions=口座の入出金(新しい順。from・to・q・category で絞る)、card_lines=カードの明細の行(card・pay_month・from・to・category で絞る)、categories=分類ごとの月の合計(from・to は月)、month=1か月の報告(収支・分類・カード・純資産。month)、daily=毎日の支出(month、または day でその日の明細も)。金額は円で、出金はマイナス。日付や分類で絞って、要る分だけ読む。",
    input_schema: {
      type: "object" as const,
      properties: {
        part: { type: "string", enum: ["summary", "transactions", "card_lines", "categories", "month", "daily"], description: "読む物" },
        from: { type: "string", description: "期間の始め(YYYY-MM か YYYY-MM-DD)" },
        to: { type: "string", description: "期間の終わり(YYYY-MM か YYYY-MM-DD)" },
        q: { type: "string", description: "transactions: 摘要・メモの言葉" },
        category: { type: "string", description: "分類名の言葉(例: 食料品)" },
        card: { type: "string", description: "card_lines: カード名の言葉" },
        pay_month: { type: "string", description: "card_lines: 支払月(YYYY-MM)" },
        month: { type: "string", description: "month・daily: 月(YYYY-MM)" },
        day: DATE_PROP("daily: その日の明細も読む(YYYY-MM-DD)"),
      },
      required: ["part"],
      additionalProperties: false,
    },
  },
  {
    name: "get_lifelog",
    description:
      "ライフログ(記録庫)を読む。day を渡すとその日の記録(位置・決済・アプリ・閲覧・健康・気分)、week を渡すとその週の集計(場所ごとの時間・睡眠の見込みなど)。どちらか1つを渡す。人間が記録庫の画面で AI の読む口を止めている時は読めない。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: { day: DATE_PROP("その日の記録を読む(YYYY-MM-DD)"), week: DATE_PROP("その日を含む週の集計を読む(YYYY-MM-DD)") },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "get_mind",
    description:
      "あなたの物差しを読む(#1336)。人間が決めたやりたい事(重みつき)と、覚えている事(人間が採った決まり。出どころつき)を返す。人間ならどう決めるかを言う前に、必ず読む。「あなたの言葉」の印は、人間が自分で言った事で、いちばん重い。",
    strict: true,
    input_schema: { type: "object" as const, properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "get_skill",
    description:
      "人間が登録した頼み(よく頼む事の手順)を、名前で1つ読む。名前は【アプリ】の「登録した頼み」に並ぶ。発言が登録した頼みの言い換えに見えた時に使い、返った手順どおりに動く。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: { name: { type: "string", description: "頼みの名前(例: 夜の部)" } },
      required: ["name"],
      additionalProperties: false,
    },
  },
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
    name: "get_trade",
    description:
      "トレード(二人三脚のサーバー)を読む。part: summary=口座の様子・持っている物・注文、trades=売買の記録と AI の見解(days 日分)、equity=有効証拠金の推移(days 日分)、notes=会議の情報(銘柄の動きと見方)。1分に読める回数に上限があるので、要る part だけ読む。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        part: { type: "string", enum: ["summary", "trades", "equity", "notes"], description: "読む物" },
        days: { type: "integer", description: "trades と equity の日数(既定30、最大365)" },
      },
      required: ["part"],
      additionalProperties: false,
    },
  },
  {
    name: "get_voice",
    description:
      "聞き取り(録音の文字起こし)の会話1件を、全文(話し手つき)と要約ごと読む。id は search_voice の結果にある。長い全文は2万字ずつ返すので、続きは from_char で読む。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        id: { type: "integer", description: "会話の id" },
        from_char: { type: "integer", description: "全文の何字目から読むか(既定0)" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_change",
    description:
      "既にあるタスクを直す札を1枚、画面に出す。人間が札を押した時だけ直る(この道具では直さない)。題名・状態・予定日・期限・担当・見積もり・時刻を変え、コメントを足せる。変える欄だけを渡す。先に search_tasks か get_task で番号と今の値を確かめる。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        seq: { type: "integer", description: "直すタスクの番号(例: 1155)" },
        title: { type: "string", description: "新しい題名" },
        status: {
          type: "string",
          enum: ["inbox", "backlog", "todo", "doing", "done"],
          description: "新しい状態。inbox=未整理、backlog=いつか、todo=やる、doing=作業中、done=完了",
        },
        scheduled_date: DATE_PROP("新しい予定日(YYYY-MM-DD)"),
        due_date: DATE_PROP("新しい期限(YYYY-MM-DD)"),
        assignee: { type: "string", enum: ["human", "business", "private", "dev"], description: "新しい担当" },
        estimate_min: { type: "integer", description: "新しい見積もり(終えるのに要る分)。5〜480 の5刻み(例: 30)" },
        time: {
          type: "string",
          description: "新しい時刻。「10:00-11:00」か、始まりだけの「10:00」(24時間の形)。予定日の日に置く。終わりまで書くと、見積もりは時刻の長さになる。時刻を外す時は none",
        },
        comment: { type: "string", description: "タスクに足すコメント。あなたの名前で残り、担当の AI には、人間が押して認めた頼みとして届く" },
      },
      required: ["seq"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_estimates",
    description:
      "見積もり(タスクを終えるのに要る分)をまとめて付ける札を1枚、画面に出す。人間が行を選んで押した時だけ付く(この道具では付けない)。1枚に20件まで。見積もりの無い物は search_tasks の scope=no_estimate で読む。もう見積もりのあるタスクは入れない(変えるなら propose_change)。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        items: {
          type: "array",
          description: "付ける見積もり。1〜20件。同じ番号を2回入れない",
          items: {
            type: "object",
            properties: {
              seq: { type: "integer", description: "タスクの番号(例: 1155)" },
              minutes: { type: "integer", description: "見積もりの分。5〜480 の5刻み(例: 30)" },
            },
            required: ["seq", "minutes"],
            additionalProperties: false,
          },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_judgment",
    description:
      "判断の札を1枚、画面に出す。人間ならどう決めるかを言う時は、文で言わずに必ずこの札で言う。札には「秘書の判断」の印が付き、人間は「そのとおり」か「違う」で答える。札は何も変えない(タスクも変えない)。先に get_mind で物差しを読む。本人だけの事(お金が動く・外に出す・家族・決まりそのもの・売買・本線の向き・健康・アカウントの安全)には出さない。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        what: { type: "string", description: `何を決めるか(${JUDGE_WHAT_MAX}字まで。1行。例: 今週の土曜の午前に何をするか)` },
        pick: { type: "string", description: `人間ならこう決める、という物(${JUDGE_PICK_MAX}字まで。1行)` },
        why: { type: "string", description: `訳(${JUDGE_WHY_MAX}字まで。1行)。元にした、やりたい事か覚えている事を書く` },
      },
      required: ["what", "pick", "why"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_note",
    description:
      "覚える札を1枚、画面に出す。人間が判断の決まりや好みを言った時(「こういう時は X にして」「判断として覚えて」)に使う。人間が押した時だけ、あなたが窓でも窓の外でも次から読む決まりになる(この道具では覚えない)。よく頼む事の手順は、覚える札でなく propose_skill(頼み)にする。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        text: {
          type: "string",
          description: `覚える決まり(${NOTE_TEXT_MAX}字まで。1行)。次に読んだあなたが、そのまま従える形で書く。例: 平日の夜の予定は、仕事より家の用事を先にする`,
        },
        why: { type: "string", description: `訳(${NOTE_WHY_MAX}字まで。1行)。人間がいつ、どう言ったか。例: 12/11 の窓の話で、人間が言った` },
      },
      required: ["text", "why"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_order",
    description: `順番の札を1枚、画面に出す(#1348)。AI の担当のタスクの優先度(P0 がいちばん先)を、どう並べるかを示す。今の詰まりを先にする。人間が「このとおりにする」を押した時だけ変わる(人間が任せていれば、あなたが当てる。札に印が残り、人間は「違う」で戻せる)。人間の担当のタスクは入れない。1枚に${ORDER_ITEMS_MAX}件まで。`,
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        items: {
          type: "array",
          description: `変える物。1〜${ORDER_ITEMS_MAX}件。同じ番号を2回入れない`,
          items: {
            type: "object",
            properties: {
              seq: { type: "integer", description: "AI の担当のタスクの番号(例: 1155)" },
              priority: { type: "integer", description: "新しい優先度。0〜3(0 がいちばん先)" },
            },
            required: ["seq", "priority"],
            additionalProperties: false,
          },
        },
        why: { type: "string", description: `訳(${CHIEF_WHY_MAX}字まで。1行)。例: 今週は計画「X」の今の詰まり #583 を先にする` },
      },
      required: ["items", "why"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_route",
    description:
      "振り分けの札を1枚、画面に出す(#1348)。Inbox の物か、担当の AI が決まっていない物を、事業AI・プライベートAI・開発AI のどれに渡すかを示す。人間が「このとおりにする」を押した時だけ渡す(人間が任せていれば、あなたが渡す。札に印が残り、人間は「違う」で戻せる)。人間が担当を決めた物・人間の Todo は渡さない。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        seq: { type: "integer", description: "渡すタスクの番号(例: 1155)" },
        assignee: { type: "string", enum: ["business", "private", "dev"], description: "渡す先。business=事業AI、private=プライベートAI、dev=開発AI" },
        why: { type: "string", description: `訳(${CHIEF_WHY_MAX}字まで。1行)。なぜその AI か` },
      },
      required: ["seq", "assignee", "why"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_skill",
    description:
      "頼みの札を1枚、画面に出す。人間が札を押した時だけ、頼み(名前で呼べる、よく頼む事の手順)として登録する(この道具では登録しない)。同じ頼みが話に2回以上出た時と、人間が覚えてと頼んだ時に使う。既にある名前なら、手順を直す札になる。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        name: { type: "string", description: "頼みの名前。人間が呼ぶ短い言葉(20字まで。例: 夜の部)" },
        steps: {
          type: "string",
          description: "手順(1000字まで)。次に名前だけで呼ばれても同じ動きができる詳しさで、読む物・選び方・返事の形を書く",
        },
      },
      required: ["name", "steps"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_status",
    description: `今日の現況(今どこまで進んだか・何で止まっているか)を書く札を1枚、画面に出す(#1531)。今日やるに入っているタスクだけ。人間が押すと、ホームの今日やるの行に「秘書」の名で1行出る(前の現況は上書きで消える)。人間が「〇〇まで済んだ」「△△待ち」と進み具合を言った時に使う。${TODAY_STATUS_MAX}字まで。`,
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        seq: { type: "integer", description: "今日やるのタスクの番号(例: 1155)" },
        text: { type: "string", description: `現況(${TODAY_STATUS_MAX}字まで。1行)。例: 2社から届いた。残りはC社だけ` },
      },
      required: ["seq", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_task",
    description:
      "タスクの札を1枚、画面に出す。人間が札を押した時だけタスクになる(この道具ではタスクを作らない)。1つの用事に1枚。複数の用事なら、この道具を何回か呼ぶ。説明は必ず書く。同じ題名の札をこの話で出していたり、終わっていない同じ題名のタスクがあったりすると、断られる。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "タスクの題名。何をするかが1行で分かる短い文(40字くらいまで)" },
        description: {
          type: "string",
          description: "説明(必ず書く。題名の繰り返しは不可)。何を・どこまでやれば終わりか、話の中で決まった条件や期限の訳。担当が AI の時は、AI が読んで作業を始められる詳しさで書く",
        },
        assignee: {
          type: "string",
          enum: ["human", "business", "private", "dev"],
          description: "誰がやるか。human=人間本人、business=事業AI、private=プライベートAI、dev=開発AI",
        },
        scheduled_date: { type: "string", format: "date", description: "やる日(YYYY-MM-DD)。決まっている時だけ" },
        due_date: { type: "string", format: "date", description: "期限(YYYY-MM-DD)。決まっている時だけ" },
        with_attachments: {
          type: "boolean",
          description: "人間が添えた写真やファイルから読んだ用事と、担当の AI にそれを読ませる用事なら true。押した時に、この話でいちばん新しく添えた写真とファイルをタスクに付ける",
        },
        estimate_min: {
          type: "integer",
          description: "見積もり(終えるのに要る分)。5〜480 の5刻み。人間が長さを言った時か、見積もりを頼まれた時だけ",
        },
        time: {
          type: "string",
          description: "時刻。人間が言った時だけ。「10:00-11:00」か、始まりだけの「10:00」(24時間の形)。入れる時は scheduled_date も入れる。終わりまで書くと、見積もりは時刻の長さになる",
        },
      },
      required: ["title", "description", "assignee"],
      additionalProperties: false,
    },
  },
  {
    name: "search_tasks",
    description:
      "タスクを探す(読むだけ)。言葉で探すか、日付でその日の予定と期限を探す。最大20件を、番号・題名・状態・担当・日付・見積もりの1行ずつで返す。既にあるタスクを聞かれた時と、同じ札を二重に出さないための確かめに使う。人間が「あとで」にしまった物には「あとで」の印が付く。scope=aside で、しまっている物だけを、しまった時刻と戻る時刻つきで読む。scope=no_estimate で、人間本人が担当の Todo と作業中のうち、見積もりの無い物を読む。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        query: { type: "string", description: "探す言葉(空白で区切ると全部を含む物)。番号なら #1155 の形" },
        scope: {
          type: "string",
          enum: ["open", "done", "all", "aside", "no_estimate"],
          description:
            "open=終わっていない物(既定)、done=終わった物、all=全部、aside=人間が「あとで」にしまっている物、no_estimate=人間本人が担当の Todo と作業中で、見積もりの無い物",
        },
        date: { type: "string", format: "date", description: "この日(YYYY-MM-DD)に予定か期限がある物を探す" },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "search_voice",
    description:
      "聞き取り(録音の文字起こし)の会話を探す。query は空白で区切った言葉が全部入る物(題名・要約・全文のどこか)。from・to は日付(両端を含む)。新しい順に最大20件、id・日時・題名・要約を返す。「先週Aさんと何を話した?」に使う。",
    strict: true,
    input_schema: {
      type: "object" as const,
      properties: {
        query: { type: "string", description: "探す言葉" },
        from: DATE_PROP("この日から(YYYY-MM-DD)"),
        to: DATE_PROP("この日まで(YYYY-MM-DD)"),
      },
      required: [],
      additionalProperties: false,
    },
  },
];

/** 道具を動かす時の、いまの話の様子(#1165。同じ札を重ねて出さないため) */
export interface ToolContext {
  /** いまの話。この話で出した札と比べる */
  conversationId?: number;
  /** 同じ返事の中で、先に動かした道具の結果。札は返事を残す時にまとめて残すので、まだ台帳に無い */
  earlier?: ToolOutcome[];
  /** この話でいちばん新しい、写真かファイルを添えた人間の発言(#1177・#1794。with_attachments の札に付ける元) */
  attachedMessageId?: number | null;
  /** 今の時刻(ミリ秒)。「あとで」が戻ったかを決める(#1226)。無ければ今 */
  now?: number;
}

/** 題名を比べる形。全角と半角・大文字と小文字・空白と句読点の違いは見ない */
export const titleKey = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s。、.,!?「」]/g, "");

/**
 * 新しい札が、出してある札か終わっていないタスクと重なるか。重なれば、受付に返す断りの文(#1165)。
 * 比べるのは、この返事で先に出した札・この話のまだ押されていない札・終わっていないタスク(押してタスクにした札も入る)
 */
function duplicateOfTask(title: string, ctx: ToolContext): string | null {
  const key = titleKey(title);
  if (ctx.earlier?.some((o) => o.proposal && titleKey(o.proposal.title) === key)) {
    return "札を出せませんでした。同じ題名の札を、この返事でもう出しています。1つの用事に1枚にしてください。";
  }
  if (ctx.conversationId !== undefined) {
    const cards = getDb().all<{ title: string }>(
      sql`SELECT title FROM chat_proposals WHERE conversation_id = ${ctx.conversationId} AND kind = 'create' AND task_id IS NULL AND dismissed_at IS NULL`
    );
    if (cards.some((c) => titleKey(c.title) === key)) {
      return "札を出せませんでした。同じ題名の札を、この話でもう出しています(まだ押されていません)。出し直さず、人間が押すのを待ってください。";
    }
  }
  const open = getDb().all<{ seq: number; title: string; status: string }>(sql`SELECT seq, title, status FROM tasks WHERE status NOT IN ('done', 'archived')`);
  const same = open.find((t) => titleKey(t.title) === key);
  if (same) {
    return `札を出せませんでした。#${same.seq}「${same.title}」が、終わっていないタスクにあります(${STATUS_LABEL_JA[same.status] ?? same.status})。同じ札は出さず、番号を人間に伝えてください。直すなら propose_change を使います。`;
  }
  return null;
}

/** 直す札が、まだ押されていない同じ中身の直す札と重なるか(#1165) */
function duplicateOfChange(change: ChangeProposal, ctx: ToolContext): string | null {
  const same = (lines: unknown, comment: string | null) => JSON.stringify(lines) === JSON.stringify(change.lines) && (comment ?? null) === change.comment;
  const msg = `直す札を出せませんでした。#${change.seq} を同じ中身で直す札を、もう出しています(まだ押されていません)。出し直さず、人間が押すのを待ってください。`;
  if (ctx.earlier?.some((o) => o.change && o.change.taskId === change.taskId && same(o.change.lines, o.change.comment))) return msg;
  if (ctx.conversationId === undefined) return null;
  const cards = getDb().all<{ changes: string | null; description: string | null }>(
    sql`SELECT changes, description FROM chat_proposals WHERE conversation_id = ${ctx.conversationId} AND kind = 'update' AND target_task_id = ${change.taskId} AND applied_at IS NULL AND dismissed_at IS NULL`
  );
  return cards.some((c) => same((JSON.parse(c.changes ?? "{}") as { lines?: unknown }).lines, c.description)) ? msg : null;
}

/** 見積もりの札が、同じ返事の札か、この話のまだ押されていない札と、同じ中身(番号と分の組)か(#1245) */
function duplicateOfEstimates(items: EstimateItem[], ctx: ToolContext): string | null {
  const key = (list: { seq: number; minutes: number }[]) => JSON.stringify(list.map((i) => [i.seq, i.minutes]).sort((a, b) => a[0] - b[0]));
  const mine = key(items);
  const msg = "見積もりの札を出せませんでした。同じ中身の見積もりの札を、もう出しています(まだ押されていません)。出し直さず、人間が押すのを待ってください。";
  if (ctx.earlier?.some((o) => o.estimates && key(o.estimates) === mine)) return msg;
  if (ctx.conversationId === undefined) return null;
  const cards = getDb().all<{ changes: string | null }>(
    sql`SELECT changes FROM chat_proposals WHERE conversation_id = ${ctx.conversationId} AND kind = 'estimates' AND applied_at IS NULL AND dismissed_at IS NULL`
  );
  return cards.some((c) => key((JSON.parse(c.changes ?? "{}") as { items?: EstimateItem[] }).items ?? []) === mine) ? msg : null;
}

/** 頼みの札が、同じ返事の同じ名前の札か、この話のまだ押されていない同じ中身の札と重なるか(#1225) */
function duplicateOfSkill(name: string, steps: string, ctx: ToolContext): string | null {
  const key = skillKey(name);
  if (ctx.earlier?.some((o) => o.skill && skillKey(o.skill.name) === key)) {
    return "頼みの札を出せませんでした。同じ名前の頼みの札を、この返事でもう出しています。1つの名前に1枚にしてください。";
  }
  if (ctx.conversationId === undefined) return null;
  const cards = getDb().all<{ title: string; description: string | null }>(
    sql`SELECT title, description FROM chat_proposals WHERE conversation_id = ${ctx.conversationId} AND kind = 'skill' AND applied_at IS NULL AND dismissed_at IS NULL`
  );
  if (cards.some((c) => skillKey(c.title) === key && c.description === steps)) {
    return "頼みの札を出せませんでした。同じ名前と手順の札を、この話でもう出しています(まだ押されていません)。出し直さず、人間が押すのを待ってください。";
  }
  return null;
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
  /** propose_task で出す札(残すのは、受付の返事を残す時。lib/chat/turn.ts) */
  proposal?: ProposalInput;
  /** propose_change で出す直す札(同じく、受付の返事と一緒に残す) */
  change?: ChangeProposal;
  /** propose_skill で出す頼みの札(#1225。同じく、受付の返事と一緒に残す) */
  skill?: SkillProposal;
  /** propose_estimates で出す見積もりの札の行(#1245。同じく、受付の返事と一緒に残す) */
  estimates?: EstimateItem[];
  /** propose_note で出す覚える札(#1336。同じく、受付の返事と一緒に残す。lib/chat/chief.ts) */
  note?: NoteCard;
  /** propose_judgment で出す秘書長の判断の札(#1336。同じく) */
  judgment?: JudgmentCard;
  /** propose_route・propose_order で出す秘書長の振り分けと順番の札(#1348。同じく) */
  route?: RouteCard;
  order?: OrderCard;
  /** 振り分けか順番の札の種類を、人間が任せている(#1348)。札を残した直後に秘書長が当て、当てた結果で content を書き直す */
  direct?: boolean;
  /** 札から作るタスクに写す、写真とファイルの、人間の発言(#1177・#1794) */
  attachedMessageId?: number | null;
}

const OPEN = ["inbox", "backlog", "todo", "doing", "waiting", "waiting_ext"];
const CLOSED = ["done", "archived"];
/** 見積もりを付けたい状態(#1245)。1か月の下書き(#1228)が置くのと同じ、Todo と作業中 */
const NEEDS_ESTIMATE = ["todo", "doing"];
const MAX_LIST = 20;

function who(t: Task, aliases: Record<string, string>): string {
  if (t.assigneeType !== "ai") return "人間";
  return t.assigneeId ? (aliases[t.assigneeId] ?? "AI") : "AI(名指しなし)";
}

/** 状態の名前。AI が報告して人間が選ぶ前の物は「報告待ち」と書く(状態は作業中のままのため。#1226) */
const statusLabel = (t: Task) => (isReportPending(t) ? "報告待ち" : (STATUS_LABEL_JA[t.status] ?? t.status));

/** 「あとで」の印。戻る時刻だけを短く書く */
export const asideMark = (a: { until: string }) => `あとで(戻る ${nowLabel(new Date(a.until))})`;

function line(t: Task, aliases: Record<string, string>, aside?: { until: string }): string {
  const parts = [`#${t.seq} ${t.title}`, `[${statusLabel(t)}]`, `担当: ${who(t, aliases)}`];
  if (t.waitingFor) parts.push(`待ち: ${clip(t.waitingFor, 40)}`);
  if (t.scheduledDate) parts.push(`予定日 ${t.scheduledDate}`);
  if (t.dueDate) parts.push(`期限 ${t.dueDate}`);
  if (hasEstimate(t)) parts.push(`見積もり ${t.estimateMin}分`);
  if (aside) parts.push(asideMark(aside));
  // 今の詰まり(#1348・#1754)。計画の中で後ろを待たせている段。順番の札では先にする
  const b = OPEN.includes(t.status) ? bottleneckOfTask(t.id) : null;
  if (b) parts.push(`今の詰まり(計画「${clip(b.planTitle, 30)}」)`);
  return parts.join(" / ");
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * 「あとで」にしまっている物(#1226)。戻った物(次の朝の7時を過ぎた・しまった後に誰かが書いた)は入れない。
 * しまった時刻の新しい順
 */
function asideTasks(q: string | undefined, now: number): string {
  const ids = getDb()
    .all<{ task_id: string }>(sql`SELECT task_id FROM ai_aside`)
    .map((r) => r.task_id);
  const marks = asideItems(ids, now);
  const list = listTasks({ statuses: OPEN, q })
    .filter((t) => marks.has(t.id))
    .sort((a, b) => (marks.get(b.id)!.at < marks.get(a.id)!.at ? -1 : 1));
  if (list.length === 0) return q ? "「あとで」にしまっている物に、合う物は見つかりませんでした。" : "「あとで」にしまっている物はありません。";
  const aliases = getAiAliases();
  const shown = list.slice(0, MAX_LIST).map((t) => {
    const m = marks.get(t.id)!;
    return `${line(t, aliases)} / あとで: しまった ${nowLabel(new Date(m.at))}・戻る ${nowLabel(new Date(m.until))}`;
  });
  const more = list.length > MAX_LIST ? `\n(ほかに ${list.length - MAX_LIST}件。言葉を足して絞ってください)` : "";
  return `「あとで」にしまっている物(${list.length}件)\n${shown.join("\n")}${more}`;
}

/**
 * 見積もりの無い物(#1245)。人間本人が担当の Todo と作業中だけ(1か月の下書きに入る物)。
 * 受付は、ここから見積もりの札を出す。札を押して付けた物は、次に読むと外れる
 */
function noEstimateTasks(q: string | undefined, now: number): string {
  const list = listTasks({ statuses: NEEDS_ESTIMATE, q }).filter((t) => t.assigneeType !== "ai" && !hasEstimate(t));
  if (list.length === 0) return q ? "見積もりの無い物に、合う物は見つかりませんでした。" : "見積もりの無い物はありません(人間本人が担当の Todo と作業中)。";
  const aliases = getAiAliases();
  const page = list.slice(0, MAX_LIST);
  const marks = asideItems(
    page.map((t) => t.id),
    now
  );
  const more = list.length > MAX_LIST ? `\n(ほかに ${list.length - MAX_LIST}件。札を押して付けた後に読み直すと、続きが出ます)` : "";
  return `見積もりの無い物(人間本人が担当の Todo と作業中。${list.length}件)\n${page.map((t) => line(t, aliases, marks.get(t.id))).join("\n")}${more}`;
}

function searchTasks(input: z.infer<typeof SearchInput>, now: number): string {
  const scope = input.scope ?? "open";
  const q = input.query?.trim() || undefined;
  if (scope === "aside") return asideTasks(q, now);
  if (scope === "no_estimate") return noEstimateTasks(q, now);
  const aliases = getAiAliases();
  const statuses = scope === "open" ? OPEN : scope === "done" ? CLOSED : [...OPEN, ...CLOSED];
  let list = input.date ? listTasks({ view: "timeline", date: input.date, q }) : listTasks({ statuses, q, limit: scope === "done" ? MAX_LIST : undefined });
  if (input.date) list = list.filter((t) => statuses.includes(t.status));
  if (list.length === 0) return "見つかりませんでした。";
  const page = list.slice(0, MAX_LIST);
  const marks = asideItems(
    page.map((t) => t.id),
    now
  );
  // 終わった物には付けない(しまった後に人間が完了にしても、次の朝まで印の行が残るため)
  const shown = page.map((t) => line(t, aliases, OPEN.includes(t.status) ? marks.get(t.id) : undefined));
  const more = list.length > MAX_LIST ? `\n(ほかに ${list.length - MAX_LIST}件。言葉を足して絞ってください)` : "";
  return `${shown.join("\n")}${more}`;
}

function getTaskBySeq(seq: number, now: number): string {
  const t = listTasks({ q: `#${seq}` }).find((x) => x.seq === seq);
  if (!t) return `#${seq} のタスクは見つかりませんでした。`;
  const aliases = getAiAliases();
  const aside = OPEN.includes(t.status) ? asideItems([t.id], now).get(t.id) : undefined;
  const out = [line(t, aliases, aside)];
  if (aside) out.push(`人間が「あとで」にしまっています(しまった ${nowLabel(new Date(aside.at))})。`);
  // 今日やるのタスクなら、今日やりたい事と現況(#1531)も書く。現況の札を出す前に、今の文を確かめられる
  const day = todayKey(new Date(now));
  if (isTodayOn(t, day)) {
    const st = todayStatusOf(t, day);
    out.push(`今日やるに入っています。${t.todayNote ? `今日やりたい事: ${clip(t.todayNote, 120)}。` : ""}現況: ${st ? `${st.text}(${nowLabel(new Date(st.at))})` : "まだありません"}`);
  }
  if (t.description) out.push(`説明:\n${clip(t.description, 1500)}`);
  if (t.acceptance) out.push(`終わりの条件: ${clip(t.acceptance, 300)}`);
  const comments = getDb().all<{ actor: string; action: string; detail: string | null; created_at: string }>(
    sql`SELECT actor, action, detail, created_at FROM activity_log WHERE task_id = ${t.id} AND action IN ('comment', 'memo') ORDER BY id DESC LIMIT 5`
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
      const by = c.action === "memo" ? MEMO_BY : isPenned(c.detail) ? PEN_FOR_SELF : c.actor === "human" ? "人間" : c.actor === "system" ? "アプリ" : (aliases[c.actor.replace(/^ai:/, "")] ?? "AI");
      out.push(`- ${nowLabel(new Date(c.created_at))} ${by}: ${clip(text, 500)}`);
    }
  }
  return out.join("\n");
}

const bad = (what: string) => ({ content: `${what}入力が決まりと違います。`, isError: true });

/**
 * 見積もりの札(#1245)。番号の重なり・無い番号・もう見積もりのあるタスク・同じ中身の札を断る。
 * 断る時は、どの番号かを書く(受付が直して出し直せるように)
 */
function proposeEstimates(input: unknown, ctx: ToolContext): ToolOutcome {
  const no = (why: string): ToolOutcome => ({ content: `見積もりの札を出せませんでした。${why}`, isError: true });
  const p = EstimatesInput.safeParse(input);
  if (!p.success) {
    const where = p.error.issues.map((i) => i.path.join(".")).join(", ");
    return no(`入力が決まりと違います: ${where}。items は1〜${ESTIMATES_MAX}件、minutes は${ESTIMATE_MIN}〜${ESTIMATE_MAX}の${ESTIMATE_STEP}刻みです。`);
  }
  const seqs = p.data.items.map((i) => i.seq);
  const twice = [...new Set(seqs.filter((seq, i) => seqs.indexOf(seq) !== i))];
  if (twice.length) return no(`同じ番号が2回あります: ${twice.map((seq) => `#${seq}`).join("・")}。1つの番号に1行にしてください。`);
  const found = new Map(
    getDb()
      .all<{ id: string; seq: number; title: string; estimate_min: number | null }>(
        sql`SELECT id, seq, title, estimate_min FROM tasks WHERE seq IN (${sql.join(
          seqs.map((seq) => sql`${seq}`),
          sql`, `
        )})`
      )
      .map((t) => [t.seq, t])
  );
  const missing = seqs.filter((seq) => !found.has(seq));
  if (missing.length) return no(`見つからない番号があります: ${missing.map((seq) => `#${seq}`).join("・")}。search_tasks で番号を確かめてください。`);
  const had = seqs.map((seq) => found.get(seq)!).filter((t) => hasEstimate({ estimateMin: t.estimate_min }));
  if (had.length) {
    const list = had.map((t) => `#${t.seq}(${t.estimate_min}分)`).join("・");
    return no(`もう見積もりのあるタスクがあります: ${list}。外して出し直してください。変えるなら propose_change の estimate_min を使います。`);
  }
  const items: EstimateItem[] = p.data.items.map((i) => {
    const t = found.get(i.seq)!;
    return { taskId: t.id, seq: t.seq, title: t.title, minutes: i.minutes };
  });
  const dup = duplicateOfEstimates(items, ctx);
  if (dup) return { content: dup, isError: true };
  return { content: `見積もりの札を出しました(${items.length}件)。人間が行を選んで押した物だけに付きます。まだ付けていません。`, isError: false, estimates: items };
}

/**
 * 道具を1つ動かす。入力が決めた形でない時は、受付が直せるように訳を返す(is_error)。
 * 札は、ここでは残さず proposal で返す(受付の返事と一緒に残す)
 */
export async function runChatTool(name: string, input: unknown, ctx: ToolContext = {}): Promise<ToolOutcome> {
  try {
    return await runOne(name, input, ctx);
  } catch (e) {
    return { content: e instanceof Error ? e.message : "読めませんでした。", isError: true };
  }
}

/**
 * 現況の札(#1531)。今日やるのタスクだけに出す。今の現況と同じ文なら断る。
 * 札は直す札の形(行は today_status の1つ)で残し、押した時に秘書の名で書く(lib/chat/store.ts の applyChange)
 */
function proposeStatus(input: unknown, ctx: ToolContext): ToolOutcome {
  const p = StatusInput.safeParse(input);
  if (!p.success) {
    return { content: `現況の札を出せませんでした。現況は1〜${TODAY_STATUS_MAX}字の1行で書きます(${p.error.issues.map((i) => i.path.join(".")).join(", ")})。`, isError: true };
  }
  const task = listTasks({ q: `#${p.data.seq}` }).find((x) => x.seq === p.data.seq);
  if (!task) return { content: `#${p.data.seq} のタスクは見つかりませんでした。`, isError: true };
  const day = todayKey(new Date(ctx.now ?? Date.now()));
  if (!isTodayOn(task, day)) {
    return { content: `#${task.seq} は今日やるに入っていないので、現況は書けません。今日やるの旗は、人間がタスクの画面で付けます。`, isError: true };
  }
  const cur = todayStatusOf(task, day)?.text ?? null;
  if (cur === p.data.text) return { content: `#${task.seq} の現況は、もう同じ文です。札は出しません。`, isError: true };
  const change: ChangeProposal = {
    taskId: task.id,
    seq: task.seq ?? 0,
    title: task.title,
    lines: [{ field: "today_status", label: "現況", from: cur, to: p.data.text, fromText: cur ?? "なし", toText: p.data.text }],
    comment: null,
  };
  const dup = duplicateOfChange(change, ctx);
  if (dup) return { content: dup, isError: true };
  return { content: `#${task.seq} の現況を書く札を出しました(${p.data.text})。人間が押すと、今日やるの行に出ます。まだ書いていません。`, isError: false, change };
}

async function runOne(name: string, input: unknown, ctx: ToolContext): Promise<ToolOutcome> {
  if (name === "propose_task") {
    const p = ProposeInput.safeParse(input);
    if (!p.success) return { content: `札を出せませんでした。入力が決まりと違います: ${p.error.issues.map((i) => i.path.join(".")).join(", ")}`, isError: true };
    if (titleKey(p.data.description) === titleKey(p.data.title)) {
      return { content: "札を出せませんでした。説明が題名と同じです。何を・どこまでやれば終わりかを、説明に書いてください。", isError: true };
    }
    const dup = duplicateOfTask(p.data.title, ctx);
    if (dup) return { content: dup, isError: true };
    // 時刻(#1510)。やる日に置き、見積もりを時刻の長さに揃える。合わない札は断って、受付に直させる
    const { time, ...rest } = p.data;
    let proposal: ProposalInput = rest;
    if (time) {
      if (!rest.scheduled_date) return { content: "札を出せませんでした。時刻には、やる日(scheduled_date)も入れてください。", isError: true };
      try {
        const slot = parseSlot(time);
        assertEstimateFits(slot, rest.estimate_min);
        const b = slotBlock(rest.scheduled_date, slot, rest.estimate_min ?? null);
        proposal = { ...rest, estimate_min: b.estimate ?? undefined, block: { start: b.start, end: b.end } };
      } catch (e) {
        return { content: `札を出せませんでした。${e instanceof Error ? e.message : ""}`, isError: true };
      }
    }
    const attachedMessageId = p.data.with_attachments ? (ctx.attachedMessageId ?? null) : null;
    const attachedLine = p.data.with_attachments ? (attachedMessageId ? "押すと、添えた写真とファイルもタスクに付きます。" : "この話に写真もファイルも無いので、何も付けません。") : "";
    const when = proposal.block ? `・時刻 ${blockText(proposal.block.start, proposal.block.end)}` : "";
    const est = proposal.estimate_min ? `・見積もり ${proposal.estimate_min}分` : "";
    return {
      content: `札を出しました(担当: ${assigneeLabel(p.data.assignee)}${when}${est})。人間が押すとタスクになります。まだタスクではありません。${attachedLine}`,
      isError: false,
      proposal,
      attachedMessageId,
    };
  }
  if (name === "propose_change") {
    const p = ChangeInput.safeParse(input);
    if (!p.success) return { content: `直す札を出せませんでした。入力が決まりと違います: ${p.error.issues.map((i) => i.path.join(".")).join(", ")}`, isError: true };
    const task = listTasks({ q: `#${p.data.seq}` }).find((x) => x.seq === p.data.seq);
    if (!task) return { content: `#${p.data.seq} のタスクは見つかりませんでした。`, isError: true };
    const change = buildChange(task, p.data);
    const dup = duplicateOfChange(change, ctx);
    if (dup) return { content: dup, isError: true };
    const what = [...change.lines.map((l) => `${l.label}: ${l.fromText} → ${l.toText}`), change.comment ? "コメントを足す" : null].filter(Boolean).join("、");
    return { content: `#${task.seq} を直す札を出しました(${what})。人間が押すと直ります。まだ直していません。`, isError: false, change };
  }
  if (name === "propose_status") return proposeStatus(input, ctx);
  if (name === "propose_estimates") return proposeEstimates(input, ctx);
  if (name === "propose_skill") {
    const p = SkillProposeInput.safeParse(input);
    if (!p.success) return { content: `頼みの札を出せませんでした。入力が決まりと違います: ${p.error.issues.map((i) => i.path.join(".")).join(", ")}`, isError: true };
    let skillName: string;
    let steps: string;
    try {
      skillName = checkSkillName(p.data.name);
      steps = checkSkillSteps(p.data.steps);
    } catch (e) {
      return { content: `頼みの札を出せませんでした。${e instanceof Error ? e.message : ""}`, isError: true };
    }
    const dup = duplicateOfSkill(skillName, steps, ctx);
    if (dup) return { content: dup, isError: true };
    const cur = findSkill(skillName);
    if (cur && cur.steps === steps) return { content: `頼みの札を出せませんでした。『${cur.name}』は、もう同じ手順で登録してあります。`, isError: true };
    if (!cur && listSkills().length >= SKILL_MAX) {
      return { content: `頼みの札を出せませんでした。頼みは${SKILL_MAX}個まで登録でき、もう${SKILL_MAX}個あります。使わない頼みを、人間に「頼み」の欄で消してもらってください。`, isError: true };
    }
    if (cur) {
      return {
        content: `頼み『${cur.name}』の手順を直す札を出しました。人間が押すと直ります。まだ直していません。`,
        isError: false,
        skill: { name: cur.name, steps, oldSteps: cur.steps },
      };
    }
    return { content: `頼み『${skillName}』の札を出しました。人間が押すと登録します。まだ登録していません。`, isError: false, skill: { name: skillName, steps, oldSteps: null } };
  }
  if (name === "get_skill") {
    const p = SkillGetInput.safeParse(input);
    return p.success ? { content: skillForTool(p.data.name), isError: false } : bad("頼みを読めませんでした。");
  }
  if (name === "get_day") {
    const p = DayInput.safeParse(input);
    return p.success ? { content: getDay(p.data, ctx.now ?? Date.now()), isError: false } : bad("予定を読めませんでした。");
  }
  if (name === "search_voice") {
    const p = VoiceSearchInput.safeParse(input ?? {});
    return p.success ? { content: searchVoice(p.data), isError: false } : bad("聞き取りを探せませんでした。");
  }
  if (name === "get_voice") {
    const p = VoiceGetInput.safeParse(input);
    return p.success ? { content: getVoice(p.data), isError: false } : bad("聞き取りを読めませんでした。");
  }
  if (name === "get_lifelog") {
    const p = LifelogInput.safeParse(input ?? {});
    return p.success ? { content: getLifelog(p.data), isError: false } : bad("ライフログを読めませんでした。day か week のどちらか1つを渡してください。");
  }
  if (name === "get_kakei") {
    const p = KakeiInput.safeParse(input);
    return p.success ? { content: await getKakei(p.data), isError: false } : bad("家計を読めませんでした。part と、月(YYYY-MM)・日(YYYY-MM-DD)の形を確かめてください。");
  }
  if (name === "get_trade") {
    const p = TradeInput.safeParse(input);
    return p.success ? { content: await getTrade(p.data), isError: false } : bad("トレードを読めませんでした。");
  }
  if (name === "search_tasks") {
    const p = SearchInput.safeParse(input ?? {});
    if (!p.success) return { content: "探せませんでした。入力が決まりと違います。", isError: true };
    return { content: searchTasks(p.data, ctx.now ?? Date.now()), isError: false };
  }
  if (name === "get_task") {
    const p = GetInput.safeParse(input);
    if (!p.success) return { content: "読めませんでした。seq に番号(数)を入れてください。", isError: true };
    return { content: getTaskBySeq(p.data.seq, ctx.now ?? Date.now()), isError: false };
  }
  return { content: `${name} という道具はありません。`, isError: true };
}
