"use client";

import { useEffect, useRef, useState } from "react";
import AttentionBell from "./AttentionBell";
import { BlankImageError, prepareImage, type PreparedImage } from "./captureImage";
import { appendPhotos, photosAhead } from "./PhotoPicks";
import { openTask, showToast } from "./taskActions";
import { forgetUpload, uploadAll, UploadRefused, type Ahead } from "./uploadFile";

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
  // 区切った写真も、元の1枚(group)ごとにまとめて見せる(1枚選んだのに2枚に見えた。#243)
  const [items, setItems] = useState<(PreparedImage & { key: string; group: string })[]>([]);
  const [note, setNote] = useState("");
  const [readers, setReaders] = useState<Reader[]>([]);
  const [reader, setReader] = useState<string>("");
  /** 写真を縮めている */
  const [busy, setBusy] = useState(false);
  /** 送っている。写真が多いと長くかかるので、その間は、一言も写真も変えられなくする(変えても届かず、送り終えると消えていた。#1818) */
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const hold = (on: boolean) => {
    sendingRef.current = on;
    setSending(on);
  };
  const [error, setError] = useState("");
  const [online, setOnline] = useState(true);
  const [sent, setSent] = useState<{ id: string; seq: number | null } | null>(null);
  const [dragging, setDragging] = useState(false);
  const takeRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  /** 先に送った分の割合(写真が多い時だけ。#1818) */
  const [ratio, setRatio] = useState<number | null>(null);
  const jobs = useRef(new Map<string, Ahead>());
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // 同じ写真の押し直しは1件にまとめる。応答が切れて押し直すと、取り込みが2件でき、AIが2回読んでいた(26回目)。
  // 写真を足す・外すと別の取り込みなので付け直す
  const clientId = useRef<string | null>(null);
  useEffect(() => {
    clientId.current = null;
  }, [items]);

  useEffect(() => {
    void fetch("/api/capture")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { readers: Reader[] } | null) => {
        if (!d) return;
        setReaders(d.readers);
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
    if (sendingRef.current) return showToast({ text: "送っている途中です。送り終えてから、もう一度入れてください", tone: "error" });
    setError("");
    setBusy(true);
    const added: (PreparedImage & { key: string; group: string })[] = [];
    const failed: string[] = [];
    // 縮めると1色だけになった写真(#348)。並べずに知らせる(真っ白の写真で取り込みを頼まない)
    const blanks: string[] = [];
    for (const f of images) {
      try {
        const group = `${Date.now()}-${Math.random()}`;
        for (const p of await prepareImage(f, f.name || "写真")) added.push({ ...p, key: `${group}-${p.part}`, group });
      } catch (e) {
        if (e instanceof BlankImageError) blanks.push(e.info);
        else failed.push(f.name || "写真");
      }
    }
    setBusy(false);
    setItems((prev) => [...prev, ...added]);
    const msgs = [
      ...(blanks.length ? [`真っ白になって読めない写真がありました(${blanks.join("・")})。この写真は送りません。撮り直すか、スクショにしてください`] : []),
      ...(failed.length ? [`読めない写真がありました(${failed.join("・")})。JPEG か PNG で撮り直すか、スクショにしてください`] : []),
    ];
    if (msgs.length) setError(msgs.join("\n"));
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
      for (const it of prev) {
        if (it.group !== group) continue;
        URL.revokeObjectURL(it.url);
        forgetUpload(jobs.current.get(it.key)?.job);
        jobs.current.delete(it.key);
      }
      return prev.filter((p) => p.group !== group);
    });

  const groups = items.filter((it) => it.part === 1);
  const send = async () => {
    if (!items.length || busy || sendingRef.current) return;
    hold(true);
    setError("");
    const form = new FormData();
    form.append("note", note);
    if (reader) form.append("reader", reader);
    clientId.current ??=
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    form.append("clientId", clientId.current);
    try {
      const ahead = photosAhead(items, jobs.current);
      await uploadAll(ahead, (r) => setRatio(Math.floor(r * 100)));
      setRatio(null);
      appendPhotos(form, items, ahead);
      const res = await fetch("/api/capture", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "送れませんでした。もう一度送ってください");
        return;
      }
      for (const it of items) URL.revokeObjectURL(it.url);
      jobs.current.clear();
      setItems([]);
      setNote("");
      setSent({ id: data.task.id, seq: data.task.seq });
      showToast({ text: `取り込みを頼みました(#${data.task.seq})。1〜2分で Inbox に入ります` });
    } catch (err) {
      setError(err instanceof UploadRefused ? `送れませんでした: ${err.message}` : "送れませんでした。つながっているか確かめて、もう一度送ってください");
    } finally {
      setRatio(null);
      hold(false);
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
          <button type="button" className="btn primary capture-take" onClick={() => takeRef.current?.click()} disabled={busy || sending}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
              <circle cx="12" cy="13" r="3.5" />
            </svg>
            その場で撮る
          </button>
          <button type="button" className="btn capture-choose" onClick={() => pickRef.current?.click()} disabled={busy || sending}>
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
            <div className="capture-count">
              送る写真 {groups.length}枚
              {items.length > groups.length ? `(長い写真を分けて、${items.length}枚で送ります)` : ""}
            </div>
            <ul className="capture-thumbs">
              {groups.map((it) => (
                <li key={it.group} className="capture-thumb">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={it.url} alt={it.name} />
                  {it.parts > 1 && <span className="capture-part">{it.parts}枚に分けて送る</span>}
                  <button type="button" className="capture-remove" disabled={sending} onClick={() => remove(it.group)} aria-label={`「${it.name}」を外す`}>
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
              readOnly={sending}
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
                    disabled={sending}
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
          <button type="button" className="btn primary capture-send" disabled={busy || sending || !online} onClick={() => void send()}>
            {sending ? `送っています…${ratio === null ? "" : ` ${ratio}%`}` : busy ? "縮めています…" : `${readerLabel}に読んでもらう(${groups.length}枚)`}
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
