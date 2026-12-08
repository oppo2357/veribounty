#!/usr/bin/env node
/**
 * VeriBounty Model Context Protocol (MCP) JSON-RPC 2.0 Stdio Server
 * Queries live Gno.land Onyx Testnet (onyx-1) via ABCI vm/qrender, verifies
 * SHA-256 deliverable commitments, and constructs Adena + gnokey transactions.
 */
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import readline from "node:readline";

const DEFAULT_RPC_URL = "https://rpc.onyx.testnets.gno.land";
const DEFAULT_CHAIN_ID = "onyx-1";
const DEFAULT_REALM_PATH = "gno.land/r/g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p/veribounty";

const MCP_PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = {
  name: "veribounty-mcp",
  version: "1.0.0",
};

const MAX_BPS = 10000;
const MAX_MILESTONES_PER_BOUNTY = 20;
const MAX_TITLE_LEN = 160;
const MAX_DESCRIPTION_LEN = 4000;
const MAX_COMMENT_LEN = 1000;
const MAX_CATEGORY_LEN = 64;
const MAX_FETCH_BYTES = 10 * 1024 * 1024;
const RPC_TIMEOUT_MS = 8000;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface DecodedAbci {
  ok: boolean;
  deployed: boolean;
  text: string | null;
  height: number | null;
  error?: string;
}

function getEnvConfig() {
  const rpcUrl = (process.env.GNO_RPC_URL || DEFAULT_RPC_URL)
    .trim()
    .replace(/\/+$/, "");
  const chainId = (process.env.GNO_CHAIN_ID || DEFAULT_CHAIN_ID).trim();
  const realmPath = (process.env.VERIBOUNTY_REALM_PATH || DEFAULT_REALM_PATH)
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  return { rpcUrl, chainId, realmPath };
}

function encodeRenderQuery(realmPath: string, renderSubpath: string): string {
  const cleanSub = renderSubpath.trim().replace(/^\/+/, "");
  return Buffer.from(`${realmPath}:${cleanSub}`, "utf8").toString("base64");
}

function isUndeployedError(logText: string, errType: string): boolean {
  const combined = `${errType} ${logText}`.toLowerCase();
  return (
    combined.includes("invalidpkgpatherror") ||
    combined.includes("package not found") ||
    combined.includes("pkgpath not found") ||
    combined.includes("realm not found")
  );
}

function decodeAbciResponse(body: unknown): DecodedAbci {
  if (!body || typeof body !== "object") {
    return {
      ok: false,
      deployed: false,
      text: null,
      height: null,
      error: "Invalid JSON-RPC response",
    };
  }
  const root = body as Record<string, unknown>;
  if (root.error && typeof root.error === "object") {
    const msg = (root.error as Record<string, unknown>).message;
    return {
      ok: false,
      deployed: false,
      text: null,
      height: null,
      error: `RPC error: ${typeof msg === "string" ? msg : JSON.stringify(root.error)}`,
    };
  }

  const result = root.result as Record<string, unknown> | undefined;
  const response = result?.response as Record<string, unknown> | undefined;
  if (!response) {
    return {
      ok: false,
      deployed: false,
      text: null,
      height: null,
      error: "Missing ABCI response",
    };
  }

  const responseBase = response.ResponseBase as
    | Record<string, unknown>
    | undefined;
  if (responseBase) {
    const rawHeight = response.Height ?? response.height;
    const h =
      rawHeight !== undefined && rawHeight !== null
        ? Number.parseInt(String(rawHeight), 10)
        : null;
    const height = Number.isFinite(h) ? h : null;
    const errObj = responseBase.Error as Record<string, unknown> | null;
    const logText =
      typeof responseBase.Log === "string" ? responseBase.Log : "";

    if (errObj) {
      const errType =
        typeof errObj["@type"] === "string"
          ? errObj["@type"]
          : JSON.stringify(errObj);
      if (isUndeployedError(logText, errType)) {
        return {
          ok: false,
          deployed: false,
          text: null,
          height,
          error: `Realm not yet deployed on-chain (${errType})`,
        };
      }
      return {
        ok: false,
        deployed: true,
        text: null,
        height,
        error: logText || `ABCI error: ${errType}`,
      };
    }

    const dataB64 = responseBase.Data;
    if (typeof dataB64 !== "string" || dataB64.length === 0) {
      return {
        ok: false,
        deployed: true,
        text: null,
        height,
        error: "Empty ABCI response data",
      };
    }
    return {
      ok: true,
      deployed: true,
      text: Buffer.from(dataB64, "base64").toString("utf8"),
      height,
    };
  }

  // Fallback for standard Tendermint/CometBFT shape
  const rawHeight = response.height ?? response.Height;
  const h =
    rawHeight !== undefined && rawHeight !== null
      ? Number.parseInt(String(rawHeight), 10)
      : null;
  const height = Number.isFinite(h) ? h : null;
  const code = typeof response.code === "number" ? response.code : 0;
  const logText = typeof response.log === "string" ? response.log : "";
  if (code !== 0) {
    const undeployed = isUndeployedError(logText, "");
    return {
      ok: false,
      deployed: !undeployed,
      text: null,
      height,
      error: logText || `ABCI error code ${code}`,
    };
  }
  const valB64 = response.value;
  if (typeof valB64 !== "string" || valB64.length === 0) {
    return {
      ok: false,
      deployed: true,
      text: null,
      height,
      error: "Empty ABCI value",
    };
  }
  return {
    ok: true,
    deployed: true,
    text: Buffer.from(valB64, "base64").toString("utf8"),
    height,
  };
}

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = RPC_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchChainStatus() {
  const { rpcUrl, chainId, realmPath } = getEnvConfig();
  try {
    const res = await fetchWithTimeout(`${rpcUrl}/status`);
    if (!res.ok) {
      return {
        connected: false,
        rpc_url: rpcUrl,
        chain_id: chainId,
        realm_path: realmPath,
        network: null,
        latest_block_height: null,
        error: `HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as Record<string, unknown>;
    const result = json.result as Record<string, unknown> | undefined;
    const nodeInfo = result?.node_info as Record<string, unknown> | undefined;
    const syncInfo = result?.sync_info as Record<string, unknown> | undefined;
    const rawH = syncInfo?.latest_block_height;
    const parsedH =
      rawH !== undefined && rawH !== null
        ? Number.parseInt(String(rawH), 10)
        : null;
    return {
      connected: true,
      rpc_url: rpcUrl,
      chain_id: chainId,
      realm_path: realmPath,
      network: typeof nodeInfo?.network === "string" ? nodeInfo.network : null,
      latest_block_height: Number.isFinite(parsedH) ? parsedH : null,
      latest_block_time:
        typeof syncInfo?.latest_block_time === "string"
          ? syncInfo.latest_block_time
          : null,
    };
  } catch (err) {
    return {
      connected: false,
      rpc_url: rpcUrl,
      chain_id: chainId,
      realm_path: realmPath,
      network: null,
      latest_block_height: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function queryRenderJson<T>(subpath: string): Promise<{
  ok: boolean;
  deployed: boolean;
  data: T | null;
  chain_height: number | null;
  error?: string;
}> {
  const { rpcUrl, realmPath } = getEnvConfig();
  const dataB64 = encodeRenderQuery(realmPath, subpath);
  try {
    const res = await fetchWithTimeout(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "abci_query",
        params: { path: "vm/qrender", data: dataB64 },
      }),
    });
    if (!res.ok) {
      return {
        ok: false,
        deployed: false,
        data: null,
        chain_height: null,
        error: `RPC returned HTTP ${res.status}`,
      };
    }
    const decoded = decodeAbciResponse(await res.json());
    if (!decoded.ok || decoded.text === null) {
      return {
        ok: false,
        deployed: decoded.deployed,
        data: null,
        chain_height: decoded.height,
        error: decoded.error,
      };
    }
    const parsed = JSON.parse(decoded.text) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      "error" in parsed &&
      typeof (parsed as Record<string, unknown>).error === "string"
    ) {
      return {
        ok: false,
        deployed: true,
        data: null,
        chain_height: decoded.height,
        error: String((parsed as Record<string, unknown>).error),
      };
    }
    return {
      ok: true,
      deployed: true,
      data: parsed as T,
      chain_height: decoded.height,
    };
  } catch (err) {
    return {
      ok: false,
      deployed: false,
      data: null,
      chain_height: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function isValidGnoAddress(addr: string): boolean {
  return /^g1[a-z0-9]{38}$/.test(addr.trim());
}

function isValidHttpsUrl(url: string): boolean {
  if (!url.startsWith("https://") || url.length <= "https://".length) {
    return false;
  }
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function isValidSha256Hex(val: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(val.trim());
}

function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const p = ip.split(".").map((x) => Number.parseInt(x, 10));
    if (p.length !== 4) return true;
    const [a, b] = p;
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (v === 6) {
    const l = ip.toLowerCase();
    if (l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80")) {
      return true;
    }
    if (l.startsWith("::ffff:")) {
      return isPrivateIp(l.slice("::ffff:".length));
    }
    return false;
  }
  return true;
}

async function assertPublicHttps(rawUrl: string): Promise<void> {
  if (!isValidHttpsUrl(rawUrl)) {
    throw new Error("url must be a valid public https:// URL");
  }
  const u = new URL(rawUrl);
  const host = u.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error("Local/internal hostnames are blocked");
  }
  if (isIP(host) !== 0) {
    if (isPrivateIp(host)) throw new Error("Private IP addresses are blocked");
    return;
  }
  const records = await lookup(host, { all: true });
  for (const r of records) {
    if (isPrivateIp(r.address)) {
      throw new Error("URL resolves to a private network address");
    }
  }
}

function parseStrictInt(value: unknown, field: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const n = Number.parseInt(value.trim(), 10);
    if (Number.isSafeInteger(n)) return n;
  }
  throw new Error(`${field} must be an integer`);
}

function shellEscape(value: string): string {
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/`/g, "\\`")
    .replace(/\r?\n/g, "\\n")}"`;
}

function normalizeRemoteUrl(rpcUrl: string): string {
  try {
    const u = new URL(rpcUrl);
    if (u.port) return `${u.protocol}//${u.host}`;
    return `${u.protocol}//${u.hostname}:${u.protocol === "https:" ? "443" : "80"}`;
  } catch {
    return rpcUrl;
  }
}

function buildTxPayload(input: Record<string, unknown>) {
  const { rpcUrl, chainId, realmPath } = getEnvConfig();
  const func = typeof input.func === "string" ? input.func.trim() : "";
  const params =
    input.params && typeof input.params === "object"
      ? (input.params as Record<string, unknown>)
      : {};
  const caller = typeof input.caller === "string" ? input.caller.trim() : "";
  if (caller && !isValidGnoAddress(caller)) {
    throw new Error("caller must be a valid Gno address (g1...)");
  }

  const gasFeeUgnot = 1_000_000;
  const gasWanted = 5_000_000;
  let args: string[] = [];
  let send = "";
  let totalUgnot = 0;
  let keyPlaceholder = "<KEY_NAME>";

  switch (func) {
    case "CreateBounty": {
      const title = String(params.title ?? "").trim();
      const description = String(params.description ?? "").trim();
      const repoURL = String(params.repoURL ?? "").trim();
      const category = String(params.category ?? "").trim();
      const arbiter = String(params.arbiter ?? "").trim();
      const expiryBlocks = parseStrictInt(params.expiryBlocks, "expiryBlocks");

      if (!title || title.length > MAX_TITLE_LEN) {
        throw new Error(`title must be 1..${MAX_TITLE_LEN} chars`);
      }
      if (!description || description.length > MAX_DESCRIPTION_LEN) {
        throw new Error(`description must be 1..${MAX_DESCRIPTION_LEN} chars`);
      }
      if (!category || category.length > MAX_CATEGORY_LEN) {
        throw new Error(`category must be 1..${MAX_CATEGORY_LEN} chars`);
      }
      if (repoURL && !isValidHttpsUrl(repoURL)) {
        throw new Error("repoURL must be empty or a valid https:// URL");
      }
      if (!isValidGnoAddress(arbiter)) {
        throw new Error("arbiter must be a valid Gno address (g1...)");
      }
      if (caller && caller === arbiter) {
        throw new Error("arbiter cannot be the sponsor");
      }
      if (expiryBlocks <= 0) {
        throw new Error("expiryBlocks must be positive");
      }

      let titles: string[] = [];
      let amounts: number[] = [];
      if (Array.isArray(params.milestones) && params.milestones.length > 0) {
        for (let i = 0; i < params.milestones.length; i++) {
          const item = params.milestones[i] as Record<string, unknown>;
          const t = String(item?.title ?? "").trim();
          if (!t || t.length > MAX_TITLE_LEN || t.includes("|")) {
            throw new Error(`invalid milestone[${i}] title`);
          }
          const a = parseStrictInt(item?.amountUgnot, `milestones[${i}].amountUgnot`);
          if (a <= 0) throw new Error(`milestones[${i}].amountUgnot must be > 0`);
          titles.push(t);
          amounts.push(a);
        }
      } else {
        titles = String(params.milestoneTitles ?? "")
          .split("|")
          .map((s) => s.trim());
        const rawAmts = String(params.milestoneAmounts ?? "")
          .split(",")
          .map((s) => s.trim());
        if (titles.length === 0 || titles.length !== rawAmts.length) {
          throw new Error("milestoneTitles and milestoneAmounts mismatch");
        }
        for (let i = 0; i < titles.length; i++) {
          if (!titles[i] || titles[i].length > MAX_TITLE_LEN) {
            throw new Error(`invalid milestone[${i}] title`);
          }
          const a = parseStrictInt(rawAmts[i], `milestoneAmounts[${i}]`);
          if (a <= 0) throw new Error(`milestoneAmounts[${i}] must be > 0`);
          amounts.push(a);
        }
      }

      if (titles.length === 0 || titles.length > MAX_MILESTONES_PER_BOUNTY) {
        throw new Error(`milestones count must be 1..${MAX_MILESTONES_PER_BOUNTY}`);
      }

      totalUgnot = amounts.reduce((sum, n) => sum + n, 0);
      send = `${totalUgnot}ugnot`;
      args = [
        title,
        description,
        repoURL,
        category,
        arbiter,
        String(expiryBlocks),
        titles.join("|"),
        amounts.map(String).join(","),
      ];
      keyPlaceholder = "<SPONSOR_KEY>";
      break;
    }

    case "SubmitMilestone": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      const milestoneIdx = parseStrictInt(params.milestoneIdx, "milestoneIdx");
      const deliverableURL = String(params.deliverableURL ?? "").trim();
      const deliverableSHA256 = String(params.deliverableSHA256 ?? "").trim();
      const notes = String(params.notes ?? "").trim();
      if (bountyID < 1) throw new Error("bountyID must be >= 1");
      if (milestoneIdx < 0) throw new Error("milestoneIdx must be >= 0");
      if (!isValidHttpsUrl(deliverableURL)) {
        throw new Error("deliverableURL must be a valid https:// URL");
      }
      if (!isValidSha256Hex(deliverableSHA256)) {
        throw new Error("deliverableSHA256 must be a valid 64-hex SHA-256");
      }
      if (notes.length > MAX_COMMENT_LEN) {
        throw new Error(`notes must be <= ${MAX_COMMENT_LEN} chars`);
      }
      args = [
        String(bountyID),
        String(milestoneIdx),
        deliverableURL,
        deliverableSHA256.toLowerCase(),
        notes,
      ];
      keyPlaceholder = "<CONTRIBUTOR_KEY>";
      break;
    }

    case "AddPeerReview": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      const milestoneIdx = parseStrictInt(params.milestoneIdx, "milestoneIdx");
      const approved =
        typeof params.approved === "boolean"
          ? params.approved
          : String(params.approved).toLowerCase() === "true"
            ? true
            : String(params.approved).toLowerCase() === "false"
              ? false
              : null;
      if (approved === null) {
        throw new Error("approved must be boolean true or false");
      }
      const comment = String(params.comment ?? "").trim();
      if (bountyID < 1) throw new Error("bountyID must be >= 1");
      if (milestoneIdx < 0) throw new Error("milestoneIdx must be >= 0");
      if (!comment || comment.length > MAX_COMMENT_LEN) {
        throw new Error(`comment must be 1..${MAX_COMMENT_LEN} chars`);
      }
      args = [
        String(bountyID),
        String(milestoneIdx),
        approved ? "true" : "false",
        comment,
      ];
      keyPlaceholder = "<REVIEWER_KEY>";
      break;
    }

    case "ApproveMilestone": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      const milestoneIdx = parseStrictInt(params.milestoneIdx, "milestoneIdx");
      if (bountyID < 1) throw new Error("bountyID must be >= 1");
      if (milestoneIdx < 0) throw new Error("milestoneIdx must be >= 0");
      args = [String(bountyID), String(milestoneIdx)];
      keyPlaceholder = "<SPONSOR_KEY>";
      break;
    }

    case "OpenDispute": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      const milestoneIdx = parseStrictInt(params.milestoneIdx, "milestoneIdx");
      const reason = String(params.reason ?? "").trim();
      if (bountyID < 1) throw new Error("bountyID must be >= 1");
      if (milestoneIdx < 0) throw new Error("milestoneIdx must be >= 0");
      if (!reason || reason.length > MAX_COMMENT_LEN) {
        throw new Error(`reason must be 1..${MAX_COMMENT_LEN} chars`);
      }
      args = [String(bountyID), String(milestoneIdx), reason];
      keyPlaceholder = "<CALLER_KEY>";
      break;
    }

    case "ResolveDispute": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      const milestoneIdx = parseStrictInt(params.milestoneIdx, "milestoneIdx");
      const bps = parseStrictInt(
        params.contributorShareBps,
        "contributorShareBps",
      );
      const summary = String(params.summary ?? "").trim();
      if (bountyID < 1) throw new Error("bountyID must be >= 1");
      if (milestoneIdx < 0) throw new Error("milestoneIdx must be >= 0");
      if (bps < 0 || bps > MAX_BPS) {
        throw new Error(`contributorShareBps must be 0..${MAX_BPS}`);
      }
      if (!summary || summary.length > MAX_COMMENT_LEN) {
        throw new Error(`summary must be 1..${MAX_COMMENT_LEN} chars`);
      }
      args = [String(bountyID), String(milestoneIdx), String(bps), summary];
      keyPlaceholder = "<ARBITER_KEY>";
      break;
    }

    case "ClaimExpiredRefund": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      if (bountyID < 1) throw new Error("bountyID must be >= 1");
      args = [String(bountyID)];
      keyPlaceholder = "<SPONSOR_KEY>";
      break;
    }

    default:
      throw new Error(
        `Unsupported func "${func}". Valid: CreateBounty, SubmitMilestone, AddPeerReview, ApproveMilestone, OpenDispute, ResolveDispute, ClaimExpiredRefund`,
      );
  }

  const keyName =
    typeof input.keyName === "string" && input.keyName.trim()
      ? input.keyName.trim()
      : keyPlaceholder;

  const cmdLines = [
    `gnokey maketx call -pkgpath ${realmPath} \\`,
    `  -func ${func} \\`,
    ...args.map((a) => `  -args ${shellEscape(a)} \\`),
  ];
  if (send) {
    cmdLines.push(`  -send ${shellEscape(send)} \\`);
  }
  cmdLines.push(
    `  -gas-fee ${gasFeeUgnot}ugnot -gas-wanted ${gasWanted} \\`,
    `  -broadcast -chainid ${chainId} -remote ${normalizeRemoteUrl(rpcUrl)} ${keyName}`,
  );

  return {
    func,
    pkg_path: realmPath,
    chain_id: chainId,
    rpc_url: rpcUrl,
    send,
    total_ugnot: totalUgnot,
    args,
    adena_payload: {
      messages: [
        {
          type: "/vm.m_call",
          value: {
            caller,
            send,
            pkg_path: realmPath,
            func,
            args,
          },
        },
      ],
      gasFee: gasFeeUgnot,
      gasWanted,
      memo: `VeriBounty:${func}`,
    },
    gnokey_command: cmdLines.join("\n"),
  };
}

const TOOLS = [
  {
    name: "veribounty_get_stats",
    description:
      "Fetch live Gno.land Onyx-1 chain status and VeriBounty escrow protocol metrics (TVL, total paid, total refunded, bounty counts) via ABCI vm/qrender api/stats.json.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "veribounty_list_bounties",
    description:
      "List VeriBounty escrow bounties directly from Gno.land Onyx-1 via ABCI vm/qrender api/bounties.json, with optional status filter.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["ALL", "OPEN", "DISPUTED", "COMPLETED", "REFUNDED"],
          description: "Optional status filter (defaults to ALL).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "veribounty_get_bounty",
    description:
      "Fetch full milestone details, SHA-256 commitments, peer review audit trail, and settlement payouts for a single VeriBounty bounty ID via ABCI vm/qrender api/bounty/<id>.json.",
    inputSchema: {
      type: "object",
      properties: {
        bounty_id: {
          type: "integer",
          minimum: 1,
          description: "Positive integer bounty ID.",
        },
      },
      required: ["bounty_id"],
      additionalProperties: false,
    },
  },
  {
    name: "veribounty_verify_sha256",
    description:
      "Compute SHA-256 of raw text or a public https:// deliverable URL and verify it against an expected SHA-256 digest or an on-chain milestone commitment.",
    inputSchema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description: "Raw UTF-8 text content to hash.",
        },
        url: {
          type: "string",
          description: "Public https:// URL of deliverable artifact to fetch and hash.",
        },
        expected_sha256: {
          type: "string",
          description: "Optional 64-hex SHA-256 commitment to compare against.",
        },
        bounty_id: {
          type: "integer",
          minimum: 1,
          description: "Optional on-chain bounty ID to look up expected deliverable_sha256.",
        },
        milestone_idx: {
          type: "integer",
          minimum: 0,
          description: "Optional 0-based milestone index (used with bounty_id).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "veribounty_build_tx_command",
    description:
      "Validate inputs and generate both an Adena Wallet DoContract payload and a copy-pasteable gnokey maketx call command for any of the 7 VeriBounty realm functions.",
    inputSchema: {
      type: "object",
      properties: {
        func: {
          type: "string",
          enum: [
            "CreateBounty",
            "SubmitMilestone",
            "AddPeerReview",
            "ApproveMilestone",
            "OpenDispute",
            "ResolveDispute",
            "ClaimExpiredRefund",
          ],
          description: "Target VeriBounty realm function name.",
        },
        params: {
          type: "object",
          description: "Function-specific arguments matching veribounty.gno.",
        },
        caller: {
          type: "string",
          description: "Optional g1... caller address for Adena payload.",
        },
        keyName: {
          type: "string",
          description: "Optional local gnokey key name.",
        },
      },
      required: ["func", "params"],
      additionalProperties: false,
    },
  },
];

async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  try {
    switch (name) {
      case "veribounty_get_stats": {
        const [chain, stats] = await Promise.all([
          fetchChainStatus(),
          queryRenderJson<Record<string, unknown>>("api/stats.json"),
        ]);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  deployed: stats.deployed,
                  ok: stats.ok,
                  chain,
                  stats: stats.data,
                  error: stats.ok ? undefined : stats.error,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      case "veribounty_list_bounties": {
        const statusFilter =
          typeof args.status === "string"
            ? args.status.trim().toUpperCase()
            : "ALL";
        const res = await queryRenderJson<Array<Record<string, unknown>>>(
          "api/bounties.json",
        );
        let bounties = res.data ?? [];
        if (
          statusFilter !== "ALL" &&
          ["OPEN", "DISPUTED", "COMPLETED", "REFUNDED"].includes(statusFilter)
        ) {
          bounties = bounties.filter((b) => b.status === statusFilter);
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  deployed: res.deployed,
                  ok: res.ok,
                  chain_height: res.chain_height,
                  count: bounties.length,
                  bounties,
                  error: res.ok ? undefined : res.error,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      case "veribounty_get_bounty": {
        const bountyId = parseStrictInt(args.bounty_id, "bounty_id");
        if (bountyId < 1) {
          throw new Error("bounty_id must be >= 1");
        }
        const res = await queryRenderJson<Record<string, unknown>>(
          `api/bounty/${bountyId}.json`,
        );
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  deployed: res.deployed,
                  ok: res.ok,
                  chain_height: res.chain_height,
                  bounty: res.data,
                  error: res.ok ? undefined : res.error,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      case "veribounty_verify_sha256": {
        let text = typeof args.text === "string" ? args.text : undefined;
        let url =
          typeof args.url === "string" && args.url.trim()
            ? args.url.trim()
            : undefined;
        let expected =
          typeof args.expected_sha256 === "string" && args.expected_sha256.trim()
            ? args.expected_sha256.trim()
            : undefined;
        let onChainRef: Record<string, unknown> | undefined;

        if (args.bounty_id !== undefined && args.milestone_idx !== undefined) {
          const bId = parseStrictInt(args.bounty_id, "bounty_id");
          const mIdx = parseStrictInt(args.milestone_idx, "milestone_idx");
          const bRes = await queryRenderJson<Record<string, unknown>>(
            `api/bounty/${bId}.json`,
          );
          if (!bRes.ok || !bRes.data) {
            throw new Error(
              bRes.error || `Unable to fetch on-chain bounty #${bId}`,
            );
          }
          const milestones = Array.isArray(bRes.data.milestones)
            ? (bRes.data.milestones as Array<Record<string, unknown>>)
            : [];
          const ms = milestones.find((m) => m.index === mIdx);
          if (!ms) {
            throw new Error(`Milestone #${mIdx} not found on bounty #${bId}`);
          }
          onChainRef = {
            bounty_id: bId,
            milestone_idx: mIdx,
            milestone_title: ms.title,
            deliverable_url: ms.deliverable_url,
            deliverable_sha256: ms.deliverable_sha256,
            status: ms.status,
          };
          if (!expected && typeof ms.deliverable_sha256 === "string" && ms.deliverable_sha256) {
            expected = ms.deliverable_sha256;
          }
          if (!text && !url && typeof ms.deliverable_url === "string" && ms.deliverable_url) {
            url = ms.deliverable_url;
          }
        }

        if (expected && !isValidSha256Hex(expected)) {
          throw new Error("expected_sha256 must be a valid 64-hex SHA-256 digest");
        }
        const expectedNorm = expected ? expected.toLowerCase() : null;

        if (text !== undefined && text.length > 0 && !url) {
          const buf = Buffer.from(text, "utf8");
          const computed = createHash("sha256").update(buf).digest("hex");
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    mode: "text",
                    byte_length: buf.byteLength,
                    computed_sha256: computed,
                    expected_sha256: expectedNorm,
                    matched:
                      expectedNorm !== null ? computed === expectedNorm : null,
                    on_chain_reference: onChainRef,
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        }

        if (!url) {
          throw new Error(
            "Provide either 'text', 'url', or on-chain ('bounty_id' + 'milestone_idx') with a deliverable URL.",
          );
        }

        await assertPublicHttps(url);
        const res = await fetchWithTimeout(url, { method: "GET" }, 10_000);
        if (!res.ok) {
          throw new Error(`Deliverable URL returned HTTP ${res.status}`);
        }
        const arr = new Uint8Array(await res.arrayBuffer());
        if (arr.byteLength > MAX_FETCH_BYTES) {
          throw new Error(`Deliverable exceeds ${MAX_FETCH_BYTES} byte limit`);
        }
        const computed = createHash("sha256").update(arr).digest("hex");
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  mode: "url",
                  source_url: res.url || url,
                  content_type:
                    res.headers.get("content-type") || "application/octet-stream",
                  byte_length: arr.byteLength,
                  computed_sha256: computed,
                  expected_sha256: expectedNorm,
                  matched:
                    expectedNorm !== null ? computed === expectedNorm : null,
                  on_chain_reference: onChainRef,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      case "veribounty_build_tx_command": {
        const built = buildTxPayload(args);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(built, null, 2),
            },
          ],
        };
      }

      default:
        return {
          isError: true,
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
        };
    }
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: err instanceof Error ? err.message : String(err),
        },
      ],
    };
  }
}

async function handleJsonRpc(
  req: JsonRpcRequest,
): Promise<JsonRpcResponse | null> {
  const hasId = req.id !== undefined;
  const id = req.id ?? null;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
    };
  }

  // Notifications have no id and expect no reply
  if (!hasId || req.method.startsWith("notifications/")) {
    return null;
  }

  switch (req.method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: {},
          },
          serverInfo: SERVER_INFO,
        },
      };

    case "ping":
      return {
        jsonrpc: "2.0",
        id,
        result: {},
      };

    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: TOOLS,
        },
      };

    case "tools/call": {
      const params = req.params ?? {};
      const toolName =
        typeof params.name === "string" ? params.name : "";
      const toolArgs =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};
      if (!toolName) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Missing params.name for tools/call" },
        };
      }
      const result = await handleToolCall(toolName, toolArgs);
      return {
        jsonrpc: "2.0",
        id,
        result,
      };
    }

    default:
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      };
  }
}

function writeMessage(msg: JsonRpcResponse): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function startStdioServer(): void {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      writeMessage({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON" },
      });
      return;
    }

    handleJsonRpc(parsed)
      .then((response) => {
        if (response !== null) {
          writeMessage(response);
        }
      })
      .catch((err) => {
        if (parsed.id !== undefined) {
          writeMessage({
            jsonrpc: "2.0",
            id: parsed.id ?? null,
            error: {
              code: -32603,
              message: err instanceof Error ? err.message : "Internal error",
            },
          });
        }
      });
  });
}

startStdioServer();
