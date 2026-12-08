/**
 * 受付のチャットの「頼み」(#1225)。人間がよく頼む事を、短い名前と手順で残す。
 * 人間は「夜の部」のように、同じ長い頼みを毎回同じ言葉で書いていた。名前1つで呼べるようにする。
 *
 * - 呼び方は2つ(人間が「両方」を選んだ)
 *   - 名前そのもの: 発言が名前だけか、名前の後に空白か句読点が続く時。【アプリ】の文で、手順を受付に渡す(calledSkill)
 *   - 言い換え: 受付が get_skill で手順を読む。【アプリ】の文には、名前だけを毎回並べる(skillLines)
 * - 名前は NFKC にそろえ、前後の空白を除き、中の空白は1つにまとめる。大文字と小文字の違いでは重ねない
 * - 登録は人間だけ(画面の「頼み」の欄か、受付の頼みの札を押した時)。受付は札を出すだけ
 * - ほかの AI には読ませない(MCP の道具を作らない)。秘密ではないので、バックアップからは消さない
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { ValidationError } from "../tasks";

/** 名前の長さの上限(字) */
export const SKILL_NAME_MAX = 20;
/** 手順の長さの上限(字) */
export const SKILL_STEPS_MAX = 1000;
/** 登録できる頼みの数 */
export const SKILL_MAX = 20;

export interface Skill {
  id: number;
  name: string;
  steps: string;
  createdAt: string;
  updatedAt: string;
}

interface SkillRow {
  id: number;
  name: string;
  steps: string;
  created_at: string;
  updated_at: string;
}

const toSkill = (r: SkillRow): Skill => ({ id: r.id, name: r.name, steps: r.steps, createdAt: r.created_at, updatedAt: r.updated_at });

/** 字の数(絵文字も1字に数える。画面の数え方と同じ) */
export const charCount = (s: string) => Array.from(s).length;

/** 名前を残す形にする。NFKC にそろえ、前後の空白を除き、中の空白(改行も)は1つにまとめる */
export function normalizeSkillName(raw: unknown): string {
  return typeof raw === "string" ? raw.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
}

/** 名前を比べる形。残す形を、さらに小文字にそろえる */
export const skillKey = (raw: unknown) => normalizeSkillName(raw).toLowerCase();

/** 名前を確かめて、残す形で返す */
export function checkSkillName(raw: unknown): string {
  const name = normalizeSkillName(raw);
  if (!name) throw new ValidationError("頼みの名前を書いてください");
  if (charCount(name) > SKILL_NAME_MAX) throw new ValidationError(`頼みの名前は${SKILL_NAME_MAX}字までです(今 ${charCount(name)}字)`);
  return name;
}

/** 手順を確かめて、前後の空白を除いた形で返す */
export function checkSkillSteps(raw: unknown): string {
  const steps = typeof raw === "string" ? raw.trim() : "";
  if (!steps) throw new ValidationError("頼みの手順を書いてください");
  if (charCount(steps) > SKILL_STEPS_MAX) throw new ValidationError(`頼みの手順は${SKILL_STEPS_MAX}字までです(今 ${charCount(steps)}字)`);
  return steps;
}

/** 登録した頼み(登録した順) */
export function listSkills(): Skill[] {
  return getDb()
    .all<SkillRow>(sql`SELECT * FROM chat_skills ORDER BY id`)
    .map(toSkill);
}

export function getSkill(id: number): Skill | null {
  const r = getDb().get<SkillRow>(sql`SELECT * FROM chat_skills WHERE id = ${id}`);
  return r ? toSkill(r) : null;
}

/** 名前で探す(NFKC・大文字と小文字の違いは見ない) */
export function findSkill(name: unknown): Skill | null {
  const key = skillKey(name);
  if (!key) return null;
  return listSkills().find((s) => skillKey(s.name) === key) ?? null;
}

/** 同じ名前の、ほかの頼み */
function sameName(name: string, exceptId: number | null): Skill | null {
  const hit = findSkill(name);
  return hit && hit.id !== exceptId ? hit : null;
}

export function addSkill(input: { name?: unknown; steps?: unknown }, now = new Date()): Skill {
  const name = checkSkillName(input.name);
  const steps = checkSkillSteps(input.steps);
  const db = getDb();
  return db.transaction(() => {
    if (sameName(name, null)) throw new ValidationError(`「${name}」という頼みは、もうあります。直すなら、その頼みの「直す」を押してください`);
    const count = db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM chat_skills`)!.n;
    if (count >= SKILL_MAX) throw new ValidationError(`頼みは${SKILL_MAX}個まで登録できます。使わない頼みを消してから足してください`);
    const at = now.toISOString();
    const r = db.get<SkillRow>(sql`INSERT INTO chat_skills (name, steps, created_at, updated_at) VALUES (${name}, ${steps}, ${at}, ${at}) RETURNING *`);
    return toSkill(r!);
  });
}

/** 名前か手順を直す。送らなかった欄は、そのまま */
export function updateSkill(id: number, input: { name?: unknown; steps?: unknown }, now = new Date()): Skill {
  const db = getDb();
  return db.transaction(() => {
    const cur = getSkill(id);
    if (!cur) throw new ValidationError("頼みが見つかりません");
    const name = input.name === undefined ? cur.name : checkSkillName(input.name);
    const steps = input.steps === undefined ? cur.steps : checkSkillSteps(input.steps);
    if (sameName(name, id)) throw new ValidationError(`「${name}」という頼みは、もうあります。別の名前にしてください`);
    db.run(sql`UPDATE chat_skills SET name = ${name}, steps = ${steps}, updated_at = ${now.toISOString()} WHERE id = ${id}`);
    return getSkill(id)!;
  });
}

export function deleteSkill(id: number): void {
  if (!getSkill(id)) throw new ValidationError("頼みが見つかりません");
  getDb().run(sql`DELETE FROM chat_skills WHERE id = ${id}`);
}

/**
 * 名前で残す(頼みの札を人間が押した時)。同じ名前があれば手順を直し、無ければ足す
 */
export function saveSkillByName(name: string, steps: string, now = new Date()): Skill {
  const db = getDb();
  return db.transaction(() => {
    const cur = findSkill(name);
    return cur ? updateSkill(cur.id, { steps }, now) : addSkill({ name, steps }, now);
  });
}

// ---- 呼ぶ ----

/** 名前の後に続いてよい字(空白か句読点)。「夜の部屋」は「夜の部」と読まない */
const BOUNDARY = /^[\s\p{P}]/u;

/**
 * 発言が、登録した頼みを名前で呼んでいるか。発言が名前だけか、名前の後に空白か句読点が続く時だけ。
 * 文の途中の名前は呼んだ事にしない。名前が重なる時(「夜」と「夜の部」)は、長い方を選ぶ。
 * rest は名前の後ろの言葉(比べる形。人間が足した指示)
 */
export function calledSkill(text: unknown, skills: Skill[] = listSkills()): { skill: Skill; rest: string } | null {
  const said = skillKey(text);
  if (!said) return null;
  const byLength = [...skills].sort((a, b) => skillKey(b.name).length - skillKey(a.name).length);
  for (const skill of byLength) {
    const key = skillKey(skill.name);
    if (said === key) return { skill, rest: "" };
    if (said.startsWith(key) && BOUNDARY.test(said.slice(key.length))) {
      return { skill, rest: said.slice(key.length).replace(/^[\s\p{P}]+/u, "").trim() };
    }
  }
  return null;
}

/**
 * 【アプリ】の文に足す行。登録した頼みの名前を毎回並べ(無ければ書かない)、
 * 名前で呼んだ時だけ、その頼みの手順を渡す
 */
export function skillLines(text: unknown, skills: Skill[] = listSkills()): string[] {
  if (skills.length === 0) return [];
  const out = [`登録した頼み: ${skills.map((s) => s.name).join("・")}`];
  const hit = calledSkill(text, skills);
  if (hit) {
    out.push(`この発言は、登録した頼み『${hit.skill.name}』です。次の手順で動いてください:\n${hit.skill.steps}`);
    if (hit.rest) out.push("名前の後ろの言葉は、人間が足した指示です。手順と合わせて従ってください。");
  }
  return out;
}

/** 受付の get_skill の答え */
export function skillForTool(rawName: unknown): string {
  // 受付が『』や「」で囲んで渡しても読めるように
  const name = typeof rawName === "string" ? rawName.trim().replace(/^[「『"']+|[」』"']+$/g, "") : "";
  const hit = findSkill(name);
  if (hit) return `頼み『${hit.name}』の手順:\n${hit.steps}`;
  const all = listSkills();
  const known = all.length ? `登録した頼み: ${all.map((s) => s.name).join("・")}` : "登録した頼みは、まだありません。";
  return `『${normalizeSkillName(name)}』という頼みは見つかりませんでした。${known}`;
}
