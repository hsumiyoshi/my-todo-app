"use client";

import { useRef, useState } from "react";
import { bigKind, chatRefusal, chatTooMany, goesAhead, INLINE_BYTES, knownByName, refusal, roomShort } from "@/lib/fileRules";
import { forgetUpload, type Ahead, type UploadJob } from "./uploadFile";
import { thinScenes, videoScenes, type Scenes } from "./videoScenes";

/**
 * コメントに添えるファイル(#1794)。写真(usePhotoPicks)と並べて使う。
 * 名前と大きさで分かる断りは、選んだ時に出す(大きい物を送ってから断られないように)。
 * 小さい PDF と文字のファイルは、コメントと一緒に送る。ほかは、コメントの前に少しずつ送る。
 * 大きさと数の上限は無い(#1818)。サーバーの空きに入らない時だけ、選んだ時に知らせる
 */
export interface FilePick {
  key: string;
  file: File;
  /** 先に送る物だけ。どこまで送ったか(送り直す時は続きから) */
  job?: UploadJob;
  /** 動画だけ。作っている間は null */
  scenes?: Scenes | null;
}

export interface FilePicks {
  items: FilePick[];
  error: string;
  /** 秘書の窓。PDF と文字のファイルだけを受け取る */
  chat: boolean;
  /** サーバーの空きに入らない(秘書の窓では、合わせて大きすぎる)。外すまで送れない */
  over: string | null;
  /** 動画の場面の絵を作っている */
  busy: boolean;
  add: (files: File[]) => void;
  remove: (key: string) => void;
  /** slot を渡すと、その相手の分だけを外す */
  clear: (slot?: string) => void;
  /** 文より先に、少しずつ送る物 */
  ahead: () => Ahead[];
  /** 文の form に足す(ahead を送り終えた後に呼ぶ) */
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

/** 選んだ物に、先に送るかどうかの印を付ける。inline は、もう選んであって、文と一緒に送る物の合計 */
export function markAhead(files: File[], inline: number): { file: File; job?: UploadJob }[] {
  return files.map((file) => {
    if (goesAhead(file.name, file.size, inline)) return { file, job: { id: null, sent: 0 } };
    inline += file.size;
    return { file };
  });
}

/** サーバーの空きに入らない時の知らせ。cap は、選んだ時の空きに、もう送った分を足した物(分からなければ null)。held は、ほかの送りかけが使っている大きさ */
export function roomNote(items: Pick<FilePick, "file" | "scenes">[], cap: number | null, held = 0): string | null {
  if (cap === null || !items.length) return null;
  const videos = items.filter((it) => bigKind(it.file.name) === "video").sort((a, b) => b.file.size - a.file.size);
  const video = videos[0] && { name: videos[0].file.name, bytes: videos[0].file.size, seconds: videos[0].scenes?.seconds };
  return roomShort(items.reduce((n, it) => n + it.file.size, 0), cap, video, held);
}

let serial = 0;
const NONE: FilePick[] = [];

/** slot は、1つの欄で相手を切り替える画面(質問箱。#1811)が渡す。相手ごとに分けて持つ */
export function useFilePicks(chat = false, slot = ""): FilePicks {
  const refuse = chat ? chatRefusal : refusal;
  const [all, setAll] = useState<Record<string, FilePick[]>>({});
  // 場面の絵は、文と一緒に送る。動画が多い時は、1本ごとの絵を減らす
  const items = thinScenes(all[slot] ?? NONE, INLINE_BYTES.scenes);
  const [space, setSpace] = useState<{ cap: number | null; held: number }>({ cap: null, held: 0 });
  const [said, setSaid] = useState({ at: "", text: "" });
  const error = said.at === slot ? said.text : "";
  const setError = (text: string) => setSaid({ at: slot, text });
  // 送っている間に描き直しても、送りかけの所を見失わないように、並びは ref にも持つ
  const now = useRef(all);
  const mine = () => thinScenes(now.current[slot] ?? NONE, INLINE_BYTES.scenes);
  const change = (next: (prev: FilePick[]) => FilePick[], at = slot) => {
    now.current = { ...now.current, [at]: next(now.current[at] ?? NONE) };
    setAll(now.current);
  };
  const add = (raw: File[]) => {
    const files = raw.map(withExt);
    const bad = files.map((f) => refuse(f.name, f.size)).filter((r): r is string => !!r);
    const good = files.filter((f) => !refuse(f.name, f.size));
    const inline = mine().reduce((n, it) => (it.job ? n : n + it.file.size), 0);
    // 秘書の窓は、合わせて10MBまでなので、全部を文と一緒に送る
    const picked = (chat ? good.map((file) => ({ file })) : markAhead(good, inline)).map(
      (it): FilePick => ({ key: `f${++serial}`, ...it, ...(bigKind(it.file.name) === "video" ? { scenes: null } : {}) })
    );
    change((prev) => [...prev, ...picked]);
    setError(bad.join("。"));
    if (picked.some((it) => it.job)) {
      // 送りかけの分は、もう空きから引かれている。聞けなかった時は比べない(送り始める時に、サーバーが断る)
      const sent = mine().reduce((n, it) => n + (it.job?.sent ?? 0), 0);
      const ids = mine().flatMap((it) => it.job?.id ?? []);
      void fetch(`/api/files/uploads${ids.length ? `?mine=${ids.join(",")}` : ""}`)
        .then((r) => (r.ok ? (r.json() as Promise<{ room: number; held?: number }>) : null))
        .then((d) => typeof d?.room === "number" && setSpace({ cap: d.room + sent, held: d.held ?? 0 }))
        .catch(() => {});
    }
    for (const p of picked) {
      if (p.scenes === null) void videoScenes(p.file).then((scenes) => change((prev) => prev.map((x) => (x.key === p.key ? { ...x, scenes } : x))));
    }
  };
  const remove = (key: string) => {
    forgetUpload(mine().find((p) => p.key === key)?.job);
    change((prev) => prev.filter((p) => p.key !== key));
    setError("");
  };
  const clear = (at = slot) => {
    change(() => NONE, at);
    setSaid((prev) => (prev.at === at ? { at, text: "" } : prev));
  };
  const big = () => mine().filter((it) => it.job);
  const ahead = (): Ahead[] => big().map((it) => ({ file: it.file, job: it.job! }));
  const appendTo = (form: FormData) => {
    for (const it of mine()) if (!it.job) form.append("files", it.file, it.file.name);
    const list = big();
    if (!list.length) return;
    form.append("uploads", JSON.stringify(list.map((it) => ({ id: it.job!.id, name: it.file.name, bytes: it.file.size, ...(it.scenes?.seconds !== undefined ? { seconds: it.scenes.seconds } : {}), ...(it.scenes?.shots.length ? { at: it.scenes.shots.map((s) => s.at) } : {}) }))));
    list.forEach((it, i) => it.scenes?.shots.forEach((s, n) => form.append(`scenes-${i}`, s.blob, `scene-${n + 1}.jpg`)));
  };
  return { items, error, chat, over: chat ? chatTooMany(items.map((it) => ({ bytes: it.file.size, name: it.file.name }))) : roomNote(items, space.cap, space.held), busy: items.some((it) => it.scenes === null), add, remove, clear, ahead, appendTo };
}

/** 選んだ・貼った・落とした物を、写真とそれ以外に分ける */
export function splitImages(files: File[]): { images: File[]; others: File[] } {
  return { images: files.filter((f) => f.type.startsWith("image/")), others: files.filter((f) => !f.type.startsWith("image/")) };
}
