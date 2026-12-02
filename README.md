# FO 視覚障害 等級チェック

GP・ハンフリー10-2・エスターマン・矯正視力の検査値を、身体障害者手帳・障害年金の視覚障害認定基準に照合する計算補助ツールです。

## 利用する

- **オンライン版**：[ブラウザーで開く](https://shinyatakahashiort.github.io/FO-Vision-Grade/)
- **Windowsオフライン版**：[最新版のダウンロードと使い方](https://github.com/shinyatakahashiort/FO-Vision-Grade/releases/latest)

オンライン版のリンクは、GitHub Pagesの初回公開が完了すると利用できます。

Windows版はReleasesの `FO_Vision_Offline_Windows_v1.0.2.zip` をダウンロードし、すべて展開してから `START_FO_VISION.cmd` を起動します。使用中は起動用の文字ウインドウを開いたままにしてください。

## このリポジトリに保管しているもの

2026年12月2日に公開中のオンライン第31版のソース一式を保管しています。GPの各方向の角度は、暗点などを差し引いた後に1°単位で四捨五入します。

| 場所 | 内容 |
| --- | --- |
| `dist/` | そのまま静的配信できるアプリ本体、同梱OCRエンジンと学習データ |
| `tests/` | 計算・画像処理・画面制御のテスト |
| `scripts/` | モデル再学習用のスクリプト |
| `docs/` | 実装・検証記録と開発履歴 |
| `.github/workflows/pages.yml` | `dist/` をGitHub Pagesに公開する設定 |
| `SOURCE-PROVENANCE.json` | 移植元の版とソースコミット |

Windowsオフライン版v1.0.2とオンライン第31版は別の版です。v1.0.2で追加した画像の貼り付け機能は、このオンライン第31版には含めていません。

## GitHub Pagesで公開・更新する

1. リポジトリの **Settings → Pages** を開きます。
2. **Build and deployment → Source** で **GitHub Actions** を選びます。
3. **Actions → Publish FO Vision to GitHub Pages → Run workflow** で初回公開します。
4. 以後、`main` ブランチの `dist/` を更新すると自動で公開します。

HTML・CSS・JavaScriptの静的アプリなので、ビルドやAPIキーは不要です。別のWebサーバーへ移す場合も、`dist/` の中身をフォルダー構成を保ったまま配信します。OCR資材を含む `vendor/` も必要です。

開発時はリポジトリ直下で `python3 -m http.server 8000 --directory dist` を実行し、ブラウザーで `http://localhost:8000/` を開けます。これは開発用の方法で、配布済みWindows版にはPythonの追加インストールは不要です。

## データと利用上の注意

計算・画像処理はブラウザー内で行います。アプリ本体は検査画像や入力した検査値をサーバーへ送信する処理を持ちません。画像・入力値・作画内容は再読み込みや終了で失われるため、必要な結果を印刷またはPDFで保存してから終了してください。

本ツールは検査値と認定基準との照合を補助するもので、正式な診断・障害認定を行うものではありません。画像の読み取り結果、左右眼、検査条件を原票と照合してください。認定基準の更新に応じた確認と保守が必要です。

## 同梱ソフトウェア

OCRに使用するTesseract.js、Tesseract.js-core、英語学習データなどのライセンスと著作権通知は `dist/vendor/tesseract/` に保存しています。再配布時もこれらの通知を保持してください。
