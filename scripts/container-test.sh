#!/usr/bin/env bash
set -euo pipefail
export AUTH_KEY
export PDF_HMAC_SECRET
PDF_HMAC_SECRET=$(openssl rand -hex 32)
AUTH_KEY=$(openssl rand -hex 32)
network=$(docker network create --internal pdf-smoke-$$)
trap 'docker network rm "$network" >/dev/null' EXIT
docker run -d --name probe --network "$network" --user 1000:1000 \
  --read-only --tmpfs /tmp:size=256m,mode=1777 --cap-drop ALL \
  --security-opt no-new-privileges --memory=1536m --health-interval=2s \
  -e HOME=/tmp -e AUTH_KEY -e PDF_HMAC_SECRET -e CHROME_NO_SANDBOX=1 "${1:-pdf-katex}"
trap 'docker rm -f probe >/dev/null; docker network rm "$network" >/dev/null' EXIT
docker exec probe sh -ec '
  test "$(id -u)" = 1000
  grep -Eq "^Seccomp:[[:space:]]+2$" /proc/1/status
  grep -Eq "^CapEff:[[:space:]]+0+$" /proc/1/status
  grep -Eq "^NoNewPrivs:[[:space:]]+1$" /proc/1/status
  grep -q " /tmp tmpfs " /proc/mounts
  grep -q " / .* ro," /proc/mounts
'
for i in {1..20}; do
  if [ "$(docker inspect -f '{{.State.Health.Status}}' probe)" = healthy ]; then
    url="http://$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' probe):3000"
    curl -fsS "$url/health"
    echo
    node scripts/smoke.mjs "$url" --ci-drain
    exit 0
  fi
  sleep 2
done
docker logs probe
exit 1
