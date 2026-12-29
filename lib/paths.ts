/**
 * 道筋(#1757)。「なぜ今これをやっているか」を、考えた順に読める話として残す。
 *
 * - 書くのは担当の AI だけ。人間に手入れをさせない。人間が答えを返すたびに、start_session と complete_task が「まだ書いていない答え」を知らせる
 * - 計画とは、段に書いたタスクの番号でつながる。計画の名前や形が変わっても切れず、計画に入っていないタスクの話も書ける
 * - 人間の言葉は、タスクの記録に有る物だけを載せる。無い言葉は断る(AI が縮めた言葉を、本人の言葉として出さないため)
 * - 夜に預かった物(#1748)の状態は、朝まで出さない。話そのものは、人間が自分で開いて読む物なので、夜でも出す
 */
import { sql } from "drizzle-orm";
import { aiFamilyRoot } from "./aliases";
import { linkedAi } from "./chief/consult";
import { getDb } from "./db";
import { openPrerequisiteMap } from "./deps";
import { nightHeldTasks } from "./night";
import {
  parseAhead,
  parsePathPurpose,
  parseStep,
  parseTitle,
  PATH_LIMITS,
  PathError,
  type PathAhead,
  type PathLink,
  type PathStepBody,
  type PathTaskRef,
  type PathView,
} from "./pathRules";
import { runningPlans } from "./plans";
import { HELD_STATE, refState } from "./refState";
import { addComment, getTask, todayStr } from "./tasks";

interface Row {
  id: number;
  title: string;
  purpose: string;
  steps: string;
  ahead: string;
  updated_by: string;
  updated_at: string;
  checked_at: string;
}
export interface Path extends Omit<Row, "steps" | "ahead"> {
  steps: PathStepBody[];
  ahead: PathAhead[];
}
const toPath = (r: Row): Path => ({ ...r, steps: JSON.parse(r.steps) as PathStepBody[], ahead: JSON.parse(r.ahead) as PathAhead[] });
export const allPaths = (): Path[] => getDb().all<Row>(sql`SELECT * FROM paths ORDER BY id`).map(toPath);
const pathOf = (id: number): Path | null => {
  const r = getDb().get<Row>(sql`SELECT * FROM paths WHERE id = ${id}`);
  return r ? toPath(r) : null;
};
const seqsOf = (p: Pick<Path, "steps">): number[] => [...new Set(p.steps.flatMap((s) => s.seqs))];
const numbers = (list: readonly number[]) => sql.join(list.map((n) => sql`${n}`), sql`, `);

/** 人間の言葉。コメント・差し戻し・質問への答え。注記と、質問の答えの写しは除く(答えは questions から数える)。秘書が書いて人間が押した物(#1838)も除く */
interface Word {
  seq: number;
  at: string;
  text: string;
}
function humanWords(seqs: readonly number[]): Word[] {
  if (seqs.length === 0) return [];
  return getDb().all<Word>(sql`
    SELECT t.seq AS seq, a.created_at AS at, coalesce(json_extract(a.detail, '$.text'), '') AS text
      FROM activity_log a JOIN tasks t ON t.id = a.task_id
      WHERE t.seq IN (${numbers(seqs)}) AND a.actor = 'human' AND a.action = 'comment' AND json_valid(a.detail)
        AND coalesce(json_extract(a.detail, '$.kind'), '') NOT IN ('note', 'answer', 'withdraw') AND json_extract(a.detail, '$.pen') IS NULL
    UNION ALL
    SELECT t.seq, q.answered_at, q.answer
      FROM questions q JOIN tasks t ON t.id = q.task_id
      WHERE t.seq IN (${numbers(seqs)}) AND q.answered_by = 'human' AND q.answered_at IS NOT NULL AND q.answer NOT LIKE '(取り下げ:%'
    ORDER BY at`);
}

const bare = (s: string) => s.replace(/\s+/g, "");
/** 記録に有る言葉か。途中を「…」で省いた時は、残した部分が、その順に有るか */
function quotes(record: string, text: string): boolean {
  const all = bare(record);
  let from = 0;
  const parts = bare(text).split(/…+/).filter(Boolean);
  for (const p of parts) {
    const i = all.indexOf(p, from);
    if (i < 0) return false;
    from = i + p.length;
  }
  return parts.length > 0;
}
/** その言葉を、人間が書いた時刻。タスクのコメントと答え、人間が作ったタスクの題名と説明から探す */
function saidAt(seq: number, text: string): string {
  const found = humanWords([seq]).find((w) => quotes(w.text, text));
  if (found) return found.at;
  const t = getDb().get<{ body: string; at: string }>(
    sql`SELECT title || char(10) || coalesce(description, '') AS body, created_at AS at FROM tasks WHERE seq = ${seq} AND created_by = 'human'`
  );
  if (t && quotes(t.body, text)) return t.at;
  throw new PathError(`#${seq} に、人間の言葉「${text.slice(0, 30)}」がありません。記録のとおりに写してください(途中を省く時は「…」)`);
}

function stepFrom(v: unknown): PathStepBody {
  const s = parseStep(v);
  const have = new Set(getDb().all<{ seq: number }>(sql`SELECT seq FROM tasks WHERE seq IN (${numbers(s.seqs)})`).map((r) => r.seq));
  const missing = s.seqs.filter((n) => !have.has(n));
  if (missing.length) throw new PathError(`${missing.map((n) => `#${n}`).join("・")} のタスクがありません`);
  const said = s.said.map((q) => ({ ...q, at: saidAt(q.seq, q.text) }));
  return { ...s, seqs: [...new Set([...s.seqs, ...said.map((q) => q.seq)])], said };
}

export interface PathWrite {
  /** 直す道筋の番号。無ければ、新しく作る */
  path?: number;
  title?: unknown;
  purpose?: unknown;
  /** 段。no があればその段を書き直し、無ければ終わりに足す */
  steps?: unknown;
  /** 消す段の番号 */
  drop?: unknown;
  /** この先。渡した時は、全部を置き換える */
  ahead?: unknown;
}

/** 道筋を書く。何も渡さずに path だけを渡すと、「見直したが、足す段は無い」の印になる */
export function writePath(w: PathWrite, actor: string, now = new Date()): PathView {
  const at = now.toISOString();
  const rows = Array.isArray(w.steps) ? w.steps : w.steps === undefined ? [] : [w.steps];
  const before = w.path === undefined ? null : pathOf(w.path);
  if (w.path !== undefined && !before) throw new PathError(`道筋 ${w.path} がありません`);

  const steps: (PathStepBody | null)[] = [...(before?.steps ?? [])];
  const at1 = (n: unknown, label: string): number => {
    const i = Number(n);
    if (!Number.isInteger(i) || i < 1 || i > (before?.steps.length ?? 0)) throw new PathError(`${label}: ${String(n)}番目の区切りがありません(今は${before?.steps.length ?? 0}個)`);
    return i - 1;
  };
  for (const r of rows) {
    const no = (r as { no?: unknown } | null)?.no;
    const s = stepFrom(r);
    if (no === undefined || no === null) steps.push(s);
    else steps[at1(no, "no")] = s;
  }
  for (const n of Array.isArray(w.drop) ? w.drop : []) steps[at1(n, "drop")] = null;
  const next = steps.filter((s): s is PathStepBody => s !== null);
  if (next.length === 0) throw new PathError("話の区切り(steps)を、1つから書いてください");
  if (next.length > PATH_LIMITS.steps) throw new PathError(`話の区切りは${PATH_LIMITS.steps}個までです。古い区切りをまとめてください`);

  const title = w.title === undefined && before ? before.title : parseTitle(w.title);
  const purpose = w.purpose === undefined && before ? before.purpose : parsePathPurpose(w.purpose);
  const ahead = w.ahead === undefined && before ? before.ahead : parseAhead(w.ahead);

  const db = getDb();
  if (!before) {
    // 同じ話の道筋を2本作らない。半分より多いタスクが、もう1本に入っていれば、そちらへ足す
    const seqs = seqsOf({ steps: next });
    const same = allPaths().find((p) => {
      const have = new Set(seqsOf(p));
      return seqs.filter((n) => have.has(n)).length * 2 > seqs.length;
    });
    if (same) throw new PathError(`同じ話の道筋が、もうあります(path: ${same.id}「${same.title}」)。path を付けて、そちらに足してください`);
    const { id } = db.get<{ id: number }>(sql`INSERT INTO paths (title, purpose, steps, ahead, created_by, created_at, updated_by, updated_at, checked_at)
      VALUES (${title}, ${purpose}, ${JSON.stringify(next)}, ${JSON.stringify(ahead)}, ${actor}, ${at}, ${actor}, ${at}, ${at}) RETURNING id`)!;
    return getPath(id)!;
  }
  const changed = rows.length > 0 || next.length !== before.steps.length || w.title !== undefined || w.purpose !== undefined || w.ahead !== undefined;
  db.run(sql`UPDATE paths SET title = ${title}, purpose = ${purpose}, steps = ${JSON.stringify(next)}, ahead = ${JSON.stringify(ahead)}, checked_at = ${at},
    updated_by = ${changed ? actor : before.updated_by}, updated_at = ${changed ? at : before.updated_at} WHERE id = ${before.id}`);
  return getPath(before.id)!;
}

function refs(seqs: readonly number[]): PathTaskRef[] {
  if (seqs.length === 0) return [];
  const held = nightHeldTasks();
  const waits = openPrerequisiteMap();
  const today = todayStr();
  const ids = getDb().all<{ id: string }>(sql`SELECT id FROM tasks WHERE seq IN (${numbers(seqs)}) ORDER BY seq`);
  return ids.flatMap(({ id }) => {
    const t = getTask(id);
    if (!t || t.seq === null) return [];
    return [{ id, seq: t.seq, title: t.title, ...(held.has(id) ? HELD_STATE : refState(t, today, waits.has(id))) }];
  });
}
const isOpen = (r: PathTaskRef) => r.tone !== "done";

export function getPath(id: number): PathView | null {
  const p = pathOf(id);
  if (!p) return null;
  const tasks = refs(seqsOf(p));
  return {
    id: p.id,
    title: p.title,
    purpose: p.purpose,
    steps: p.steps,
    ahead: p.ahead,
    tasks,
    open: tasks.some(isOpen),
    waiting: humanWords(seqsOf(p)).filter((w) => w.at > p.checked_at).length,
    checkedAt: p.checked_at,
    updatedAt: p.updated_at,
  };
}

/** 渡したタスクの番号のどれかが出てくる道筋。新しく直した物が先 */
export function pathsWith(seqs: readonly number[], paths: readonly Path[] = allPaths()): PathLink[] {
  const want = new Set(seqs);
  return paths
    .filter((p) => seqsOf(p).some((n) => want.has(n)))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map((p) => ({ id: p.id, title: p.title, steps: p.steps.length, no: null }));
}
/** タスクの詳細に出す道筋。段は、そのタスクが最後に出てくる所 */
export const pathsOfTask = (seq: number | null): PathLink[] =>
  seq === null
    ? []
    : pathsWith([seq]).map((l) => ({ ...l, no: pathOf(l.id)!.steps.findLastIndex((s) => s.seqs.includes(seq)) + 1 }));

/** 全部の道筋。頭の地図の、どの計画にも出ない物を拾うのに使う */
export const pathLinks = (): PathLink[] => {
  const paths = allPaths();
  return pathsWith(paths.flatMap(seqsOf), paths);
};

/** 報告した AI に返す一言。このタスクの話の道筋に、まだ書いていない人間の答えがある時だけ */
export function pathNudge(seq: number | null): string | null {
  const p = pathsOfTask(seq).map((l) => getPath(l.id)!).find((v) => v.waiting > 0);
  return p
    ? `このタスクの話の道筋「${p.title}」(path: ${p.id})に、まだ書いていない人間の答えが${p.waiting}件あります。話が進んでいれば write_path で話の区切りを1つ足し、足す区切りが無ければ path だけを渡してください`
    : null;
}

const rootOf = (id: string) => aiFamilyRoot(id.startsWith("ai:") ? id : `ai:${id}`);
/** そのタスクの話を書く AI。担当が分からなければ null */
function writerOf(seq: number): string | null {
  const row = getDb().get<{ id: string }>(sql`SELECT id FROM tasks WHERE seq = ${seq}`);
  const task = row && getTask(row.id);
  const ai = task ? linkedAi(task) : null;
  return ai ? rootOf(ai) : null;
}

export interface PathDue {
  path: number;
  title: string;
  /** まだ道筋に入っていない、人間の答えと返信があるタスク */
  tasks: string[];
}
/** 人間が答えたのに、まだ見直していない道筋。書くのは、いちばん新しい答えのあるタスクの担当の AI */
export function pathsDue(me: string): PathDue[] {
  return allPaths().flatMap((p) => {
    const news = humanWords(seqsOf(p)).filter((w) => w.at > p.checked_at);
    if (news.length === 0) return [];
    if ((writerOf(news.at(-1)!.seq) ?? rootOf(p.updated_by)) !== rootOf(me)) return [];
    return [{ path: p.id, title: p.title, tasks: [...new Set(news.map((w) => w.seq))].map((n) => `#${n}`) }];
  });
}

/** 道筋が要るほど、やりとりが重なった話。人間の答えと返信の数で見る */
export const PATH_WORTH = 6;
/** 人間の最後の言葉から、この日数を過ぎた話は頼まない。もう動いていない話を書いても、思い出す場面が無い */
export const PATH_FRESH_DAYS = 14;
/** 1つの AI に頼むのは、この時間に1本まで。続けて書かせると、ほかの依頼に使う分が減る */
export const PATH_REST_HOURS = 20;
export interface PathWanted {
  name: string;
  tasks: string[];
  words: number;
}
/** まだ道筋の無い話のうち、いちばんやりとりの多い1つ。AI が、手の空いた時に1本ずつ書く */
export function pathWanted(me: string, nowMs: number = Date.now()): PathWanted | null {
  const since = new Date(nowMs - PATH_REST_HOURS * 3600_000).toISOString();
  const wrote = getDb().all<{ by: string }>(sql`SELECT created_by AS by FROM paths WHERE created_at > ${since}`);
  if (wrote.some((r) => rootOf(r.by) === rootOf(me))) return null;
  const covered = new Set(allPaths().flatMap(seqsOf));
  const talk = new Map(
    getDb()
      .all<{ seq: number; n: number; last: string }>(
        sql`SELECT seq, SUM(n) AS n, MAX(last) AS last FROM (
          SELECT t.seq AS seq, COUNT(*) AS n, MAX(a.created_at) AS last FROM activity_log a JOIN tasks t ON t.id = a.task_id
            WHERE t.seq IS NOT NULL AND t.recur IS NULL AND t.recur_from IS NULL AND a.actor = 'human' AND a.action = 'comment' AND json_valid(a.detail)
              AND coalesce(json_extract(a.detail, '$.kind'), '') NOT IN ('note', 'answer', 'withdraw') AND json_extract(a.detail, '$.pen') IS NULL GROUP BY t.seq
          UNION ALL
          SELECT t.seq, COUNT(*), MAX(q.answered_at) FROM questions q JOIN tasks t ON t.id = q.task_id
            WHERE t.seq IS NOT NULL AND t.recur IS NULL AND t.recur_from IS NULL AND q.answered_by = 'human' AND q.answer NOT LIKE '(取り下げ:%' GROUP BY t.seq
        ) GROUP BY seq`
      )
      .map((r) => [r.seq, r])
  );
  const count = (n: number) => talk.get(n)?.n ?? 0;
  const fresh = new Date(nowMs - PATH_FRESH_DAYS * 86400_000).toISOString();
  const inPlan = new Set<number>();
  const groups = runningPlans().map((p) => {
    const seqs = [...(p.parentSeq === null ? [] : [p.parentSeq]), ...p.steps.flatMap((s) => (s.seq === null ? [] : [s.seq]))];
    seqs.forEach((n) => inPlan.add(n));
    return { name: p.title, seqs };
  });
  const singles = getDb()
    .all<{ seq: number; title: string }>(sql`SELECT seq, title FROM tasks WHERE seq IS NOT NULL AND status NOT IN ('done', 'archived')`)
    .filter((t) => count(t.seq) >= PATH_WORTH && !inPlan.has(t.seq))
    .map((t) => ({ name: t.title, seqs: [t.seq] }));
  const list = [...groups, ...singles]
    .filter((g) => !g.seqs.some((n) => covered.has(n)) && g.seqs.some((n) => (talk.get(n)?.last ?? "") > fresh))
    .map((g) => ({ ...g, words: g.seqs.reduce((n, s) => n + count(s), 0) }))
    .filter((g) => g.words >= PATH_WORTH)
    .sort((a, b) => b.words - a.words);
  for (const g of list) {
    const talked = g.seqs.filter((n) => talk.has(n));
    // いちばんやりとりの多いタスクの担当が、その話を書く
    const top = [...talked].sort((a, b) => count(b) - count(a))[0];
    if (writerOf(top) === rootOf(me)) return { name: g.name, tasks: talked.map((n) => `#${n}`), words: g.words };
  }
  return null;
}

/** 人間が「この話が分からない」を押した。担当の AI が読めるよう、その話のタスクに人間のコメントとして残す。書ける先が無ければ null */
export function askAboutStep(id: number, no: number): { task: string } | null {
  const p = pathOf(id);
  const step = p?.steps[no - 1];
  if (!p || !step) throw new PathError("その話がありません");
  // 済んだタスクに書いても AI に届かない。段のタスク → 話の全部のタスクの順に、番号の新しい、動いている物を探す
  const live = (seqs: readonly number[]) =>
    refs(seqs)
      .filter(isOpen)
      .filter((r) => getTask(r.id)?.assigneeType === "ai")
      .at(-1);
  const to = live(step.seqs) ?? live(seqsOf(p));
  if (!to) return null;
  addComment(to.id, `道筋「${p.title}」の${no}番目の話「${step.ask}」が分かりません。初めて読む人にも分かるように、書き直してください(write_path の path: ${p.id}・no: ${no})。`, "human");
  return { task: `#${to.seq}` };
}
