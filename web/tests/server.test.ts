import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, it, before, after } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildGnowebUrl,
  decodeAbciQueryResponse,
  encodeRenderQueryData,
  GnoRpcClient,
} from "../src/gnoRpc.js";
import { createAppServer } from "../src/server.js";
import { buildTransaction, TxValidationError } from "../src/txBuilder.js";
import type { Bounty, LeaderboardEntry, StatsPayload } from "../src/types.js";

const SPONSOR_ADDR = "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5";
const ARBITER_ADDR = "g1us8428u2a5satrlxzagqqa5m6vmuze025anjlj";
const CONTRIB_ADDR = "g125em6lhxzfggmlh39v6r36h5x04v440v5p64r4";
const REVIEWER_ADDR = "g14z3z3z3z3z3z3z3z3z3z3z3z3z3z3z3z3z3z3z";

const SAMPLE_DELIVERABLE_TEXT = "VeriBounty Milestone 0 Audit Report v1.0\nAll 42 invariant checks passed.";
const SAMPLE_DELIVERABLE_SHA256 = createHash("sha256")
  .update(SAMPLE_DELIVERABLE_TEXT, "utf8")
  .digest("hex");

const MOCK_STATS: StatsPayload = {
  protocol: "VeriBounty",
  pkg_path: "gno.land/r/veribounty/escrow",
  chain_height: 1716900,
  total_bounties: 2,
  open_bounties: 1,
  disputed_bounties: 1,
  completed_bounties: 0,
  refunded_bounties: 0,
  total_escrowed_ugnot: 8_000_000,
  total_paid_ugnot: 2_000_000,
  total_refunded_ugnot: 0,
  reputation_entries: 2,
};

const MOCK_BOUNTIES: Bounty[] = [
  {
    id: 1,
    title: "Escrow Invariant Audit",
    description: "Verify checks-effects-interactions and zero-dust bps math.",
    repo_url: "https://github.com/veribounty/escrow",
    category: "Security",
    sponsor: SPONSOR_ADDR,
    arbiter: ARBITER_ADDR,
    total_amount_ugnot: 5_000_000,
    escrowed_ugnot: 3_000_000,
    paid_ugnot: 2_000_000,
    refunded_ugnot: 0,
    created_block: 1710000,
    expiry_block: 1750000,
    status: "OPEN",
    milestones: [
      {
        index: 0,
        title: "Threat Model",
        amount_ugnot: 2_000_000,
        status: "PAID",
        contributor: CONTRIB_ADDR,
        deliverable_url: "https://example.org/veribounty/threat-model.md",
        deliverable_sha256: SAMPLE_DELIVERABLE_SHA256,
        submission_notes: "Complete threat model & invariants",
        submitted_block: 1711000,
        dispute_opened_by: "",
        dispute_reason: "",
        dispute_opened_block: 0,
        resolution_summary: "",
        contributor_payout: 2_000_000,
        sponsor_refund: 0,
        settled_block: 1712000,
        reviews: [
          {
            reviewer: REVIEWER_ADDR,
            approved: true,
            comment: "Verified SHA-256 and proof coverage",
            reviewed_block: 1711500,
          },
        ],
      },
      {
        index: 1,
        title: "Fuzz Test Suite",
        amount_ugnot: 3_000_000,
        status: "OPEN",
        contributor: "",
        deliverable_url: "",
        deliverable_sha256: "",
        submission_notes: "",
        submitted_block: 0,
        dispute_opened_by: "",
        dispute_reason: "",
        dispute_opened_block: 0,
        resolution_summary: "",
        contributor_payout: 0,
        sponsor_refund: 0,
        settled_block: 0,
        reviews: [],
      },
    ],
  },
  {
    id: 2,
    title: "Indexer Telemetry Adapter",
    description: "Stream VeriBountyCreated events to analytics store.",
    repo_url: "https://github.com/veribounty/indexer",
    category: "Tooling",
    sponsor: SPONSOR_ADDR,
    arbiter: ARBITER_ADDR,
    total_amount_ugnot: 5_000_000,
    escrowed_ugnot: 5_000_000,
    paid_ugnot: 0,
    refunded_ugnot: 0,
    created_block: 1712000,
    expiry_block: 1760000,
    status: "DISPUTED",
    milestones: [
      {
        index: 0,
        title: "Event Streamer",
        amount_ugnot: 5_000_000,
        status: "DISPUTED",
        contributor: CONTRIB_ADDR,
        deliverable_url: "https://example.org/veribounty/indexer.tar.gz",
        deliverable_sha256: "a".repeat(64),
        submission_notes: "Initial release",
        submitted_block: 1714000,
        dispute_opened_by: SPONSOR_ADDR,
        dispute_reason: "Missing reconnect backoff tests",
        dispute_opened_block: 1715000,
        resolution_summary: "",
        contributor_payout: 0,
        sponsor_refund: 0,
        settled_block: 0,
        reviews: [],
      },
    ],
  },
];

const MOCK_LEADERBOARD: LeaderboardEntry[] = [
  {
    rank: 1,
    address: CONTRIB_ADDR,
    score: 102,
    completed_milestones: 1,
    total_earned_ugnot: 2_000_000,
    reviews_submitted: 0,
    consensus_reviews: 0,
  },
  {
    rank: 2,
    address: REVIEWER_ADDR,
    score: 35,
    completed_milestones: 0,
    total_earned_ugnot: 0,
    reviews_submitted: 1,
    consensus_reviews: 1,
  },
];

function startMockGnoRpc(mode: { deployed: boolean }): Promise<{
  server: http.Server;
  url: string;
}> {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      if (req.method === "GET" && req.url === "/status") {
        const payload = {
          jsonrpc: "2.0",
          id: "",
          result: {
            node_info: { network: "onyx-1" },
            sync_info: {
              latest_block_height: "1716900",
              latest_block_time: "2026-12-08T17:35:00Z",
            },
          },
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
        return;
      }

      if (req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const rpcReq = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id: number;
          method: string;
          params?: { path?: string; data?: string };
        };

        if (rpcReq.method !== "abci_query" || rpcReq.params?.path !== "vm/qrender") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpcReq.id,
              error: { code: -32601, message: "unsupported method" },
            }),
          );
          return;
        }

        const decodedQuery = Buffer.from(
          rpcReq.params.data || "",
          "base64",
        ).toString("utf8");

        if (!mode.deployed) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpcReq.id,
              result: {
                response: {
                  ResponseBase: {
                    Error: { "@type": "/vm.InvalidPkgPathError" },
                    Data: null,
                    Events: null,
                    Log: `package not found: ${decodedQuery.split(":")[0]}`,
                  },
                  Height: "1716900",
                },
              },
            }),
          );
          return;
        }

        const colonIdx = decodedQuery.indexOf(":");
        const subpath = colonIdx >= 0 ? decodedQuery.slice(colonIdx + 1) : "";
        let responseText = `{"error":"unknown api route"}`;

        if (subpath === "api/stats.json") {
          responseText = JSON.stringify(MOCK_STATS);
        } else if (subpath === "api/bounties.json") {
          responseText = JSON.stringify(MOCK_BOUNTIES);
        } else if (subpath === "api/leaderboard.json") {
          responseText = JSON.stringify(MOCK_LEADERBOARD);
        } else if (subpath.startsWith("api/bounty/") && subpath.endsWith(".json")) {
          const idStr = subpath.slice("api/bounty/".length, -".json".length);
          const id = Number.parseInt(idStr, 10);
          const found = MOCK_BOUNTIES.find((b) => b.id === id);
          responseText = found
            ? JSON.stringify(found)
            : `{"error":"bounty not found"}`;
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpcReq.id,
            result: {
              response: {
                ResponseBase: {
                  Error: null,
                  Data: Buffer.from(responseText, "utf8").toString("base64"),
                  Events: null,
                  Log: "",
                },
                Height: "1716900",
              },
            },
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe("ABCI vm/qrender encoding & decoding", () => {
  it("encodes realmPath:subpath as exact UTF-8 base64", () => {
    const b64 = encodeRenderQueryData(
      "gno.land/r/veribounty/escrow",
      "/api/stats.json",
    );
    assert.equal(
      Buffer.from(b64, "base64").toString("utf8"),
      "gno.land/r/veribounty/escrow:api/stats.json",
    );
  });

  it("builds valid onyx gnoweb URLs stripping gno.land prefix", () => {
    assert.equal(
      buildGnowebUrl(
        "https://rpc.onyx.testnets.gno.land",
        "gno.land/r/veribounty/escrow",
      ),
      "https://onyx.testnets.gno.land/r/veribounty/escrow",
    );
    assert.equal(
      buildGnowebUrl(
        "https://rpc.onyx.testnets.gno.land",
        "gno.land/r/veribounty/escrow",
        "bounty/1",
      ),
      "https://onyx.testnets.gno.land/r/veribounty/escrow:bounty/1",
    );
  });

  it("decodes Gno.land TM2 ResponseBase.Data and detects undeployed realms", () => {
    const ok = decodeAbciQueryResponse({
      result: {
        response: {
          Height: "1716900",
          ResponseBase: {
            Error: null,
            Data: Buffer.from('{"protocol":"VeriBounty"}', "utf8").toString(
              "base64",
            ),
            Log: "",
          },
        },
      },
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.deployed, true);
    assert.equal(ok.height, 1716900);
    assert.equal(ok.text, '{"protocol":"VeriBounty"}');

    const missing = decodeAbciQueryResponse({
      result: {
        response: {
          Height: "1716900",
          ResponseBase: {
            Error: { "@type": "/vm.InvalidPkgPathError" },
            Data: null,
            Log: "package not found: gno.land/r/veribounty/escrow",
          },
        },
      },
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.deployed, false);

    // Also supports Tendermint fallback shape
    const tm = decodeAbciQueryResponse({
      result: {
        response: {
          code: 0,
          height: "42",
          value: Buffer.from("[]", "utf8").toString("base64"),
        },
      },
    });
    assert.equal(tm.ok, true);
    assert.equal(tm.text, "[]");
    assert.equal(tm.height, 42);
  });
});

describe("Tx Builder accuracy across all 7 VeriBounty realm functions", () => {
  const ctx = {
    realmPath: "gno.land/r/veribounty/escrow",
    chainId: "onyx-1",
    rpcUrl: "https://rpc.onyx.testnets.gno.land",
  };

  it("1. CreateBounty produces exact 8 args and matching -send ugnot", () => {
    const built = buildTransaction(
      {
        func: "CreateBounty",
        caller: SPONSOR_ADDR,
        keyName: "sponsor1",
        params: {
          title: "Audit Escrow Realm",
          description: "Full security review and invariant tests.",
          repoURL: "https://github.com/veribounty/escrow",
          category: "Security",
          arbiter: ARBITER_ADDR,
          expiryBlocks: 10000,
          milestones: [
            { title: "Threat Model", amountUgnot: 2_000_000 },
            { title: "PoC & Report", amountUgnot: 3_000_000 },
          ],
        },
      },
      ctx,
    );

    assert.equal(built.send, "5000000ugnot");
    assert.equal(built.total_ugnot, 5_000_000);
    assert.deepEqual(built.args, [
      "Audit Escrow Realm",
      "Full security review and invariant tests.",
      "https://github.com/veribounty/escrow",
      "Security",
      ARBITER_ADDR,
      "10000",
      "Threat Model|PoC & Report",
      "2000000,3000000",
    ]);
    assert.equal(built.adena_payload.messages[0].type, "/vm.m_call");
    assert.equal(built.adena_payload.messages[0].value.send, "5000000ugnot");
    assert.equal(built.adena_payload.messages[0].value.caller, SPONSOR_ADDR);
    assert.match(built.gnokey_command, /-func CreateBounty/);
    assert.match(built.gnokey_command, /-send "5000000ugnot"/);
    assert.match(built.gnokey_command, /-chainid onyx-1/);
    assert.match(built.gnokey_command, /sponsor1$/);

    // Rejects arbiter == sponsor
    assert.throws(
      () =>
        buildTransaction(
          {
            func: "CreateBounty",
            caller: ARBITER_ADDR,
            params: {
              title: "Self Arbiter",
              description: "Should fail",
              category: "Security",
              arbiter: ARBITER_ADDR,
              expiryBlocks: 100,
              milestoneTitles: "M1",
              milestoneAmounts: "1000000",
            },
          },
          ctx,
        ),
      TxValidationError,
    );
  });

  it("2. SubmitMilestone normalizes SHA-256 to lowercase and builds 5 args", () => {
    const upperSha = SAMPLE_DELIVERABLE_SHA256.toUpperCase();
    const built = buildTransaction(
      {
        func: "SubmitMilestone",
        params: {
          bountyID: 1,
          milestoneIdx: 0,
          deliverableURL: "https://github.com/org/repo/pull/7",
          deliverableSHA256: upperSha,
          notes: "All tests pass",
        },
      },
      ctx,
    );
    assert.equal(built.send, "");
    assert.deepEqual(built.args, [
      "1",
      "0",
      "https://github.com/org/repo/pull/7",
      SAMPLE_DELIVERABLE_SHA256,
      "All tests pass",
    ]);
    assert.match(built.gnokey_command, /-func SubmitMilestone/);

    // Rejects invalid SHA-256
    assert.throws(
      () =>
        buildTransaction(
          {
            func: "SubmitMilestone",
            params: {
              bountyID: 1,
              milestoneIdx: 0,
              deliverableURL: "https://github.com/org/repo/pull/7",
              deliverableSHA256: "not-a-sha256",
            },
          },
          ctx,
        ),
      TxValidationError,
    );
  });

  it("3. AddPeerReview encodes boolean verdict and 4 args", () => {
    const built = buildTransaction(
      {
        func: "AddPeerReview",
        params: {
          bountyID: 1,
          milestoneIdx: 0,
          approved: true,
          comment: "SHA-256 matches artifact",
        },
      },
      ctx,
    );
    assert.deepEqual(built.args, ["1", "0", "true", "SHA-256 matches artifact"]);
    assert.match(built.gnokey_command, /-func AddPeerReview/);
  });

  it("4. ApproveMilestone builds 2 args", () => {
    const built = buildTransaction(
      {
        func: "ApproveMilestone",
        params: { bountyID: 1, milestoneIdx: 0 },
      },
      ctx,
    );
    assert.deepEqual(built.args, ["1", "0"]);
    assert.equal(built.send, "");
    assert.match(built.gnokey_command, /-func ApproveMilestone/);
  });

  it("5. OpenDispute builds 3 args", () => {
    const built = buildTransaction(
      {
        func: "OpenDispute",
        params: { bountyID: 2, milestoneIdx: 0, reason: "Missing tests" },
      },
      ctx,
    );
    assert.deepEqual(built.args, ["2", "0", "Missing tests"]);
    assert.match(built.gnokey_command, /-func OpenDispute/);
  });

  it("6. ResolveDispute enforces 0..10000 bps and builds 4 args", () => {
    const built = buildTransaction(
      {
        func: "ResolveDispute",
        params: {
          bountyID: 2,
          milestoneIdx: 0,
          contributorShareBps: 6500,
          summary: "65/35 partial completion split",
        },
      },
      ctx,
    );
    assert.deepEqual(built.args, [
      "2",
      "0",
      "6500",
      "65/35 partial completion split",
    ]);
    assert.match(built.gnokey_command, /-func ResolveDispute/);

    assert.throws(
      () =>
        buildTransaction(
          {
            func: "ResolveDispute",
            params: {
              bountyID: 2,
              milestoneIdx: 0,
              contributorShareBps: 10001,
              summary: "Out of bounds",
            },
          },
          ctx,
        ),
      TxValidationError,
    );
  });

  it("7. ClaimExpiredRefund builds 1 arg", () => {
    const built = buildTransaction(
      {
        func: "ClaimExpiredRefund",
        params: { bountyID: 1 },
      },
      ctx,
    );
    assert.deepEqual(built.args, ["1"]);
    assert.match(built.gnokey_command, /-func ClaimExpiredRefund/);
  });
});

describe("HTTP API & Frontend Server integration", () => {
  const rpcMode = { deployed: true };
  let rpcServer: http.Server;
  let rpcUrl: string;
  let appServer: http.Server;
  let appUrl: string;

  before(async () => {
    const mock = await startMockGnoRpc(rpcMode);
    rpcServer = mock.server;
    rpcUrl = mock.url;

    const rpcClient = new GnoRpcClient({
      rpcUrl,
      chainId: "onyx-1",
      realmPath: "gno.land/r/veribounty/escrow",
    });

    appServer = createAppServer({
      rpcClient,
      config: {
        rpcUrl,
        chainId: "onyx-1",
        realmPath: "gno.land/r/veribounty/escrow",
        port: 0,
      },
    });

    await new Promise<void>((resolve) => {
      appServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = appServer.address() as AddressInfo;
    appUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await new Promise<void>((resolve) => rpcServer.close(() => resolve()));
  });

  it("serves health, stats, bounties, bounty detail, and leaderboard from ABCI", async () => {
    const health = await (await fetch(`${appUrl}/api/health`)).json();
    assert.equal(health.status, "ok");
    assert.equal(health.chain.connected, true);
    assert.equal(health.chain.latest_block_height, 1716900);

    const stats = await (await fetch(`${appUrl}/api/stats`)).json();
    assert.equal(stats.deployed, true);
    assert.equal(stats.stats.total_escrowed_ugnot, 8_000_000);

    const allBounties = await (await fetch(`${appUrl}/api/bounties`)).json();
    assert.equal(allBounties.bounties.length, 2);

    const disputedOnly = await (
      await fetch(`${appUrl}/api/bounties?status=DISPUTED`)
    ).json();
    assert.equal(disputedOnly.bounties.length, 1);
    assert.equal(disputedOnly.bounties[0].id, 2);

    const single = await (await fetch(`${appUrl}/api/bounties/1`)).json();
    assert.equal(single.ok, true);
    assert.equal(single.bounty.title, "Escrow Invariant Audit");

    const notFound = await fetch(`${appUrl}/api/bounties/999`);
    assert.equal(notFound.status, 404);

    const lb = await (await fetch(`${appUrl}/api/leaderboard`)).json();
    assert.equal(lb.leaderboard.length, 2);
    assert.equal(lb.leaderboard[0].score, 102);
  });

  it("handles undeployed realm honestly without fabricating data", async () => {
    rpcMode.deployed = false;
    try {
      const stats = await (await fetch(`${appUrl}/api/stats`)).json();
      assert.equal(stats.deployed, false);
      assert.equal(stats.stats, null);
      assert.equal(stats.chain.connected, true);
      assert.equal(stats.chain.latest_block_height, 1716900);

      const bounties = await (await fetch(`${appUrl}/api/bounties`)).json();
      assert.equal(bounties.deployed, false);
      assert.deepEqual(bounties.bounties, []);
    } finally {
      rpcMode.deployed = true;
    }
  });

  it("verifies SHA-256 of text against on-chain milestone and blocks private URLs", async () => {
    const matchRes = await fetch(`${appUrl}/api/hash-verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: SAMPLE_DELIVERABLE_TEXT,
        bountyId: 1,
        milestoneIdx: 0,
      }),
    });
    assert.equal(matchRes.status, 200);
    const matchJson = await matchRes.json();
    assert.equal(matchJson.computed_sha256, SAMPLE_DELIVERABLE_SHA256);
    assert.equal(matchJson.expected_sha256, SAMPLE_DELIVERABLE_SHA256);
    assert.equal(matchJson.matched, true);
    assert.equal(matchJson.on_chain_reference.bounty_id, 1);

    const mismatchRes = await fetch(`${appUrl}/api/hash-verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "tampered deliverable content",
        expectedSha256: SAMPLE_DELIVERABLE_SHA256,
      }),
    });
    assert.equal(mismatchRes.status, 200);
    const mismatchJson = await mismatchRes.json();
    assert.equal(mismatchJson.matched, false);

    // SSRF block check
    const ssrfRes = await fetch(`${appUrl}/api/hash-verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://127.0.0.1/secret" }),
    });
    assert.equal(ssrfRes.status, 400);
  });

  it("builds transactions via POST /api/tx-builder and serves static UI", async () => {
    const txRes = await fetch(`${appUrl}/api/tx-builder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        func: "ApproveMilestone",
        params: { bountyID: 1, milestoneIdx: 0 },
      }),
    });
    assert.equal(txRes.status, 200);
    const txJson = await txRes.json();
    assert.equal(txJson.func, "ApproveMilestone");
    assert.deepEqual(txJson.args, ["1", "0"]);

    const indexRes = await fetch(`${appUrl}/`);
    assert.equal(indexRes.status, 200);
    const html = await indexRes.text();
    assert.match(html, /VeriBounty/);
    assert.match(html, /Connect Adena/);
  });
});

describe("MCP JSON-RPC 2.0 Stdio Server (tools/list & tools/call)", () => {
  const rpcMode = { deployed: true };
  let rpcServer: http.Server;
  let rpcUrl: string;

  before(async () => {
    const mock = await startMockGnoRpc(rpcMode);
    rpcServer = mock.server;
    rpcUrl = mock.url;
  });

  after(async () => {
    await new Promise<void>((resolve) => rpcServer.close(() => resolve()));
  });

  it("handles initialize, tools/list, and all 5 tools/call invocations over stdio", async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const mcpServerPath = path.resolve(
      here,
      "..",
      "..",
      "..",
      "mcp",
      "dist",
      "server.js",
    );

    const child = spawn(process.execPath, [mcpServerPath], {
      env: {
        ...process.env,
        GNO_RPC_URL: rpcUrl,
        GNO_CHAIN_ID: "onyx-1",
        VERIBOUNTY_REALM_PATH: "gno.land/r/veribounty/escrow",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses = new Map<number, Record<string, unknown>>();
    const waiters = new Map<number, (msg: Record<string, unknown>) => void>();
    let buffer = "";

    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          const id = parsed.id as number;
          const waiter = waiters.get(id);
          if (waiter) {
            waiters.delete(id);
            waiter(parsed);
          } else {
            responses.set(id, parsed);
          }
        }
        nl = buffer.indexOf("\n");
      }
    });

    function rpcCall(
      id: number,
      method: string,
      params?: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`MCP timeout waiting for id=${id} (${method})`)),
          5000,
        );
        waiters.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        const req = JSON.stringify({ jsonrpc: "2.0", id, method, params });
        child.stdin.write(`${req}\n`);
      });
    }

    try {
      // 1. initialize
      const initRes = await rpcCall(1, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      });
      const initResult = initRes.result as Record<string, unknown>;
      assert.equal(initResult.protocolVersion, "2024-11-05");
      assert.equal(
        (initResult.serverInfo as Record<string, unknown>).name,
        "veribounty-mcp",
      );

      // Notification should not emit a response
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );

      // 2. tools/list
      const listRes = await rpcCall(2, "tools/list");
      const tools = (
        listRes.result as { tools: Array<{ name: string }> }
      ).tools.map((t) => t.name);
      assert.deepEqual(tools, [
        "veribounty_get_stats",
        "veribounty_list_bounties",
        "veribounty_get_bounty",
        "veribounty_verify_sha256",
        "veribounty_build_tx_command",
      ]);

      // 3. veribounty_get_stats
      const statsRes = await rpcCall(3, "tools/call", {
        name: "veribounty_get_stats",
        arguments: {},
      });
      const statsData = JSON.parse(
        (statsRes.result as { content: Array<{ text: string }> }).content[0].text,
      );
      assert.equal(statsData.deployed, true);
      assert.equal(statsData.stats.total_bounties, 2);

      // 4. veribounty_list_bounties
      const listBountiesRes = await rpcCall(4, "tools/call", {
        name: "veribounty_list_bounties",
        arguments: { status: "OPEN" },
      });
      const listBountiesData = JSON.parse(
        (listBountiesRes.result as { content: Array<{ text: string }> }).content[0].text,
      );
      assert.equal(listBountiesData.count, 1);
      assert.equal(listBountiesData.bounties[0].id, 1);

      // 5. veribounty_get_bounty
      const getBountyRes = await rpcCall(5, "tools/call", {
        name: "veribounty_get_bounty",
        arguments: { bounty_id: 2 },
      });
      const getBountyData = JSON.parse(
        (getBountyRes.result as { content: Array<{ text: string }> }).content[0].text,
      );
      assert.equal(getBountyData.bounty.status, "DISPUTED");

      // 6. veribounty_verify_sha256 (against live mock on-chain milestone!)
      const verifyRes = await rpcCall(6, "tools/call", {
        name: "veribounty_verify_sha256",
        arguments: {
          text: SAMPLE_DELIVERABLE_TEXT,
          bounty_id: 1,
          milestone_idx: 0,
        },
      });
      const verifyData = JSON.parse(
        (verifyRes.result as { content: Array<{ text: string }> }).content[0].text,
      );
      assert.equal(verifyData.matched, true);
      assert.equal(verifyData.computed_sha256, SAMPLE_DELIVERABLE_SHA256);

      // 7. veribounty_build_tx_command
      const buildRes = await rpcCall(7, "tools/call", {
        name: "veribounty_build_tx_command",
        arguments: {
          func: "CreateBounty",
          params: {
            title: "MCP Test Bounty",
            description: "Built through MCP tool",
            category: "Protocol",
            arbiter: ARBITER_ADDR,
            expiryBlocks: 5000,
            milestoneTitles: "Spec|Delivery",
            milestoneAmounts: "1000000,2500000",
          },
        },
      });
      const buildData = JSON.parse(
        (buildRes.result as { content: Array<{ text: string }> }).content[0].text,
      );
      assert.equal(buildData.send, "3500000ugnot");
      assert.match(buildData.gnokey_command, /-send "3500000ugnot"/);
      assert.equal(buildData.adena_payload.messages[0].value.func, "CreateBounty");
    } finally {
      child.stdin.end();
      child.kill();
    }
  });
});
