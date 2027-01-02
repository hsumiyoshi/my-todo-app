import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// #1923: 枝の地図を、本物のサーバーごしに読み書きする。地図は作り物
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const token = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, ok ? "" : String(info).slice(0, 300)); };
const open = async (ai) => {
  const c = new Client({ name: "e2e", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(B + "/api/mcp"), { requestInit: { headers: { Authorization: `Bearer ${token}`, "X-Actor-Id": ai } } }));
  return { c, call: (name, args = {}) => c.callTool({ name, arguments: args }) };
};
const page = await open("ClaudePage");
const voice = await open("ClaudeTalk");
const work = await open("claude-code:app-dev");
const sync = async (maps, more = {}) => JSON.parse((await page.call("mind_sync", { v: 1, dev: "dE2e", cur: "mE2e", sel: 2, maps, ...more })).content[0].text);

// 受け渡しの上限(400KB)の近くまで、1回で送る
const nodes = { b1: { n: 1, t: "大きな地図", p: null, o: 0, by: "me", u: 1, ut: 1 } };
for (let i = 2; i <= 200; i++) nodes[`b${i}`] = { n: i, t: `枝${i}`, p: "b1", o: i, by: "me", u: 1, ut: 1, note: "あ".repeat(620) };
const map = { id: "mE2e", rev: 0, top: { name: "大きな地図", root: "b1", made: 1, gone: 0 }, nodes };
const size = Buffer.byteLength(JSON.stringify(map));
check("1回に380KBより多く送る", size > 380_000 && size < 399_000, size);
const t0 = Date.now();
const first = await sync([map]);
check("受け取って、何も返さない", first.maps[0].rev === 201 && Object.keys(first.maps[0].nodes).length === 0 && !first.maps[0].more, JSON.stringify(first));
console.log(`INFO 受け取りに ${Date.now() - t0}ms`);

const read = (await voice.call("mind_read", { limit: 3 })).content[0].text;
check("声の側で読める", read.startsWith("『大きな地図』200本・画面で2番『枝2』を選んでいる\n1 大きな地図"), read);
const edited = (await voice.call("mind_edit", { map: "mE2e", ops: [{ do: "text", n: 2, was: "枝2", text: "倉庫" }], said: "2番を倉庫にして" })).content[0].text;
check("声の側で直せる", edited.startsWith("『大きな地図』で、2番を、『倉庫』に直しました\n"), edited);
const next = await sync([{ id: "mE2e", rev: 201 }]);
check("直した枝だけが、ページに届く", Object.keys(next.maps[0].nodes).join() === "b2" && next.maps[0].nodes.b2.t === "倉庫" && next.maps[0].nodes.b2.note.length === 620, JSON.stringify(next).slice(0, 200));
// 別の端末が、初めから受け取る。1回に300KB まで
const other = [];
for (let rev = 0, more = true; more; ) {
  const m = (await sync(other.length ? [{ id: "mE2e", rev }] : [])).maps[0];
  other.push(Object.keys(m.nodes).length);
  ({ rev, more } = m);
}
check("大きい地図は、分けて届く", other.length === 2 && other[0] + other[1] === 200, other.join());

// #1932: 枝に付いたタスクとページの名前
const made = JSON.parse((await work.call("create_task", { title: "倉庫の棚を組み立てる", status: "todo", steps: ["板を並べる"] })).content[0].text);
const shelf = made.task ?? made;
const art = "https://claude.ai/artifact/MindE2e1932";
await work.call("add_comment", { id: shelf.id, text: `[倉庫の見取り図](${art})` });
const on = (await voice.call("mind_edit", { map: "mE2e", ops: [{ do: "set", n: 2, was: "倉庫", link: `#${shelf.seq}` }, { do: "set", n: 3, was: "枝3", link: art }], said: "2番にタスク、3番に見取り図を付けて" })).content[0].text;
check("声で、タスクとページを付けられる", on.startsWith("『大きな地図』で、2番『倉庫』に、タスク『倉庫の棚を組み立てる』を付けました。3番『枝3』にリンクを付けました"), on);
const named = (await voice.call("mind_read", { map: "mE2e", limit: 3 })).content[0].text;
check("声で読むと、付いた物の名前が出る", named.includes(`2 倉庫 #${shelf.seq}（タスク『倉庫の棚を組み立てる』）`) && named.includes("3 枝3（リンク『倉庫の見取り図』）"), named);
const t1 = Date.now();
const url = `${B}/tasks/${shelf.id}`;
const { names } = await sync([], { names: [url, art, "https://example.com/none"] });
check("ページが訊くと、名前が返る", names[url].task.title === "倉庫の棚を組み立てる" && names[url].task.seq === shelf.seq && names[art].name === "倉庫の見取り図" && names["https://example.com/none"] === null, JSON.stringify(names));
console.log(`INFO 名前の答えに ${Date.now() - t1}ms`);

const no = await work.call("mind_read", { map: "mE2e" });
check("作業のセッションには、読ませない", no.isError && !no.content[0].text.includes("倉庫"), JSON.stringify(no));
for (const x of [page, voice, work]) await x.c.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
