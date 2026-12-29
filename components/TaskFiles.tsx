"use client";

// React を名前で読み込む(単体テストは JSX を React.createElement に直して動かす)
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FILE_ACCEPT, SMALL_ACCEPT, kindLabel, lengthLabel, notedPositions, sizeLabel, type FileKind } from "@/lib/fileRules";
import { useIosStandalone } from "./ExternalLink";
import { splitImages, type FilePick, type FilePicks } from "./useFilePicks";
import { useLayer } from "./useLayer";

export interface TaskFile {
  id: string;
  /** 中身を取る口。秘書の窓のファイルだけが違う(app/api/chat/files) */
  url?: string;
  position: number;
  /** どれかのコメントに添えた物。無ければ、依頼の時に添えた物か、秘書の窓から写した物で、説明の下に出す(説明の知らせの行を消しても、無くならない) */
  said?: boolean;
  name: string;
  kind: FileKind;
  bytes: number;
  seconds?: number;
  scenes?: number[];
}

const urlOf = (f: TaskFile) => f.url ?? `/api/files/${f.id}`;

/** 札の右に出す、大きさと長さ */
const facts = (bytes: number, seconds?: number) => `${sizeLabel(bytes)}${seconds !== undefined ? `・${lengthLabel(seconds)}` : ""}`;

/** 「ファイル」ボタン。写真を選んだ時は、写真として添える(選び直させない)。compact は絵だけの小さいボタン */
export function FileButton({ files, onImages, label, compact = false, disabled }: { files: FilePicks; onImages: (images: File[]) => void; label: string; compact?: boolean; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={`btn small photo-pick-btn file-pick-btn${compact ? " compact" : ""}`} onPointerDown={(e) => e.preventDefault()} onClick={() => input.current?.click()} disabled={disabled} aria-label={label}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" />
        </svg>
        {compact ? null : "ファイル"}
      </button>
      <input
        ref={input}
        type="file"
        accept={files.chat ? SMALL_ACCEPT : FILE_ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          const { images, others } = splitImages([...(e.target.files ?? [])]);
          if (images.length) onImages(images);
          if (others.length) files.add(others);
          e.target.value = "";
        }}
      />
    </>
  );
}

/** これより大きいと、スマホの電波では何分もかかる */
const SLOW_BYTES = 50_000_000;
/** 大きい物を添えた時の案内。iPhone は、画面を消すか、ほかのアプリへ移ると、送りが止まる */
function SlowNote({ files }: { files: FilePicks }) {
  const bytes = files.items.reduce((n, it) => (it.job ? n + it.file.size : n), 0);
  return bytes > SLOW_BYTES ? <p className="file-note">合わせて {sizeLabel(bytes)} あり、送り終えるまで時間がかかります。終わるまで、この画面を開いたままにしてください(途中で止まっても、続きから送れます)</p> : null;
}

/** 動画の場面の絵の知らせ。動画が何本あっても、1つずつは書かない(#1818) */
export function scenesNote(items: Pick<FilePick, "file" | "scenes">[]): string[] {
  const videos = items.filter((it) => it.scenes !== undefined);
  if (videos.some((it) => it.scenes === null)) return ["AI に見せる場面の絵を作っています…"];
  const shots = videos.reduce((n, it) => n + it.scenes!.shots.length, 0);
  const none = videos.filter((it) => !it.scenes!.shots.length);
  const which = videos.length > 1 ? `${none.map((it) => `「${it.file.name}」`).join("")}の` : "";
  return [
    ...(shots ? [`場面の絵 ${shots}枚も一緒に送ります(AI は、絵で動画の中を見ます)`] : []),
    ...(none.length ? [`${which}場面の絵は作れませんでした。動画はこのまま送れます。見てほしい所を、文か写真でも書いてください`] : []),
  ];
}

/** 送る前のファイルの並び。× で外す。locked は、送っている間 */
export function FilePickList({ files, locked }: { files: FilePicks; locked?: boolean }) {
  if (!files.items.length && !files.error) return null;
  return (
    <div className="photo-picks">
      {files.items.length > 0 && (
        <ul className="file-chips" aria-label={`添えるファイル ${files.items.length}個`}>
          {files.items.map((it) => (
            <li key={it.key} className="file-chip">
              <span className="file-name">{it.file.name}</span>
              <span className="file-size">{facts(it.file.size, it.scenes?.seconds)}</span>
              <button type="button" className="file-remove" onClick={() => files.remove(it.key)} disabled={locked} aria-label={`「${it.file.name}」を外す`}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {scenesNote(files.items).map((text) => (
        <p key={text} className="file-note" role="status">
          {text}
        </p>
      ))}
      {files.over ? <p className="photo-picks-error">{files.over}</p> : <SlowNote files={files} />}
      {files.error && (
        <p className="photo-picks-error" role="alert">
          {files.error}
        </p>
      )}
    </div>
  );
}

/**
 * 「保存」。ふつうは、ブラウザの保存に任せる。iPhone のホーム画面のアプリでは、共有の面(「"ファイル"に保存」が出る)を開く。
 * 読み込みに時間がかかると、iPhone は面を開かせない。その時は、読み込んだ物を持っておき、もう一度押してもらう
 */
function SaveLink({ file, className, label }: { file: TaskFile; className: string; label: string }) {
  const [state, setState] = useState<"idle" | "loading" | "ready" | "failed">("idle");
  const ready = useRef<File | null>(null);
  const iosApp = useIosStandalone();
  const share = async () => {
    try {
      if (!ready.current) {
        setState("loading");
        const res = await fetch(`${urlOf(file)}?download=1`);
        if (!res.ok) throw new Error(String(res.status));
        ready.current = new File([await res.blob()], file.name, { type: file.kind === "pdf" ? "application/pdf" : file.kind === "text" ? "text/plain" : "" });
      }
      await navigator.share({ files: [ready.current] });
      setState("idle");
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      // AbortError は、共有の面を人間が閉じた時
      setState(name === "AbortError" ? "idle" : name === "NotAllowedError" && ready.current ? "ready" : "failed");
    }
  };
  return (
    <a
      className={className}
      href={`${urlOf(file)}?download=1`}
      download={file.name}
      // 「もう一度押す」などに変わった時は、その字を読み上げる
      aria-label={state === "idle" ? `「${file.name}」を保存` : undefined}
      onClick={(e) => {
        if (!iosApp || !navigator.share) return;
        e.preventDefault();
        if (state !== "loading") void share();
      }}
    >
      {state === "loading" ? "準備中…" : state === "ready" ? "もう一度押す" : state === "failed" ? "やり直す" : label}
    </a>
  );
}

/** この文に添えたファイル。もう消した物は出ない */
export function filesOf(text: string, files: TaskFile[]): TaskFile[] {
  const at = notedPositions(text);
  return files.filter((f) => at.includes(f.position));
}

/** コメントに添えたファイルの札 */
export const CommentFiles = ({ text, files }: { text: string; files: TaskFile[] }) => <FileChips files={filesOf(text, files)} />;

/** ファイルの札。押すと、文字・動画・音声・zip の一覧はその場に、PDF は画面いっぱいに開く */
export function FileChips({ files: mine }: { files: TaskFile[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!mine.length) return null;
  const shown = mine.find((f) => f.id === open);
  return (
    <div className="comment-files">
      <ul className="file-chips" aria-label="添えたファイル">
        {mine.map((f) => (
          <li key={f.id} className="file-chip">
            <button type="button" className="file-open" aria-expanded={open === f.id} onClick={() => setOpen(open === f.id ? null : f.id)}>
              <span className="file-kind">{kindLabel(f.kind, f.name)}</span>
              <span className="file-name">{f.name}</span>
              <span className="file-size">{facts(f.bytes, f.seconds)}</span>
            </button>
            <SaveLink file={f} className="file-save" label="保存" />
          </li>
        ))}
      </ul>
      {shown?.kind === "text" && <TextPreview key={shown.id} file={shown} />}
      {shown?.kind === "pdf" && <PdfView file={shown} onClose={() => setOpen(null)} />}
      {shown && (shown.kind === "video" || shown.kind === "audio") && <Player key={shown.id} file={shown} />}
      {shown?.kind === "zip" && <ZipNames key={shown.id} file={shown} />}
      {shown?.kind === "office" && <p className="file-note">この画面では開けません。「保存」を押して、{kindLabel(shown.kind, shown.name)} などのアプリで開いてください</p>}
    </div>
  );
}

/** その場で再生する。端末が読めない形の時は、保存に案内する */
function Player({ file }: { file: TaskFile }) {
  const [failed, setFailed] = useState(false);
  const src = urlOf(file);
  if (failed) return <p className="file-note">この端末では再生できない形です。「保存」を押して、ほかのアプリで開いてください</p>;
  const common = { src, controls: true, preload: "metadata", onError: () => setFailed(true), "aria-label": `「${file.name}」を再生` } as const;
  return file.kind === "video" ? <video className="file-video" playsInline poster={file.scenes?.length ? `${src}?scene=1` : undefined} {...common} /> : <audio className="file-audio" {...common} />;
}

interface ZipNamesData {
  count: number;
  bytes: number;
  locked: boolean;
  entries: { name: string; bytes: number }[];
}

/** zip の中の、名前と大きさ。中身は開かない */
function ZipNames({ file }: { file: TaskFile }) {
  const state = useFileJson<ZipNamesData>(urlOf(file), "zip");
  if (state === null) return <p className="file-note">読み込み中…</p>;
  if (state === "failed") return <p className="file-note">中の一覧を読めませんでした。「保存」で開いてください</p>;
  return (
    <div className="file-zip">
      <p className="file-note">
        中のファイル {state.count}個・広げると {sizeLabel(state.bytes)}
        {state.locked && "。パスワードが付いているので、AI は開けません"}
      </p>
      {state.entries.length > 0 && (
        <ul tabIndex={0} aria-label={`「${file.name}」の中のファイル`}>
          {state.entries.map((e, i) => (
            <li key={i}>
              <span>{e.name}</span>
              <span className="file-size">{sizeLabel(e.bytes)}</span>
            </li>
          ))}
        </ul>
      )}
      {state.count > state.entries.length && <p className="file-note">ほか {state.count - state.entries.length}個</p>}
    </div>
  );
}

/** 札を押した時に、中身(文字・zip の一覧)を取りに行く */
function useFileJson<T>(url: string, view: "text" | "zip"): T | "failed" | null {
  const [state, setState] = useState<T | "failed" | null>(null);
  useEffect(() => {
    let alive = true;
    void fetch(`${url}?view=${view}`)
      .then((r) => (r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => alive && setState(d))
      .catch(() => alive && setState("failed"));
    return () => {
      alive = false;
    };
  }, [url, view]);
  return state;
}

function TextPreview({ file }: { file: TaskFile }) {
  const state = useFileJson<{ text: string; cut: boolean }>(urlOf(file), "text");
  if (state === null) return <p className="file-note">読み込み中…</p>;
  if (state === "failed") return <p className="file-note">開けませんでした。電波の良い所で、もう一度押してください</p>;
  return (
    <>
      <pre className="file-text" tabIndex={0} aria-label={`「${file.name}」の中身`}>
        {state.text}
      </pre>
      {state.cut && <p className="file-note">長いので、頭の10万字だけを出しています。全部は「保存」で開けます</p>}
    </>
  );
}

/** PDF を画面いっぱいに開く。ホーム画面アプリでは、別の画面へ移ると戻るボタンが無いので、必ず「閉じる」のある面で開く */
function PdfView({ file, onClose }: { file: TaskFile; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  // 後ろのタスクの窓は、この面が一番上にある間、Escape で閉じない
  const isTopLayer = useLayer(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTopLayer()) onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      back?.focus?.({ preventScroll: true });
    };
  }, [isTopLayer]);
  return createPortal(
    <div className="pdf-view" role="dialog" aria-modal="true" aria-label={`PDF: ${file.name}`}>
      <div className="pdf-bar">
        <span className="file-name">{file.name}</span>
        <SaveLink file={file} className="btn small" label="保存" />
        <button type="button" className="btn small" ref={close} onClick={onClose}>
          閉じる
        </button>
      </div>
      {/iPhone|iPad|iPod/.test(navigator.userAgent) && <p className="file-note">iPhone では、1ページ目だけが見える事があります。全部を読む時は「保存」を押してください</p>}
      <iframe src={urlOf(file)} title={file.name} />
    </div>,
    document.body
  );
}
