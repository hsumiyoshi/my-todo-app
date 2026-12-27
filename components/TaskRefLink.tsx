"use client";

// React を名前で読み込む(単体テストは JSX を React.createElement に直して動かす。CommentBody と同じ)
import React from "react";
import type { RefInfo } from "@/lib/refState";
import { REF_TITLE_SHORT, REF_TITLE_SHOW, shortRefTitle, thisTitleNear, titleWrittenNear } from "@/lib/taskRefs";
import { openRefPeek } from "./RefPeekHost";
import { useTaskRef } from "./refStore";

/**
 * 文の中のタスクの番号(#633)。今の題名と状態を添える(#1753)。番号だけでは、人間は中身を思い出せないため。
 * 押すと、今の画面を離れずに、小さな窓で中身を見せる(RefPeekHost)。タスクは、その窓から開く。
 * - 前後の文に題名が書いてあれば、重ねて出さない。同じ文の2回目からと、表の中は、番号だけ(bare)
 * - 番号の多い行では、題名を短く切る(short)
 * - 文の中で行をまたぐので、button でなく span で出す。button は、中の文を文字の並びとして折り返せない(1つの箱になり、中央に寄る)
 */
export interface TaskRefProps {
  seq: number;
  /** 返事に添えてあった題名(#1429)。引けるまでの間に出す */
  title?: string;
  before?: string;
  after?: string;
  bare?: boolean;
  short?: boolean;
}

export default function TaskRefLink(props: TaskRefProps) {
  return <TaskRefView {...props} info={useTaskRef(props.seq)} />;
}

/** 見た目だけ。info は、まだ引いていなければ undefined、無い番号は null */
export function TaskRefView({ seq, title: given, before = "", after = "", bare = false, short = false, info }: TaskRefProps & { info: RefInfo | null | undefined }) {
  // 無い番号(消したタスク・ほかの物の番号)は、押しても何も見られないので、ただの文字にする
  if (info === null) return <>#{seq}</>;
  const title = info?.title ?? given;
  const show = !bare && !!title && !titleWrittenNear(before, after) && !thisTitleNear(title, before, after);
  const name = `タスク #${seq}${title ? `「${title}」` : ""}${info ? `(${info.label})` : ""}の中身を見る`;
  // 説明の欄は押すと編集に入る。番号を押した時は、編集に入らず窓を出す
  const open = (e: React.SyntheticEvent<HTMLElement>) => {
    e.stopPropagation();
    e.preventDefault();
    openRefPeek(seq, e.currentTarget);
  };
  return (
    <span
      role="button"
      tabIndex={0}
      className="task-ref"
      onClick={open}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && open(e)}
      title={name}
      aria-label={name}
      aria-haspopup="dialog"
    >
      #{seq}
      {show && <span className="task-ref-title">「{shortRefTitle(title, short ? REF_TITLE_SHORT : REF_TITLE_SHOW)}」</span>}
      {show && info && <span className={`task-ref-state ${info.tone}`}>({info.label})</span>}
    </span>
  );
}
