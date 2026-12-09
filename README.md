# VeriBounty — Verifiable On-Chain Milestone Escrow, Peer Review Reputation & AI Agent MCP Bridge on Gno.land (`onyx-1`)

> **Live Web Terminal (Google Cloud Run):** https://veribounty-onyx-262249810904.us-central1.run.app  
> **Target Onyx Testnet Realm:** `gno.land/r/g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p/veribounty`  
> **Gnoweb Explorer:** `https://onyx.testnets.gno.land/r/g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p/veribounty`  
> **DoraHacks BUIDL Package:** [DORAHACKS_SUBMISSION.md](DORAHACKS_SUBMISSION.md)

**VeriBounty** is an end-to-end on-chain milestone escrow protocol, peer-review reputation ledger, live `onyx-1` web workbench (with Adena Wallet signing), and standalone zero-dependency Model Context Protocol (MCP) agent server built for **Gnome Tavern Hackathon** on **Gno.land Onyx Testnet (`onyx-1`)**.

---

## Visual Walkthrough

### 1. Live Cloud Run Terminal Streaming `onyx-1` RPC Telemetry
![VeriBounty Live Onyx-1 Web Terminal](media/01-hero-live-onyx.png)

### 2. SSRF-Hardened SHA-256 Deliverable Verifier
![VeriBounty SSRF-Safe SHA-256 Verifier](media/02-sha256-verifier.png)

### 3. On-Chain `ugnot` Escrow Lifecycle, Adena Wallet `DoContract` & `gnokey` Builder
![VeriBounty Adena Escrow Flow](media/03-adena-escrow-flow.png)

### 4. Automated Verification Proof (`14/14 gno test` + `15/15 npm test` + 5 MCP Tools)
![VeriBounty Automated Test and MCP Proof](media/04-mcp-tests-proof.png)

---

## Why VeriBounty

Open-source and AI-agent bounty workflows suffer from three chronic failures:
1. **Unescrowed promises** (contributors ship PRs that never get paid),
2. **Unverifiable deliverable claims** (no immutable cryptographic timestamp tying an artifact to a submission), and
3. **Unaccountable disputes & reviews** (sponsors can rug-pull after work is submitted, and peer reviewers get zero verifiable credit).

**VeriBounty** solves all three natively on **Gno.land**:
- **Exact `ugnot` Milestone Escrow (`realm/veribounty.gno`):** Sponsors lock exact `ugnot` funds split across 1–20 custom milestones. Strict EOA checks (`cur.IsCurrent() && cur.Previous().IsUserCall()`), exact funding verification (`banker.OriginSend() == sum(milestones)`), and Checks-Effects-Interactions (CEI) before every `banker.SendCoins` transfer eliminate reentrancy, partial-funding bugs, and double-payouts.
- **Canonical SHA-256 Deliverable Commitments:** Contributors bind every milestone submission to an `https://` artifact URL + canonical 64-hex SHA-256 digest on-chain before `ExpiryBlock`.
- **Anti-Rug-Pull Expiry Refunds & Zero-Dust Dispute Arbitration:** `ClaimExpiredRefund` only refunds `OPEN` milestones after expiry, keeping `SUBMITTED` and `DISPUTED` work safely protected in escrow. Designated arbiters resolve disputes with exact `0..10000 bps` overflow-proof splits (`sponsorAmt = amount - contributorAmt`, zero dust loss).
- **Independent Peer Review Quorum & On-Chain Reputation Ledger:** Independent reviewers (never the sponsor, contributor, or arbiter) post on-chain reviews and earn consensus reputation points tracked directly in `Render("leaderboard")`:
  `Score = CompletedMilestones × 100 + ConsensusReviews × 25 + ReviewsSubmitted × 10 + floor(TotalEarnedUgnot / 1,000,000)`
- **Dual Native `gnoweb` UI + Machine-Readable JSON API (`realm/render.gno`):** Human-readable Markdown pages (`""`, `"bounty/<id>"`, `"leaderboard"`) alongside RFC-8259 JSON endpoints (`"api/stats.json"`, `"api/bounties.json"`, `"api/bounty/<id>.json"`, `"api/leaderboard.json"`) queried live via Tendermint/TM2 `abci_query vm/qrender` — requiring zero external indexers.
- **Live Companion Web Terminal + Adena Signer (`web/`):** Zero-runtime-dependency Node 22 / TypeScript server streaming live `onyx-1` block height and realm state, built-in DNS-first SSRF-safe SHA-256 URL/text verifier (blocking RFC1918/loopback/CGNAT/ULA/metadata IPs), multi-milestone bounty builder, and one-click Adena Wallet `DoContract` (`/vm.m_call`) + `gnokey maketx call` command generator across all 7 realm functions.
- **Standalone AI Agent MCP Server (`mcp/server.ts`):** Standard JSON-RPC 2.0 over stdio exposing 5 tools (`veribounty_get_stats`, `veribounty_list_bounties`, `veribounty_get_bounty`, `veribounty_verify_sha256`, `veribounty_build_tx_command`) so autonomous agents (Claude Code, Cursor, Antigravity) can inspect bounties, verify artifacts, and prepare transactions natively.

---

## Architecture

```text
+-----------------------------------------------------------------------+
|                       Gno.land Onyx Testnet (onyx-1)                  |
|  Realm: gno.land/r/g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p/veribounty|
|  - veribounty.gno : ugnot Milestone Escrow, SHA-256 Receipts,         |
|                     Peer Reviews, Arbiter Splits, Reputation Ledger   |
|  - render.gno     : Native gnoweb Markdown + JSON (vm/qrender)        |
+----------------------------^--------------------------^---------------+
                             | abci_query (vm/qrender)  | /vm.m_call (Adena / gnokey)
              +--------------+-------------+            |
              |                            |            |
+-------------+-------------+  +-----------+------------+--------------+
| Companion Web Terminal    |  | Standalone MCP Server (stdio JSON-RPC)|
| (web/, Cloud Run, Node 22)|  | (mcp/server.ts, zero runtime deps)    |
| - Live onyx-1 Telemetry   |  | - veribounty_get_stats                |
| - Escrow State Flow UI    |  | - veribounty_list_bounties            |
| - Adena DoContract / CLI  |  | - veribounty_get_bounty               |
| - SSRF-Safe SHA-256 Audit |  | - veribounty_verify_sha256            |
| - Reputation Leaderboard  |  | - veribounty_build_tx_command         |
+---------------------------+  +---------------------------------------+
```

### Exported Realm Entrypoints (`realm/veribounty.gno`)
| Function | Caller Role | On-Chain Effect |
|---|---|---|
| `CreateBounty(...)` | Sponsor (EOA) | Locks exact `sum(milestones)` in `ugnot` escrow (`OPEN`) |
| `SubmitMilestone(...)` | Contributor (EOA) | Commits `https://` URL + 64-hex SHA-256 digest (`SUBMITTED`) |
| `AddPeerReview(...)` | Independent Reviewer | Records non-conflicted approval/rejection vote |
| `ApproveMilestone(...)` | Sponsor (EOA) | Releases exact `ugnot` payout (`PAID`) & credits reputation |
| `OpenDispute(...)` | Sponsor / Contributor | Escalates `SUBMITTED` milestone to designated arbiter (`DISPUTED`) |
| `ResolveDispute(...)` | Designated Arbiter | Splits escrow `0..10000 bps` with zero dust (`RESOLVED`) |
| `ClaimExpiredRefund(...)` | Sponsor (EOA) | Refunds `OPEN` milestones only after `ExpiryBlock` (`REFUNDED`) |

---

## Quick Start & Verification

### 1. Run Gno Realm Unit Tests (`14/14 PASS`)
```bash
cd realm
gno test -v .
```

### 2. Run Companion Web Server & Tests (`15/15 PASS`)
```bash
cd web
npm install
npm run typecheck
npm run build
npm test
npm start
# Open http://localhost:8080
```

### 3. Run Standalone MCP Server (for Claude Code / Cursor / AI Agents)
```bash
cd web
node dist/mcp/server.js
```

### 4. Deploy Realm & Seed Bounty #1 to Onyx Testnet (`onyx-1`)
Once `ugnot` testnet tokens arrive from `https://faucet.gno.land`, run:
```bash
bash deploy_onyx.sh
```
Or deploy manually with `gnokey`:
```bash
gnokey maketx addpkg <YOUR_KEY> \
  --pkgpath="gno.land/r/<YOUR_G1_ADDR>/veribounty" \
  --pkgdir="./realm" \
  --gas-fee=1000000ugnot \
  --gas-wanted=10000000 \
  --broadcast \
  --chainid="onyx-1" \
  --remote="https://rpc.onyx.testnets.gno.land:443"
```

---

## Test Summary
- **Gno Realm (`gno v1.8.1`):** **14/14 passing** (`4.48s`) — exact funding, invalid funding/milestones, SHA-256 & HTTPS validation, peer review anti-self/duplicate guards, sponsor approval + exact banker deltas + double-pay prevention, 6000 bps & 0/10000 bps zero-dust dispute splits, anti-rug-pull expired refunds, post-expiry rejection, reputation sorting, Markdown & JSON rendering/escaping, non-EOA call rejection.
- **Web Server, RPC Client, Tx Builder & MCP Server (`Node 22`):** **15/15 passing** (`574ms`) across 4 test suites — ABCI `vm/qrender` encoding/decoding, all 7 realm function payload builders, HTTP API + SSRF-blocked SHA-256 verifier, end-to-end stdio MCP `initialize`/`tools/list`/`tools/call`.

## License
MIT License — see [LICENSE](LICENSE).
