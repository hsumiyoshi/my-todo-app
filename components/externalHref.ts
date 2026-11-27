/**
 * 外のリンクの開き方(画面の部品から分けて置く。画面の外でも試せるように)。
 *
 * iPhone のホーム画面アプリ(standalone)では、外のリンクがアプリの上に重ねた簡易ブラウザで開く。
 * 簡易ブラウザは Safari とログインが別なので、非公開のリポジトリなどは読めなかった。
 * そこで外のリンクは、Safari で開く URL(iOS 17 以降の x-safari-https://)にしている。
 * #900: Claude のページ(claude.ai)だけは、簡易ブラウザで開く。毎回 Safari へ切り替わるのが辛い、と人間が言った。
 * 簡易ブラウザで一度ログインすれば、ログインが残る事を期待した試し(残らなければ Safari に戻す)
 */

/** アプリの上に重ねた簡易ブラウザで開く所(#900) */
export function opensInApp(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "claude.ai" || u.hostname.endsWith(".claude.ai"));
  } catch {
    return false;
  }
}

/** iPhone のホーム画面アプリでは、外の Safari で開く URL にする。Claude のページは、そのまま(簡易ブラウザで開く) */
export function safariHref(url: string, iosStandalone: boolean): string {
  return iosStandalone && /^https?:\/\//.test(url) && !opensInApp(url) ? `x-safari-${url}` : url;
}

/** Safari で開き直す URL(簡易ブラウザで開くページの、逃げ道) */
export const forceSafari = (url: string) => `x-safari-${url}`;
