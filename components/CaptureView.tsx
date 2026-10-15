"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import AttentionBell from "./AttentionBell";
import { prepareImage, type PreparedImage } from "./captureImage";
import { openTask, showToast } from "./taskActions";

const READER_KEY = "todo:capture-reader";
/** 話した内容の下書き。iOS は PWA を裏で落とすので、話している途中で消えないよう端末に残す */
const TEXT_DRAFT_KEY = "todo:draft:capture-text";

export type CaptureMode = "photo" | "voice";

interface Reader {
  id: string;
  label: string;
}

/**
 * 写真・声で取り込む(#239・#246)。
 * - 写真: メールのスクショや紙を撮って送ると、AIが読んでやることを Inbox に入れる。写真はここで縮めて区切ってから送る(components/captureImage.ts)
 * - 話して入れる: キーボードのマイクで思いつくまま話した文を送ると、AIが1件ずつに分けて Inbox に入れる。
 *   ブラウザの音声認識は、iPhone のホーム画面アプリで使えない見込みなので使わない(キーボードの音声入力ならどこでも動く)
 * 文字で書く追加画面(＋)とは入口を分けた
 */
export default function CaptureView({ initialMode }: { initialMode?: CaptureMode }) {
  const [mode, setMode] = useState<CaptureMode>(initialMode ?? "photo");
  const [text, setText] = useState("");
  const [maxText, setMaxText] = useState(4000);
  // 区切った写真も、元の1枚(group)ごとにまとめて見せる(1枚選んだのに2枚に見えた。#243)
  const [items, setItems] = useState<(PreparedImage & { key: string; group: string })[]>([]);
  const [note, setNote] = useState("");
  const [readers, setReaders] = useState<Reader[]>([]);
  const [reader, setReader] = useState<string>("");
  const [maxImages, setMaxImages] = useState(8);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [online, setOnline] = useState(true);
  const [sent, setSent] = useState<{ id: string; seq: number | null } | null>(null);
  const [dragging, setDragging] = useState(false);
  const takeRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // パレットから「話して入れる」を選んだ時など、同じ画面のまま切り替わる
  useEffect(() => {
    if (initialMode) setMode(initialMode);
  }, [initialMode]);

  /** 切り替えは URL にも残す(読み込み直しても同じ側を開く) */
  const switchMode = (next: CaptureMode) => {
    // 欄を今すぐ描いて、押した流れのままキーボードを出す(すぐマイクを押せる。iOS は押した処理の中で focus しないとキーボードを出さない)
    flushSync(() => {
      setMode(next);
      setError("");
    });
    window.history.replaceState(null, "", next === "voice" ? "/capture?mode=voice" : "/capture");
    if (next === "voice") textRef.current?.focus();
  };

  useEffect(() => {
    let draft = "";
    try {
      draft = localStorage.getItem(TEXT_DRAFT_KEY) ?? "";
    } catch {
      // 残せなければ下書きは無い
    }
    if (draft) {
      setText(draft);
      // 送っていない話した内容があれば、そちらを開く(話している途中でアプリが落ちた時)
      if (!initialMode) setMode("voice");
    }
    void fetch("/api/capture")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { readers: Reader[]; maxImages: number; maxText?: number } | null) => {
        if (!d) return;
        setReaders(d.readers);
        setMaxImages(d.maxImages);
        if (d.maxText) setMaxText(d.maxText);
        let saved = "";
        try {
          saved = localStorage.getItem(READER_KEY) ?? "";
        } catch {
          // 覚えられなければ既定の読み手
        }
        setReader(d.readers.some((r) => r.id === saved) ? saved : d.readers[0]?.id ?? "");
      })
      .catch(() => {});
    const onLine = () => setOnline(navigator.onLine);
    onLine();
    window.addEventListener("online", onLine);
    window.addEventListener("offline", onLine);
    return () => {
      window.removeEventListener("online", onLine);
      window.removeEventListener("offline", onLine);
      for (const it of itemsRef.current) URL.revokeObjectURL(it.url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeText = (value: string) => {
    setText(value);
    try {
      if (value.trim()) localStorage.setItem(TEXT_DRAFT_KEY, value);
      else localStorage.removeItem(TEXT_DRAFT_KEY);
    } catch {
      // 残せなくても今は書ける
    }
  };

  /** 選んだ・撮った・貼った写真を、縮めて区切って並べる */
  const addFiles = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/") || f.type === "");
    if (!images.length) return;
    setMode("photo"); // 話して入れる側で写真を貼った時も、写真の側で見せる
    setError("");
    setBusy(true);
    const added: (PreparedImage & { key: string; group: string })[] = [];
    const failed: string[] = [];
    for (const f of images) {
      try {
        const group = `${Date.now()}-${Math.random()}`;
        for (const p of await prepareImage(f, f.name || "写真")) added.push({ ...p, key: `${group}-${p.part}`, group });
      } catch {
        failed.push(f.name || "写真");
      }
    }
    setBusy(false);
    setItems((prev) => [...prev, ...added]);
    if (failed.length) setError(`読めない写真がありました(${failed.join("・")})。JPEG か PNG で撮り直すか、スクショにしてください`);
  };

  // PC: 貼り付け(Ctrl+V)でも入れられる(メールのスクショをそのまま貼る)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (!files.length) return;
      e.preventDefault();
      void addFiles(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 元の1枚ごと外す(区切った分もまとめて) */
  const remove = (group: string) =>
    setItems((prev) => {
      for (const it of prev) if (it.group === group) URL.revokeObjectURL(it.url);
      return prev.filter((p) => p.group !== group);
    });

  const groups = items.filter((it) => it.part === 1);
  const over = items.length > maxImages;
  const textOver = text.trim().length > maxText;
  const canSend = mode === "photo" ? items.length > 0 && !over : !!text.trim() && !textOver;
  const send = async () => {
    if (!canSend || busy) return;
    setBusy(true);
    setError("");
    const form = new FormData();
    if (mode === "photo") {
      items.forEach((it, i) => {
        form.append("images", it.blob, `photo-${i + 1}.jpg`);
        form.append("sizes", `${it.width}x${it.height}`);
      });
      form.append("note", note);
    } else {
      form.append("text", text);
    }
    if (reader) form.append("reader", reader);
    try {
      const res = await fetch("/api/capture", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "送れませんでした。もう一度送ってください");
        return;
      }
      if (mode === "photo") {
        for (const it of items) URL.revokeObjectURL(it.url);
        setItems([]);
        setNote("");
      } else {
        changeText("");
      }
      setSent({ id: data.task.id, seq: data.task.seq });
      showToast({ text: `取り込みを頼みました(#${data.task.seq})。1〜2分で Inbox に入ります` });
    } catch {
      setError("送れませんでした。つながっているか確かめて、もう一度送ってください");
    } finally {
      setBusy(false);
    }
  };

  const readerLabel = readers.find((r) => r.id === reader)?.label ?? "AI";

  const readerChips =
    readers.length > 1 ? (
      <div className="capture-readers" role="group" aria-label="読むAI">
        <span className="capture-label">読むAI</span>
        {readers.map((r) => (
          <button
            key={r.id}
            type="button"
            className={`chip-btn ${reader === r.id ? "on" : ""}`}
            aria-pressed={reader === r.id}
            onClick={() => {
              setReader(r.id);
              try {
                localStorage.setItem(READER_KEY, r.id);
              } catch {
                // 覚えられなくても今回は選べる
              }
            }}
          >
            {r.label}
          </button>
        ))}
      </div>
    ) : null;

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">写真・声で取り込む</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <div
        className={`capture-page ${dragging ? "dragging" : ""}`}
        onDragOver={(e) => {
          if (![...e.dataTransfer.types].includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void addFiles([...e.dataTransfer.files]);
        }}
      >
        <div className="seg-control capture-modes" role="tablist" aria-label="取り込み方">
          <button type="button" role="tab" aria-selected={mode === "photo"} className={mode === "photo" ? "on" : ""} onClick={() => switchMode("photo")}>
            写真で入れる
          </button>
          <button type="button" role="tab" aria-selected={mode === "voice"} className={mode === "voice" ? "on" : ""} onClick={() => switchMode("voice")}>
            話して入れる
          </button>
        </div>

        {mode === "voice" && (
          <section className="capture-section" aria-label="話して入れる">
            <p className="capture-lead">
              やることを思いつくまま話してください。{readerLabel}が1件ずつに分けて Inbox に入れます。キーボードのマイクを押すと、話した言葉が文字になります。
            </p>
            <label className="capture-label" htmlFor="capture-text">
              話した内容
            </label>
            <textarea
              ref={textRef}
              id="capture-text"
              className="capture-note capture-text"
              rows={7}
              value={text}
              onChange={(e) => changeText(e.target.value)}
              placeholder="例: 明日までに見積もりを出す。金曜に歯医者を予約する。田中さんに資料の返事を催促する"
            />
            <p className={`capture-hint ${textOver ? "over" : ""}`}>
              {textOver
                ? `${maxText}文字までです(今は${text.trim().length}文字)。分けて送ってください。`
                : "マイクが出ない時は、iPhone の「設定」>「一般」>「キーボード」で「音声入力」をオンにしてください。PC は文字で打っても送れます。"}
            </p>
            {readerChips}
          </section>
        )}

        {mode === "photo" && (
          <>
            <p className="capture-lead">
              メールのスクショや紙を撮って送ると、{readerLabel}が読んで、やることを1件ずつ Inbox に入れます。PC は貼り付け(Ctrl+V)とドラッグでも入れられます。
            </p>
            <div className="capture-pick">
              <button type="button" className="btn primary capture-take" onClick={() => takeRef.current?.click()} disabled={busy}>
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
                  <circle cx="12" cy="13" r="3.5" />
                </svg>
                その場で撮る
              </button>
              <button type="button" className="btn capture-choose" onClick={() => pickRef.current?.click()} disabled={busy}>
                写真・スクショから選ぶ
              </button>
              <input
                ref={takeRef}
                id="capture-take"
                type="file"
                accept="image/*"
                capture="environment"
                hidden
                onChange={(e) => {
                  void addFiles([...(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
              <input
                ref={pickRef}
                id="capture-choose"
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  void addFiles([...(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
            </div>

            {items.length > 0 && (
              <section className="capture-section" aria-label="送る写真">
                <div className={`capture-count ${over ? "over" : ""}`}>
                  送る写真 {groups.length}枚
                  {items.length > groups.length ? `(長い写真を分けて、${items.length}枚で送ります)` : ""}
                  {over ? `。分けた分を含めて、1回に${maxImages}枚までです。いくつか外してください` : ""}
                </div>
                <ul className="capture-thumbs">
                  {groups.map((it) => (
                    <li key={it.group} className="capture-thumb">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={it.url} alt={it.name} />
                      {it.parts > 1 && <span className="capture-part">{it.parts}枚に分けて送る</span>}
                      <button type="button" className="capture-remove" onClick={() => remove(it.group)} aria-label={`「${it.name}」を外す`}>
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
                {items.length > groups.length && <p className="capture-hint">長いスクショは、AIが読める大きさに分けて送ります。</p>}
              </section>
            )}

            {items.length > 0 && (
              <section className="capture-section" aria-label="AIへの一言と読むAI">
                <label className="capture-label" htmlFor="capture-note">
                  AIへの一言(空でもよい)
                </label>
                <textarea
                  id="capture-note"
                  className="capture-note"
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="例: PTAのプリント。提出物と締切だけ拾って"
                />
                {readerChips}
              </section>
            )}
          </>
        )}

        {error && <p className="capture-error" role="alert">{error}</p>}
        {!online && (
          <p className="capture-error">
            圏外では送れません。{mode === "photo" ? "写真" : "話した内容"}はこのまま残るので、つながってから送ってください。
          </p>
        )}

        {mode === "photo" && items.length > 0 && (
          <button type="button" className="btn primary capture-send" disabled={busy || over || !online} onClick={() => void send()}>
            {busy ? "送っています…" : `${readerLabel}に読んでもらう(${groups.length}枚)`}
          </button>
        )}
        {mode === "voice" && (
          <button type="button" className="btn primary capture-send" disabled={busy || !canSend || !online} onClick={() => void send()}>
            {busy ? "送っています…" : `${readerLabel}に分けてもらう`}
          </button>
        )}

        {sent && (mode === "photo" ? items.length === 0 : !text.trim()) && (
          <p className="capture-sent">
            取り込み #{sent.seq} を頼みました。終わると、作ったタスクが Inbox に入ります。{" "}
            <button type="button" className="link-btn" onClick={() => openTask(sent.id)}>
              取り込みを開く
            </button>
          </p>
        )}
      </div>
    </>
  );
}
