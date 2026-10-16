/**
 * API の受け口で使う、リクエストの小さな確かめ。
 * Next の Headers をそのまま渡せるよう、get だけを持つ形で受ける
 */
type HeaderBag = { get(name: string): string | null };

/** 送ってきた端末の IP。Fly.io の前段が付ける Fly-Client-IP を優先する(X-Forwarded-For は手で書けるため) */
export function clientIp(h: HeaderBag): string {
  return h.get("fly-client-ip")?.trim() || h.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}

/**
 * Origin が Host と同じか(ほかのサイトのページから送らせる POST を弾く)。
 * ブラウザは POST に Origin を付けるので、Origin の無い送信も弾く
 */
export function sameOrigin(h: HeaderBag): boolean {
  const origin = h.get("origin");
  const host = h.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
