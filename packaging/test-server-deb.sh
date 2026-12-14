#!/usr/bin/env bash
# Install target/deb/tessella-sync-server_*.deb in a clean Ubuntu container
# that boots systemd, enable the service, and check that it answers, runs
# under a dynamic user, reads its invite code and stops cleanly.
#
#   packaging/test-server-deb.sh [IMAGE]   (default ubuntu:24.04)
#
# Needs Docker with --privileged (systemd as the container's init).
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
image=${1:-ubuntu:24.04}
deb=$(ls "$root"/target/deb/tessella-sync-server_*_"$(dpkg --print-architecture)".deb | tail -1)
work=$(mktemp -d)
name=tessella-server-test-$$
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf -- "$work"' EXIT
cp "$deb" "$work/server.deb"
cat > "$work/Dockerfile" <<DOCKER
FROM $image
RUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv curl ca-certificates
COPY server.deb /tmp/server.deb
RUN apt-get install -y /tmp/server.deb
CMD ["/sbin/init"]
DOCKER
args=(--network host)
for v in http_proxy https_proxy; do
  [ -n "${!v:-}" ] && args+=(--build-arg "$v=${!v}")
done
docker build -q "${args[@]}" -t "$name" "$work" >/dev/null
docker run -d --name "$name" --privileged --cgroupns=host \
  -v /sys/fs/cgroup:/sys/fs/cgroup:rw "$name" >/dev/null
for _ in $(seq 30); do
  docker exec "$name" systemctl is-system-running --wait >/dev/null 2>&1 && break
  state=$(docker exec "$name" systemctl is-system-running 2>/dev/null || true)
  [ "$state" = degraded ] && break
  sleep 1
done
docker exec "$name" bash -euc '
  systemd-analyze verify /usr/lib/systemd/system/tessella-sync-server.service
  install -d -m 0750 /etc/tessella-sync
  echo TESSELLA_INVITE=test-invite > /etc/tessella-sync/env
  systemctl enable --now tessella-sync-server
  for _ in $(seq 20); do curl -fs http://127.0.0.1:8080/v1/health && break; sleep 0.5; done
  echo
  user=$(ps -o user= -C tessella-sync-server | tr -d " ")
  [ "$user" != root ] || { echo "runs as root" >&2; exit 1; }
  if journalctl -u tessella-sync-server --no-pager | grep -q "TESSELLA_INVITE is not set"; then
    echo "invite not read" >&2; exit 1
  fi
  test -d /var/lib/private/tessella-sync
  systemctl stop tessella-sync-server
  [ "$(systemctl is-active tessella-sync-server || true)" = inactive ]
  apt-get remove -y tessella-sync-server >/dev/null
  test ! -e /usr/bin/tessella-sync-server
'
echo "tessella-sync-server package OK on $image"
