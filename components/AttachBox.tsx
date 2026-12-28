"use client";

import { PhotoButton, PhotoThumbs } from "./PhotoPicks";
import { FileButton, FilePickList } from "./TaskFiles";
import type { Attach } from "./useAttach";

/** 「写真」と「ファイル」のボタン(#1794)。what は、何に添えるか(「返信」など。読み上げに使う)。compact は、絵だけの小さいボタン */
export function AttachButtons({ attach, what, compact, disabled }: { attach: Attach; what: string; compact?: boolean; disabled?: boolean }) {
  const off = attach.locked || disabled;
  return (
    <span className="attach-btns">
      <PhotoButton picks={attach.picks} label={`${what}に写真を添える`} compact={compact} disabled={off} />
      <FileButton files={attach.files} onImages={(images) => void attach.picks.add(images)} label={`${what}にファイルを添える(${attach.files.chat ? "PDF・文字" : "PDF・動画・zip など"})`} compact={compact} disabled={off} />
    </span>
  );
}

/** 添えた物の並びと、送れなかった訳。after は、前の画面が送っている物が終わるとどうなるか */
export function AttachList({ attach, after, locked = attach.locked }: { attach: Attach; after?: string; locked?: boolean }) {
  return (
    <>
      <PhotoThumbs picks={attach.picks} locked={locked} />
      <FilePickList files={attach.files} locked={locked} />
      {attach.locked && !attach.mine && (
        <p className="file-note" role="status">
          前に押した分を送っています(写真やファイルを添えた物){after ? `。${after}` : ""}
        </p>
      )}
      {attach.error && (
        <div className="question-notice" role="alert">
          {attach.error}
        </div>
      )}
    </>
  );
}
