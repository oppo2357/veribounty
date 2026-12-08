#!/usr/bin/env bash
set -euo pipefail
GNOKEY="/mnt/d/Earn-D/tools/gno/gnokey"
GNO_HOME="/mnt/d/Earn-D/tools/gno/keys"
ADDR="g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p"
PKGPATH="gno.land/r/${ADDR}/veribounty"
REMOTE="https://rpc.onyx.testnets.gno.land:443"

echo "=== 1. Checking onyx-1 testnet balance for ${ADDR} ==="
BAL=$($GNOKEY query "bank/balances/${ADDR}" -remote "$REMOTE" 2>&1 || true)
echo "$BAL"
if ! echo "$BAL" | grep -q "ugnot"; then
  echo "ERROR: No testnet ugnot found yet. Please claim free onyx-1 ugnot at https://faucet.gno.land for ${ADDR} and re-run."
  exit 2
fi

echo "=== 2. Deploying VeriBounty realm to ${PKGPATH} on onyx-1 ==="
printf '\n' | $GNOKEY maketx addpkg veribounty_onyx \
  --home "$GNO_HOME" \
  --insecure-password-stdin \
  --pkgpath "$PKGPATH" \
  --pkgdir "/mnt/d/Earn-D/projects/gnome-tavern-2026/realm" \
  --gas-fee 1000000ugnot \
  --gas-wanted 10000000 \
  --broadcast \
  --chainid "onyx-1" \
  --remote "$REMOTE"

echo "=== 3. Seeding Live On-Chain Milestone Bounty #1 (2000000ugnot) ==="
printf '\n' | $GNOKEY maketx call veribounty_onyx \
  --home "$GNO_HOME" \
  --insecure-password-stdin \
  --pkgpath "$PKGPATH" \
  --func "CreateBounty" \
  --args "Onyx RPC Indexer & Health Monitor" \
  --args "Build a lightweight TypeScript indexer and health-check CLI for Gno.land onyx-1 realms with Prometheus metrics and deterministic JSON output." \
  --args "https://github.com/oppo2357/veribounty" \
  --args "Tooling" \
  --args "$ADDR" \
  --args "500000" \
  --args "Core RPC Indexer|Alerting & Documentation" \
  --args "1200000,800000" \
  --send "2000000ugnot" \
  --gas-fee 1000000ugnot \
  --gas-wanted 5000000 \
  --broadcast \
  --chainid "onyx-1" \
  --remote "$REMOTE"

echo "=== 4. Verifying Live On-Chain Render ==="
$GNOKEY query "vm/qrender" -data "${PKGPATH}:api/stats.json" -remote "$REMOTE"
echo "LIVE GNOWEB URL: https://onyx.testnets.gno.land/r/${ADDR}/veribounty"
