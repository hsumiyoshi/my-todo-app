# AIセッションから my-todo につなぐ

本番アプリ自体がリモートMCPエンドポイント(`https://sumiyoshi-todo.fly.dev/api/mcp`)を
持っているため、**どのマシン・どのセッションからも URL + トークンだけで接続できる**。
ローカルへのクローンや npm install は不要。

## A. 接続方法(環境別)

### Claude Code(CLI / Desktop の Code タブ)— 1コマンドで恒久登録

```bash
claude mcp add --transport http --scope user my-todo \
  https://sumiyoshi-todo.fly.dev/api/mcp \
  --header "Authorization: Bearer <本番のAPI_TOKEN>" \
  --header "X-Actor-Id: claude-code:<好きな識別名>"
```

`X-Actor-Id` は必ず付ける。無いと読み取りしかできない(書き込みは 400 で断る)。
`--scope user` なので全プロジェクトのセッションで使える。登録後、新しいセッションで
`my-todo` のツール(start_session / claim_task / complete_task など13種)が有効になる。

占有(claim)は `X-Actor-Id` の名前で区別する。同じ名前のセッションを並行に動かすと、
両方が同じ占有者になり、二重着手を防げない。同じPCで並行させる時は、セッションごとに名前を分けて登録する
(例: 作業ディレクトリごとに `--scope local` で `claude-code:<名前>-a`・`-b` を登録する)。

### my-todo-app リポジトリを開くセッション

リポジトリの `.mcp.json`(http型)が自動で効く。トークンは環境変数
`TODO_API_TOKEN` から展開されるので、以下のいずれかで渡す:
- ローカル/Desktop: `~/.claude/settings.json` の `"env": {"TODO_API_TOKEN": "..."}`
- クラウド(claude.ai/code): 環境(Environment)設定の環境変数

### MCPが設定できない環境 — REST APIをcurlで直接

MCP登録の権限や手段がないセッションでは、下の運用プロンプトに接続情報を足して貼る:

```
接続情報:
- ベースURL: https://sumiyoshi-todo.fly.dev
- 認証: curl に -H "Authorization: Bearer $TODO_API_TOKEN"
- 名乗り: -H "X-Actor-Id: claude-code:<識別名>" も毎回付ける
- 一覧: GET /api/tasks?view=today|inbox|due、AI委任分: ?assignee_type=ai&status=todo
- 作成: POST /api/tasks {"quick":"タイトル #タグ due:tomorrow"}(@ai や日付付きはTodo、それ以外はInboxに入る)
- 更新: PATCH /api/tasks/:id {"status":"doing"} / 完了: {"status":"done","report":"何をした・受け入れ条件を満たした根拠","actualMin":30}(AIの完了は report 必須)
- 報告: POST /api/tasks/:id/comments {"text":"..."}
- start_session の needsResponse(返信すべきコメント)は、AI担当タスクへの人間のコメントだけが対象
```

## B. セッションに貼る運用プロンプト

運用ルールの大半はツール側(start_session / get_briefing のガイド)に吸収済みなので、
貼るのは1行でよい:

```
my-todoと連携して。まず start_session を呼び、返ってきた guide に従って作業して
```

ツールが誘導する運用の全体像(参考):

1. `start_session` — 自分が着手中の続き・委任済みタスク・**差し戻し(理由付き・最優先)**・
   **質問への回答**・**人間コメントへの未応答**・未回答質問・停滞・検収待ち内訳を1コールで把握する。
   返ってくるguideの優先順に従う。delegatedTodo は要約(番号・タイトル・優先度・締切・受け入れ条件の有無)で、
   優先度 → 古い順に並ぶので上から取る。1つのタスクは1つの欄にだけ出る(上の欄が優先)。
   停滞はAIに関係する物だけが載り、人間側は件数(humanStaleCount)、順番待ちは件数(queueLength)だけ。
   inProgress と rejected の項目に humanComment / answer があれば、作業中に届いた人間の指示・回答なので先に読む。
   humanComments / answers / comments は連投された指示・重ねた質問の回答(2件以上の時)なので、すべて読んで答える。
   changedFields は着手後に人間が書き換えた欄なので、get_briefing で読み直す。
   delegatedTodo の withdrawnQuestion は人間が答えずに取り下げた質問、completionReverted は人間が完了を取り消した印。
   delegatedTodo のうち `urgent` の付いた物は締切が3日以内なので先に取る。
   answered の `followUp` は回答の後に人間が足した補足。`resume` の手順で再開する
2. `claim_task` — 着手宣言(二重着手防止)。`update_task` で doing にした時点でも自動で占有される
   (人間が先に作業中にしていた物でも同じ)。
   占有は自分の更新・コメントで延びる。24時間止まると、タスクは Todo に戻って共有プールに入る。
   着手前に手を引く時は `update_task` で status=todo にする。占有が外れ、他のセッションが着手できる。
   人間が自分で作業中にしたタスク(`humanStarted`)で同じ更新をすると、人間の作業中のまま占有だけ外れる。
   手伝いを続けるなら ask_human で確かめてから `claim_task` で取り直す
3. `get_briefing` — 完全な作業指示書(説明・受け入れ条件・過去の質問と回答・関連タスク)
4. 作業中に判断が必要になったら `ask_human`(質問+選択肢)。タスクは自動で判断待ちになり、
   人間に即時プッシュ。回答が付くと自動でTodoに戻り、次のセッションが再開できる。
   不要になった質問は `update_task` で status=todo に戻すと取り下げられる。
   判断待ちには ask_human でだけ入れる(update_task で status=waiting にはできない)。
   人間担当のタスクにも質問できる。回答は質問したセッションの answered に届くので、add_comment で受け取りを返す
5. `complete_task` は report(何をした・受け入れ条件を満たした根拠)必須。
   AIの完了は人間の**検収待ち**になり、人間が検収キューで承認か差し戻しをする。
   未回答の質問が残っていると完了できない。完了・Archive の状態での起票、Archive への移動もできない。
   結果に `unreadHumanComment` があれば、着手後の人間の指示を読まずに完了した可能性がある。読んで、必要なら add_comment で答える。
   不要になったと思うタスクは、ask_human で options に「Archive する」「続ける」を入れて聞く(人間が「Archive する」を選ぶと台帳が片付ける)。
   片付けの選択肢は「Archive する」とだけ書く。「Archiveする」「アーカイブする」「Archive する(理由)」などは受け付けない(理由は質問文に書く)。
   作業の中身の選択肢は「ログをアーカイブ」のように対象を書く。
   `archiveRequested` があれば、人間は片付けを望んだ可能性がある。どの欄に出ても着手せず、「Archive する」「続ける」を聞き直す。next_ai_tasks では `reask` に入る。
   add_comment は、人間のコメントへの返事として書いた時だけ人間に通知が届く(同じタスクの返信は1通にまとまる)。
   それ以外の add_comment は通知されず、他のセッションの候補にも出続ける。
   人間の検収が要る完了(complete_task)も、人間に通知が届く
6. 新しい宿題は quick 記法で登録: `◯◯を直す #dev due:tomorrow @ai p1 ac:テストが通ること`
   (`@ai`=AI委任でTodo直行、`p1`=優先度、`ac:`以降=受け入れ条件)
7. 「やると決めたが着手は先」は status=backlog と sched:日付 を両方渡す(予定日に自動浮上)。
   quick 記法の `sched:` だけでは Todo に入る
8. 勝手に削除・archived にしない。AIが削除できるのは、自分が起票して人間の手が入っていない物だけ
9. 人間が書いたタイトル・受け入れ条件・繰り返しは変えない(変えたい時は ask_human で提案する)。
   題名が「あとでよむ」「あとで読んでおいて」などの決まった言い方か、URLだけの時は、中身を読んでから
   update_task で題名を「読む: <要点>」の形に付け直す(1回だけ。元の題名は履歴に残る)。
   その他の、題名で中身が分からないタスクは、set_ai_digest で要約1行を付ける。一覧の題の下に出る。
   事業系のタスクは、set_ai_digest で「今北産業」(3行の現状)を保ち、進んだら書き直す(最大3行・1行100字)。
   Inbox・Backlog・他者待ちのタスクには着手・完了・claim できない。人間が Todo に出すまで待つ。
   検収済みの完了も戻せない。やり直しが要る時は add_comment か ask_human で人間に頼む
10. 他のセッションが質問中(判断待ち)のタスクは、コメント以外で触らない。自分の質問を取り下げる時は
   update_task で status=todo(または doing)にする。質問前の置き場(他者待ち・Backlog・Inbox)へ戻る
11. 人間のタスクの置き場(Inbox・Backlog・他者待ち)と担当・名指しは変えない。変えたい時は ask_human で提案する。
   他のセッションの完了(検収待ち)も戻さない。自分で起票して人間が触っていないタスクは自由に動かせる
12. 他者待ちへ置く時は waitingFor(誰・何を待つか)を必ず書く。人間を待つ時は ask_human を使う。
   他者待ちは「status=todo + waitingFor」で保存される(status=waiting_ext で送ってもよい)。
   待ち相手のある Todo は他者待ちとして扱われ、着手・claim できない
13. 「AはBが終わるまで着手できない」と分かったら、set_dependencies で A の前提に B を登録する。
   説明文や waitingFor に書くだけでは、人間の依存図にも一覧の「前提待ち」にも出ない。
   起票した時だけでなく、作業や整理の途中で前提に気づいた時も登録する。
   作業指示書(get_briefing)の「前提タスク」に終わっていない物があるうちは着手しない。前提の側を進めるか待つ。
   start_session の委任の欄では、前提待ちの物は末尾に回り `blockedBy` が付く。next_ai_tasks では `tasks` に入らず `blocked` に入る
14. 「その日がどういう日か」(幼稚園の振替休日・遠足・参観日・誕生日など)が分かったら、add_day_note で日付に注記を付ける。
   毎年の物は yearly=true にする。祝日は計算で出るので付けない。予定を組む前は list_days で休みや行事を確かめる。
   旅行・出張・帰省など何日も続く物は、end_date を渡して1回で付ける(1日ずつ付けない)。各日に「n日目」を付けたい時は numbered=true
15. (事業AIだけ)逆引きリファレンスの正は、このアプリのデータベースにある。読むのは get_reference、直すのは set_reference。
   1件だけ足す・直す時は merge=true を付ける。付けずに渡して型が減る時は断られる。
   丸ごと入れ替えたい時だけ replace_all=true を付ける(応答の removed が消した件数)。
   人間も画面から型を足す・直す・消す。丸ごと入れ替える前に get_reference で今の型を読み、人間が消した型を戻さない。
   別のファイルに写しを作らない。人間の画面では、着手・決める・AIへの依頼・行き詰まり・夜・計画の節目にその場面の型が出る。
   場面9(計画)は、型の頭の【日】【週】【長期】【共通】で出す画面が変わる(朝のホームとタイムラインは【日】【共通】、週次レビューは【週】【長期】【共通】)。
   ほかの作業場は書き込まない
16. 人間はアプリの「AI」画面から、名指しで頼む。頼み方はタグで分かる(#相談・#調査・#レビュー、無ければ作業)。
   相談・調査の答えは complete_task の report にそのまま書く。人間は AI 画面で report を全文で読む。
   相談・調査は完了で自動承認され、人間に通知が届く(差し戻しは後からできる)。
   #相談・#調査 のタグは人間だけが付ける。AIが付けようとすると断られる。
   説明の先頭に「#123「…」の続き」とあれば、終わったタスクの続きの依頼。元のタスクを get_briefing で読んでから進める
17. 何段かある仕事(計画)は、人間のホームの「走っている計画」に自動で出る。計画を別に登録しなくてよい。
   段のタスクの題名の頭に、同じ【計画名】を付ける(例:「【家族NISA】T5 妻: NISA口座を申し込む」)。
   段どうしの前後関係は、13 の set_dependencies で登録する。前提の済んだ段が「次の段」として出る。
   親タスク+サブタスク(create_task の parentId)で登録しても、計画として出る。
   計画を自分のリポジトリにだけ書かない。人間はリポジトリを開かずに計画を見る
18. 題名が「写真から取り込む」で #取り込み の付いたタスクは、人間が送った写真の取り込み(#239)。
   メールのスクショや紙の写真に、やることが書いてある。`get_attachments` で写真を読む(4枚ずつ。続きは from)。
   やること1件につきタスク1件を `create_task` で起票する。`sourceTaskId` に取り込みのID。既定は status=inbox・担当は人間。
   題名は動詞で終える。締切・日付は写真に書いてある時だけ入れる。相手の返事待ちは他者待ちにする。
   カード番号・口座番号・パスワード・金額は書き写さない。読めない所や迷う所は ask_human で聞く。
   説明の先頭に「AIへの一言」があれば従う(「直して」なら自分の担当で起票する、など)。開発AIにはアプリの画面のスクショが届く(#241)。
   終わったら complete_task の report に、作ったタスクの番号と題名を並べる。
   取り込みの完了は自動承認になり、人間に通知が届く。作ったタスクは、人間が Inbox の整理で確かめる
19. 題名が「声で取り込む」で #取り込み の付いたタスクは、人間が話して入れた取り込み(#246)。写真は無い。
   話した内容は、説明の「話した内容:」の下にある。get_briefing で読む(get_attachments は使わない)。
   キーボードの音声入力で文字にした物なので、聞き違いの誤字がある。意味をくんで直し、取れない所は ask_human で聞く。
   起票の決まりは 18 と同じ。`sourceTaskId` に取り込みのIDを入れ、終わったら report に作ったタスクを並べる

## C. 恒久化(毎回貼らない)

- MCP登録済みの環境: `~/.claude/CLAUDE.md`(全プロジェクト共通)や各リポジトリの
  `CLAUDE.md` に §B を「## my-todo 連携」として追記
- 文頭を「my-todo のツールが使える場合は〜」としておくと、未接続環境での誤動作を防げる

## 補足

- 担当AIを名指ししたタスクが24時間着手されないと、アプリが担当指定を外して共有プールへ戻す。
  24時間は予定日の0時からも数え、先送り中(予定日が未来)の物は戻さない。
  名指しの日課を戻した場合も、次回分は元の名指しを引き継ぐ
- すべての操作は `ai:<X-Actor-Id>` として履歴に記録され、統計の「AI処理比率」に反映される
