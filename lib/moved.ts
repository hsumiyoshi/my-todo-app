/**
 * 「最後に動いた」(#1831)。人間か AI(秘書も)が、タスクの中身を最後に変えた時刻・だれが・何を。
 *
 * 更新日時(updated_at)は使わない。自動の浮上や占有の外しでも新しくなり、コメントでは新しくならないため。
 * 決まりはここだけに置く。記録を書く時(lib/tasks.ts)・初めの埋め込み(lib/db.ts)・夜の間の伏せ方(lib/night.ts)が、同じ物を使う。
 * データベースを読む物は import しない
 */

export interface Moved {
  at: string;
  /** human / ai:<名前> / clone・chief(秘書) */
  by: string;
  /** 何が動いたか(短い言葉。「コメント」「予定・締切」) */
  what: string;
}
/** 履歴の1行(activity_log)。detail は中身の JSON */
export interface MovedLog {
  actor: string;
  action: string;
  detail: Record<string, unknown>;
  at: string;
}

/** 数えるのは、人間・AI・秘書が書いた物だけ。自動の処理(system)は数えない */
const mover = (actor: string) => actor === "human" || actor.startsWith("ai:") || actor === "clone" || actor === "chief";

/** コメントの種類ごとの呼び方。自動で付く覚え(note)と「読みました」(read)は数えない */
const COMMENTS: Record<string, string> = { report: "報告", answer: "回答", reject: "続けて依頼", withdraw: "質問の取り下げ" };
const STATUSES: Record<string, string> = { done: "完了", archived: "Archive" };
const REVIEWS: Record<string, string> = { approve: "完了", reject: "続けて依頼", withdraw: "取り下げ", undo: "取り消し" };
/** 「更新」のうち、数える欄。ここに無い欄(並び順・印など)だけの更新は数えない */
const FIELDS: Record<string, string> = {
  title: "タイトル",
  description: "説明",
  acceptance: "受け入れ条件",
  steps: "手順",
  links: "リンク",
  dueDate: "締切",
  scheduledDate: "予定",
  span: "期間",
  timeBlockStart: "時間枠",
  timeBlockEnd: "時間枠",
  estimateMin: "見積",
  actualMin: "実績",
  priority: "優先度",
  project: "プロジェクト",
  tags: "タグ",
  parentId: "親タスク",
  assigneeType: "担当",
  assigneeId: "担当",
  waitingFor: "待ち相手",
  recur: "繰り返し",
  aiModel: "AI のモデル",
  aiEffort: "AI のモデル",
};
/** 1つの操作の主役になる呼び方。続けて依頼した時の「状態」「予定」のように、一緒に付いてくる記録では置き換えない */
const MAIN = new Set(["作成", "コメント", "質問", "Archive", ...Object.values(COMMENTS), ...Object.values(REVIEWS)]);
const SAME_ACT_MS = 2000;

/** その記録が、タスクを動かしたか。動かしたなら、何が動いたか */
export function movedWhat(log: MovedLog): string | null {
  if (!mover(log.actor)) return null;
  const d = log.detail;
  switch (log.action) {
    case "create":
      return "作成";
    case "comment":
      return d.kind === undefined ? "コメント" : (COMMENTS[String(d.kind)] ?? null);
    case "memo":
      return "覚え書き";
    case "status_change":
      return STATUSES[String(d.to)] ?? "状態";
    case "claim":
      return "着手";
    case "deps":
      return "前提";
    case "review":
      return REVIEWS[String(d.result)] ?? "報告への答え";
    case "update": {
      // 質問がまだ残っている時に、続けて聞いた(状態は「判断待ち」のまま)
      if (String(d.waitingFor ?? "").startsWith("質問: ")) return "質問";
      const names = [...new Set(Object.keys(d).flatMap((k) => FIELDS[k] ?? []))];
      if (!names.length) return null;
      return names.slice(0, 3).join("・") + (names.length > 3 ? "など" : "");
    }
    default:
      return null;
  }
}

/** 記録を1つ読んだ後の「最後に動いた」。数えない記録なら、前のまま */
export function nextMoved(prev: Moved | null, log: MovedLog): Moved | null {
  const what = movedWhat(log);
  if (what === null || (prev && prev.at > log.at)) return prev;
  const same = prev && MAIN.has(prev.what) && !MAIN.has(what) && prev.by === log.actor && Date.parse(log.at) - Date.parse(prev.at) < SAME_ACT_MS;
  return { at: log.at, by: log.actor, what: same ? prev.what : what };
}

/** 履歴の中身を読む。壊れた記録は、空として扱う */
export function readDetail(raw: string | null): Record<string, unknown> {
  try {
    const v = JSON.parse(raw ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
