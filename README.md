# TabiLog

旅行の計画から移動、観光、費用、持ち物までを一元管理できる旅行計画・管理アプリ。

仕様書は [docs/spec.md](docs/spec.md)（企画概要・要件定義・UI/UX設計・追加要件・DB設計・技術選定）。

## 現在の実装（v2.0）

フロントエンドはフレームワークなしの HTML/CSS/JavaScript（SPA）。v2.0 から Go + SQLite の単一バイナリサーバー（`server/`）が加わり、アカウント・サーバー同期・旅行の共有ができるようになった。未ログインでも従来通りローカル（ブラウザの localStorage）のみで全機能が使える。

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
- 計画表の印刷レイアウト（全日程・費用・宿泊・持ち物）
- データのエクスポート/インポート（JSON）
- **アカウント**：ニックネーム＋メールアドレス＋パスワードで登録（利用規約・プライバシーポリシーへの同意必須）。パスワードは bcrypt でハッシュ化、認証は JWT（有効期限30日）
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
| `PUBLIC_BASE_URL` | （空） | 公開URL（将来のメール内リンク等用に予約） |

### 起動方法

```bash
cd server
go build -o tabilog-server .
mkdir -p web   # フロントの index.html / app.js / style.css を配置する
JWT_SIGNING_KEY=<32文字以上のランダム文字列> DATABASE_PATH=/var/lib/tabilog/tabilog.db ./tabilog-server
```

- API：`POST /api/auth/register`、`POST /api/auth/login`、`GET/POST /api/trips`、`PUT/DELETE /api/trips/:id`、`GET/POST /api/trips/:id/members`、`PUT/DELETE /api/trips/:id/members/:userId`、`GET /health`
- レート制限（ログイン10回/分、登録5回/分、IP単位）、セキュリティヘッダー、JSONボディ上限12MB
- 旅行の保存はヘッダー項目＋ `data` JSON（items/expenses/packing/accommodations）の一括保存で、更新時は `baseUpdatedAt` による楽観チェック（競合時は 409 でサーバー側コピーを返す）

### デプロイ手順（残作業・ユーザー作業）

以下はサーバー管理者（ユーザー）の作業として残っている：

1. ビルド済みバイナリと `web/`（フロント一式）をサーバーへ配置し、`/var/lib/tabilog/` 等に DB 用ディレクトリを用意する
2. systemd ユニット（例：`tabilog.service`）を作成し、`EnvironmentFile` で上記の環境変数を渡して常駐化する
3. Tailscale Funnel に `/tabilog` パス → `127.0.0.1:18082` の転送を追加し、公開URL `https://nserver.taila9210d.ts.net/tabilog` で到達できるようにする（フロントの既定サーバーURLはこのURLを指している）

※デプロイキット（バイナリ、`web/`、`tabilog.service`、`install.sh`）がサーバーの `~/tabilog-deploy/` に用意してある。`sudo bash ~/tabilog-deploy/install.sh` で配置・常駐化まで一括実行でき、その後 Tailscale Funnel に `/tabilog` パスを追加すれば公開完了となる。

## 未実装（仕様書の未決定事項が決まり次第）

- 交通費の自動取得（運賃データの取得元が未決定。所要時間の自動取得は対応済み）
- おすすめ観光地の自動表示（情報源が未決定）
- 航空便情報（Aviationstack のプランが未決定）
- 通知
- Googleログイン（現状はメール＋パスワードのみ）
