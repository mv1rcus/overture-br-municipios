#!/usr/bin/env bash
set -euo pipefail
runner_uid=$(id -u)
cleanup() {
  sudo iptables -D OUTPUT -m owner --uid-owner "$runner_uid" -j SEMSITE4 || true
  sudo ip6tables -D OUTPUT -m owner --uid-owner "$runner_uid" -j SEMSITE6 || true
  sudo iptables -F SEMSITE4 || true
  sudo ip6tables -F SEMSITE6 || true
  sudo iptables -X SEMSITE4 || true
  sudo ip6tables -X SEMSITE6 || true
}
trap cleanup EXIT
sudo iptables -N SEMSITE4
sudo ip6tables -N SEMSITE6
for proto in udp tcp; do
  sudo iptables -A SEMSITE4 -d 127.0.0.53/32 -p "$proto" --dport 53 -j RETURN
done
for net in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4; do
  sudo iptables -A SEMSITE4 -d "$net" -j REJECT
done
for net in ::/96 ::ffff:0:0/96 64:ff9b::/96 fc00::/7 fe80::/10 ff00::/8; do
  sudo ip6tables -A SEMSITE6 -d "$net" -j REJECT
done
sudo iptables -I OUTPUT 1 -m owner --uid-owner "$runner_uid" -j SEMSITE4
sudo ip6tables -I OUTPUT 1 -m owner --uid-owner "$runner_uid" -j SEMSITE6
"$@"
