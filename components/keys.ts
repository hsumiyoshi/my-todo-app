/**
 * 1文字のショートカットとして押されたキー。英字は小文字にそろえる。
 * 日本語入力(IME)がオンだと key が "Process" になり、N や g→t などが効かなかった(#213)。
 * その時と Caps Lock の時は、押した位置(code)から文字を決める。矢印・Enter などは key のまま返す
 */
export function shortcutKey(e: { key: string; code: string }): string {
  if (/^[a-zA-Z]$/.test(e.key)) return e.key.toLowerCase();
  if (/^[0-9]$/.test(e.key)) return e.key;
  const letter = /^Key([A-Z])$/.exec(e.code);
  if (letter) return letter[1].toLowerCase();
  const digit = /^Digit([0-9])$/.exec(e.code);
  if (digit) return digit[1];
  return e.key;
}
