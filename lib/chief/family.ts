/**
 * 家族と決める事か(#1339・#1348)。秘書は家族の代わりに決めず、家族への連絡は人間がする。
 * 朝の報告(#1754)には、家の用事も載せる。AI がするのは、調べ物と下書きまで
 */
import type { Task } from "../tasks";

/**
 * 家族と決める事の言葉。題名か説明にあれば、家族の事と見る。多めに見る向きにする。
 * 1字の言葉は、別の語に当たるので使わない。「夫」は工夫・大丈夫、「母」は分母・酵母、「父」は父兄、「弟」は弟子に当たる。
 * 2字以上の言葉で見る(夫婦・旦那・母親・父親・兄弟・姉妹 など)。「妻」「嫁」「娘」だけは1字で見て、当たる語を NOT_FAMILY で外す
 */
export const FAMILY_WORDS = [
  "家族", "妻", "夫婦", "旦那", "嫁", "子ども", "子供", "こども", "息子", "娘", "両親", "実家", "義父", "義母",
  "母親", "父親", "母さん", "父さん", "母の日", "父の日", "祖父", "祖母", "兄弟", "姉妹", "兄さん", "姉さん",
];
/** 家族の言葉を含むが、家族の事ではない語。見る前に消す */
export const NOT_FAMILY = ["姉妹店", "姉妹校", "姉妹都市", "姉妹品", "姉妹サイト", "姉妹誌", "兄弟子", "兄弟会社", "稲妻", "転嫁"];

const cleaned = (s: string) => NOT_FAMILY.reduce((acc, w) => acc.split(w).join("・"), s);

export function familyMatter(t: Pick<Task, "title" | "description">): boolean {
  const s = cleaned(`${t.title}\n${t.description ?? ""}`);
  return FAMILY_WORDS.some((w) => s.includes(w));
}

/** 家族に聞く・伝えると書いた文か(「家族への聞き方の下書き」は当たらない) */
const TO_FAMILY = new RegExp(`(${FAMILY_WORDS.join("|")})(?:に|へ|と)(?:聞|伝|連絡|送|頼|相談|確認|知らせ|話)`);
export const contactsFamily = (text: string) => TO_FAMILY.test(cleaned(text));
