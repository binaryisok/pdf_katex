#!/usr/bin/env bash
set -euo pipefail
export AUTH_KEY
AUTH_KEY=$(openssl rand -hex 32)
docker run -d --name probe --tmpfs /tmp:size=256m --tmpfs /home/node:uid=1000,size=64m --memory=1536m --health-interval=2s \
  -p 127.0.0.1::3000 -e AUTH_KEY -e CHROME_NO_SANDBOX=1 "${1:-pdf-katex}"
trap 'docker rm -f probe >/dev/null' EXIT
for i in {1..20}; do
  if [ "$(docker inspect -f '{{.State.Health.Status}}' probe)" = healthy ]; then
    url="http://$(docker port probe 3000/tcp)"
    curl -fsS "$url/health"
    echo
    node scripts/smoke.mjs "$url" --ci-drain
    exit 0
  fi
  sleep 2
done
docker logs probe
exit 1
