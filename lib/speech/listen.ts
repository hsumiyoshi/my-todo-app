/**
 * 声で話す(#1825): 話し終わりを、音の大きさから見分ける決まり。データベースも画面も読まない。
 *
 * マイクの音の大きさ(dB。0 が最大で、静かなほど小さい)を短い間隔で渡すと、次にどうするかを返す。
 * - 周りの音(掃除機・水の音)の大きさは人と場所で違う。決め打ちにせず、直前の数秒でいちばん静かだった所を「周りの音」とし、
 *   そこからどれだけ大きいかで声を見分ける(話している間も、言葉の切れ目で静かになる)
 * - 考えて黙っている間に送らないよう、黙ってから少し待つ。待つ長さは人間が選べる(PAUSES)
 * - ずっと声が無ければ、送らずに止める(押しただけで離れた時に、マイクを入れたままにしない)
 */

/** 黙ってから送るまでの長さ。人間が選ぶ。初めは「ふつう」 */
export const PAUSES = [
  { id: "short", label: "短め", ms: 1500 },
  { id: "normal", label: "ふつう", ms: 2500 },
  { id: "long", label: "長め", ms: 4500 },
] as const;
export type PauseId = (typeof PAUSES)[number]["id"];
export const PAUSE_DEFAULT: PauseId = "normal";
export const pauseMs = (id: string | null | undefined): number => (PAUSES.find((p) => p.id === id) ?? PAUSES.find((p) => p.id === PAUSE_DEFAULT)!).ms;

/** 声が一度も無いまま、この長さがたったら止める */
export const NO_VOICE_MS = 12_000;
/** 1回に話せる長さ。越えたら、そこまでを送る */
export const MAX_MS = 5 * 60_000;
/** これより短い声(咳・物音)は、話した事に数えない */
export const MIN_VOICE_MS = 300;

/** 周りの音を見る長さ */
const FLOOR_MS = 4000;
/** 周りの音より、これだけ大きければ声。話している間は、少し小さくなっても声のうち */
const START_DB = 12;
const KEEP_DB = 7;
/** これより静かな音は、周りがどれだけ静かでも声と見ない */
const QUIET_DB = -58;

export interface Listening {
  startedAt: number;
  at: number;
  /** 直前の数秒の大きさ(古い順) */
  recent: { at: number; db: number }[];
  /** 今、声が出ているか */
  voice: boolean;
  /** 声が出ていた長さの合計 */
  voiceMs: number;
  /** 最後に声が出ていた時刻。まだ無ければ null */
  lastVoiceAt: number | null;
}

export type ListenEnd = "done" | "empty" | "max";

export const startListening = (at: number): Listening => ({ startedAt: at, at, recent: [], voice: false, voiceMs: 0, lastVoiceAt: null });

/** 話した事に数えるか */
export const spoke = (s: Listening): boolean => s.voiceMs >= MIN_VOICE_MS;

/** 1回分の大きさを足す。元の値は変えない */
export function hear(s: Listening, at: number, db: number): Listening {
  const level = Number.isFinite(db) ? db : -100;
  const recent = [...s.recent.filter((r) => r.at > at - FLOOR_MS), { at, db: level }];
  const floor = Math.min(...recent.map((r) => r.db));
  const voice = level > QUIET_DB && level - floor >= (s.voice ? KEEP_DB : START_DB);
  return {
    ...s,
    at,
    recent,
    voice,
    voiceMs: s.voiceMs + (voice && s.voice ? at - s.at : 0),
    lastVoiceAt: voice ? at : s.lastVoiceAt,
  };
}

/** 終わりにするか。まだなら null。hold は「まだ話す」を押した時(黙っても送らない。長さの上限は守る) */
export function listenEnd(s: Listening, pause: number, hold = false): ListenEnd | null {
  if (s.at - s.startedAt >= MAX_MS) return spoke(s) ? "max" : "empty";
  if (hold) return null;
  if (!spoke(s)) return s.at - Math.max(s.startedAt, s.lastVoiceAt ?? 0) >= NO_VOICE_MS ? "empty" : null;
  return s.at - (s.lastVoiceAt ?? s.at) >= pause ? "done" : null;
}

/** 送るまでの残り(1 → 0)。黙り始めて少したつまでは null(言葉の切れ目のたびに、減る印を出さない) */
export function untilSend(s: Listening, pause: number, hold = false): number | null {
  if (hold || !spoke(s) || s.lastVoiceAt === null) return null;
  const quiet = s.at - s.lastVoiceAt;
  return quiet < 600 ? null : Math.max(0, 1 - quiet / pause);
}

/** 音の波(-1〜1)の大きさを dB にする */
export function loudness(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  return rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100;
}
