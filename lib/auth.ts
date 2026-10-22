import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { hasLoggedInFrom, track } from "./security";
import { findToken, hasTokens, scopeAllows } from "./tokens";

export const SESSION_COOKIE = "todo_session";

/** ログインが続く日数 */
export const SESSION_DAYS = 90;

const sha256 = (v: string) => createHash("sha256").update(v).digest();

/** 両方を sha256 にしてから比べる(長さの違いも、比べる時間に出ないように) */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/** 本番で APP_PASSWORD が無い時は、誰も入れないようにする(設定が消えても開いたままにしない。#329) */
export function passwordMissingInProduction(): boolean {
  return process.env.NODE_ENV === "production" && !process.env.APP_PASSWORD;
}

/** 開発モード(APP_PASSWORD が無く、本番でもない)。画面とAPIをログイン無しで開く */
const devOpen = () => !process.env.APP_PASSWORD && !passwordMissingInProduction();

export function verifyPassword(input: string): boolean {
  const password = process.env.APP_PASSWORD;
  if (!password) return devOpen();
  return safeEqual(input, password);
}

// ---------------------------------------------------------------- セッション(家計アプリと同じ作り)

const meta = (key: string) => getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${key}`)?.value ?? null;

/** 署名の元になるランダムな秘密。初回に作ってデータベースに保存する */
function secret(): string {
  const v = meta("auth.secret");
  if (v) return v;
  getDb().run(sql`INSERT OR IGNORE INTO meta (key, value) VALUES ('auth.secret', ${randomBytes(32).toString("hex")})`);
  return meta("auth.secret")!;
}

/**
 * セッションの署名の鍵。データベースの秘密と APP_PASSWORD から作る
 * (データベースだけでは作れない。パスワードを変えると、それまでのセッションは全部無効になる)
 */
const sessionKey = (password: string) => createHmac("sha256", secret()).update(`todo-session:${password}`).digest();

/** セッションの世代。「すべての端末からログアウト」で1つ上げ、それより前のセッションを全部無効にする */
const generation = () => Number(meta("auth.generation") ?? "0");

const sign = (key: Buffer, payload: string) => createHmac("sha256", key).update(payload).digest("base64url");

/** ログインのクッキーの値「発行時刻(秒).世代.HMAC」。APP_PASSWORD が無い時は null */
export function issueSession(now = Date.now()): string | null {
  const password = process.env.APP_PASSWORD;
  if (!password) return null;
  const payload = `${Math.floor(now / 1000)}.${generation()}`;
  return `${payload}.${sign(sessionKey(password), payload)}`;
}

/** クッキーが、今の鍵と世代で署名され、90日以内に発行された物か */
export function isSessionValid(cookie: string | undefined, now = Date.now()): boolean {
  if (passwordMissingInProduction()) return false;
  const password = process.env.APP_PASSWORD;
  if (!password) return true;
  const m = cookie?.match(/^(\d{1,12})\.(\d{1,9})\.([A-Za-z0-9_-]{1,100})$/);
  if (!m) return false;
  if (!safeEqual(m[3], sign(sessionKey(password), `${m[1]}.${m[2]}`))) return false;
  if (Number(m[2]) !== generation()) return false;
  const issued = Number(m[1]) * 1000;
  // 時計のずれは5分まで許す
  return issued <= now + 5 * 60_000 && now - issued < SESSION_DAYS * 86400_000;
}

/** 発行済みのセッションを全部無効にする(すべての端末からログアウト) */
export function revokeSessions() {
  getDb().run(sql`INSERT INTO meta (key, value) VALUES ('auth.generation', ${String(generation() + 1)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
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

/**
 * 数える単位。IPv6 は /64 にまとめる(1台の回線が持つ範囲で、末尾を替えれば数を逃れられるため)。
 * IPv4 を包んだ IPv6(::ffff:1.2.3.4)は、中の IPv4 で数える
 */
export function ipKey(ip: string): string {
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (v4 || !ip.includes(":")) return v4?.[1] ?? ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return `${full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "") || "0").join(":")}::/64`;
}

/**
 * 次に試せるまでの待ち時間(ミリ秒)。0 なら試してよい。
 * 全体の待ちは、過去にログインできた場所(IP)にはかけない。
 * かけると、ほかから失敗を送り続けるだけで、持ち主も入れなくなる(全端末ログアウトの直後は締め出される)
 */
export function loginWait(ip: string, now = Date.now()): number {
  const w = (k: string) => {
    const s = strikes.get(k);
    return s && s.until > now ? s.until - now : 0;
  };
  const own = w(ipKey(ip));
  const all = w(ALL);
  if (all <= own) return own;
  return hasLoggedInFrom(ip) ? own : all;
}

/** ログインの失敗を数える。IP ごとに5回、全体で20回を超えたら、失敗のたびに待ち時間を倍にする(2秒から) */
export function loginFailed(ip: string, now = Date.now()) {
  // 覚えておく IP が多すぎる時は、IP ごとの分だけ捨てる(全体の数は残す)
  if (strikes.size > 10_000) for (const k of [...strikes.keys()]) if (k !== ALL) strikes.delete(k);
  for (const [k, free, max] of [
    [ipKey(ip), FREE_FAILS.ip, MAX_WAIT.ip],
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
  strikes.delete(ipKey(ip));
  strikes.delete(ALL);
}

/** テスト用: 数えた失敗を全部消す */
export function resetLoginStrikes() {
  strikes.clear();
}

// ---------------------------------------------------------------- 画面と API の認証

/** UI(サーバーコンポーネント)側の認証。未ログインなら false */
export async function isUiAuthenticated(): Promise<boolean> {
  if (devOpen()) return true; // APP_PASSWORD 未設定 = 開発モード
  const store = await cookies();
  return isSessionValid(store.get(SESSION_COOKIE)?.value);
}

export type Actor = string; // "human" | "ai:<session-id>" など

/**
 * ほかのサイトのページから、クッキー付きで呼ばせない。
 * - ブラウザが付ける Sec-Fetch-Site が、同じサイト以外(cross-site・same-site)なら断る。GET も断る
 *   (リンクを踏ませるだけで、バックアップや cron を何度も動かせるため)
 * - 書き込みは、Origin があって Host と違う時も断る(Sec-Fetch-Site を付けない古いブラウザの分)
 */
export function foreignOrigin(req: Pick<NextRequest, "method" | "headers">): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return true;
  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

/**
 * API リクエストの認証と actor 解決。
 * - セッションクッキー → human
 * - Bearer API_TOKEN → X-Actor-Id(なければ ai:unknown)
 */
export function authenticateApi(req: NextRequest): Actor | null {
  // Bearer は開発モード(APP_PASSWORD 未設定)でも先に判定する。
  // そうしないと開発モードで AI の操作がすべて human として記録されてしまう。
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    const token = auth.slice("Bearer ".length).trim();
    // 「ai:」だけ等、接頭辞を外すと空になる名前も「ID未設定」として扱う(空の名指しが共有プールに戻らず残るため)。
    // 長すぎる名前は切る(履歴や一覧を巨大な名前で埋めない)
    const claimed = () => {
      const actorId = req.headers.get("x-actor-id")?.trim().replace(/^ai:/, "").trim().slice(0, 100);
      return actorId ? `ai:${actorId}` : ANONYMOUS_AI;
    };
    // 環境の API_TOKEN(全員で使う鍵)。入れ替えの間は API_TOKEN_NEXT も通す
    const legacy = [process.env.API_TOKEN, process.env.API_TOKEN_NEXT].filter((t): t is string => !!t);
    if (legacy.some((t) => safeEqual(token, t))) return claimed();
    // 用途ごとの鍵(#329)。AIの名前に結び付けた鍵は、X-Actor-Id で名乗りを変えられない
    const path = req.nextUrl?.pathname ?? null;
    const row = findToken(token);
    if (row && scopeAllows(row.scope, path)) return row.actor ? `ai:${row.actor}` : claimed();
    if (legacy.length || hasTokens()) {
      track("token_fail", { headers: req.headers, detail: `${path ?? ""}${row ? `(用途「${row.scope}」の鍵では呼べない)` : ""}` });
      return null;
    }
  }

  if (devOpen()) return "human"; // 開発モード
  if (foreignOrigin(req)) return null;
  return isSessionValid(req.cookies.get(SESSION_COOKIE)?.value) ? "human" : null;
}

/** X-Actor-Id を付けずに接続したAIセッション */
export const ANONYMOUS_AI = "ai:unknown";

/**
 * 名前の無いAIセッションの書き込みを止める理由(書き込めるなら null)。
 * 名前が無いと全員が同じ「ai:unknown」になり、占有が互いに素通りして二重着手が黙って起きる
 */
export function anonymousWriteError(actor: Actor): string | null {
  return actor === ANONYMOUS_AI
    ? "X-Actor-Id ヘッダー(セッション名)が無いため書き込めません。docs/AI-PROMPT.md の接続手順で X-Actor-Id を設定してください(読み取りはできます)"
    : null;
}

