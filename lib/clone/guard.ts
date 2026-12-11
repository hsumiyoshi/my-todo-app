/**
 * クローン(#1261)の段3の守り。クローンが自分で答えてよい質問かを、アプリ(サーバーのコード)が決める。
 * 決まり文(lib/clone/prompt.ts)では止めない。クローンが決まり文を読み違えても、ここで断る。
 *
 * 人間が決めた事(質問607): 本番への反映・送る・払う・予約・消す・片付け・取り下げ・担当を人間に戻す話は、クローンに答えさせない。
 * 質問の文と、すべての選択肢を見る。開発AI が足した決まり: 選択肢のある質問だけに、選択肢を1つ選んで答える(自由に書かない)。
 * データベースに触れない(lib/questions.ts の最後の確かめと、画面の両方から読む)
 */
import { isWriteInOption } from "../answerTarget";

/**
 * 断る言葉。人間が挙げた言葉に、言い方の違い(送って・払い・消し など)と、同じ意味の言葉(振込・注文)を足した。
 * 全角と半角・大文字と小文字の違いは見ない。多めに断る向きにする(断った質問は、下書きのまま人間に残る)
 */
export const CLONE_BLOCKED: readonly { label: string; words: readonly string[] }[] = [
  { label: "本番への反映", words: ["本番", "反映", "デプロイ", "deploy"] },
  { label: "送る", words: ["送る", "送っ", "送ら", "送り", "送れ", "送信", "メール", "mail", "投稿"] },
  { label: "払う", words: ["払う", "払っ", "払わ", "払い", "支払", "購入", "課金", "買う", "買っ", "買わ", "買い", "振込", "振り込", "注文"] },
  { label: "予約", words: ["予約"] },
  { label: "消す", words: ["消す", "消し", "消さ", "消せ", "削除"] },
  { label: "片付け・取り下げ", words: ["archive", "アーカイブ", "片付", "片づけ", "取り下"] },
  { label: "担当を人間に戻す", words: ["自分でやる"] },
];

const norm = (s: string) => s.normalize("NFKC").toLowerCase();

/** 文の中の、断る言葉(最初に見つかった物)。無ければ null */
export function blockedWord(text: string): { label: string; word: string } | null {
  const t = norm(text);
  for (const g of CLONE_BLOCKED) {
    const w = g.words.find((x) => t.includes(norm(x)));
    if (w) return { label: g.label, word: w };
  }
  return null;
}

/**
 * クローンがこの答えを送ってよいか。よければ null、断る時は訳(人間に見せる短い文)。
 * 見る物: 本人だけ(#1336)でない・選択肢がある・選んだ物が選択肢のどれかと同じ・書いて答える選択肢でない・
 * 質問の文とすべての選択肢に断る言葉が無い。本人だけの印は、断る言葉に足す物で、置き換えない(断る言葉も見続ける)
 */
export function cloneAnswerRefusal(question: { text: string; options: string[]; humanOnly?: boolean }, option: string): string | null {
  if (question.humanOnly) return "「本人だけ」の質問です。クローンと秘書長は答えません";
  if (question.options.length === 0) return "選択肢の無い質問です。クローンは選択肢から1つ選ぶ時だけ答えます";
  if (!question.options.includes(option)) return "選択肢に無い答えです";
  if (isWriteInOption(option)) return "書いて答える選択肢です。クローンは書いて答えません";
  for (const s of [question.text, ...question.options]) {
    const b = blockedWord(s);
    if (b) return `「${b.word}」があるため(${b.label}の話は人間が答えます)`;
  }
  return null;
}
