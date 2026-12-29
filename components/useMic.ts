"use client";

/**
 * 声で話す(#1825): マイクを開き、話し終わりを見分けて、録った音を渡す。決まりは lib/speech/listen.ts。
 *
 * - 押した時の中でマイクと音の口(AudioContext)を開く(iPhone は、押した時の中でないと許さない)
 * - マイクは、話している間だけ開く。終わり・やめる・窓を閉じる・ほかのアプリへ移る、のどれでも切る
 * - 録った音は、文になって届くまで持っておく(聞き取りに失敗しても、話し直さなくてよいように)
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { hear, type ListenEnd, listenEnd, loudness, startListening, untilSend, type Listening } from "@/lib/speech/listen";

export interface Clip {
  blob: Blob;
  ms: number;
}
/** 止まった訳。done・max は話し終わり、sent は「送る」を押した、empty は声が無い、away は画面を離れた */
export type MicEnd = ListenEnd | "sent" | "away";

const TICK_MS = 100;

/** 録る形。iPhone と Mac の Safari は mp4、ほかは webm(どちらも OpenAI が読める) */
export function audioType(supported: (t: string) => boolean, ua: string): string | null {
  const safari = /Safari\//.test(ua) && !/Chrome\/|Chromium\/|Android/.test(ua);
  const order = safari ? ["audio/mp4", "audio/webm"] : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  return order.find(supported) ?? null;
}

/** マイクを開けなかった訳 */
export function micError(e: unknown): string {
  const name = e instanceof Error || e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "マイクが許されていません。iPhone は「設定」→「アプリ」→「Safari」→「マイク」、PC はアドレスの左の印から許してください";
  if (name === "NotFoundError") return "マイクが見つかりません";
  if (name === "NotReadableError") return "マイクを、ほかのアプリ(電話など)が使っています";
  return "マイクを開けませんでした。もう一度押してください";
}

export const micUsable = (): boolean => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

interface Session {
  stream: MediaStream;
  recorder: MediaRecorder;
  audio: AudioContext | null;
  timer: ReturnType<typeof setInterval>;
  chunks: Blob[];
  startedAt: number;
  ending: MicEnd | "cancel" | null;
}

export function useMic({ pause, onEnd }: { pause: number; onEnd: (end: MicEnd, clip: Clip) => void }) {
  const [state, setState] = useState<"off" | "opening" | "on">("off");
  // 画面に出す値(声が出ているか・送るまでの残り・話した長さ)
  const [view, setView] = useState({ voice: false, level: 0, left: null as number | null, ms: 0, measured: true });
  const [hold, setHoldState] = useState(false);
  const session = useRef<Session | null>(null);
  const wanted = useRef(0);
  const holdRef = useRef(false);
  const pauseRef = useRef(pause);
  const endRef = useRef(onEnd);
  useEffect(() => {
    pauseRef.current = pause;
    endRef.current = onEnd;
  });
  const setHold = useCallback((on: boolean) => {
    holdRef.current = on;
    setHoldState(on);
  }, []);

  const stop = useCallback((end: MicEnd | "cancel") => {
    wanted.current++;
    const s = session.current;
    if (!s) {
      setState("off");
      return;
    }
    if (s.ending) return;
    s.ending = end;
    clearInterval(s.timer);
    const ms = Date.now() - s.startedAt;
    const finish = () => {
      session.current = null;
      for (const t of s.stream.getTracks()) t.stop();
      void s.audio?.close().catch(() => {});
      setState("off");
      if (end !== "cancel") endRef.current(end, { blob: new Blob(s.chunks, { type: s.recorder.mimeType || s.chunks[0]?.type || "audio/webm" }), ms });
    };
    if (s.recorder.state === "inactive") return finish();
    s.recorder.onstop = finish;
    try {
      s.recorder.stop();
    } catch {
      finish();
    }
  }, []);

  const start = useCallback(async (): Promise<string | null> => {
    if (session.current) return null;
    const mine = ++wanted.current;
    setHold(false);
    setView({ voice: false, level: 0, left: null, ms: 0, measured: true });
    setState("opening");
    // 音の口は、マイクの許しを待つ前に開く(待った後では、iPhone が「押した時の中」と見ない)
    let audio: AudioContext | null = null;
    try {
      audio = new AudioContext();
      void audio.resume().catch(() => {});
    } catch {
      // 音の大きさを測れなくても、「送る」を押せば話せる
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      void audio?.close().catch(() => {});
      if (mine === wanted.current) setState("off");
      return micError(e);
    }
    const close = () => {
      for (const t of stream.getTracks()) t.stop();
      void audio?.close().catch(() => {});
    };
    // 待っている間に、やめたか、窓を閉じた
    if (mine !== wanted.current) {
      close();
      return null;
    }
    const mimeType = audioType((t) => MediaRecorder.isTypeSupported(t), navigator.userAgent);
    let recorder: MediaRecorder;
    let analyser: AnalyserNode | null = null;
    try {
      recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 64_000 });
      if (audio) {
        analyser = audio.createAnalyser();
        analyser.fftSize = 4096;
        audio.createMediaStreamSource(stream).connect(analyser);
      }
      recorder.start();
    } catch (e) {
      close();
      setState("off");
      return micError(e);
    }
    const startedAt = Date.now();
    const samples = new Float32Array(4096);
    let ear: Listening = startListening(startedAt);
    // 音の大きさが1度も測れない時(iPhone が音の口を止めている時)は、話し終わりを見分けられない。押して送ってもらう
    let measured = false;
    const s: Session = {
      stream,
      recorder,
      audio,
      chunks: [],
      startedAt,
      ending: null,
      timer: setInterval(() => {
        const now = Date.now();
        let db = -100;
        if (analyser) {
          analyser.getFloatTimeDomainData(samples);
          db = loudness(samples);
        }
        if (db > -100) measured = true;
        ear = hear(ear, now, db);
        const mute = !measured && now - startedAt > 3000;
        const end = listenEnd(ear, pauseRef.current, holdRef.current || mute);
        setView({ voice: ear.voice, level: Math.max(0, Math.min(1, (db + 60) / 50)), left: untilSend(ear, pauseRef.current, holdRef.current), ms: now - startedAt, measured: !mute });
        // 測れないまま長さの上限まで来た時も、録った音は渡す
        if (end) stop(mute ? "max" : end);
      }, TICK_MS),
    };
    recorder.ondataavailable = (e) => {
      if (e.data.size) s.chunks.push(e.data);
    };
    // 電話などでマイクを取られた
    stream.getAudioTracks()[0]?.addEventListener("ended", () => stop("away"));
    session.current = s;
    setState("on");
    return null;
  }, [setHold, stop]);

  useEffect(() => {
    // ほかのアプリへ移ったら切る(iPhone は、裏ではマイクが止まる。気付かずに入れたままにもしない)
    const away = () => {
      if (document.visibilityState === "hidden") stop("away");
    };
    document.addEventListener("visibilitychange", away);
    return () => {
      document.removeEventListener("visibilitychange", away);
      stop("cancel");
    };
  }, [stop]);

  // 話している間は、画面を消さない
  useEffect(() => {
    if (state !== "on") return;
    let lock: { release: () => Promise<void> } | null = null;
    let done = false;
    void navigator.wakeLock
      ?.request("screen")
      .then((l) => {
        if (done) void l.release();
        else lock = l;
      })
      .catch(() => {});
    return () => {
      done = true;
      void lock?.release().catch(() => {});
    };
  }, [state]);

  return { state, view, hold, setHold, start, stop };
}
