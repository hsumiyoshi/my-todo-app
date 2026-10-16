import Link from "next/link";
import { listDays } from "@/lib/days";

export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = {
  ready: "まだ答えていない",
  waiting_why: "「なぜ」待ち",
  why_ready: "「なぜ」に答える",
  waiting_feedback: "返り待ち",
  done: "",
};

/** これまでの問いと返りの要点 */
export default function HistoryPage() {
  const days = listDays(90);
  return (
    <>
      <h1>これまで</h1>
      {days.length === 0 && <p className="hint">まだありません。</p>}
      <ul className="history">
        {days.map((d) => (
          <li key={d.date}>
            <Link href={`/day/${d.date}`}>
              <span className="h-date">{d.date.slice(5).replace("-", "/")}</span>
              <span className={`chip material-${d.material}`}>{d.materialLabel}</span>
              <span className="h-text">{d.feedback?.summary ?? d.question}</span>
              {STATUS[d.status] && <span className="h-status">{STATUS[d.status]}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
