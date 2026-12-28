/**
 * 写真を添えた時の1行(lib/attachments.ts の attachmentNote)の、AI への読み方の案内(括弧の中)を、
 * 人間の画面では落とす(#906 の A4)。保存した文は変えない(AI は get_attachments の from を、この括弧から読む)。
 * 端末の部品からも読むので、DB を読む物は import しない
 */
import { hideFileHint } from "./fileRules";

const HINT_RE = /(📎 写真 \d+枚を添えました)\(get_attachments で from=\d+ から読む\)/g;

export function hideAttachmentHint(text: string): string {
  // 添えたファイルの行(#1794)も、同じに落とす
  return hideFileHint(text.replace(HINT_RE, "$1"));
}
