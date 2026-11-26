/** #871: 貼り付けた中から画像を拾う。拾えなかった時は、何が届いたかを知らせる */
import { test } from "node:test";
import assert from "node:assert/strict";
import { clipboardImages, pasteNotice, type ClipboardLike } from "../components/clipboardImages";

const png = (name = "image.png") => new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });
const item = (f: File | null, type = f?.type ?? "image/png", kind = "file") => ({ kind, type, getAsFile: () => f });
const clip = (o: { files?: File[]; items?: ReturnType<typeof item>[]; types?: string[]; text?: string }): ClipboardLike => ({
  files: o.files ?? [],
  items: o.items ?? [],
  types: o.types ?? [],
  getData: (t: string) => (t === "text/plain" ? (o.text ?? "") : ""),
});

test("貼り付けの画像: files にある画像を拾う。画像でないファイルは外す", () => {
  const a = png("a.png");
  const doc = new File(["x"], "memo.txt", { type: "text/plain" });
  assert.deepEqual(clipboardImages(clip({ files: [doc, a], types: ["Files"] })), [a]);
});

test("貼り付けの画像: files が空で items にだけある画像も拾う(#871)", () => {
  const a = png();
  const got = clipboardImages(clip({ items: [item(a)], types: ["Files"] }));
  assert.deepEqual(got, [a]);
});

test("貼り付けの画像: items の文や画像でないファイルは拾わない。取り出せない物も外す", () => {
  const text = { kind: "string", type: "text/plain", getAsFile: () => null };
  assert.deepEqual(clipboardImages(clip({ items: [text, item(new File(["x"], "a.pdf", { type: "application/pdf" })), item(null)] })), []);
  assert.deepEqual(clipboardImages(null), []);
});

test("貼り付けの画像: files にあれば items を重ねて拾わない(同じ画像を2枚にしない)", () => {
  const a = png();
  assert.equal(clipboardImages(clip({ files: [a], items: [item(a)] })).length, 1);
});

test("貼り付けの知らせ: ふつうの文の貼り付けには出さない", () => {
  assert.equal(pasteNotice(clip({ text: "線でつなぎます", types: ["text/plain"] })), null);
  // 何行かの文は、ファイル名で終わっても文として扱う
  assert.equal(pasteNotice(clip({ text: "見てください\nshot.png", types: ["text/plain"] })), null);
});

test("貼り付けの知らせ: 文も画像も無い時は、届いた形を出す(#871)", () => {
  const html = pasteNotice(clip({ types: ["text/html"] })) ?? "";
  assert.match(html, /画像が見つかりませんでした/);
  assert.match(html, /届いた形: text\/html/);
  assert.match(html, /「写真」のボタン/);
  assert.match(pasteNotice(clip({})) ?? "", /届いた形: なし/);
  assert.match(pasteNotice(clip({ types: ["Files", "text/html"] })) ?? "", /届いた形: Files・text\/html/);
});

test("貼り付けの知らせ: 画像のファイル名だけが届いた時は、名前だけと出す", () => {
  for (const name of ["スクリーンショット 2026-11-26 20.44.12.png", "C:\\Users\\me\\Pictures\\Screenshots\\shot.PNG", "photo.jpeg", "IMG_0001.HEIC"]) {
    assert.match(pasteNotice(clip({ text: name, types: ["text/plain"] })) ?? "", /ファイル名だけが届き/, name);
  }
  assert.equal(pasteNotice(clip({ text: "report.pdf", types: ["text/plain"] })), null);
  assert.equal(pasteNotice(null), null);
});
