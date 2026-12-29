"use client";

import { useEffect, useRef, useState } from "react";
import { bigKind } from "@/lib/fileRules";
import { clipboardFiles } from "./clipboardImages";
import { pastePhotos, postPhotos, usePhotoPicks, type PhotoPicks } from "./PhotoPicks";
import { setSending, useSending, type Sending } from "./sendingNow";
import { askSent, closeTry, fileSig, isOpen, sendIdOf, SendRefused, tryFor, type Already } from "./sendTry";
import { jaError, showToast } from "./taskActions";
import { uploadAll, UploadRefused } from "./uploadFile";
import { splitImages, useFilePicks, type FilePicks } from "./useFilePicks";

/** PDF や動画・たくさんの写真を添えた送りの打ち切り。10MB の PDF を遅い電波で送る時間を見込む。先に送る動画などは、切れごとに別に数える */
const FILE_TIMEOUT_MS = 180_000;

/**
 * 書く欄に添える、写真とファイル(#713・#1794)。コメント・AI の画面の依頼と返信・秘書の窓が、同じ物を使う。
 * 選ぶ・貼る・落とす・送る・送っている間の留めを、1か所にまとめる
 */
export interface Attach {
  picks: PhotoPicks;
  files: FilePicks;
  /** 何か添えている */
  any: boolean;
  /** 前の送りが、届いたか分からないまま。添えた物を外していても、send で送る(届いたかを確かめてから送る) */
  unsure: boolean;
  /** まだ送れない(写真を縮めている・場面の絵を作っている・サーバーの空きに入らない) */
  blocked: boolean;
  /** 添えた物を送っている。画面を開き直しても、送り終えるまで残る */
  sending: Sending | null;
  /** 送っている間。文も添えた物も変えられなくする(足した物は届かないため) */
  locked: boolean;
  /** 送っているのが、この画面(開き直した画面は false) */
  mine: boolean;
  /** 送れなかった訳。次に送るまで残す */
  error: string;
  /** 欄の上に、ファイルを引いて来ている */
  dropping: boolean;
  /** 「写真 2枚・ファイル 1個」 */
  words: () => string;
  add: (list: File[]) => void;
  /** 「写真・動画」のボタンで選んだ物。種類の分からない物は、写真として開いてみる */
  addPhotos: (list: File[]) => void;
  paste: (e: React.ClipboardEvent) => void;
  /** 書く欄に付ける。PC では、ファイルをこの欄へ引いて落としても添えられる */
  drop: { onDragOver: (e: React.DragEvent) => void; onDragLeave: (e: React.DragEvent) => void; onDrop: (e: React.DragEvent) => void };
  /**
   * 文(fields)と一緒に送る。送れたら sent を呼び、送れなければ訳を error に入れて false を返す。
   * button は、欄ごとに送るボタンの名前が違う画面(返信・答える)が渡す。
   * 書きかけを消すのは sent の中でする。留めを外した後に消すと、開き直した画面が、消す前の文を読み直して残す
   */
  send: (url: string, fields: Record<string, string>, sent: (data: Record<string, unknown>) => void, button?: string) => Promise<boolean>;
  /** slot を渡すと、その相手の分だけを外す */
  clear: (slot?: string) => void;
  /** 送りを自分で組む画面(秘書の窓)が使う、送っている間の留め */
  hold: (on: boolean) => void;
  /** 添えた物のしるし(同じ物を送り直したかを見る) */
  sig: () => string;
  /** 返事が切れた後、届いたかを確かめている間の字に替える */
  checking: () => void;
  /** 送れなかった訳を、欄の中に出す。画面を閉じていれば、下の知らせに出す */
  fail: (message: string) => void;
}

export interface AttachOptions {
  /** 送るボタンの名前(「もう一度〜を押すと」に使う) */
  button: string;
  /** 送っている間に画面を閉じていて、送れなかった時の知らせ */
  lost: string;
  /** 送っている間に画面を閉じていて、届いたか分からない時の知らせ */
  lostUnsure: string;
  /** 閉じる前の画面が送り終えた時。書きかけの文を読み直す(届いていれば空、送れなければ残っている) */
  onSentElsewhere?: () => void;
  /** 秘書の窓。PDF と文字のファイルだけを受け取る */
  chat?: boolean;
  /** 1つの欄で相手を切り替える画面(質問箱。#1811)が渡す、今の相手。添えた物と訳を、相手ごとに分けて持つ */
  slot?: string;
}

export function useAttach(key: string, o: AttachOptions): Attach {
  const slot = o.slot ?? "";
  const picks = usePhotoPicks(slot, o.chat);
  const files = useFilePicks(o.chat, slot);
  const sending = useSending(key);
  const locked = sending !== null;
  const [mine, setMine] = useState(false);
  const [said, setSaid] = useState({ at: "", text: "" });
  const error = said.at === slot ? said.text : "";
  const setError = (text: string) => setSaid({ at: slot, text });
  const [dropping, setDropping] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const mineRef = useRef(false);
  const elsewhere = useRef(false);
  const onSentElsewhere = useRef(o.onSentElsewhere);
  onSentElsewhere.current = o.onSentElsewhere;
  useEffect(() => {
    if (locked) {
      elsewhere.current = !mineRef.current;
      return;
    }
    if (!elsewhere.current) return;
    elsewhere.current = false;
    onSentElsewhere.current?.();
  }, [locked]);

  const add = (list: File[]) => {
    if (locked) return;
    const { images, others } = splitImages(list);
    if (images.length) void picks.add(images);
    if (others.length) files.add(others);
  };
  const addPhotos = (list: File[]) => {
    if (locked) return;
    const { images, others } = splitImages(list);
    const unknown = others.filter((f) => f.type === "" && !bigKind(f.name));
    if (images.length + unknown.length) void picks.add([...images, ...unknown]);
    const rest = others.filter((f) => !unknown.includes(f));
    if (rest.length) files.add(rest);
  };
  const paste = (e: React.ClipboardEvent) => {
    if (locked) return;
    if (!clipboardFiles(e.clipboardData).length) return pastePhotos(e, picks);
    // フォルダでコピーした PDF など(#1794)。名前だけが文として入らないように、添える方を取る
    e.preventDefault();
    add([...e.clipboardData.files]);
  };
  const carriesFiles = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");
  const drop: Attach["drop"] = {
    onDragOver: (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setDropping(true);
    },
    onDragLeave: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
    },
    onDrop: (e) => {
      setDropping(false);
      if (!carriesFiles(e)) return;
      e.preventDefault();
      add([...e.dataTransfer.files]);
    },
  };

  const words = () => [picks.count ? `写真 ${picks.count}枚` : "", files.items.length ? `ファイル ${files.items.length}個` : ""].filter(Boolean).join("・");
  const clear = (at = slot) => {
    picks.clear(at);
    files.clear(at);
    setSaid((prev) => (prev.at === at ? { at, text: "" } : prev));
  };
  const sig = () => JSON.stringify([picks.items.map((it) => `${it.name}/${it.part}/${it.blob.size}`), files.items.map((it) => fileSig(it.file))]);
  const busy = (on: boolean) => {
    mineRef.current = on;
    setMine(on);
    setSending(key, on ? { ratio: null } : null);
  };
  const send: Attach["send"] = async (url, fields, sent, button = o.button) => {
    const kept = "(書いた文と、添えた物は残してあります)";
    // 送っている間に、画面を閉じていた。書いた文は下書きに残るが、添えた物は選び直しになる
    const fail = (message: string, toast = o.lost) => {
      setError(message);
      if (!mounted.current) showToast({ text: toast, tone: "error" });
      return false;
    };
    /** 届いていた。直す前の物が届いていた時は、今の物を残す */
    const settle = (data: Already) => {
      closeTry(key);
      if (data.already && !data.same) return fail(`直す前の物が、先に届いていました。今の物は、まだ送っていません。もう一度「${button}」を押すと、別の物として送ります`, o.lostUnsure);
      sent(data);
      return true;
    };
    const again = isOpen(key);
    // continue(報告への返事にする)は、前の送りが届いた後に画面が読み直すと変わる。書いた物が同じなら、同じ送りとする
    const t = tryFor(key, JSON.stringify([url, { ...fields, continue: undefined }, sig()]));
    setError("");
    busy(true);
    // 動画などを先に送っている間の割合。この間に止まったなら、文はまだ届いていない
    let upTo: number | null = null as number | null;
    try {
      if (again) {
        // 前の送りが、届いたか分からないまま。大きい物を送り直す前に確かめる
        setSending(key, { ratio: null, checking: true });
        const before = await askSent(t, [0]);
        if (before && before !== "unknown") return settle(before);
        setSending(key, { ratio: null });
      }
      const form = new FormData();
      form.append("sendId", sendIdOf(t));
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      // 動画や zip と、多い時の写真は、先に少しずつ送る。途中で切れたら、もう一度押すと続きから送る
      upTo = 0;
      await uploadAll([...picks.ahead(), ...files.ahead()], (r) => setSending(key, { ratio: (upTo = Math.floor(r * 100)) }));
      upTo = null;
      picks.appendTo(form);
      files.appendTo(form);
      t.open = true;
      const data = await postPhotos(url, form, files.items.length || picks.items.length > 8 ? FILE_TIMEOUT_MS : undefined);
      return settle(data);
    } catch (err) {
      if (upTo !== null) return fail(err instanceof UploadRefused ? `送れませんでした: ${err.message}` : `${upTo}% まで送った所で、電波が切れました。もう一度「${button}」を押すと、続きから送ります${kept}`);
      if (err instanceof SendRefused) {
        t.open = false;
        return fail(`送れませんでした: ${jaError(err.message)}${kept}`);
      }
      // 返事が切れた。届いた後に切れたのかもしれないので、確かめる(「もう一度押してください」とだけ出すと、同じ物が2つできた)
      setSending(key, { ratio: null, checking: true });
      const got = await askSent(t);
      if (got === "unknown") return fail(`返事が無く、届いたか分かりません。電波の良い所で、もう一度「${button}」を押してください。届いていれば、同じ物は2つになりません${kept}`, o.lostUnsure);
      if (got) return settle(got);
      t.open = false;
      return fail(`電波が切れて、届いていませんでした。もう一度「${button}」を押してください${kept}`);
    } finally {
      busy(false);
    }
  };

  return {
    picks,
    files,
    any: picks.items.length + files.items.length > 0,
    unsure: isOpen(key),
    blocked: picks.busy || picks.over || files.busy || !!files.over,
    sending,
    locked,
    mine,
    error,
    dropping,
    words,
    add,
    addPhotos,
    paste,
    drop,
    send,
    clear,
    hold: busy,
    sig,
    checking: () => setSending(key, { ratio: null, checking: true }),
    fail: (message) => (mounted.current ? setError(message) : showToast({ text: message, tone: "error" })),
  };
}

/** 送っている間のボタンの字。大きい物は、送れた割合を出す */
export const sendingLabel = (s: Sending | null): string => (s?.checking ? "確かめています…" : s?.ratio == null ? "送信中…" : `送信中… ${s.ratio}%`);

/** 書く欄を外して落とすと、ブラウザがそのファイルを開き、書きかけの画面が消える。欄の外では何もしない */
export function useDropGuard(on = true): void {
  useEffect(() => {
    if (!on) return;
    const guard = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, [on]);
}
