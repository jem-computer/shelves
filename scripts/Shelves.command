#!/bin/zsh -f
# Run on a Mac with SSH access to your library host. The server reads stdin so closing
# this SSH channel releases the private listener and its database connection.
set -euo pipefail
host=${SHELVES_HOST:-}
if [[ -z "$host" && -t 0 && "${1:-}" != "--check" ]]; then
  read -r 'host?Library SSH host (user@host): '
fi
if [[ -z "$host" ]]; then
  echo "Set SHELVES_HOST to the SSH host that holds your library." >&2
  exit 2
fi
# SSH starts in the remote home directory. Quote these as remote shell words
# so a folder such as "My Projects/Shelves" stays a single argument.
remote_dir=${SHELVES_REMOTE_DIR:-shelves}
remote_node=${SHELVES_REMOTE_NODE:-node}
port=$((20000 + RANDOM % 24000))
url="http://127.0.0.1:$port"
echo "Connecting to Shelves on ${host}…"
/usr/bin/ssh -T -o ExitOnForwardFailure=yes -o ConnectTimeout=12 \
  -o ServerAliveInterval=20 -o ServerAliveCountMax=3 \
  -L "127.0.0.1:$port:127.0.0.1:$port" -- "$host" \
  "cd -- ${(qq)remote_dir} && export PATH=\$PATH:/opt/homebrew/bin:/usr/local/bin && PORT=$port exec ${(qq)remote_node} server/http.ts --native --read-only" |
while IFS= read -r line; do
  if [[ "$line" == "$url" ]]; then
    echo "Reading from $host at $url"
    echo "Keep this window open. Press Control-C to disconnect."
    if [[ "${1:-}" == "--check" ]]; then
      /usr/bin/curl --noproxy '*' --max-time 10 -fsS "$url/api/books?limit=1" | /usr/bin/plutil -extract count raw -o - -
    else
      /usr/bin/open "$url"
    fi
  else
    echo "$line"
  fi
done
