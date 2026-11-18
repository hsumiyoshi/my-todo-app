import { inArray, ne, sql } from "drizzle-orm";
import { getDb } from "./db";
import { tasks } from "./schema";
import { dependencyGraph } from "./deps";
import { planLabel } from "./planLabel";
import { categoryOf, DEFAULT_FRAME_SETTINGS, validateFrameSettings, type FrameSettings, type RuleKind } from "./frameRules";
import { readThemeFixes } from "./themeFixes";

/**
 * テーマの枠(#640)の、台帳の側。設定は meta に1件で持つ(タスクの表は変えない。合わなければ、設定を消すだけで元に戻る)。
 * 決まりは lib/frameRules.ts、やる順は lib/turnRank.ts にある
 */

const META_KEY = "frames.settings";

/** 保存した設定だけ(手で直した紐づけは添えない)。まだ保存していなければ、最初の形(テーマ4つ・枠なし) */
function storedFrameSettings(): FrameSettings {
  const raw = getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${META_KEY}`)?.value;
  if (!raw) return DEFAULT_FRAME_SETTINGS;
  try {
    return validateFrameSettings(JSON.parse(raw));
  } catch {
    return DEFAULT_FRAME_SETTINGS;
  }
}

/** 手で直したテーマ(#752)を、設定に添える。テーマを決める所は、どれもこの形を使う。直しが無ければ添えない */
function withFixes(settings: FrameSettings): FrameSettings {
  const f = readThemeFixes();
  if (Object.keys(f.tasks).length === 0 && Object.keys(f.labels).length === 0) return settings;
  return { ...settings, fixes: { tasks: f.tasks, labels: f.labels } };
}

/** 設定(手で直したテーマを添えた形) */
export function getFrameSettings(): FrameSettings {
  return withFixes(storedFrameSettings());
}

/**
 * 設定を確かめて保存する。おかしい所があれば FrameSettingsError を投げる。
 * 手で直したテーマ(fixes)は、届いても保存しない(別に持つ。lib/themeFixes.ts)。返す時は添える
 */
export function saveFrameSettings(input: unknown): FrameSettings {
  const settings = validateFrameSettings(input);
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${META_KEY}, ${JSON.stringify(settings)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  return withFixes(settings);
}

const parseTags = (raw: string | null): string[] => {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

/** 枠の列に出す置き場。Inbox(まだ振り分けていない)と Backlog(いつかやる)は出さない(利用者が決めた) */
export const FRAME_STATUSES = ["todo", "doing", "waiting"];

export interface FrameTask {
  id: string;
  /** 親(手で直したテーマを、親から受け継ぐのに使う。#752) */
  parentId: string | null;
  seq: number | null;
  title: string;
  status: string;
  project: string | null;
  tags: string[];
  dueDate: string | null;
  scheduledDate: string | null;
  priority: number | null;
  /** これが終わるのを待っている、終わっていないタスクの数 */
  waiting: number;
  /** 時間枠(時刻の決まった予定)。先の時刻の物は、列に入れず、その時刻に出す */
  timeBlockStart: string | null;
  timeBlockEnd: string | null;
  /** 保存してある設定で決めたテーマ。画面は、書きかけの設定でも決め直せる(tags・project・title を添えてある) */
  categoryId: string | null;
}

/**
 * 枠の列の元になるタスク: あなたの番(依存図の #632 と同じ決め方)で、置き場が Todo・Doing・判断待ちの物。
 * 並べる(やる順)のと、今の枠を決めるのは、画面でする。「今日」と「今の時刻」は、見ている人の時計で決まるため
 */
export function frameTasks(settings: FrameSettings = getFrameSettings()): FrameTask[] {
  const graph = dependencyGraph({ singles: true });
  const mine = [...graph.nodes, ...(graph.singles ?? [])].filter((n) => n.mine && FRAME_STATUSES.includes(n.status));
  if (mine.length === 0) return [];
  const rows = new Map(
    getDb()
      .select({ id: tasks.id, parentId: tasks.parentId, tags: tasks.tags, timeBlockStart: tasks.timeBlockStart, timeBlockEnd: tasks.timeBlockEnd })
      .from(tasks)
      .where(inArray(tasks.id, mine.map((n) => n.id)))
      .all()
      .map((r) => [r.id, r])
  );
  return mine.map((n) => {
    const row = rows.get(n.id);
    const tags = parseTags(row?.tags ?? null);
    const parentId = row?.parentId ?? null;
    return {
      id: n.id,
      parentId,
      seq: n.seq,
      title: n.title,
      status: n.status,
      project: n.project,
      tags,
      dueDate: n.dueDate,
      scheduledDate: n.scheduledDate,
      priority: n.priority,
      waiting: n.waiting,
      timeBlockStart: row?.timeBlockStart ?? null,
      timeBlockEnd: row?.timeBlockEnd ?? null,
      categoryId: categoryOf({ id: n.id, parentId, title: n.title, tags, project: n.project }, settings),
    };
  });
}

export interface Facet {
  value: string;
  /** その値を持つ、終わっていないタスクの数 */
  count: number;
}

/**
 * ルールの材料: 終わっていないタスクにある、計画名・タグ・プロジェクトと、その件数。
 * 設定の画面は、この値をテーマに割り当てる(打ち込まずに選べるように)。多い順に並べる
 */
export function frameFacets(): Record<RuleKind, Facet[]> {
  const rows = getDb()
    .select({ title: tasks.title, tags: tasks.tags, project: tasks.project, status: tasks.status })
    .from(tasks)
    .where(ne(tasks.status, "archived"))
    .all()
    .filter((r) => r.status !== "done");
  const count = (values: string[]) => {
    const map = new Map<string, number>();
    for (const v of values) map.set(v, (map.get(v) ?? 0) + 1);
    return [...map].map(([value, n]) => ({ value, count: n })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  };
  return {
    plan: count(rows.map((r) => planLabel(r.title)).filter((v): v is string => !!v)),
    tag: count(rows.flatMap((r) => [...new Set(parseTags(r.tags))])),
    project: count(rows.map((r) => r.project).filter((v): v is string => !!v)),
  };
}
