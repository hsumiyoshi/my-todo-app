import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type Database from "better-sqlite3";
import { getDb } from "./db";

export const SESSION_COOKIE = "renshu_session";

/** ログインが続く日数 */
export const SESSION_DAYS = 90;

const sha256 = (v: string) => createHash("sha256").update(v).digest();

/** 両方を sha256 にしてから比べる(長さの違いも、比べる時間に出ないように) */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

export function verifyPassword(input: string): boolean {
  const password = process.env.APP_PASSWORD;
  if (!password) return !passwordMissingInProduction();
  return safeEqual(input, password);
}

/** 本番で APP_PASSWORD が無い時は、誰も入れないようにする(設定前に開いたままにしない) */
export function passwordMissingInProduction(): boolean {
  return process.env.NODE_ENV === "production" && !process.env.APP_PASSWORD;
}

// ---------------------------------------------------------------- セッション

const pref = (db: Database.Database, key: string) => (db.prepare("SELECT value FROM prefs WHERE key = ?").get(key) as { value: string | null } | undefined)?.value ?? null;

/**
 * セッションの署名の鍵。初回に作ってデータベースに保存するランダムな秘密と、APP_PASSWORD から作る
 * (パスワードを変えると、それまでのセッションは全部無効になる)
 */
function sessionKey(db: Database.Database, password: string): Buffer {
  let secret = pref(db, "auth.secret");
  if (!secret) {
    db.prepare("INSERT OR IGNORE INTO prefs (key, value) VALUES ('auth.secret', ?)").run(randomBytes(32).toString("hex"));
    secret = pref(db, "auth.secret")!;
  }
  return createHmac("sha256", secret).update(`renshu-session:${password}`).digest();
}

/** セッションの世代。ログアウトで1つ上げ、それより前に発行したセッションを全部無効にする(全端末からログアウト) */
const generation = (db: Database.Database) => Number(pref(db, "auth.generation") ?? "0");

const sign = (key: Buffer, payload: string) => createHmac("sha256", key).update(payload).digest("base64url");

/** ログインのクッキーの値「発行時刻(秒).世代.HMAC」。APP_PASSWORD が無い時(手元の開発)は null */
export function issueSession(now = Date.now(), db: Database.Database = getDb()): string | null {
  const password = process.env.APP_PASSWORD;
  if (!password) return null;
  const payload = `${Math.floor(now / 1000)}.${generation(db)}`;
  return `${payload}.${sign(sessionKey(db, password), payload)}`;
}

/** クッキーが、今の鍵と世代で署名され、90日以内に発行された物か */
export function isSessionValid(cookie: string | undefined, now = Date.now(), db?: Database.Database): boolean {
  if (passwordMissingInProduction()) return false;
  const password = process.env.APP_PASSWORD;
  if (!password) return true;
  const m = cookie?.match(/^(\d{1,12})\.(\d{1,9})\.([A-Za-z0-9_-]{1,100})$/);
  if (!m) return false;
  const d = db ?? getDb();
  if (!safeEqual(m[3], sign(sessionKey(d, password), `${m[1]}.${m[2]}`))) return false;
  if (Number(m[2]) !== generation(d)) return false;
  const issued = Number(m[1]) * 1000;
  // 時計のずれは5分まで許す
  return issued <= now + 5 * 60_000 && now - issued < SESSION_DAYS * 86400_000;
}

/** 発行済みのセッションを全部無効にする(ログアウト) */
export function revokeSessions(db: Database.Database = getDb()) {
  db.prepare("INSERT INTO prefs (key, value) VALUES ('auth.generation', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(generation(db) + 1));
}

// ---------------------------------------------------------------- ログインの試行回数

type Strikes = { fails: number; until: number; last: number };
const strikes = new Map<string, Strikes>();
/** 全体の失敗を数える鍵 */
const ALL = "*";
/** 待たずに試せる失敗の回数(IP ごと・全体) */
const FREE_FAILS = { ip: 5, all: 20 };
/**
 * 待ち時間の上限。IP ごとは15分、全体は1分。
 * 全体の待ちはどの端末にもかかるので、長くすると、ほかから試され続けた時に持ち主も入れなくなる
 */
const MAX_WAIT = { ip: 15 * 60_000, all: 60_000 };
/** 最後の失敗からこれだけ空いたら、数え直す */
const FORGET_AFTER = 24 * 3600_000;

/** 次に試せるまでの待ち時間(ミリ秒)。0 なら試してよい */
export function loginWait(ip: string, now = Date.now()): number {
  const w = (k: string) => {
    const s = strikes.get(k);
    return s && s.until > now ? s.until - now : 0;
  };
  return Math.max(w(ip), w(ALL));
}

/**
 * ログインの失敗を数える。IP ごとに5回、全体で20回を超えたら、失敗のたびに待ち時間を倍にする
 * (2秒から、IP ごとは最大15分・全体は最大1分)
 */
export function loginFailed(ip: string, now = Date.now()) {
  // 覚えておく IP が多すぎる時は捨てる(メモリを食わないように)
  if (strikes.size > 10_000) strikes.clear();
  for (const [k, free, max] of [
    [ip, FREE_FAILS.ip, MAX_WAIT.ip],
    [ALL, FREE_FAILS.all, MAX_WAIT.all],
  ] as const) {
    const prev = strikes.get(k);
    const fails = (prev && now - prev.last < FORGET_AFTER ? prev.fails : 0) + 1;
    const until = fails > free ? now + Math.min(max, 1000 * 2 ** (fails - free)) : 0;
    strikes.set(k, { fails, until, last: now });
  }
}

/** ログインに成功したら、その IP と全体の失敗を数え直す(持ち主が入れたら、全体の待ちを解く) */
export function loginSucceeded(ip: string) {
  strikes.delete(ip);
  strikes.delete(ALL);
}

/** テスト用: 数えた失敗を全部消す */
export function resetLoginStrikes() {
  strikes.clear();
}

// ---------------------------------------------------------------- AI(MCP)

/**
 * AI(MCP)の Bearer トークン。RENSHU_API_TOKEN が無い時は、本番でも手元でも誰も入れない
 * (パスワードと違い、手元の開発でも素通りさせない)
 */
export function isApiTokenValid(authorization: string | null): boolean {
  const token = process.env.RENSHU_API_TOKEN;
  if (!token || !authorization?.startsWith("Bearer ")) return false;
  return safeEqual(authorization.slice("Bearer ".length).trim(), token);
}
