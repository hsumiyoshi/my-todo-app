import type { Feedback } from "@/lib/days";

/** 返り。要点1行・日本語の指摘・使えた技法・話し方の数字。書き起こしは畳んでおく */
export default function FeedbackCard({ feedback }: { feedback: Feedback }) {
  const m = feedback.metrics ?? {};
  const nums = [
    m.seconds != null && `話した長さ ${Math.round(m.seconds)}秒`,
    m.charsPerMin != null && `速さ 1分 ${Math.round(m.charsPerMin)}字`,
    m.pauses != null && `間 ${m.pauses}回`,
    m.fillers != null && `「えー」など ${m.fillers}回`,
  ].filter(Boolean) as string[];
  const t = feedback.transcripts ?? {};
  return (
    <section className="card feedback" aria-label="返り">
      <h2>返り</h2>
      <p className="fb-summary">{feedback.summary}</p>
      {feedback.notes.length > 0 && (
        <>
          <h3>日本語</h3>
          <ul>
            {feedback.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </>
      )}
      {feedback.techniques.length > 0 && (
        <>
          <h3>使えた話し方</h3>
          <ul>
            {feedback.techniques.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </>
      )}
      {nums.length > 0 && <p className="fb-metrics">{nums.join(" ・ ")}</p>}
      {(t.recall || t.answer || t.why) && (
        <details className="fb-transcripts">
          <summary>書き起こしを読む</summary>
          {t.recall && (
            <p>
              <b>言い直し: </b>
              {t.recall}
            </p>
          )}
          {t.answer && (
            <p>
              <b>答え: </b>
              {t.answer}
            </p>
          )}
          {t.why && (
            <p>
              <b>「なぜ」: </b>
              {t.why}
            </p>
          )}
        </details>
      )}
    </section>
  );
}
