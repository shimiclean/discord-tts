#!/usr/bin/env bash
# 引数のコマンドを Dockerfile と同じメジャーバージョンの Node.js で実行する。
# ローカルの Node.js が同じメジャーバージョンならローカルで、違えば podman コンテナで実行する。
# どちらもプロジェクトのディレクトリをカレントディレクトリにして実行する。
#
# 例: ./node-env.sh npm test
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

if [ $# -eq 0 ]; then
  echo "使い方: $0 <コマンド> [引数...]" >&2
  exit 1
fi

# 実行イメージ（Dockerfile の最後の FROM）と同じイメージを使う
NODE_IMAGE="$(grep '^FROM node:' "$SCRIPT_DIR/Dockerfile" | tail -n 1 | awk '{print $2}')"
NODE_MAJOR="$(echo "$NODE_IMAGE" | sed -E 's/^node:([0-9]+).*$/\1/')"

LOCAL_MAJOR=""
if command -v node >/dev/null 2>&1; then
  LOCAL_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
fi

if [ "$LOCAL_MAJOR" = "$NODE_MAJOR" ]; then
  cd "$SCRIPT_DIR"
  exec "$@"
fi

# @discordjs/opus 等のネイティブモジュールのビルドに必要なツールを入れたイメージ（2回目以降はキャッシュされる）
TOOLS_IMAGE="discord-tts-node-tools:$NODE_MAJOR"
podman build -q -t "$TOOLS_IMAGE" - >/dev/null <<EOF
FROM $NODE_IMAGE
RUN apt-get update -qq && \\
    apt-get install -y -qq python3 make g++ > /dev/null 2>&1 && \\
    rm -rf /var/lib/apt/lists/*
EOF

# GitHub のトークンは呼び出し元が明示的に渡した場合だけ転送する
# （サードパーティのコードが動く npm install やテストに不要な認証情報を渡さないため）
RUN_ARGS=()
if [ -n "${UPDATES_GITHUB_API_TOKEN:-}" ]; then
  RUN_ARGS+=(-e UPDATES_GITHUB_API_TOKEN)
fi

# 同じ理由で、Bot の認証情報が入った .env は空ファイルで覆って見えなくする
if [ -e "$SCRIPT_DIR/.env" ]; then
  RUN_ARGS+=(-v /dev/null:/app/.env:ro)
fi

# SELinux のラベルは張り替えない（:Z で張り替えると、start.sh で起動中の Bot のコンテナが
# config/ や cache/ にアクセスできなくなるため）
# npm のキャッシュはボリュームに保持して、npx や npm install のダウンロードを使い回す
exec podman run --rm -i \
  "${RUN_ARGS[@]}" \
  --security-opt label=disable \
  -v "$SCRIPT_DIR:/app" \
  -v discord-tts-npm-cache:/root/.npm \
  -w /app \
  "$TOOLS_IMAGE" \
  "$@"
