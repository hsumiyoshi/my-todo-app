import { redirect } from "next/navigation";
import Shell from "@/components/Shell";
import { LogoutAllButton, RemoveSubscriptionButton } from "@/components/SecurityActions";
import TokenManager from "@/components/TokenManager";
import { isUiAuthenticated } from "@/lib/auth";
import { listSubscriptions } from "@/lib/push";
import { listEvents, shortUa, type SecurityKind } from "@/lib/security";
import { listTokens } from "@/lib/tokens";

export const dynamic = "force-dynamic";

const LABEL: Record<SecurityKind, string> = {
  login_ok: "ログイン",
  login_fail: "ログインの失敗",
  login_wait: "失敗が続いたため待たせた",
  logout_all: "すべての端末からログアウト",
  token_fail: "鍵の違う API の呼び出し",
  export: "書き出し",
  backup: "暗号化したバックアップ",
  attachment: "AIが写真を読んだ",
  app_alert: "ほかのアプリからの知らせ",
};

const when = (iso: string) => new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 守り(#329): ログインなどの記録・通知の届け先・すべての端末からログアウト */
export default async function SecurityPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  const events = listEvents(100);
  const subs = listSubscriptions();
  return (
    <Shell>
      <div className="page-header">
        <h1 className="view-title">守り</h1>
      </div>
      <section className="security-block">
        <h2 className="section-heading">ログアウト</h2>
        <p className="security-note">心当たりの無いログインや書き出しがあれば、すべての端末からログアウトしてください。その後、パスワードを替えます(手順は docs/SECURITY.md)。</p>
        <LogoutAllButton />
      </section>
      <section className="security-block">
        <h2 className="section-heading">API の鍵</h2>
        <p className="security-note">用途ごとに鍵を分けると、漏れた時にその鍵だけを取り消せます。環境の API_TOKEN(全員で使う鍵)は、移し終えたら fly の secrets から消してください。</p>
        <TokenManager tokens={listTokens()} />
      </section>
      <section className="security-block">
        <h2 className="section-heading">通知の届け先({subs.length})</h2>
        {subs.length === 0 ? (
          <p className="security-note">届け先はありません。</p>
        ) : (
          <ul className="security-list">
            {subs.map((s) => (
              <li key={s.id}>
                <span>
                  {new URL(s.endpoint).host}・{when(s.createdAt)}から
                </span>
                <RemoveSubscriptionButton endpoint={s.endpoint} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="security-block">
        <h2 className="section-heading">記録(新しい順に100件。180日分を残す)</h2>
        {events.length === 0 ? (
          <p className="security-note">記録はまだありません。</p>
        ) : (
          <table className="security-table">
            <thead>
              <tr>
                <th>日時</th>
                <th>出来事</th>
                <th>誰・どこから</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id} data-kind={e.kind}>
                  <td>{when(e.at)}</td>
                  <td>
                    {LABEL[e.kind] ?? e.kind}
                    {e.detail ? <span className="security-detail">{e.detail}</span> : null}
                  </td>
                  <td>
                    {[e.actor, e.ip, e.ua ? shortUa(e.ua) : null].filter(Boolean).join("・")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </Shell>
  );
}
