"use client";

import { useState } from "react";
import { refusal, tooMany } from "@/lib/fileRules";

/**
 * コメントに添える PDF と文字のファイル(#1794)。写真(usePhotoPicks)と並べて使う。
 * 名前と大きさで分かる断りは、選んだ時に出す(大きい物を送ってから断られないように)
 */
export interface FilePick {
  key: string;
  file: File;
}

export interface FilePicks {
  items: FilePick[];
  error: string;
  /** 数か合わせた大きさが上限を超えている。外すまで送れない */
  over: string | null;
  add: (files: File[]) => void;
  remove: (key: string) => void;
  clear: () => void;
  appendTo: (form: FormData) => void;
}

let serial = 0;

export function useFilePicks(): FilePicks {
  const [items, setItems] = useState<FilePick[]>([]);
  const [error, setError] = useState("");
  const add = (files: File[]) => {
    const bad = files.map((f) => refusal(f.name, f.size)).filter((r): r is string => !!r);
    const good = files.filter((f) => !refusal(f.name, f.size));
    setItems((prev) => [...prev, ...good.map((file) => ({ key: `f${++serial}`, file }))]);
    setError(bad.join("。"));
  };
  const remove = (key: string) => {
    setItems((prev) => prev.filter((p) => p.key !== key));
    setError("");
  };
  const clear = () => {
    setItems([]);
    setError("");
  };
  const appendTo = (form: FormData) => items.forEach((it) => form.append("files", it.file, it.file.name));
  return { items, error, over: tooMany(items.map((it) => ({ bytes: it.file.size }))), add, remove, clear, appendTo };
}

/** 選んだ・貼った・落とした物を、写真とそれ以外に分ける */
export function splitImages(files: File[]): { images: File[]; others: File[] } {
  return { images: files.filter((f) => f.type.startsWith("image/")), others: files.filter((f) => !f.type.startsWith("image/")) };
}
