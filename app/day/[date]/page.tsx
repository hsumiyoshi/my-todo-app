import { notFound } from "next/navigation";
import DayFlow from "@/components/DayFlow";
import { getDay } from "@/lib/days";

export const dynamic = "force-dynamic";

/** 1日分。終わった日は返りと自分の録音を見返せる */
export default async function DayPage({ params }: { params: Promise<{ date: string }> }) {
  const { date } = await params;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? getDay(date) : null;
  if (!day) notFound();
  return (
    <>
      <p className="date">{day.date}</p>
      <DayFlow day={day} />
      {day.status === "done" && day.recordings.length > 0 && (
        <section className="card" aria-label="自分の録音">
          <h2>自分の録音</h2>
          {day.recordings.map((r) => (
            <p key={r.id}>
              {r.kind === "recall" ? "言い直し" : r.kind === "answer" ? "答え" : "「なぜ」への答え"}
              {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
              <audio controls preload="none" src={`/api/recordings/${r.id}`} />
            </p>
          ))}
        </section>
      )}
    </>
  );
}
