# 仕様書（現行実装ベース）

この文書は、リポジトリにある現在のコード（`worker.js` / `Code.gs` / `config.example.json`）の挙動をそのまま書き起こしたものです。設計意図として書かれていない部分は「実装上の挙動」として記述し、推測を含む箇所は **（推測）** と明記しています。

---

## 1. 目的と範囲

LINE 公式アカウントに送られたテキストメッセージを受け取り、Google スプレッドシートに「受信箱」として蓄積し、外部の読み取り側プログラムが API 経由で取得できるようにする。

| 範囲 | 内容 |
|---|---|
| 含む | Webhook 中継（Cloudflare Worker）、受信・記録・自動返信・読み取り API（Google Apps Script） |
| 含まない | 読み取り側プログラム（日時・用件の解釈、Google カレンダーへの登録） |

## 2. 構成要素

| 要素 | 実体 | 役割 |
|---|---|---|
| LINE 公式アカウント | Messaging API チャネル | ユーザーからメッセージを受け、Webhook を送る |
| 中継 | Cloudflare Worker（`worker.js`） | Webhook を受けて GAS に転送し、LINE に 200 を返す |
| 受信係 | GAS ウェブアプリ（`Code.gs`）＋コンテナのスプレッドシート | 記録・返信（`doPost`）、読み取り API（`doGet`） |
| 受信箱 | スプレッドシートの `inbox` シート | メッセージの永続化 |
| 読み取り側 | 本リポジトリ外 | `doGet` をポーリングしてカレンダーに登録 |

## 3. 処理フロー

```
[ユーザー] ──テキスト送信──▶ [LINE Platform]
                                 │ POST (Webhook, JSON)
                                 ▼
                          [Cloudflare Worker]
                                 │ POST 同じ本文を転送（302 は追従）
                                 ▼
                          [GAS doPost]
                           ├─ inbox シートに 1 行追記
                           └─ LINE Reply API で受付メッセージを返信
                                 │
                          ◀── "OK" ──┘
          LINE には常に 200 "OK"

[読み取り側] ── GET /exec?key=READ_API_KEY ──▶ [GAS doGet] ── 全行 JSON ──▶ [読み取り側]
```

## 4. 中継（`worker.js`）

### 4.1 設定

| 定数 | 内容 |
|---|---|
| `GAS_URL` | 転送先の GAS ウェブアプリ URL（`…/exec`）。コードに直接書き換えて使う |

### 4.2 リクエスト処理

| 受信 | 挙動 | 応答 |
|---|---|---|
| POST 以外（GET など） | 何もしない | `200 "OK"` |
| POST | 本文をテキストとして読み、`GAS_URL` へ POST で転送。`Content-Type: application/json` を付与、`redirect: "follow"` | `200 "OK"` |

- GAS への転送が終わるのを **待ってから** LINE に応答する（`await`）。
- 転送が例外で失敗しても握りつぶして `200 "OK"` を返す。理由は LINE の再送による二重登録の防止（コードコメントより）。
- GAS からの応答内容・ステータスは見ない。
- 元リクエストのヘッダー（`x-line-signature` を含む）は転送しない。**署名検証は行わない**。
- パスは見ない（どのパスへの POST でも同じ挙動）。

## 5. 受信係（`Code.gs`）

### 5.1 スクリプトプロパティ

| キー | 必須 | 用途 | 未設定時の挙動 |
|---|---|---|---|
| `CHANNEL_ACCESS_TOKEN` | 任意 | LINE Reply API の認証（長期トークン） | 記録はするが返信しない |
| `READ_API_KEY` | 任意 | `doGet` の認証キー | `doGet` が常に `unauthorized` を返す |

### 5.2 定数

| 名前 | 値 |
|---|---|
| `SHEET_NAME` | `inbox` |
| `ACK_TEXT` | `受け付けたよ。カレンダーに登録しておくね。` |

### 5.3 受信箱シート（`inbox`）

存在しない場合、`doPost` / `doGet` のどちらかが最初に呼ばれた時点で自動作成され、1 行目に見出しが入る。

| 列 | 見出し | 型・内容 |
|---|---|---|
| A | `received_at` | GAS が受信した時刻（`new Date()`）。LINE イベントの `timestamp` ではない |
| B | `user_id` | `event.source.userId`。無ければ空文字 |
| C | `text` | `event.message.text`（本文そのまま） |
| D | `message_id` | `String(event.message.id)` |

- 追記のみで、更新・削除・既読フラグは無い。
- 処理済みかどうかは記録しない。

### 5.4 `doPost(e)` — Webhook 受信

1. `e.postData.contents` を JSON として解析し、`events` 配列（無ければ空配列）を得る。
2. 各イベントについて、次の条件を **すべて** 満たすものだけ処理する。
   - `event.type === "message"`
   - `event.message.type === "text"`
3. 処理内容：
   1. `inbox` に 1 行追記（5.3 の形式）
   2. `replyToken` があり、かつ `CHANNEL_ACCESS_TOKEN` が設定されていれば、`ACK_TEXT` を返信
4. 常に `"OK"`（text/plain）を返す。

**対象外のイベント**（何もしない・返信もしない）：
画像・スタンプ・位置情報などテキスト以外のメッセージ、友だち追加（follow）、ブロック（unfollow）、postback、グループ参加など。

**送信元の制限は無い**：誰からのメッセージでも記録・返信する。グループやトークルームに招待された場合も、そこで送られたテキストを記録する（`user_id` は発言者）。

**エラー処理**：
- 処理全体が 1 つの `try/catch` に入っている。途中で例外が起きると **それ以降のイベントは処理されない**（すでに追記した行は残る）。例外はログに出すのみで、応答は `"OK"`。
- 返信 API の失敗は `muteHttpExceptions: true` で無視される（記録には影響しない）。

**その他の挙動**：
- 同じ `message_id` の重複チェックは無い。LINE の Webhook 再送が有効な場合、同じメッセージが複数行になりうる。
- 排他制御（`LockService`）は無い。

### 5.5 `reply_(token, replyToken, text)` — 返信

`POST https://api.line.me/v2/bot/message/reply`

```json
{
  "replyToken": "<replyToken>",
  "messages": [{ "type": "text", "text": "<text>" }]
}
```

ヘッダー：`Authorization: Bearer <CHANNEL_ACCESS_TOKEN>`、`Content-Type: application/json`

### 5.6 `doGet(e)` — 読み取り API

**リクエスト**

```
GET <GAS ウェブアプリ URL>?key=<READ_API_KEY>
```

GAS の仕様で一度 302 リダイレクトされるため、クライアントはリダイレクトに追従する必要がある。

**認証**：クエリパラメータ `key` が `READ_API_KEY` と完全一致すること。

**レスポンス**（いずれも HTTP 200、`application/json`）

認証失敗時：

```json
{ "error": "unauthorized" }
```

成功時（見出し行を除く全行を、シートの並び順＝受信順で返す）：

```json
{
  "rows": [
    {
      "received_at": "2026-12-02T02:14:43.000Z",
      "user_id": "U0123456789abcdef...",
      "text": "明日15時 歯医者",
      "message_id": "512345678901234567"
    }
  ]
}
```

| フィールド | 変換 |
|---|---|
| `received_at` | セルが日付なら ISO 8601（**UTC**）。それ以外は文字列化 |
| `user_id` / `text` / `message_id` | 文字列化 |

- ページング・件数制限・差分取得（「この時刻以降」など）は無い。毎回全件を返す。
- 認証失敗でも HTTP ステータスは 200（GAS の `ContentService` はステータスを変えられない）。判定は本文の `error` で行う。

## 6. 読み取り側との契約

### 6.1 設定ファイル（`config.example.json` → `config.json`）

| キー | 内容 |
|---|---|
| `exec_url` | GAS ウェブアプリ URL（`…/exec`）。Worker の URL ではない |
| `read_api_key` | `READ_API_KEY` と同じ値 |
| `owner_user_id` | 自分の LINE userId（`U` で始まる文字列） |
| `note` | 説明文（動作には使わない） |

### 6.2 読み取り側に期待される責務 （推測）

実装はリポジトリに無いが、受信側の仕様から次の処理が必要になる。

- `doGet` の定期ポーリング
- `user_id === owner_user_id` の行だけを処理する（送信元の制限は受信側に無いため）
- `message_id` で処理済み管理・重複排除をする（受信側に既読管理が無いため）
- `text` から日時と用件を解釈し、Google カレンダーに登録する

## 7. セキュリティモデル

| 脅威 | 現行の対策 |
|---|---|
| 偽の Webhook（LINE 以外からの POST） | 署名検証なし。Worker / GAS の URL を推測されにくいことに依存。混入した行は読み取り側の `owner_user_id` 照合で除外する想定 |
| 受信箱の盗み見 | `READ_API_KEY` によるキー認証（クエリ文字列で送るため、URL が残るログには注意） |
| 他人からのメッセージ | 受信側では防がない（記録・返信される）。読み取り側で除外 |
| 秘密情報の漏洩 | トークン・キーはスクリプトプロパティに置き、コードに書かない |

README の通り、個人利用を前提にした割り切り。公開 bot として運用するなら署名検証が必要（Worker なら `x-line-signature` ヘッダーを読めるので、そこで検証できる）。

## 8. 既知の制約・注意点

1. **`message_id` の精度**：LINE のメッセージ ID は 18 桁前後の数字。`appendRow` に文字列で渡しても、スプレッドシートが数値として解釈し、下の桁が丸められる可能性がある。その場合、`doGet` が返す値は元の ID と一致しない。
2. **データは増え続ける**：削除や退避の仕組みが無く、`doGet` の応答は時間とともに大きくなる。
3. **転送失敗時はメッセージが失われる**：Worker が例外を握りつぶし、LINE には成功を返すため、記録もエラー通知も残らない（再送による二重登録を避けるためのトレードオフ）。
4. **途中で例外が起きると後続イベントが落ちる**：1 回の Webhook に複数イベントが含まれる場合に起こる。
5. **初回のシート作成競合**：`inbox` が無い状態で同時にリクエストが来ると、`insertSheet` が重複してエラーになる可能性がある（実質、初回のみ）。
6. **時刻**：`received_at` はシート上ではスプレッドシートのタイムゾーンで表示されるが、`doGet` は UTC で返す。
7. **返信は「受け付けた」だけ**：カレンダー登録の成否はユーザーに通知されない（読み取り側が別途通知しない限り）。
8. **コード変更の反映**：GAS は「デプロイを管理」から新バージョンとして再デプロイしないと反映されない（URL は変わらない）。
