# DoraHacks BUIDL Submission — VeriBounty (Gnome Tavern Hackathon)

> Copy-paste ready submission package for **Gnome Tavern Hackathon** on **Gno.land Onyx Testnet (`onyx-1`)**.
> Naming compliance verified: **Project Name is `VeriBounty`** (strictly no `"Gno"` prefix).

---

## 1. Copy-Paste DoraHacks BUIDL Fields

### Project Name
`VeriBounty`

### One-Line Tagline (<= 120 chars)
`Verifiable on-chain ugnot milestone escrow, SHA-256 deliverable receipts, peer-review reputation & MCP bridge on Gno.land.`

### Suggested Track / Category
- **Primary Track:** `Gno.land Realms & Smart Contracts (DeFi / Coordination / Public Goods)`
- **Secondary Tags:** `Gno.land`, `Onyx-1`, `Escrow`, `Realms`, `Adena Wallet`, `MCP`, `AI Agents`, `SHA-256`

### Required Links
| Field | Value |
|---|---|
| **GitHub Repository** | `https://github.com/oppo2357/veribounty` |
| **Live Web Terminal (Cloud Run)** | `https://veribounty-onyx-262249810904.us-central1.run.app` |
| **Target Onyx-1 Realm Path** | `gno.land/r/g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p/veribounty` |
| **Target Gnoweb Explorer** | `https://onyx.testnets.gno.land/r/g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p/veribounty` |
| **Demo Video (1080p MP4)** | `media/veribounty-demo.mp4` *(upload to YouTube / DoraHacks video field)* |
| **Screenshots (1280×800)** | `media/01-hero-live-onyx.png`, `media/02-sha256-verifier.png`, `media/03-adena-escrow-flow.png`, `media/04-mcp-tests-proof.png` |
| **On-Chain Deploy Tx Hash (`addpkg`)** | `[PASTE AFTER RUNNING deploy_onyx.sh]` |
| **Seed Bounty #1 Tx Hash (`CreateBounty`)** | `[PASTE AFTER RUNNING deploy_onyx.sh]` |

---

## 2. Full Technical Description (Paste into DoraHacks BUIDL Description)

### The Problem
Open-source and AI-agent bounty workflows break down on three systemic failure modes:
1. **Unescrowed promises:** Contributors ship code, audits, or datasets only to face delayed or vanished payouts.
2. **Unverifiable deliverables:** Off-chain links mutate silently without a cryptographic timestamp binding a specific artifact byte stream to an on-chain claim.
3. **Unaccountable disputes & uncredited reviews:** Sponsors can rug-pull expired bounties even after work has been submitted, dispute payouts suffer rounding dust loss, and independent peer reviewers earn zero portable on-chain reputation.

### What VeriBounty Builds
**VeriBounty** is a complete, zero-runtime-dependency protocol and developer/agent stack built specifically for **Gno.land Onyx Testnet (`onyx-1`)** using **Gno v1.8.1**:

1. **On-Chain Milestone Escrow & Reputation Realm (`realm/veribounty.gno`, `realm/render.gno`):**
   - **7 EOA-Guarded State-Mutating Functions:** `CreateBounty`, `SubmitMilestone`, `AddPeerReview`, `ApproveMilestone`, `OpenDispute`, `ResolveDispute`, and `ClaimExpiredRefund`.
   - **Dual Native `gnoweb` Markdown + RFC-8259 JSON Render Engine (`Render(path)`):** Serves human-readable ledger pages (`""`, `"bounty/<id>"`, `"leaderboard"`) alongside deterministic machine-readable JSON endpoints (`"api/stats.json"`, `"api/bounties.json"`, `"api/bounty/<id>.json"`, `"api/leaderboard.json"`) queried directly via Tendermint/TM2 ABCI `vm/qrender` — requiring zero external indexers.
2. **Live Companion Web Terminal & Adena Wallet Signer (`web/` — Deployed on Google Cloud Run):**
   - Streams live `onyx-1` block height and realm state via ABCI `vm/qrender` with zero synthetic placeholder data.
   - Built-in **SSRF-Safe SHA-256 Deliverable Verifier** that hashes public `https://` URLs or raw UTF-8 manifests and compares them byte-for-byte against on-chain milestone commitments.
   - Interactive **Create Funded Bounty** builder with an on-chain escrow state flow strip, exact `ugnot` deposit tally, one-click **Adena Wallet `DoContract` (`/vm.m_call`)** payloads, and copy-paste **`gnokey maketx call`** CLI commands.
3. **Standalone Zero-Dependency MCP Server for AI Agents (`mcp/server.ts`):**
   - Implements **Model Context Protocol (JSON-RPC 2.0 over stdio)** with 5 tools so autonomous coding agents (Claude Code, Cursor, Antigravity) can inspect live `onyx-1` escrow stats, query bounties, verify SHA-256 deliverables, and construct validated `gnokey` / Adena transactions natively.

---

### Architecture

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

---

### Gno v1.8.1 Realm Security Invariants (`realm/veribounty.gno`)
Every state transition is enforced on-chain and proven across 14 deterministic `gno test -v` unit tests:

- **Strict EOA Origin Enforcement:** Every mutating entrypoint invokes `requireUserCall(cur realm)`, asserting both `cur.IsCurrent()` and `cur.Previous().IsUserCall()` to block cross-realm reentrancy and spoofed callers.
- **Exact `ugnot` Escrow Funding Conservation:** `CreateBounty` reads `banker.OriginSend()` and panics unless the exact coin sent equals `sum(milestoneAmounts)` in `ugnot` (1–20 milestones, strictly positive amounts, valid distinct arbiter address). Zero partial-funding or overflow states are possible.
- **Checks-Effects-Interactions (CEI) Before Every `banker.SendCoins`:** All milestone status transitions (`OPEN → SUBMITTED → PAID / RESOLVED / REFUNDED`), escrow accounting counters (`EscrowedUgnot`, `PaidUgnot`, `RefundedUgnot`), and reputation updates finalize **before** transferring coins via `banker.NewBanker(banker.BankerTypeRealmSend).SendCoins(...)`, eliminating double-payouts.
- **Canonical Deliverable Commitments:** `SubmitMilestone` validates `https://` URLs and enforces canonical 64-character hexadecimal SHA-256 digests (normalized to lowercase) before `ExpiryBlock`.
- **Overflow-Proof Zero-Dust Dispute Arbitration:** `ResolveDispute` allows the designated arbiter to split disputed milestone funds using `0..10000 bps` via `mulDivBps(amount, bps)` and computes `sponsorRefund = amount - contributorPayout`, guaranteeing `contributorPayout + sponsorRefund == amount` with **zero dust loss** (verified at 6000 bps, 0 bps, and 10000 bps).
- **Anti-Rug-Pull Expiry Refunds:** `ClaimExpiredRefund` only refunds milestones still in `OPEN` status after `runtime.ChainHeight() >= b.ExpiryBlock`. Milestones already `SUBMITTED` or `DISPUTED` remain locked in escrow so sponsors can never claw back submitted contributor work.
- **Independent Peer-Review Quorum & Deterministic Reputation Ledger:** `AddPeerReview` forbids sponsors, contributors, and arbiters from reviewing their own milestones and blocks duplicate votes per reviewer. Upon settlement, consensus reviewers and contributors receive deterministic on-chain scores:
  ```text
  Score = CompletedMilestones × 100 + ConsensusReviews × 25 + ReviewsSubmitted × 10 + floor(TotalEarnedUgnot / 1,000,000)
  ```

---

### SSRF-Hardened SHA-256 Artifact Verifier (`web/src/hashVerifier.ts`)
- Accepts public `https://` artifact URLs, raw UTF-8 text payloads, or direct `(bountyId, milestoneIdx)` references queried from `onyx-1`.
- Performs DNS resolution via `node:dns/promises` (`lookup(..., { all: true })`) before fetching and blocks all private/internal ranges: IPv4 `10.0.0.0/8`, `127.0.0.0/8`, `0.0.0.0/8`, `169.254.0.0/16` (cloud metadata), `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` (CGNAT), IPv6 `::1`, `::`, `fc00::/7`, `fe80::/10`, IPv4-mapped IPv6, and `.local`/`.internal`/`localhost`/`metadata.google.internal`.
- Enforces a 10 MiB streaming byte cap and 10-second abort timeout, returning deterministic lowercase SHA-256 digests and exact match verdicts.

---

### Adena Wallet & `gnokey` Transaction Builder (`web/src/txBuilder.ts`)
- Builds validated `/vm.m_call` payloads compatible with **Adena Wallet `window.adena.DoContract`** and exact **`gnokey maketx call`** CLI commands for all 7 realm functions:
  `CreateBounty`, `SubmitMilestone`, `AddPeerReview`, `ApproveMilestone`, `OpenDispute`, `ResolveDispute`, `ClaimExpiredRefund`.

---

### Standalone AI Agent MCP Server (`mcp/server.ts`)
Zero external runtime dependencies (`node:crypto`, `node:dns/promises`, `node:readline`, built-in `fetch`). Implements MCP `2024-11-05` JSON-RPC 2.0 over stdio exposing:
1. `veribounty_get_stats` — Live `onyx-1` chain height, TVL, total paid, active bounties, and deployment status.
2. `veribounty_list_bounties` — Filterable on-chain bounty listing (`OPEN`, `DISPUTED`, `COMPLETED`, `REFUNDED`).
3. `veribounty_get_bounty` — Detailed milestone breakdown, SHA-256 receipts, peer reviews, and dispute metadata.
4. `veribounty_verify_sha256` — SSRF-safe HTTPS/UTF-8 SHA-256 computation & on-chain commitment verification.
5. `veribounty_build_tx_command` — Generates validated `gnokey` CLI commands and Adena `DoContract` payloads.

---

## 3. Setup & Automated Verification Commands

### Run Gno v1.8.1 Realm Tests (`14/14 PASS`)
```bash
cd realm
gno test -v .
```
Verified output: `14/14 PASS` in `4.48s` (`gno v1.8.1`) covering exact funding, invalid funding/milestones, SHA-256 & HTTPS enforcement, peer review anti-self/duplicate guards, CEI approval payout & double-pay rejection, zero-dust `6000 / 0 / 10000 bps` dispute splits, anti-rug-pull expired refunds, post-expiry rejection, reputation sorting, Markdown & JSON rendering/escaping, and non-EOA call rejection.

### Run Companion Web Terminal + Tx Builder + MCP Server Tests (`15/15 PASS`)
```bash
cd web
npm install
npm run typecheck
npm run build
npm test
```
Verified output: `15/15 PASS` across 4 suites in `574ms` (`Node 22`), including end-to-end stdio JSON-RPC 2.0 `initialize`, `tools/list`, and all 5 `tools/call` MCP invocations.

### Run Locally
```bash
# Web Terminal (http://localhost:8080)
cd web && npm start

# Standalone MCP Server (stdio JSON-RPC 2.0)
cd web && node dist/mcp/server.js
```

---

## 4. Two-Step Post-Faucet On-Chain Deployment Checklist

Once Onyx testnet `ugnot` arrives at `g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p` (from `https://faucet.gno.land`):

1. **Deploy Realm & Seed Live Milestone Bounty #1 (`2,000,000 ugnot`):**
   ```bash
   bash deploy_onyx.sh
   ```
   This single script automatically:
   - Verifies live `onyx-1` `ugnot` balance,
   - Broadcasts `gnokey maketx addpkg` to `gno.land/r/g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p/veribounty`,
   - Broadcasts `CreateBounty` to fund Bounty #1 (`2,000,000 ugnot` split across 2 milestones: `1,200,000` + `800,000`),
   - Verifies live on-chain `vm/qrender` JSON output (`api/stats.json`) — and the live Cloud Run UI (`https://veribounty-onyx-262249810904.us-central1.run.app`) automatically switches to live deployed mode with zero redeployment needed!
2. **Paste Tx Hashes into DoraHacks BUIDL:**
   - Copy the `addpkg` transaction hash and `CreateBounty` transaction hash from `deploy_onyx.sh` stdout into the DoraHacks submission form (and replace the two `[PASTE AFTER RUNNING deploy_onyx.sh]` placeholders above) before **Dec 18, 01:00 UTC**.
