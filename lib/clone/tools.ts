/**
 * クローン(#1261)が使う道具。読む道具と、案を出す道具(propose_wants・propose_notes・propose_drafts)と、
 * 秘書長(#1336)の質問を出す道具(propose_asks)だけ。
 *
 * - 受付(#1156)の読む道具を、定義も動かす所もそのまま使う(get_day・get_kakei・get_lifelog・get_task・get_trade・
 *   get_voice・search_tasks・search_voice)。受付の札の道具(propose_task など)は渡さない
 * - 受付に無い読む物を3つ足す: 人間のコメント(get_comments)・計画とそのメモ(get_plans)・週次レビューの答え(get_reflections)。
 *   人間は「全部読んでいいよ」と書いた(#1261)。週次レビューの答えは、ほかの AI には読ませていない(#380)。クローンだけが読む
 * - 案を出す道具は、ここでは残さない。中身を確かめて残すのは lib/clone/run.ts(lib/clone/store.ts)
 *
 * 道具は名前の順に並べ、回の途中で変えない(キャッシュが効くように)
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db";
import { CHAT_TOOLS, runChatTool } from "../chat/tools";
import { READ_LIMIT } from "../chat/reads";
import { nowLabel } from "../chat/time";
import { runningPlans } from "../plans";
import { planNotes } from "../planNotes";
import { NOTES_PER_REVIEW, NOTE_TEXT_MAX, NOTE_WHY_MAX, SUMMARY_MAX, WANT_REASON_MAX, WANT_TEXT_MAX, WANTS_PER_RUN } from "./store";
import { DRAFT_REASON_MAX, DRAFT_TEXT_MAX, DRAFTS_PER_RUN, REJECT_TEXT_MAX } from "./drafts";
import { OPTION_MAX } from "../reportDecisions";
import { ASK_OPTION_MAX, ASK_OPTIONS_MAX, ASK_TEXT_MAX, ASK_WHY_MAX, ASKS_OPEN_MAX } from "./asks";
import { CONSULT_QUESTION_MAX, STALL_AI_PART_MAX, STALL_PLANS, STALL_SHOWN, STALL_STEP_MAX, STALL_WHY_MAX } from "../chief/stallRules";
import { TRIAGE_PER_RUN, TRIAGE_WHY_MAX } from "./triage";
import { penOf } from "../pen";
import { EVENING_FIRST_MAX, EVENING_KINDS, EVENING_WHY_MAX, PREP_QUESTION_MAX } from "../evening/rules";

/** 受付の読む道具のうち、クローンが使う物(受付の札の道具と、頼みの道具は入れない) */
export const SHARED_READ_TOOLS = ["get_day", "get_kakei", "get_lifelog", "get_task", "get_trade", "get_voice", "search_tasks", "search_voice"] as const;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

const GET_COMMENTS = {
  name: "get_comments",
  description:
    "人間がタスクに書いたコメントを、新しい順に読む(最大80件)。days 日前から今まで(既定14、最大60)。行は「日時 #番号 題名: コメント」。人間が何度も言う事を探すのに使う。",
  strict: true,
  input_schema: {
    type: "object" as const,
    properties: { days: { type: "integer", description: "何日前から読むか(既定14、最大60)" } },
    required: [],
    additionalProperties: false,
  },
};

const GET_PLANS = {
  name: "get_plans",
  description:
    "走っている計画(親子のタスク・題名の頭の【名前】・前提でつながったタスク)を読む。計画ごとに、済んだタスクの数・次のタスク・止まっているタスクと、計画のメモ(目的・終わりの形・切り方の考え)を返す。",
  strict: true,
  input_schema: { type: "object" as const, properties: {}, required: [], additionalProperties: false },
};

const GET_REFLECTIONS = {
  name: "get_reflections",
  description:
    "週次レビューで、人間が自分の言葉で書いた答えを、新しい週から読む。問いは3つ: 今週いちばん気になっていること・それについてどうしたいか・やめること減らすこと。weeks 週分(既定8、最大26)。",
  strict: true,
  input_schema: {
    type: "object" as const,
    properties: { weeks: { type: "integer", description: "何週分読むか(既定8、最大26)" } },
    required: [],
    additionalProperties: false,
  },
};

/** やりたい事の案を出す道具。この回の最後に1回だけ呼ぶ */
export const PROPOSE_WANTS = {
  name: "propose_wants",
  description: `やりたい事の表の案と、今週わかった事を出す。人間が見て、決める・直す・外す(この道具では決めない)。読み終えたら、この回の最後に1回だけ呼ぶ。items は1〜${WANTS_PER_RUN}件。決まりと違う形の案と、前からある物と同じ案は、アプリが外す。learned は1〜3行で、秘書の画面の「育ちの記録」に出る。`,
  strict: true,
  input_schema: {
    type: "object" as const,
    properties: {
      items: {
        type: "array",
        description: `案。1〜${WANTS_PER_RUN}件`,
        items: {
          type: "object",
          properties: {
            text: { type: "string", description: `やりたい事。人間が口で言う短いふつうの日本語(${WANT_TEXT_MAX}字まで)` },
            reason: { type: "string", description: `そう思った訳。場所だけを書く(${WANT_REASON_MAX}字まで。例: #1194 のコメント・12/6 の聞き取り・計画【ロボット】)` },
            weight: { type: "string", enum: ["high", "mid", "low"], description: "重み。high=何度も・最近も出る、mid=時々出る、low=少ないが続いている" },
            replaces_id: { type: "integer", description: "決めたやりたい事の言い直しの時だけ、その id。人間が決めると、元の物は外れる" },
          },
          required: ["text", "reason", "weight"],
          additionalProperties: false,
        },
      },
      learned: {
        type: "array",
        description: "今週わかった事(#1371)。人間について、この週の記録から新しく分かった事を1〜3行。1行60字まで。人間に話すように書く。お金の額は書かない",
        items: { type: "string" },
      },
    },
    required: ["items", "learned"],
    additionalProperties: false,
  },
};

/** 週のふり返りのまとめと、自分の決まりを直す案を出す道具 */
export const PROPOSE_NOTES = {
  name: "propose_notes",
  description: `週のふり返りを出す。summary は人間が読むまとめ(${SUMMARY_MAX}字まで)。notes は自分の決まりを直す案(0〜${NOTES_PER_REVIEW}件)。人間が採った決まりだけが、次の回から自分の決まりになる。1回だけ呼ぶ。`,
  strict: true,
  input_schema: {
    type: "object" as const,
    properties: {
      summary: { type: "string", description: `人間への短いまとめ(${SUMMARY_MAX}字まで)` },
      notes: {
        type: "array",
        description: `決まりの案。0〜${NOTES_PER_REVIEW}件`,
        items: {
          type: "object",
          properties: {
            text: { type: "string", description: `決まりの文(${NOTE_TEXT_MAX}字まで)。次の回の自分が読んで、そのまま従える形` },
            why: { type: "string", description: `そう思った訳(${NOTE_WHY_MAX}字まで)` },
          },
          required: ["text", "why"],
          additionalProperties: false,
        },
      },
    },
    required: ["summary", "notes"],
    additionalProperties: false,
  },
};

/** 答えの下書きを出す道具(段2)。この回の最後に1回だけ呼ぶ。送るかは、人間とアプリが決める */
export const PROPOSE_DRAFTS = {
  name: "propose_drafts",
  description: `AI の質問と報告への、答えの下書きを出す。人間が見て「この答えで送る」か、直して送る(この道具では送らない)。読み終えたら、この回の最後に1回だけ呼ぶ。items は1〜${DRAFTS_PER_RUN}件で、【アプリ】が渡した物だけ。形の違う下書きは、アプリが外す。`,
  strict: true,
  input_schema: {
    type: "object" as const,
    properties: {
      items: {
        type: "array",
        description: `下書き。1〜${DRAFTS_PER_RUN}件。1つの物に1件`,
        items: {
          type: "object",
          properties: {
            target: { type: "string", enum: ["question", "report"], description: "question=質問、report=報告" },
            id: { type: "integer", description: "【アプリ】の見出しの番号(質問は [質問 q番号] の番号、報告は [報告 #番号] の番号)" },
            option: { type: "integer", description: "選択肢のある質問: 選ぶ選択肢の番号(1から)。選択肢のある質問では必ず選ぶ" },
            text: { type: "string", description: `選択肢の無い質問だけ: 答えの文(${DRAFT_TEXT_MAX}字まで)` },
            action: { type: "string", enum: ["approve", "reject", "withdraw"], description: "報告だけ: approve=完了にする、reject=続けて依頼する、withdraw=取り下げる" },
            reject_text: { type: "string", description: `報告で reject の時だけ: 続けて頼む事(${REJECT_TEXT_MAX}字まで)。決める事のある報告では書かない` },
            picks: { type: "array", items: { type: "integer" }, description: "決める事のある報告で reject の時だけ: 決める事の順に、選ぶ選択肢の番号(1から)。全部の決める事に1つずつ。足した選択肢を選ぶ時は、元の選択肢の次の番号" },
            extras: {
              type: "array",
              description: `決める事のある報告だけ: 足りない選択肢を足す(任意。決める事1つに1つまで。選択肢がもう4つある所には足せない)。${OPTION_MAX}字まで。元の選択肢の言い換えは足さない`,
              items: {
                type: "object",
                properties: { decision: { type: "integer", description: "決める事の番号(1から)" }, option: { type: "string", description: "足す選択肢(1行)" } },
                required: ["decision", "option"],
                additionalProperties: false,
              },
            },
            reason: { type: "string", description: `そう選んだ訳。場所だけを書く(${DRAFT_REASON_MAX}字まで。例: 前に同じ形で決めた(#1194 の答え))` },
          },
          required: ["target", "id", "reason"],
          additionalProperties: false,
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  },
};

/**
 * 秘書の質問(#1336・#1371)を出す道具。この回の最後に1回だけ呼ぶ。人間が窓で答えると、答えが決まりになる。
 * 作る数の上限は、アプリが数える(答えていない物と合わせて3つ)。satisfied が false なら、人間が答え終えた後に次の回を続ける
 */
export const PROPOSE_ASKS = {
  name: "propose_asks",
  description: `人間への質問を出す。人間の決め方で、あなたが分からない所を聞く。人間は窓で1つずつ答えるか「今は答えない」を押す。答えは、あなたの決まり(あなたの言葉)になる。読み終えたら、この回の最後に1回だけ呼ぶ。items は0件から【アプリ】の「今回作ってよい数」まで(多くて${ASKS_OPEN_MAX}件)。形の違う質問と、前と同じ質問は、アプリが外す。satisfied は、この質問の後も確かめたい事が残るなら false(人間が答え終えると、次の回がすぐ動く)、今はこれで十分なら true。`,
  strict: true,
  input_schema: {
    type: "object" as const,
    properties: {
      items: {
        type: "array",
        description: "質問。聞く事が無ければ空でよい",
        items: {
          type: "object",
          properties: {
            text: { type: "string", description: `質問の文(${ASK_TEXT_MAX}字まで)。前のやり取りを覚えていない人間がスマホで読む。何の話かを先に書く` },
            options: {
              type: "array",
              description: `選択肢(0〜${ASK_OPTIONS_MAX}個。1つ${ASK_OPTION_MAX}字まで)。人間はいつも書いても答えられる。選択肢が合わない時は空`,
              items: { type: "string" },
            },
            why: { type: "string", description: `なぜ聞くか(${ASK_WHY_MAX}字まで)。どの下書き・判断・やりたい事で迷ったか` },
            diff: { type: "integer", description: "「なぜ違ったか」の質問の時だけ、【アプリ】の [違い 番号] の番号。1回に1つまで" },
          },
          required: ["text", "options", "why"],
          additionalProperties: false,
        },
      },
      satisfied: {
        type: "boolean",
        description: "今はこれで十分なら true。この質問の後も確かめたい事が残るなら false(人間が答え終えると、次の質問の回がすぐ動く)",
      },
    },
    required: ["items", "satisfied"],
    additionalProperties: false,
  },
};

/**
 * 止まったタスクの朝の報告(#1754)を出す道具。この回の最後に1回だけ呼ぶ。アプリが確かめて、ホームの頭に出す
 */
export const PROPOSE_STALL = {
  name: "propose_stall",
  description: `きょう人間に聞く物を、多くて${STALL_SHOWN}件選び、1件ずつ、訳の見立て・案・人間の分・AI の分を書く。人間はホームで、案のボタン・「返事を書く」・「もう聞かない」のどれかで答える。あなたは何も変えない。読み終えたら、この回の最後に1回だけ呼ぶ。`,
  strict: true,
  input_schema: {
    type: "object" as const,
    properties: {
      items: {
        type: "array",
        description: `きょう聞く物(1〜${STALL_SHOWN}件。先に聞く物から)`,
        items: {
          type: "object",
          properties: {
            seq: { type: "integer", description: "【アプリ】の一覧のタスクの番号(#の後の数)" },
            why: { type: "string", description: `止まっている訳の見立て(${STALL_WHY_MAX}字まで。1行)。日数や回数は画面に出るので、書かない。例: 相手に何を渡すかが決まっていない` },
            plan: { type: "string", enum: [...STALL_PLANS], description: "案。go = 進める / split = AI の分を切り出して先に任せる / nudge = AI に返事を頼む(人間が書いたのに AI が返していない物) / merge = ほかのタスクに合流する / rest = 寝かせる(いつかへ下げる) / drop = やめる" },
            step: { type: "string", description: `人間の分(${STALL_STEP_MAX}字まで。1行。画面に「あなたの分」と出る)。go は5分でできる最初の一歩。split は AI の分が済んだ後の一歩でもよい。nudge は返事が届いたらする事。合流する時は、合流先に残す事。寝かせる・やめる時は、それでも進めたい時の一歩。例: 渡す資料を1つ選び、番号を返す` },
            ai_part: { type: "string", description: `AI がする事(${STALL_AI_PART_MAX}字まで。1行)。調べ物・比べる・下書き・返事まで。何をどうするかを、動詞で終わる文で書く。例: 近くの店の、営業日と値段を調べる。無ければ空の文字。split と nudge の時は必ず書く` },
            ai_to: { type: "string", enum: ["business", "private", "dev", "none"], description: "AI がする事を頼む相手。business = 事業AI / private = プライベートAI / dev = 開発AI / none = AI がする事が無い" },
            merge_into: { type: "integer", description: "merge の時、合流する先のタスクの番号。ほかの案では 0" },
          },
          required: ["seq", "why", "plan", "step", "ai_part", "ai_to", "merge_into"],
          additionalProperties: false,
        },
      },
      ask_more: {
        type: "array",
        description: "担当の AI の1回目の答えで足りない物だけ、もう1回聞く。答えは、次の朝の回で読める。無ければ空の配列",
        items: {
          type: "object",
          properties: {
            seq: { type: "integer", description: "一覧のタスクの番号" },
            question: { type: "string", description: `聞く事を1つ(${CONSULT_QUESTION_MAX}字まで)` },
          },
          required: ["seq", "question"],
          additionalProperties: false,
        },
      },
    },
    required: ["items", "ask_more"],
    additionalProperties: false,
  },
};

const byName = <T extends { name: string }>(list: T[]) => [...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

/** 表を見直す回の道具(読む道具 + propose_wants。名前の順) */
export const WANTS_TOOLS = byName([
  ...CHAT_TOOLS.filter((t) => (SHARED_READ_TOOLS as readonly string[]).includes(t.name)),
  GET_COMMENTS,
  GET_PLANS,
  GET_REFLECTIONS,
  PROPOSE_WANTS,
]);
/** 下書きの回の道具(読む道具 + propose_drafts。名前の順) */
export const DRAFTS_TOOLS = byName([
  ...CHAT_TOOLS.filter((t) => (SHARED_READ_TOOLS as readonly string[]).includes(t.name)),
  GET_COMMENTS,
  GET_PLANS,
  GET_REFLECTIONS,
  PROPOSE_DRAFTS,
]);
/** 秘書長の質問の回の道具(読む道具 + propose_asks。名前の順) */
export const ASKS_TOOLS = byName([
  ...CHAT_TOOLS.filter((t) => (SHARED_READ_TOOLS as readonly string[]).includes(t.name)),
  GET_COMMENTS,
  GET_PLANS,
  GET_REFLECTIONS,
  PROPOSE_ASKS,
]);
/** 止まったタスクの朝の報告の回の道具(読む道具 + propose_stall。名前の順。#1754) */
export const STALL_TOOLS = byName([
  ...CHAT_TOOLS.filter((t) => (SHARED_READ_TOOLS as readonly string[]).includes(t.name)),
  GET_COMMENTS,
  GET_PLANS,
  GET_REFLECTIONS,
  PROPOSE_STALL,
]);
/** 日付なしの仕分けの下書きを出す道具(#1485)。この回の最後に1回だけ呼ぶ */
export const PROPOSE_TRIAGE = {
  name: "propose_triage",
  description: `日付なしの人間のタスクの、行き先と訳を下書きする。人間は行き先ごとに「このとおり」を1回押す。違う物だけ「外す」。あなたは何も変えない。【アプリ】の一覧の全部に1つずつ(多くて${TRIAGE_PER_RUN}件)。一覧に無い番号・知らない行き先は、アプリが外す。読み終えたら、この回の最後に1回だけ呼ぶ。`,
  strict: true,
  input_schema: {
    type: "object" as const,
    properties: {
      items: {
        type: "array",
        description: "タスクごとの下書き",
        items: {
          type: "object",
          properties: {
            seq: { type: "integer", description: "【アプリ】の一覧のタスクの番号(#の後の数)" },
            dest: {
              type: "string",
              enum: ["week", "later", "ai", "drop"],
              description: "行き先。week = 今週やる / later = いつか(Backlog) / ai = AI に下調べを頼む / drop = やめる候補",
            },
            why: { type: "string", description: `訳(${TRIAGE_WHY_MAX}字まで)。人間がスマホで1行で読む。目標・計画・日数など、決め手を書く` },
          },
          required: ["seq", "dest", "why"],
          additionalProperties: false,
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  },
};
/** 仕分けの回の道具(一覧は最初の発言で渡すので、読む道具は要らない。費用を抑える) */
export const TRIAGE_TOOLS = [PROPOSE_TRIAGE];

/** 今夜の順番を出す道具(#1759)。この回の最後に1回だけ呼ぶ */
export const PROPOSE_EVENING = {
  name: "propose_evening",
  description: `今夜(20:00〜23:45)の順番を作る。【アプリ】の一覧の全部を1回ずつ、やる順に並べて書く。人間は、上から順にやる。時間に入る分だけを画面に出し、入らない物は件数だけを出すので、先にやる物ほど上に置く。考えないと進まない物(think)は、アプリが担当の AI に下ごしらえを頼み、済むまで順番に出さない。`,
  strict: true,
  input_schema: {
    type: "object" as const,
    properties: {
      items: {
        type: "array",
        description: "一覧の全部。今夜やる順(先にやる物から)。reply と day は、最後にまとめて書いてよい",
        items: {
          type: "object",
          properties: {
            seq: { type: "integer", description: "【アプリ】の一覧のタスクの番号(#の後の数)" },
            kind: {
              type: "string",
              enum: [...EVENING_KINDS],
              description:
                "見分け。hands = 手を動かせば進む / think = 考えないと進まない(何を決めるか・どう作るかが、まだ決まっていない)/ pick = AI の質問か報告に答えれば進み、今夜答えると大事な物が動く / reply = AI への返事で、順番の後でよい / day = 昼や外でやる物(店・役所・電話・人に会う・朝の習慣)",
            },
            minutes: { type: "integer", description: "今夜かかる分(5〜180。5分刻み)。大きい物は、今夜やる分だけを数える。見積が無ければ、手順と説明から見る" },
            why: { type: "string", description: `なぜこの順か(${EVENING_WHY_MAX}字まで。1行)。hands・think・pick には必ず書く。ほかは空の文字。例: 締切が明日で、これが済むと、後ろの2件が動く` },
            first: { type: "string", description: `最初の一歩(${EVENING_FIRST_MAX}字まで。1行)。hands には必ず書く。ほかは空の文字。座って5分で始められる動作を1つ。例: ノートを開き、2つ目の図の数字を写す` },
            ask: { type: "string", description: `担当の AI に頼む下ごしらえ(${PREP_QUESTION_MAX}字まで。1行)。think には必ず書く。ほかは空の文字。何を決めれば進むかを、選択肢と勧めで出してもらう。例: 比べる軸を2つに絞り、先に作る方の案を2つ出してください` },
          },
          required: ["seq", "kind", "minutes", "why", "first", "ask"],
          additionalProperties: false,
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  },
};
/** 今夜の順番の回の道具(候補は最初の発言で渡すので、読む道具は要らない。費用を抑える) */
export const EVENING_TOOLS = [PROPOSE_EVENING];

/** 週のふり返りの回の道具(数と直しは決まり文の後の文で渡すので、読む道具は要らない) */
export const REVIEW_TOOLS = [PROPOSE_NOTES];

/** 読む道具の名前(案を出す道具は入れない) */
export const READ_TOOL_NAMES = new Set(WANTS_TOOLS.map((t) => t.name).filter((n) => n !== PROPOSE_WANTS.name));

// ---- クローンだけの読む道具 ----

const CommentsInput = z.object({ days: z.number().int().min(1).max(60).optional() });
const ReflectionsInput = z.object({ weeks: z.number().int().min(1).max(26).optional() });

/** 人間のコメント(新しい順)。消したタスクのコメントと、秘書や話し相手の AI が文にした物(#1838・#1846)は読まない(人間の言葉ではない) */
export function getComments(input: { days?: number }, now = Date.now()): string {
  const days = input.days ?? 14;
  const since = new Date(now - days * 86_400_000).toISOString();
  const rows = getDb().all<{ created_at: string; detail: string | null; seq: number | null; title: string }>(
    sql`SELECT a.created_at, a.detail, t.seq, t.title FROM activity_log a JOIN tasks t ON t.id = a.task_id
      WHERE a.action = 'comment' AND a.actor = 'human' AND a.created_at >= ${since} ORDER BY a.id DESC LIMIT 80`
  );
  const lines = rows
    .map((r) => {
      let text = "";
      try {
        text = String((JSON.parse(r.detail ?? "{}") as { text?: unknown }).text ?? "");
      } catch {
        // 読めないコメントは飛ばす
      }
      return text.trim() && !penOf(r.detail) ? `${nowLabel(new Date(r.created_at))} #${r.seq ?? "?"} ${r.title}: ${clip(text.replace(/\s+/g, " ").trim(), 300)}` : null;
    })
    .filter((l): l is string => !!l);
  if (lines.length === 0) return `この${days}日に、人間が書いたコメントはありません。`;
  return clip(`人間のコメント(この${days}日。新しい順に${lines.length}件)\n${lines.join("\n")}`, READ_LIMIT);
}

/** 走っている計画と、そのメモ */
export function getPlans(): string {
  const plans = runningPlans();
  if (plans.length === 0) return "走っている計画はありません。";
  const notes = planNotes(plans.map((p) => p.key));
  const step = (s: { seq: number | null; title: string }) => `#${s.seq ?? "?"} ${s.title}`;
  const out = plans.slice(0, 40).map((p) => {
    const n = notes.get(p.key);
    // 人間・AI が付けた名前(#1501)があれば、その名前で呼ぶ。段の題名での呼び方も添える(段の題名は変えないため)
    const head = n?.name ? `計画「${n.name}」(タスクの題名では ${p.kind === "label" ? `【${p.title}】` : `「${p.title}」`})` : `計画「${p.title}」`;
    const lines = [`${head}(タスク${p.total}件のうち${p.done}件が済み${p.dueDate ? `・締切 ${p.dueDate}` : ""})`];
    if (n?.purpose) lines.push(`  目的: ${clip(n.purpose, 200)}`);
    if (n?.finish) lines.push(`  終わりの形: ${clip(n.finish, 200)}`);
    if (n?.why) lines.push(`  切り方の考え: ${clip(n.why, 200)}`);
    if (p.next) lines.push(`  次のタスク: ${step(p.next)}`);
    if (p.stuck.length) lines.push(`  止まっているタスク: ${p.stuck.map(step).join("、")}`);
    if (p.lastMovedAt) lines.push(`  最後に動いた: ${nowLabel(new Date(p.lastMovedAt))}`);
    return lines.join("\n");
  });
  const more = plans.length > 40 ? `\n(ほかに ${plans.length - 40}件)` : "";
  return clip(`走っている計画(${plans.length}件)\n${out.join("\n")}${more}`, READ_LIMIT);
}

/** 週次レビューの答え(新しい週から) */
export function getReflections(input: { weeks?: number }): string {
  const weeks = input.weeks ?? 8;
  const rows = getDb().all<{ week: string; concern: string; wish: string; let_go: string }>(
    sql`SELECT week, concern, wish, let_go FROM reflections ORDER BY week DESC LIMIT ${weeks}`
  );
  if (rows.length === 0) return "週次レビューの答えは、まだありません。";
  const one = (s: string) => (s.trim() ? clip(s.replace(/\s+/g, " ").trim(), 400) : "(空)");
  const out = rows.map((r) =>
    [`${r.week} の週`, `  気になっていること: ${one(r.concern)}`, `  どうしたいか: ${one(r.wish)}`, `  やめること・減らすこと: ${one(r.let_go)}`].join("\n")
  );
  return clip(`週次レビューの答え(新しい週から${rows.length}週)\n${out.join("\n")}`, READ_LIMIT);
}

/**
 * 読む道具を1つ動かす。受付の読む道具は受付の動かし方のまま(lib/chat/tools.ts)。
 * 読む道具でない名前は断る(受付の札の道具を、クローンからは動かさない)
 */
export async function runCloneRead(name: string, input: unknown, now = Date.now()): Promise<{ content: string; isError: boolean }> {
  if (!READ_TOOL_NAMES.has(name)) return { content: `${name} という読む道具はありません。`, isError: true };
  try {
    if (name === "get_comments") {
      const p = CommentsInput.safeParse(input ?? {});
      return p.success ? { content: getComments(p.data, now), isError: false } : { content: "コメントを読めませんでした。days は1〜60です。", isError: true };
    }
    if (name === "get_plans") return { content: getPlans(), isError: false };
    if (name === "get_reflections") {
      const p = ReflectionsInput.safeParse(input ?? {});
      return p.success ? { content: getReflections(p.data), isError: false } : { content: "週次レビューの答えを読めませんでした。weeks は1〜26です。", isError: true };
    }
    const r = await runChatTool(name, input, { now });
    return { content: r.content, isError: r.isError };
  } catch (e) {
    return { content: e instanceof Error ? e.message : "読めませんでした。", isError: true };
  }
}
