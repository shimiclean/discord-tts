#!/usr/bin/env bash
# node_modules と package-lock.json を作り直し、間接依存も含めて package.json の範囲内で最新にする。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=deps-config.sh
source "$SCRIPT_DIR/deps-config.sh"

echo "==== Configurations ===="
echo "COOLDOWN_DAYS=$COOLDOWN_DAYS"

echo
echo "==== 依存パッケージのリビルド ===="
# ロックファイルは package.json だけを置いた一時ディレクトリで作り直す。
# - 既存の node_modules があると npm はインストール済みのバージョンを使い回し、間接依存が更新されないため
# - 解決に失敗しても node_modules と package-lock.json に手を付けずに終われるため
# npm 11.17 以降は npm install で install スクリプトが実行されないため、
# ネイティブビルドが必要なパッケージは npm rebuild で別途ビルドする
"$SCRIPT_DIR/node-env.sh" bash -c '
  set -euo pipefail
  WORK_DIR="$(mktemp -d)"
  cp package.json "$WORK_DIR/"
  echo "command> npm install --package-lock-only --min-release-age=$1"
  if ! (cd "$WORK_DIR" && npm install --package-lock-only --min-release-age="$1"); then
    echo "エラー: 依存関係を解決できませんでした。node_modules と package-lock.json は変更していません（package.json の範囲の下限が公開から $1 日未満のバージョンだと解決できません）" >&2
    exit 1
  fi
  cp "$WORK_DIR/package-lock.json" package-lock.json
  rm -rf node_modules
  echo "command> npm ci"
  npm ci
  echo "command> npm rebuild @discordjs/opus unrs-resolver"
  npm rebuild @discordjs/opus unrs-resolver
' _ "$COOLDOWN_DAYS"

echo
