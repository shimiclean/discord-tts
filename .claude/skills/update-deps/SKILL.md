---
name: update-deps
description: 依存パッケージ（npm・GitHub Actions・Docker イメージ）を更新し、マイナー/パッチ、メジャー、リビルド、npm audit の順にコミットして PR を作成する
disable-model-invocation: true
---

# 依存パッケージのアップデート

依存パッケージを更新し、1つのブランチにまとめて PR を作成する。手順は番号順に行う。

## 前提

- パッケージの操作（`npx`・`npm`）はすべて `./node-env.sh <コマンド>` 経由で実行する。ローカルの Node.js が Dockerfile と同じメジャーバージョンならローカルで、違えば podman コンテナで実行される。`npx`・`npm` を直接実行しない
- `COOLDOWN_DAYS` は `deps-config.sh` に定義されている（`check-updates.sh` の出力の `Configurations` にも表示される）。以下のコマンドではその値に置き換える
- 「パッケージ」には npm パッケージだけでなく GitHub Actions（例: `actions/checkout`）と Docker イメージ（例: `node`）も含む。`updates` の出力に出たものはすべて対象
- GitHub Actions を `updates` で扱うコマンドには `UPDATES_GITHUB_API_TOKEN="$(gh auth token)"` を前に付ける（トークンがないと GitHub API のレート制限で失敗する）。トークンは npm パッケージだけを扱うコマンドには付けない（不要な認証情報をサードパーティのコードに渡さないため）
- 作業開始時に作業ツリーに未コミットの変更がある場合は、何もせずユーザーに報告して止まる

## 1. 更新の確認

```bash
./check-updates.sh
```

`check-updates.sh` は内部で `node-env.sh` を使うため、そのまま実行してよい。どちらの区分にも更新がなければ、その旨を報告して終了する。

出力をもとに、各パッケージを次のように分類する。

- **マイナー・パッチ**: 「マイナーアップデートの確認」に出たもの
- **メジャー**: 「メジャーアップデートの確認」にだけ出たもの
- ただし、semver の規定どおり `0.x` の間はマイナーの変更をメジャーとして扱う。`updates` は `0.x.y` → `0.(x+1).0` をマイナーとして出すが、**メジャーに分類し直す**。同じく `0.0.x` → `0.0.(x+1)` もメジャーとして扱う
- 同じパッケージがマイナー（例: `1.2.0` → `1.3.0`）とメジャー（例: → `2.0.0`）の両方に出た場合は、まずマイナーとして更新し、続けてメジャーとして扱う

## 2. ブランチの作成

```bash
git fetch origin
git switch -c deps/update-$(date +%Y%m%d) origin/main
```

以降の更新・修正はすべてこのブランチにコミットする。

## 3. マイナー・パッチアップデート

マイナー・パッチに分類したパッケージが無ければこの手順は飛ばす。

1. 各パッケージについて、リリースノート・CHANGELOG（`gh release view` や WebFetch など）で breaking changes がないかを簡単に確認する。パッケージごとのテストは不要
   - breaking changes が見つかったパッケージは、ここでは更新せずメジャーと同じ扱いにする（手順 4 で1パッケージグループとして扱う）
2. 更新してよいと判断したパッケージをまとめて更新する。`-i` はパッケージの数だけ繰り返す

   ```bash
   ./node-env.sh npx -y updates -C $COOLDOWN_DAYS -m -u -i "PACKAGE_NAME" -i "PACKAGE_NAME"
   ```

3. 更新したうち npm パッケージについて、ロックファイルと node_modules に反映する（GitHub Actions・Docker イメージは不要）

   ```bash
   ./node-env.sh npm install --min-release-age=$COOLDOWN_DAYS "PACKAGE_NAME" "PACKAGE_NAME"
   ```

4. コミットする
   - タイトル: マイナーを1つでも含めば「依存パッケージのマイナーアップデート」、パッチだけなら「依存パッケージのパッチアップデート」
   - 本文: 更新したパッケージ（旧 → 新バージョン）と、それぞれの更新内容の概要。依存先のソースコードの差分までは調べない

## 4. メジャーアップデート

メジャーに分類したパッケージを、**1パッケージグループずつ**順に処理する。

- パッケージグループ: 明らかに関連するメインパッケージとサブパッケージ（例: `typescript-eslint` と `@typescript-eslint/*`、`jest` と `@types/jest`）は1つのパッケージとして扱う。依存関係上一緒に更新しないと成り立たない場合は、サブパッケージでなくても1つとして扱ってよい

各グループについて次を行う。

1. リリースノート・移行ガイドで新機能と breaking changes を確認し、このプロジェクトの使い方（`src/` のコード、設定ファイル、Dockerfile、CI など）に影響するかを調べる
2. 影響に応じて判断する
   - **影響なし**: そのまま更新する
   - **簡単な修正で対応できる**: 更新と修正を同じコミットにする
   - **簡単な修正では済まない**: 更新せずに次のグループへ進み、最後に理由を報告する
3. `-m` を外して更新する

   ```bash
   ./node-env.sh npx -y updates -C $COOLDOWN_DAYS -u -i "PACKAGE_NAME"
   ./node-env.sh npm install --min-release-age=$COOLDOWN_DAYS "PACKAGE_NAME"   # npm パッケージの場合のみ
   ```

4. コードや設定を修正した場合は、コミットする前に次を行う
   - `./node-env.sh npm run lint`・`./node-env.sh npm run build`・`./node-env.sh npm test` がすべて通ることを確認する
   - Skill ツールで `code-review` を `high` で実行し（`/code-review high` 相当）、変更箇所への指摘を確認して対応する
5. CLAUDE.md の記述に関わる場合は CLAUDE.md も同じコミットで更新する（例: `package.json` の `overrides` に書いた理由、Docker イメージの `node:26-slim` などのバージョン表記）
6. コミットする
   - タイトル: 「依存パッケージ foo のメジャーアップデート」（グループの場合はメインパッケージ名）
   - 本文: 旧 → 新バージョン、新機能と breaking changes の概要、このプロジェクトに影響がないと判断した根拠（修正した場合はその内容）

## 5. 依存パッケージのリビルド

手順 3・4 で1つでもコミットした場合に行う。

```bash
./rebuild-deps.sh
```

node_modules と package-lock.json を作り直し、間接依存も含めて更新する（ネイティブモジュールの `npm rebuild` も行う）。`package-lock.json` などに変更があれば「依存パッケージのリビルド」としてコミットする。本文には主な変更（更新された間接依存など）を簡単に書く。

依存関係を解決できずに失敗した場合（スクリプトは何も変更せずに終わる）は、リビルドを飛ばして次へ進み、最後にエラー内容を報告する。よくある原因は、package.json の範囲の下限が公開から `COOLDOWN_DAYS` 日未満のバージョンになっていること（クールダウンなしで過去に更新した場合など）で、日数が経てば解決する。

## 6. npm audit

```bash
./node-env.sh npm audit
```

報告された脆弱性について、修正できるかを確認する。

- 絶対に安全に更新できる場合だけ対応する（例: `npm audit fix`（`--force` なし）で package.json の範囲内に収まり、ダウングレードも起きない場合）。対応した後に `git diff package-lock.json` でダウングレードがないことを確かめる
- ダウングレードが起きる場合や、少しでも不安がある場合は修正せず、最後に報告する
- 対応した場合は「依存パッケージの脆弱性修正」としてコミットする。本文には修正した脆弱性（パッケージ・アドバイザリ）を書く

## 7. 検証

コミットが1つ以上ある場合に、PR を作る前に確認する。

```bash
./node-env.sh npm run lint
./node-env.sh npm run build
./node-env.sh npm test
```

失敗した場合は原因になった更新を特定する。簡単に直せるなら修正をコミットし、直せない場合はその更新のコミットを `git revert` して、最後に報告する。

## 8. PR の作成

コミットが1つ以上ある場合に、ブランチを push して PR を作成する。

```bash
git push -u origin HEAD
gh pr create --base main --title "依存パッケージのアップデート" --body "..."
```

PR 本文には次を書く。

- 更新したパッケージの一覧（区分ごと）
- 更新しなかったメジャーアップデートとその理由
- `npm audit` で残っている脆弱性とその理由

## 9. 報告

ユーザーに次を報告する。

- PR の URL
- 更新しなかったメジャーアップデートとその理由
- `npm audit` で対応しなかった脆弱性とその理由
- 検証で失敗して revert したものがあればその内容
