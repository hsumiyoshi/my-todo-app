import { NextRequest } from "next/server";
import { answer, humanOnly, idOf } from "@/lib/favor/http";
import { favorSoon } from "@/lib/favor/soon";
import { addItems, addMark, favorBox } from "@/lib/favor/store";
import { readPhotoForm } from "@/lib/photoForm";

export const dynamic = "force-dynamic";

/** 頼み事(#1826)の一覧。人間の画面だけ */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  // 眠っていた間に止まった物があれば、ここで動かし直す
  favorSoon();
  return answer(() => favorBox());
}

/** 画面から渡す。文(と写真)か、「頼まれた」の印。target は「一言足す」の相手の札 */
export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return answer(async () => {
    const sent = await readPhotoForm(req);
    const body = sent ? { text: sent.form.get("text"), target: sent.form.get("target") } : ((await req.json().catch(() => ({}))) as { text?: unknown; target?: unknown; mark?: unknown });
    if (!sent && "mark" in body) {
      const id = addMark(body.mark);
      favorSoon();
      return { id, ...favorBox() };
    }
    const fresh = addItems({ text: body.text, images: sent?.images, via: "page", ...(body.target ? { target: idOf(body.target) } : {}) });
    favorSoon();
    // 同じ物をもう受け取っていた時は、画面がそう出す(黙って消さない)
    return { ...favorBox(), same: fresh.length === 0 };
  });
}
