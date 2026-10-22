/**
 * API の受け口で使う、リクエストの小さな確かめ。
 * Next の Headers をそのまま渡せるよう、get だけを持つ形で受ける
 */
type HeaderBag = { get(name: string): string | null };

/** 送ってきた端末の IP。Fly.io の前段が付ける Fly-Client-IP を優先する(X-Forwarded-For は手で書けるため) */
export function clientIp(h: HeaderBag): string {
  return h.get("fly-client-ip")?.trim() || h.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}

