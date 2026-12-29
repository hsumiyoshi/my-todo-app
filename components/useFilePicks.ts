"use client";

import { useRef, useState } from "react";
import { bigKind, chatRefusal, chatTooMany, FILE_MAX, fitSeconds, knownByName, refusal, tooMany } from "@/lib/fileRules";
import { uploadFile, type UploadJob } from "./uploadFile";
import { videoScenes, videoSeconds, type Scenes } from "./videoScenes";

/**
 * コメントに添えるファイル(#1794)。写真(usePhotoPicks)と並べて使う。
 * 名前と大きさで分かる断りは、選んだ時に出す(大きい物を送ってから断られないように)。
 * PDF と文字のファイルは、コメントと一緒に送る。動画・zip・音声・Office は大きいので、コメントの前に少しずつ送る
 */
export interface FilePick {
  key: string;
  file: File;
  /** 大きい物だけ。どこまで送ったか(送り直す時は続きから) */
  job?: UploadJob;
  /** 動画だけ。作っている間は null */
  scenes?: Scenes | null;
}

export interface FilePicks {
  items: FilePick[];
  error: string;
  /** 秘書の窓。PDF と文字のファイルだけを受け取る */
  chat: boolean;
  /** 数か合わせた大きさが上限を超えている。外すまで送れない */
  over: string | null;
  /** 動画の場面の絵を作っている */
  busy: boolean;
  add: (files: File[]) => void;
  remove: (key: string) => void;
  /** slot を渡すと、その相手の分だけを外す */
  clear: (slot?: string) => void;
  /** 大きい物を先に送る。done は、送れた割合(0〜1)。大きい物が無ければ、呼ばない */
  upload: (done: (ratio: number) => void) => Promise<void>;
  appendTo: (form: FormData) => void;
}

const EXT: Record<string, string> = { "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm", "video/3gpp": ".3gp", "video/x-matroska": ".mkv", "video/x-msvideo": ".avi", "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/x-m4a": ".m4a", "audio/wav": ".wav", "application/zip": ".zip" };

/**
 * 名前から種類の分からない動画など(Android の写真の窓が渡す事がある)に、種類を付ける。どの道で送るかを名前で決めるため。
 * 「VID.2024」のように、種類でない末尾の付いた物もある。受け取れない形(3gp など)にも付け、訳を正しく出す
 */
export function withExt(f: File): File {
  const ext = EXT[f.type];
  return ext && !knownByName(f.name) ? new File([f], `${f.name || "名前なし"}${ext}`, { type: f.type }) : f;
}

let serial = 0;
const NONE: FilePick[] = [];

/** slot は、1つの欄で相手を切り替える画面(質問箱。#1811)が渡す。相手ごとに分けて持つ */
export function useFilePicks(chat = false, slot = ""): FilePicks {
  const refuse = chat ? chatRefusal : refusal;
  const [all, setAll] = useState<Record<string, FilePick[]>>({});
  const items = all[slot] ?? NONE;
  const [said, setSaid] = useState({ at: "", text: "" });
  const error = said.at === slot ? said.text : "";
  const setError = (text: string) => setSaid({ at: slot, text });
  // 送っている間に描き直しても、送りかけの所を見失わないように、並びは ref にも持つ
  const now = useRef(all);
  const mine = () => now.current[slot] ?? NONE;
  const change = (next: (prev: FilePick[]) => FilePick[], at = slot) => {
    now.current = { ...now.current, [at]: next(now.current[at] ?? NONE) };
    setAll(now.current);
  };
  const add = (raw: File[]) => {
    const files = raw.map(withExt);
    const bad = files.map((f) => refuse(f.name, f.size)).filter((r): r is string => !!r);
    const good = files.filter((f) => !refuse(f.name, f.size));
    const picked = good.map((file): FilePick => {
      const kind = bigKind(file.name);
      return { key: `f${++serial}`, file, ...(kind ? { job: { id: null, sent: 0 } } : {}), ...(kind === "video" ? { scenes: null } : {}) };
    });
    change((prev) => [...prev, ...picked]);
    const why = bad.join("。");
    setError(why);
    // 大きすぎる動画は、何秒まで切れば入るかも足す(#1815)。長さは、開いてみないと分からない
    const long = chat ? undefined : files.find((f) => bigKind(f.name) === "video" && f.size > FILE_MAX.video);
    if (long)
      void videoSeconds(long).then((s) => {
        const fit = s === undefined ? null : fitSeconds(long.size, s);
        if (fit) setSaid((prev) => (prev.at === slot && prev.text === why ? { at: slot, text: `${why}。この動画は、${fit}秒くらいまでなら入ります` } : prev));
      });
    for (const p of picked) {
      if (p.scenes === null) void videoScenes(p.file).then((scenes) => change((prev) => prev.map((x) => (x.key === p.key ? { ...x, scenes } : x))));
    }
  };
  const remove = (key: string) => {
    change((prev) => prev.filter((p) => p.key !== key));
    setError("");
  };
  const clear = (at = slot) => {
    change(() => NONE, at);
    setSaid((prev) => (prev.at === at ? { at, text: "" } : prev));
  };
  const big = () => mine().filter((it) => it.job);
  const upload = async (done: (ratio: number) => void) => {
    const list = big();
    if (!list.length) return;
    const total = list.reduce((n, it) => n + it.file.size, 0);
    const tell = () => done(list.reduce((n, it) => n + it.job!.sent, 0) / total);
    tell();
    for (const it of list) await uploadFile(it.file, it.job!, tell);
  };
  const appendTo = (form: FormData) => {
    for (const it of mine()) if (!it.job) form.append("files", it.file, it.file.name);
    const list = big();
    if (!list.length) return;
    form.append("uploads", JSON.stringify(list.map((it) => ({ id: it.job!.id, name: it.file.name, bytes: it.file.size, ...(it.scenes?.seconds !== undefined ? { seconds: it.scenes.seconds } : {}), ...(it.scenes?.shots.length ? { at: it.scenes.shots.map((s) => s.at) } : {}) }))));
    list.forEach((it, i) => it.scenes?.shots.forEach((s, n) => form.append(`scenes-${i}`, s.blob, `scene-${n + 1}.jpg`)));
  };
  return { items, error, chat, over: (chat ? chatTooMany : tooMany)(items.map((it) => ({ bytes: it.file.size, name: it.file.name }))), busy: items.some((it) => it.scenes === null), add, remove, clear, upload, appendTo };
}

/** 選んだ・貼った・落とした物を、写真とそれ以外に分ける */
export function splitImages(files: File[]): { images: File[]; others: File[] } {
  return { images: files.filter((f) => f.type.startsWith("image/")), others: files.filter((f) => !f.type.startsWith("image/")) };
}
