import DayFlow from "@/components/DayFlow";
import PushToggle from "@/components/PushToggle";
import { getDay, jstNow, listDays } from "@/lib/days";

export const dynamic = "force-dynamic";

/** 今日。前の日の「なぜ」が残っていれば、先にそれを出す(夜遅くに答えて、日をまたいで届いた時) */
export default function TodayPage() {
  const { date: today } = jstNow();
  const pendingWhy = listDays(7).find((d) => d.status === "why_ready" && d.date !== today);
  const day = getDay(today);
  return (
    <>
      <p className="date">{today.replace(/^(\d+)-(\d+)-(\d+)$/, (_, y, m, d) => `${Number(m)}月${Number(d)}日`)}</p>
      {pendingWhy && (
        <div className="earlier">
          <p className="hint">{pendingWhy.date} の「なぜ」が届いています。</p>
          <DayFlow day={pendingWhy} />
        </div>
      )}
      {day ? <DayFlow day={day} /> : <p className="card waiting">今日の問いはまだ届いていません。届いたら、ここに出ます。</p>}
      <PushToggle />
    </>
  );
}
