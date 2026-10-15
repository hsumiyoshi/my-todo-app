"use client";

import { useEffect, useRef, useState } from "react";
import AttentionBell from "./AttentionBell";
import { prepareImage, type PreparedImage } from "./captureImage";
import { openTask, showToast } from "./taskActions";

const READER_KEY = "todo:capture-reader";

interface Reader {
  id: string;
  label: string;
}

/**
 * 写真から取り込む(#239)。メールのスクショや紙を撮って送ると、AIが読んでやることを Inbox に入れる。
 * 文字で書く追加画面(＋)とは入口を分けた。写真はここで縮めて区切ってから送る(components/captureImage.ts)
 */
export default function CaptureView() {
  const [items, setItems] = useState<(PreparedImage & { key: string })[]>([]);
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
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    void fetch("/api/capture")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { readers: Reader[]; maxImages: number } | null) => {
        if (!d) return;
        setReaders(d.readers);
        setMaxImages(d.maxImages);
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
  }, []);

  /** 選んだ・撮った・貼った写真を、縮めて区切って並べる */
  const addFiles = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/") || f.type === "");
    if (!images.length) return;
    setError("");
    setBusy(true);
    const added: (PreparedImage & { key: string })[] = [];
    const failed: string[] = [];
    for (const f of images) {
      try {
        for (const p of await prepareImage(f, f.name || "写真")) added.push({ ...p, key: `${Date.now()}-${Math.random()}` });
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

  const remove = (key: string) =>
    setItems((prev) => {
      const it = prev.find((p) => p.key === key);
      if (it) URL.revokeObjectURL(it.url);
      return prev.filter((p) => p.key !== key);
    });

  const over = items.length > maxImages;
  const send = async () => {
    if (!items.length || over || busy) return;
    setBusy(true);
    setError("");
    const form = new FormData();
    items.forEach((it, i) => {
      form.append("images", it.blob, `photo-${i + 1}.jpg`);
      form.append("sizes", `${it.width}x${it.height}`);
    });
    form.append("note", note);
    if (reader) form.append("reader", reader);
    try {
      const res = await fetch("/api/capture", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "送れませんでした。もう一度送ってください");
        return;
      }
      for (const it of items) URL.revokeObjectURL(it.url);
      setItems([]);
      setNote("");
      setSent({ id: data.task.id, seq: data.task.seq });
      showToast({ text: `取り込みを頼みました(#${data.task.seq})。1〜2分で Inbox に入ります` });
    } catch {
      setError("送れませんでした。つながっているか確かめて、もう一度送ってください");
    } finally {
      setBusy(false);
    }
  };

  const readerLabel = readers.find((r) => r.id === reader)?.label ?? "AI";

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">写真から取り込む</h1>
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
              送る写真 {items.length}枚{over ? `(1回に${maxImages}枚までです。いくつか外してください)` : ""}
            </div>
            <ul className="capture-thumbs">
              {items.map((it) => (
                <li key={it.key} className="capture-thumb">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={it.url} alt={`${it.name}${it.parts > 1 ? ` ${it.part}/${it.parts}` : ""}`} />
                  {it.parts > 1 && <span className="capture-part">{it.part}/{it.parts}</span>}
                  <button type="button" className="capture-remove" onClick={() => remove(it.key)} aria-label={`${it.part}/${it.parts} を外す`}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
            <p className="capture-hint">長いスクショは、読める大きさに区切りました(1/3 などの番号)。</p>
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
            {readers.length > 1 && (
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
            )}
          </section>
        )}

        {error && <p className="capture-error" role="alert">{error}</p>}
        {!online && <p className="capture-error">圏外では送れません。写真はこのまま残るので、つながってから送ってください。</p>}

        {items.length > 0 && (
          <button type="button" className="btn primary capture-send" disabled={busy || over || !online} onClick={() => void send()}>
            {busy ? "送っています…" : `${readerLabel}に読んでもらう(${items.length}枚)`}
          </button>
        )}

        {sent && items.length === 0 && (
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
