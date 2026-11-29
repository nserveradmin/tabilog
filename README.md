# TabiLog

旅行の計画から移動、観光、費用、持ち物までを一元管理できる旅行計画・管理アプリ。

仕様書は [docs/spec.md](docs/spec.md)（企画概要・要件定義・UI/UX設計・追加要件・DB設計・技術選定）。

## 現在の実装（v2.1）

フロントエンドはフレームワークなしの HTML/CSS/JavaScript（SPA）。v2.0 から Go + SQLite の単一バイナリサーバー（`server/`）が加わり、アカウント・サーバー同期・旅行の共有ができるようになった。未ログインでも従来通りローカル（ブラウザの localStorage）のみで全機能が使える。v2.1 で通知・遅延時の調整提案・Googleログイン・航空便情報・運賃取得・おすすめチップを追加し、仕様書の機能はすべて実装済みとなった（外部キー/OAuth の発行・入力と再デプロイはユーザー作業として残る）。

- 旅行の作成・編集・削除、一覧、ホーム（直近の旅行・出発までの日数）
- 日ごとのタイムライン
  - 予定（滞在）と移動区間を分離して管理
  - 開始時刻・滞在時間・移動時間から後続の時刻を自動計算
  - 時刻を手動設定した項目は「固定」として再計算で上書きしない
  - 移動手段は区間ごとに選択（初期値：電車）
- 費用・予算：費目別集計、使用額・予算・残額の表示、予定に紐づかない費用の登録
- 宿泊施設：チェックイン/最終チェックイン/チェックアウト、部屋番号、予約メモ
- 持ち物リスト：旅行ごとにチェック管理
- 天気：Open-Meteo（APIキー不要）で目的地の予報を表示
- Googleマップ連携：スポットを開く／その日のルートを開く（リンク形式、APIキー不要）
- Google Maps API（設定タブでキーを入力した場合）：見つけるタブでの場所検索と旅行への追加、移動の所要時間の自動取得（手動設定した所要時間は上書きしない）、その日の地図表示
  - キー側で有効化が必要なAPI：Maps JavaScript API / Places API / Directions API / Geocoding API
  - キーはブラウザの localStorage にのみ保存され、リポジトリには含まれない
  - Directions の結果に運賃（fare）が含まれる場合は、その移動の費用に自動設定される（費目は「交通費」）
  - 見つけるタブには、直近の旅行の目的地から「観光スポット／グルメ／ホテル」のおすすめ検索チップを表示
- **通知**：アプリを開いている間、今日の予定・移動と宿泊のチェックイン／最終チェックインが近づいたらブラウザ通知（リードタイムは10分／30分／1時間から選択、重複通知なし）。旅行詳細の上部には「次の予定」バナーも表示
- **遅延時の再計算・調整提案**：旅行詳細（今日の日付のみ）の「⏰ 遅延を反映」から遅れ（分）を入力すると、固定した予定を動かさずに後続を後ろ倒しする提案と、間に合わない固定予定への警告、滞在時間の短縮案（最大で半分・下限15分）を差分表示。確認してから適用する
- **航空便情報**（設定タブで Aviationstack キーを入力した場合）：飛行機の移動に便名を登録し、運航情報（航空会社・出発/到着空港・予定時刻・ステータス）を取得して表示
- 計画表の印刷レイアウト（全日程・費用・宿泊・持ち物）
- データのエクスポート/インポート（JSON）
- **アカウント**：ニックネーム＋メールアドレス＋パスワードで登録（利用規約・プライバシーポリシーへの同意必須）。パスワードは bcrypt でハッシュ化、認証は JWT（有効期限30日）
- **Googleログイン**：サーバーに Google OAuth クライアントが設定されている場合のみ有効（下記環境変数）。アカウントカードに「Googleでログイン」ボタンが表示され、コールバックでメールアドレスの既存ユーザーに紐付け（なければ新規作成し、同意日時はコールバック通過時点で記録）。JWT は `/#token=` フラグメントでアプリに渡される
- **サーバー同期**：ログインするとローカルの旅行がサーバーへ自動アップロードされ、以後はサーバーが正・localStorage はキャッシュとして動作。編集は2秒デバウンスで自動保存され、サーバー側で更新されていた場合は競合を検知して最新を読み込む
- **共有**：旅行ごとにメンバーをメールアドレスで招待。役割は オーナー／管理者／編集者／閲覧者。閲覧者は編集系の操作がすべて無効になる。旅行カードには共有バッジ（共有中／共有・役割）が表示される

## 使い方（ローカルのみ）

`index.html` をブラウザで開くだけで動作する（データは localStorage に保存）。この場合、同期先サーバーは設定タブの「サーバーURL」（既定：`https://nserver.taila9210d.ts.net/tabilog`）が使われる。

## サーバー

`server/main.go`（Go + SQLite、単一バイナリ）が API と静的配信を1プロセスで担う。

### 環境変数

| 変数 | 既定値 | 説明 |
|---|---|---|
| `LISTEN_ADDR` | `127.0.0.1:18082` | 待ち受けアドレス |
| `DATABASE_PATH` | `./tabilog.db` | SQLite ファイルのパス |
| `JWT_SIGNING_KEY` | （必須） | JWT 署名鍵。32文字未満だと起動しない |
| `PUBLIC_BASE_URL` | （空） | 公開URL。Google ログインのコールバック後のリダイレクト先（`/#token=` の付与先）にも使う |
| `GOOGLE_CLIENT_ID` | （空） | Google OAuth クライアントID。`GOOGLE_CLIENT_SECRET` と両方設定された場合のみ Google ログインが有効になる |
| `GOOGLE_CLIENT_SECRET` | （空） | Google OAuth クライアントシークレット |
| `GOOGLE_REDIRECT_URL` | `https://nserver.taila9210d.ts.net/tabilog/auth/google/callback` | Google 側に登録するリダイレクトURI（サーバーはパス部分 `/auth/google/callback` で受ける） |

### 起動方法

```bash
cd server
go build -o tabilog-server .
mkdir -p web   # フロントの index.html / app.js / style.css を配置する
JWT_SIGNING_KEY=<32文字以上のランダム文字列> DATABASE_PATH=/var/lib/tabilog/tabilog.db ./tabilog-server
```

- API：`POST /api/auth/register`、`POST /api/auth/login`、`GET /api/auth/me`、`GET /api/config`（Googleログインの有効可否）、`GET /auth/google/start`、`GET /auth/google/callback`、`GET/POST /api/trips`、`PUT/DELETE /api/trips/:id`、`GET/POST /api/trips/:id/members`、`PUT/DELETE /api/trips/:id/members/:userId`、`GET /health`
- レート制限（ログイン10回/分、登録5回/分、IP単位）、セキュリティヘッダー、JSONボディ上限12MB
- 旅行の保存はヘッダー項目＋ `data` JSON（items/expenses/packing/accommodations）の一括保存で、更新時は `baseUpdatedAt` による楽観チェック（競合時は 409 でサーバー側コピーを返す）

### デプロイ手順（残作業・ユーザー作業）

以下はサーバー管理者（ユーザー）の作業として残っている：

1. ビルド済みバイナリと `web/`（フロント一式）をサーバーへ配置し、`/var/lib/tabilog/` 等に DB 用ディレクトリを用意する
2. systemd ユニット（例：`tabilog.service`）を作成し、`EnvironmentFile` で上記の環境変数を渡して常駐化する
3. Tailscale Funnel に `/tabilog` パス → `127.0.0.1:18082` の転送を追加し、公開URL `https://nserver.taila9210d.ts.net/tabilog` で到達できるようにする（フロントの既定サーバーURLはこのURLを指している）

※デプロイキット（バイナリ、`web/`、`tabilog.service`、`install.sh`）がサーバーの `~/tabilog-deploy/` に用意してある。`sudo bash ~/tabilog-deploy/install.sh` で配置・常駐化まで一括実行でき、その後 Tailscale Funnel に `/tabilog` パスを追加すれば公開完了となる。

## 残るユーザー作業（キー発行・入力と再デプロイ）

機能の実装は完了しているが、有効化には以下が残っている：

1. **Google Maps APIキー**：Google Cloud でキーを発行し（Maps JavaScript API / Places API / Directions API / Geocoding API を有効化）、アプリの設定タブに貼る
2. **Aviationstack APIキー**：Aviationstack でキーを発行し、アプリの設定タブに貼る（航空便情報の取得に必要）
3. **Googleログイン用の OAuth クライアント**：Google Cloud で OAuth クライアント（Web）を作成し、リダイレクトURI に `https://nserver.taila9210d.ts.net/tabilog/auth/google/callback` を登録。サーバーの環境変数 `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` に設定する
4. **再デプロイ**：v2.1 のバイナリとフロントを配置し直す（`sudo bash ~/tabilog-deploy/install.sh` を再実行。デプロイキットの中身を v2.1 に差し替えてから）
