#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=deps-config.sh
source "$SCRIPT_DIR/deps-config.sh"

# GitHub Actions の更新確認は GitHub API を使うため、トークンがないとレート制限で失敗する
# （updates のエラーメッセージは UPDATES_FORGE_TOKENS=github.com:... を案内するが、実際は API のホスト名
#   api.github.com で照合されるため効かない。GitHub 専用の UPDATES_GITHUB_API_TOKEN を使う）
if [ -z "${UPDATES_GITHUB_API_TOKEN:-}" ]; then
  if ! GH_TOKEN_VALUE="$(gh auth token 2>/dev/null)"; then
    echo "エラー: GitHub のトークンを取得できません。gh auth login でログインするか、UPDATES_GITHUB_API_TOKEN を設定してください" >&2
    exit 1
  fi
  export UPDATES_GITHUB_API_TOKEN="$GH_TOKEN_VALUE"
fi

echo "==== Configurations ===="
echo "COOLDOWN_DAYS=$COOLDOWN_DAYS"

echo
echo "==== マイナーアップデートの確認 ===="
echo "command> npx -y updates -m -C $COOLDOWN_DAYS"
"$SCRIPT_DIR/node-env.sh" npx -y updates -m -C "$COOLDOWN_DAYS"

echo
echo "==== メジャーアップデートの確認 ===="
echo "command> npx -y updates -C $COOLDOWN_DAYS"
"$SCRIPT_DIR/node-env.sh" npx -y updates -C "$COOLDOWN_DAYS"

echo
