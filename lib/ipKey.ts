/**
 * 数える単位。IPv6 は /64 にまとめる(1台の回線が持つ範囲で、末尾を替えれば数を逃れられるため)。
 * IPv4 を包んだ IPv6(::ffff:1.2.3.4)は、中の IPv4 で数える
 */
export function ipKey(ip: string): string {
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (v4 || !ip.includes(":")) return v4?.[1] ?? ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return `${full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "") || "0").join(":")}::/64`;
}
