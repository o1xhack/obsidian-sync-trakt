# セットアップガイド

> 🌐 [English](../SETUP.md) · [简体中文](SETUP.zh-CN.md) · [繁體中文](SETUP.zh-TW.md) · **日本語**

Sync Trakt をあなたのアカウントに接続するまでの完全なフロー：Trakt OAuth アプリケーションの作成、任意の TMDB / OMDb API キーの取得、プラグインの設定、最初の同期。

## 1. Trakt — OAuth アプリケーションを作成

1. [Trakt](https://app.trakt.tv) にサインインします。無料アカウントで利用できます。
2. [API Applications](https://developer.trakt.tv/apps) を開きます。案内が表示された場合は、Developer パネルで認証済みの GitHub アカウントを連携します。
3. [個人利用の Development アプリ](https://developer.trakt.tv/apps/new)（例：`Sync Trakt`）を作成し、**Client ID** をコピーします。プラグインはデバイスコード認証を使用するため、ブラウザーのコールバックや Client Secret は不要です。
   Trakt の Development アプリ作成フォームでは **Redirect URIs** が必須です。フォームの例 `http://localhost:5173/callback` を入力してください。

既存の Client ID と接続は引き続き使えます。Trakt で以前のセッションが無効になった場合は、プラグイン設定の **Reconnect** から同じ Client ID で一度だけ再認証してください。

## 2. TMDB — v3 API キーを取得

**TMDB ポスター画像**と完全な**メタデータローカライズ**に推奨。TMDB キーがなくてもプラグインは Trakt の翻訳エンドポイント経由でローカライズでき、OMDb キーを設定すればポスターも取得できます。

1. <https://www.themoviedb.org/signup> でサインアップ（無料）
2. **メールを認証** — 認証しないと API キー申請ができません。受信箱 / 迷惑メールフォルダを確認
3. <https://www.themoviedb.org/settings/api> を開く → **Create** → **Developer** を選択
4. 規約に同意してフォームに記入：
   - **Application Name** — 例：`Obsidian personal`
   - **Application URL** — 任意の有効な URL、例：`https://github.com/your-username` や `https://obsidian.md`。**空白不可**
   - **Application Summary** — 一行、例：*"Personal use: enrich Obsidian notes with TMDB metadata and posters"*
   - 連絡先 — 実在のメールアドレス
5. 送信。ページに 2 つの値が表示されます：
   - **API Key (v3 auth)** — 16 進数 32 文字。**これがプラグインに必要なもの**
   - **API Read Access Token (v4 auth)** — JWT。本プラグインでは使用しないため無視

v3 キーは <https://www.themoviedb.org/settings/api> でいつでも確認できます。

## 2b. OMDb — 任意のポスターフォールバック

TMDB キーなしでポスターを取得したい場合、または TMDB に画像がないタイトルを補完したい場合に OMDb を追加できます。

1. <https://www.omdbapi.com/apikey.aspx> を開く
2. **FREE!** を選び、メールアドレス、名前、短い個人利用の説明を入力
3. OMDb から届くメールでキーを有効化

無料キーは 1 日 1,000 リクエストまでです。専用の高解像度 Poster API は Patreon 限定のため、Sync Trakt は通常のタイトルデータ API が返す画像を使用します。画像の解像度や有無はタイトルによって異なり、検索には Trakt が提供する IMDb ID が必要です。成功した検索結果（ポスターなしを含む）は 90 日間キャッシュされます。OMDb のコンテンツは [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) で公開されています。

## 3. プラグインを設定

プラグインをインストールしたら（[README → Install](README.ja.md#-インストール) 参照）、**設定 → Sync Trakt** を開きます。

### Authentication

1. 手順 1 で取得した **Trakt client ID** を貼り付けます。
2. **Connect** をクリックすると、Trakt の認証 URL とユーザーコードが表示されます。
3. 任意のブラウザで URL を開き、Trakt にログイン、コードを貼り付けて **Continue** をクリック
4. ポップアップは自動で閉じ、**Connection status** が **Connected to Trakt** に変わります

### メタデータとポスター

5. 手順 2 で取得した **API key (v3 auth)** を貼り付け
6. 任意で手順 2b の **OMDb API key** を貼り付け
7. **Poster source** を選択 — 通常は `Auto (TMDB → OMDb)` のままにし、**Poster size** は `w500` がよいデフォルト値

### Localization（任意）

8. **Metadata language** — プリセットを選ぶ（例：`Japanese` で `ja-JP`）か、**Custom** で任意の BCP 47 コードを入力。`Default` のままならすべて英語
9. **Plugin UI language** — `English` または `简体中文`。設定タブ、コマンドパレット、通知ポップアップに影響
10. **Note template language** — バンドルされたデフォルトテンプレートの言語を選択。現在のテンプレートが未編集の場合、この設定を切り替えると自動で書き換えられます

### Sync sources — 同期するソースを選択

11. **Sync watchlist** — 観たいアイテム（デフォルト ON）
12. **Sync favorites** — お気に入りに登録したアイテム（デフォルト ON）
13. **Sync watch history** — 視聴済みアイテム、再生回数と最終視聴時刻付き（デフォルト OFF；データ量が大きい可能性あり）
14. **Sync watch history (detailed)** — `{{watch_history}}` 経由でノート本文にエピソード単位（または映画単位）の視聴タイムスタンプを追加。**Sync watch history が ON のときのみ表示**。（デフォルト OFF；大規模ライブラリでは大幅に遅くなります — Trakt の `/sync/history` エンドポイントは 1 ページ 100 視聴イベント）
15. **Sync ratings** — 1-10 で評価したアイテム（デフォルト OFF）

### 最初の同期を実行

16. コマンドパレット（Ctrl/Cmd+P）→ **Traktr: Sync**

最初のテストには **Sync watchlist のみ** をオンにすることをおすすめします — ほとんどのユーザーは watchlist が 100 件未満なので、すぐに終わります。

## トラブルシューティング

### Connect が 401 で失敗

[API Applications](https://developer.trakt.tv/apps) で対象アプリの Client ID を確認してください。Development アプリでは、所有者または招待されたテスターのアカウントでサインインします。同期時にセッションの期限切れが表示された場合は、同じ Client ID で **Reconnect** を実行してください。

### TMDB が API キー申請を拒否

よくある原因：

- メールが認証されていない — 受信箱 / 迷惑メールフォルダを確認
- Application URL が空白 — 個人用アプリでも TMDB は URL を要求します
- 拒否メールに通常は具体的な理由が記載されています — 確認してください

### 同期に時間がかかる

数千アイテムのアカウントの場合、初回同期に数分かかることがあります。以降の同期もすべてのデータを再取得します（API 側で増分取得はありません）。作業時間は API リクエストが支配的で、ファイル IO ではありません。

**Sync watch history (detailed)** がオンの場合はさらに遅くなります — Trakt の history エンドポイントは個々の視聴イベントを 1 件ずつ返し、1 ページ 100 件のページネーションです。

### 上流の `sarimabbas/traktr` プラグインとの共存

プラグイン ID が異なる（`obsidian-sync-trakt` vs `traktr`）ため、別々のフォルダにインストールされ OS レベルでは衝突しません。**しかし**両方とも `Notes folder`（`trakt`）と `Property prefix`（`trakt_`）のデフォルトが同じなので、両方稼働すると同じノートを取り合います。両方を安全に動かすには、いずれかの `Notes folder` を別の値に変更してください。

### あとからトークンを確認する場所

| トークン | URL |
|---|---|
| Trakt client ID + secret | [Trakt API Applications](https://developer.trakt.tv/apps) → アプリをクリック |
| TMDB API key (v3 auth) | <https://www.themoviedb.org/settings/api> |
| OMDb API key | OMDb の有効化メール。再申請は <https://www.omdbapi.com/apikey.aspx> |

Trakt のアクセストークンは自動更新されるので、何もする必要はありません。TMDB API キーは期限切れになりません。
