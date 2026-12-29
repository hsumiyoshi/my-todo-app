"use client";

import { useEffect, useRef, useState } from "react";
import { CHAT_PHOTOS, INLINE_BYTES, PHOTO_ACCEPT } from "@/lib/fileRules";
import { BlankImageError, prepareImage, type PreparedImage } from "./captureImage";
import { clipboardImages, pasteNotice } from "./clipboardImages";
import { SendRefused } from "./sendTry";
import { forgetUpload, type Ahead } from "./uploadFile";

/**
 * 頼む欄・返信に添える写真(#427)。写真の取り込み(#239)と同じく、送る前に縮めて区切る。
 * 送りは multipart で、本文と一緒に1回で送る(写真だけ届いて本文が届かない、を作らない)。
 * 枚数の上限は無い(#1818)。多い時は、超えた分を先に少しずつ送り、本文に番号を付ける。秘書の窓だけは CHAT_PHOTOS 枚まで
 */

/** 写真を送る時の打ち切り。縮めても数百KB×枚数あるので、ふつうの更新(8秒)より長く待つ */
const PHOTO_TIMEOUT_MS = 60_000;

type Pick = PreparedImage & { key: string; group: string };

/** 文と一緒に送る写真の数。頭から数えて、合わせて INLINE_BYTES.photos に収まる所まで。残りは先に送る(並びは変えない) */
export function inlinePhotos(items: { blob: Blob }[]): number {
  let sum = 0;
  const over = items.findIndex((it) => (sum += it.blob.size) > INLINE_BYTES.photos);
  return over < 0 ? items.length : over;
}

/** 写真を form に足す。文と一緒に送る分は images と sizes、先に送り終えた分は photoUploads(番号の並び)に入れる */
export function appendPhotos(form: FormData, items: PreparedImage[], ahead: Ahead[]): void {
  const inline = items.length - ahead.length;
  items.slice(0, inline).forEach((it, i) => {
    form.append("images", it.blob, `photo-${i + 1}.jpg`);
    form.append("sizes", `${it.width}x${it.height}`);
  });
  if (ahead.length) form.append("photoUploads", JSON.stringify(items.slice(inline).map((it, i) => ({ id: ahead[i].job.id, bytes: it.blob.size, width: it.width, height: it.height }))));
}

/** 先に送る写真。job は、もう一度「送る」を押した時に続きから送れるように、写真ごとに覚えておく */
export function photosAhead(items: (PreparedImage & { key: string })[], jobs: Map<string, Ahead>): Ahead[] {
  const from = inlinePhotos(items);
  return items.slice(from).map((it, i) => {
    const had = jobs.get(it.key);
    if (had) return had;
    const made: Ahead = { file: new File([it.blob], `photo-${from + i + 1}.jpg`, { type: it.blob.type }), job: { id: null, sent: 0 } };
    jobs.set(it.key, made);
    return made;
  });
}

export interface PhotoPicks {
  items: Pick[];
  /** 元の写真の数(区切った分は1枚に数える) */
  count: number;
  /** 秘書の窓で、枚数が多すぎる。外すまで送れない */
  over: boolean;
  busy: boolean;
  error: string;
  add: (files: File[]) => Promise<void>;
  remove: (group: string) => void;
  /** slot を渡すと、その相手の分だけを外す */
  clear: (slot?: string) => void;
  /** 文より先に、少しずつ送る写真。写真が少ない時と、秘書の窓では空 */
  ahead: () => Ahead[];
  /** 写真を form に足す(ahead を送り終えた後に呼ぶ) */
  appendTo: (form: FormData) => void;
  /** 欄の下に知らせを出す(貼り付けで画像を拾えなかった時。#871)。次に写真を足すと消える */
  warn: (message: string) => void;
}

const NONE: Pick[] = [];

/** slot は、1つの欄で相手を切り替える画面(質問箱。#1811)が渡す。相手ごとに分けて持ち、縮めている間に切り替えても、選んだ時の相手に付く。chat は秘書の窓 */
export function usePhotoPicks(slot = "", chat = false): PhotoPicks {
  const jobs = useRef(new Map<string, Ahead>());
  const [all, setAll] = useState<Record<string, Pick[]>>({});
  const items = all[slot] ?? NONE;
  const setItems = (next: (prev: Pick[]) => Pick[], at = slot) => setAll((prev) => ({ ...prev, [at]: next(prev[at] ?? NONE) }));
  // 縮めている回の数。印だけで持つと、後から足した小さい写真が先に終わった時に、縮めている途中の写真を残して送れた
  const [working, setWorking] = useState(0);
  const [said, setSaid] = useState({ at: "", text: "" });
  const error = said.at === slot ? said.text : "";
  const setError = (text: string) => setSaid({ at: slot, text });
  const allRef = useRef(all);
  allRef.current = all;
  // 画面を離れたら、縮めた写真の URL を返す
  useEffect(() => () => Object.values(allRef.current).forEach((list) => list.forEach((it) => URL.revokeObjectURL(it.url))), []);

  const add = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/") || f.type === "");
    if (!images.length) return;
    setWorking((n) => n + 1);
    setError("");
    const added: Pick[] = [];
    const bad: string[] = [];
    for (const f of images) {
      try {
        const group = `${Date.now()}-${Math.random()}`;
        for (const p of await prepareImage(f, f.name || "写真")) added.push({ ...p, key: `${group}-${p.part}`, group });
      } catch (e) {
        // 縮めると1色だけになった写真(#348)・読めない写真は、並べずに知らせる
        bad.push(e instanceof BlankImageError ? `${f.name || "写真"}(真っ白)` : f.name || "写真");
      }
    }
    setWorking((n) => n - 1);
    setItems((prev) => [...prev, ...added]);
    if (bad.length) setError(`添えられない写真がありました: ${bad.join("・")}。撮り直すか、スクショにしてください`);
  };
  const remove = (group: string) =>
    setItems((prev) => {
      for (const it of prev) {
        if (it.group !== group) continue;
        URL.revokeObjectURL(it.url);
        forgetUpload(jobs.current.get(it.key)?.job);
        jobs.current.delete(it.key);
      }
      return prev.filter((p) => p.group !== group);
    });
  const clear = (at = slot) => {
    setItems((prev) => {
      for (const it of prev) {
        URL.revokeObjectURL(it.url);
        jobs.current.delete(it.key);
      }
      return NONE;
    }, at);
    setSaid((prev) => (prev.at === at ? { at, text: "" } : prev));
  };
  const ahead = () => (chat ? [] : photosAhead(items, jobs.current));
  const appendTo = (form: FormData) => appendPhotos(form, items, ahead());
  return { items, count: items.filter((it) => it.part === 1).length, over: chat && items.length > CHAT_PHOTOS, busy: working > 0, error, add, remove, clear, ahead, appendTo, warn: setError };
}

/** 写真を添えた送り。応答の本文(JSON)を返し、断られたら台帳の言葉で SendRefused を投げる。ほかの投げ方は、届いたか分からない時 */
export async function postPhotos(url: string, form: FormData, timeoutMs = PHOTO_TIMEOUT_MS): Promise<Record<string, unknown>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "POST", body: form, signal: ctrl.signal });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      if (typeof data?.error === "string") throw new SendRefused(data.error);
      // 途中の機械が返した断り。500番台は、アプリが受け取った後かもしれない
      throw res.status < 500 ? new SendRefused(String(res.status)) : new Error(String(res.status));
    }
    // 返事の途中で切れた時。届いているが、何が返ったか分からない
    if (!data) throw new TypeError("empty reply");
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 貼り付けた写真を拾う(PC で、スクショをそのまま貼る)。文だけの貼り付けは、そのまま欄に入れる。
 * 画像を拾えなかった時は、届いた形を欄の下に出す(#871)
 */
export function pastePhotos(e: React.ClipboardEvent, picks: PhotoPicks) {
  const files = clipboardImages(e.clipboardData);
  if (files.length) {
    e.preventDefault();
    void picks.add(files);
    return;
  }
  const notice = pasteNotice(e.clipboardData);
  if (notice) picks.warn(notice);
}

/**
 * 「写真・動画」ボタン。押すと、写真アプリの写真と動画を選ぶ(スマホではその場で撮るも選べる)。
 * 選んだ物は onFiles に渡す(写真か、動画のファイルかは、受け取る側が分ける。#1815)。
 * compact は絵だけの小さいボタン(たたんだ頼む欄の横に、書く前から出す。#428)
 */
export function PhotoButton({ picks, onFiles, word, label, compact = false, disabled = false }: { picks: PhotoPicks; onFiles: (files: File[]) => void; word: string; label: string; compact?: boolean; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className={`btn small photo-pick-btn${compact ? " compact" : ""}`}
        // 押した瞬間に本文の欄からフォーカスが外れ、欄が縮んで押した所がずれないようにする
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => input.current?.click()}
        disabled={picks.busy || disabled}
        aria-label={label}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
          <circle cx="12" cy="13" r="3.5" />
        </svg>
        {compact ? null : picks.busy ? "縮めています…" : word}
      </button>
      <input
        ref={input}
        type="file"
        accept={PHOTO_ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
    </>
  );
}

/** 並びに全部は見えない枚数(1行に4枚) */
const MANY_PHOTOS = 8;

/** 添える写真の並び。× で外す。locked は、送っている間 */
export function PhotoThumbs({ picks, locked }: { picks: PhotoPicks; locked?: boolean }) {
  const groups = picks.items.filter((it) => it.part === 1);
  if (!groups.length && !picks.error) return null;
  return (
    <div className="photo-picks">
      {groups.length > 0 && (
        <ul className="capture-thumbs photo-picks-thumbs" aria-label={`添える写真 ${groups.length}枚`}>
          {groups.map((it) => (
            <li key={it.group} className="capture-thumb">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={it.url} alt={it.name} />
              {/* 56px の札に収まるよう、数だけ出す。分けることは title と読み上げで伝える */}
              {it.parts > 1 && (
                <span className="capture-part" title={`${it.parts}枚に分けて送る`} aria-label={`${it.parts}枚に分けて送る`}>
                  {it.parts}枚
                </span>
              )}
              <button type="button" className="capture-remove" onClick={() => picks.remove(it.group)} disabled={locked} aria-label={`「${it.name}」を外す`}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* 並びは2行と少しで区切り、残りは送って見る。何枚あるかは数で出す(#1818) */}
      {groups.length > MANY_PHOTOS && <p className="file-note">写真 {groups.length}枚</p>}
      {picks.over && <p className="photo-picks-error">秘書の窓では、分けた分を含めて1回に{CHAT_PHOTOS}枚までです。いくつか外してください</p>}
      {picks.error && <p className="photo-picks-error">{picks.error}</p>}
    </div>
  );
}
