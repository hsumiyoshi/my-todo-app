"use client";

import { useEffect, useState } from "react";
import { QUEUE_EVENT, queuedAdds } from "./taskActions";

/**
 * 圏外で追加して送信待ちの物。一覧に出ないと同じ思いつきをもう一度追加しやすい。
 * ホームと各一覧で同じ物を出す(番号も状態も無いので、行とは分けて薄く出す)
 */
export default function QueuedAdds() {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => {
    const update = () => setList(queuedAdds());
    update();
    window.addEventListener(QUEUE_EVENT, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(QUEUE_EVENT, update);
      window.removeEventListener("storage", update);
    };
  }, []);
  if (list.length === 0) return null;
  return (
    <div className="queued-adds" role="status">
      <span className="queued-adds-label">送信待ちの追加</span>
      {list.map((title, i) => (
        <span key={`${title}-${i}`} className="queued-adds-item">
          {title}
        </span>
      ))}
    </div>
  );
}
