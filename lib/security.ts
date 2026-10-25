import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { clientIp } from "./http";
import { ipKey } from "./ipKey";
import { sendPushToAll } from "./push";

/**
 * 守りの記録(#329)。漏れても「いつ・どこから・何を」見られたか分かるように残し、怪しい動きはスマホへ知らせる。
 * 残す物: ログイン(成功・失敗・待たせた)・全端末ログアウト・鍵の違う API の呼び出し・書き出し・AIの写真の取得・
 * ほかのアプリからの知らせ。AIのふつうの読み書きは数が多いので残さない(活動の履歴に残る)
 */
export type SecurityKind = "login_ok" | "login_fail" | "login_wait" | "logout_all" | "token_fail" | "export" | "backup" | "attachment" | "app_alert";

export type SecurityEvent = { id: number; at: string; kind: SecurityKind; actor: string | null; ip: string | null; ua: string | null; detail: string | null };

/** 記録を残す日数 */
const KEEP_DAYS = 180;

/**
 * 鍵の無い相手でも何度でも起こせる出来事。容量を埋めさせないよう、この種類だけ新しい2万行までにする。
 * ログインの記録(login_ok)は消さない(新しい場所の判断と、あとで調べる時に要る)
 */
const NOISY: SecurityKind[] = ["login_fail", "login_wait", "token_fail"];
const NOISY_KEEP = 20_000;

type HeaderBag = { get(name: string): string | null };

/** 記録を1行残す。古い記録はここで消す */
export function recordEvent(kind: SecurityKind, o: { headers?: HeaderBag; actor?: string | null; detail?: string | null } = {}, now = new Date()): SecurityEvent {
  const at = now.toISOString();
  const ip = o.headers ? clientIp(o.headers) : null;
  // 端末の名前は長いことがあるので切る(記録を巨大な文字で埋めない)
  const ua = o.headers?.get("user-agent")?.slice(0, 160) ?? null;
  const detail = o.detail?.slice(0, 300) ?? null;
  const db = getDb();
  db.run(sql`DELETE FROM security_events WHERE at < ${new Date(now.getTime() - KEEP_DAYS * 86400_000).toISOString()}`);
  if (NOISY.includes(kind))
    db.run(sql`DELETE FROM security_events WHERE kind IN ('login_fail', 'login_wait', 'token_fail') AND id <= (
      SELECT id FROM security_events WHERE kind IN ('login_fail', 'login_wait', 'token_fail') ORDER BY id DESC LIMIT 1 OFFSET ${NOISY_KEEP})`);
  db.run(sql`INSERT INTO security_events (at, kind, actor, ip, ua, detail) VALUES (${at}, ${kind}, ${o.actor ?? null}, ${ip}, ${ua}, ${detail})`);
  const id = db.get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!.id;
  return { id, at, kind, actor: o.actor ?? null, ip, ua, detail };
}

export function listEvents(limit = 100): SecurityEvent[] {
  return getDb().all<SecurityEvent>(sql`SELECT * FROM security_events ORDER BY id DESC LIMIT ${limit}`);
}

/**
 * 過去にログインできた場所か(全体の待ちをかけない場所)。場所は、失敗を数える単位(lib/ipKey.ts)で比べる。
 * IPv6 は /64 にまとめる。末尾が替わる一時アドレスの持ち主が、攻撃の間は家の回線からも入れなかった(27回目)
 */
export function hasLoggedInFrom(ip: string, exceptId?: number): boolean {
  if (!ip || ip === "unknown") return false;
  const key = ipKey(ip);
  return getDb()
    .all<{ ip: string }>(sql`SELECT DISTINCT ip FROM security_events WHERE kind = 'login_ok' AND ip IS NOT NULL AND id <> ${exceptId ?? -1}`)
    .some((r) => ipKey(r.ip) === key);
}

const countSince = (kind: SecurityKind, since: Date) =>
  getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM security_events WHERE kind = ${kind} AND at >= ${since.toISOString()}`)!.n;

/** 同じ知らせを、間を空けずに何度も送らない(meta に最後に送った時刻を残す) */
function quiet(key: string, minutes: number, now: Date): boolean {
  const db = getDb();
  const last = db.get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${`alert.${key}`}`)?.value;
  if (last && now.getTime() - Date.parse(last) < minutes * 60_000) return true;
  db.run(sql`INSERT INTO meta (key, value) VALUES (${`alert.${key}`}, ${now.toISOString()}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  return false;
}

export type Alert = { title: string; body: string };

/**
 * 記録した出来事から、知らせるべき物を決める(送るのは notify)。
 * - 新しい場所(過去180日にログインしていない IP。IPv6 は /64)からのログイン
 * - 10分に5回以上のログインの失敗・鍵の違う呼び出し(1時間に1回まで)
 * - AIの鍵での書き出し(データベースを丸ごと持ち出せるため)
 */
export function alertFor(e: SecurityEvent, now = new Date(), counts: Partial<Record<SecurityKind, number>> = {}): Alert | null {
  const tenMin = new Date(now.getTime() - 10 * 60_000);
  const recent = (k: SecurityKind) => counts[k] ?? countSince(k, tenMin);
  // 新しい場所も、全体の待ちと同じ単位で見る(IPv6 の一時アドレスが替わるたびに知らせていた)
  if (e.kind === "login_ok" && e.ip) {
    if (!hasLoggedInFrom(e.ip, e.id)) return { title: "新しい場所からログインがありました", body: `IP ${e.ip}${e.ua ? `・${shortUa(e.ua)}` : ""}。心当たりが無ければ「守り」の画面から、すべての端末をログアウトしてください` };
  }
  if ((e.kind === "login_fail" || e.kind === "login_wait") && recent("login_fail") >= 5 && !quiet("login_fail", 60, now))
    return { title: "ログインの失敗が続いています", body: `10分に${recent("login_fail")}回。最後の IP ${e.ip ?? "不明"}` };
  if (e.kind === "token_fail" && recent("token_fail") >= 5 && !quiet("token_fail", 60, now))
    return { title: "鍵の違う API の呼び出しが続いています", body: `10分に${recent("token_fail")}回。最後の IP ${e.ip ?? "不明"}` };
  if (e.kind === "export" && e.actor && e.actor !== "human") return { title: "データの書き出しがありました", body: `${e.actor} が全部を書き出しました。心当たりが無ければ鍵を替えてください` };
  if (e.kind === "app_alert") return { title: e.detail?.split("\n")[0]?.slice(0, 60) || "ほかのアプリからの知らせ", body: e.detail?.split("\n").slice(1).join(" ").slice(0, 200) || "" };
  return null;
}

/** 端末の名前を短くする(例: iPhone・Safari) */
export function shortUa(ua: string): string {
  const dev = /iPhone|iPad|Android|Windows|Macintosh|Linux/.exec(ua)?.[0]?.replace("Macintosh", "Mac") ?? "";
  // Edge と Chrome の名前には Safari・Chrome も入るので、細かい方から見る
  const br = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return [dev, br].filter(Boolean).join("・") || ua.slice(0, 40);
}

/**
 * 待たせた・鍵の違う呼び出しは、鍵の無い相手が1秒に何百回でも起こせる。
 * 行は、種類と IP ごとに1分1行、全体で1分30行までにする。間引いた回数は次の行に書く。
 * 知らせの判断は、間引く前の回数(10分の間、メモリーで数える)で行う
 */
const THINNED: SecurityKind[] = ["login_wait", "token_fail"];
const THIN_EVERY = 60_000;
const THIN_ROWS_PER_MIN = 30;
const thinLast = new Map<string, { at: number; skipped: number }>();
let thinWindow = { start: 0, rows: 0 };
const attempts = new Map<SecurityKind, number[]>();

/** 10分の間に起きた回数(今回を含む) */
function countAttempt(kind: SecurityKind, now: number): number {
  const list = (attempts.get(kind) ?? []).filter((t) => now - t < 10 * 60_000);
  list.push(now);
  if (list.length > 1000) list.splice(0, list.length - 1000);
  attempts.set(kind, list);
  return list.length;
}

/** 行に残すなら、前の行から間引いた回数を返す。残さないなら null */
function thin(kind: SecurityKind, ip: string, now: number): number | null {
  if (!THINNED.includes(kind)) return 0;
  if (now - thinWindow.start >= THIN_EVERY) thinWindow = { start: now, rows: 0 };
  const key = `${kind}|${ip}`;
  const prev = thinLast.get(key) ?? { at: -Infinity, skipped: 0 };
  if (now - prev.at < THIN_EVERY || thinWindow.rows >= THIN_ROWS_PER_MIN) {
    prev.skipped++;
    thinLast.set(key, prev);
    return null;
  }
  if (thinLast.size > 10_000) thinLast.clear();
  thinLast.set(key, { at: now, skipped: 0 });
  thinWindow.rows++;
  return prev.skipped;
}

/** テスト用: 間引きと回数を忘れる */
export function resetThinning() {
  thinLast.clear();
  attempts.clear();
  thinWindow = { start: 0, rows: 0 };
}

/** 記録して、知らせるべき物ならスマホへ送る(送るのは待たない。失敗しても応答は止めない) */
export function track(kind: SecurityKind, o: { headers?: HeaderBag; actor?: string | null; detail?: string | null } = {}): void {
  try {
    const now = new Date();
    const ip = o.headers ? clientIp(o.headers) : null;
    const counts = kind === "token_fail" ? { token_fail: countAttempt(kind, now.getTime()) } : {};
    const skipped = thin(kind, ip ?? "", now.getTime());
    const e: SecurityEvent =
      skipped === null
        ? { id: -1, at: now.toISOString(), kind, actor: o.actor ?? null, ip, ua: null, detail: null }
        : recordEvent(kind, { ...o, detail: skipped ? `${o.detail ?? ""}(この前の1分に、ほか${skipped}回)` : o.detail }, now);
    const a = alertFor(e, now, counts);
    if (a) void sendPushToAll({ title: a.title, body: a.body, url: "/security", tag: `security-${kind}` }).catch(() => {});
  } catch (err) {
    // 記録できなくても、ログインや API の応答は止めない
    console.error("security: record failed", err);
  }
}
