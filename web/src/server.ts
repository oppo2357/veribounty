import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_CHAIN_ID,
  DEFAULT_REALM_PATH,
  DEFAULT_RPC_URL,
  GnoRpcClient,
} from "./gnoRpc.js";
import {
  HashVerifyError,
  verifyDeliverableHash,
  type VerifyHashOptions,
} from "./hashVerifier.js";
import { buildTransaction, TxValidationError } from "./txBuilder.js";
import type {
  AppConfig,
  HashVerifyRequest,
  TxBuilderRequest,
} from "./types.js";

const MAX_JSON_BODY_BYTES = 256 * 1024;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

export interface CreateServerOptions {
  config?: Partial<AppConfig>;
  rpcClient?: GnoRpcClient;
  publicDir?: string;
  hashVerifyOptions?: VerifyHashOptions;
}

export function loadConfigFromEnv(): AppConfig {
  const portRaw = process.env.PORT || "8080";
  const portParsed = Number.parseInt(portRaw, 10);
  const port =
    Number.isInteger(portParsed) && portParsed > 0 && portParsed <= 65535
      ? portParsed
      : 8080;

  return {
    rpcUrl: (process.env.GNO_RPC_URL || DEFAULT_RPC_URL).trim(),
    chainId: (process.env.GNO_CHAIN_ID || DEFAULT_CHAIN_ID).trim(),
    realmPath: (process.env.VERIBOUNTY_REALM_PATH || DEFAULT_REALM_PATH).trim(),
    port,
  };
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body, "utf8"),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new Error("Request body exceeds 256 KiB limit");
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {} as T;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error("Malformed JSON request body");
  }
}

function resolveDefaultPublicDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Works both from src/ (dev) and dist/src/ (compiled build)
  if (here.endsWith(path.join("dist", "src"))) {
    return path.resolve(here, "..", "..", "public");
  }
  return path.resolve(here, "..", "public");
}

async function serveStaticFile(
  reqPath: string,
  publicDir: string,
  res: http.ServerResponse,
): Promise<boolean> {
  let cleanPath = reqPath;
  if (cleanPath === "/" || cleanPath === "") {
    cleanPath = "/index.html";
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(cleanPath);
  } catch {
    sendJson(res, 400, { error: "Invalid URL encoding" });
    return true;
  }

  const resolvedRoot = path.resolve(publicDir);
  const candidate = path.resolve(resolvedRoot, `.${decodedPath}`);

  if (
    candidate !== resolvedRoot &&
    !candidate.startsWith(resolvedRoot + path.sep)
  ) {
    sendJson(res, 403, { error: "Forbidden path" });
    return true;
  }

  try {
    const info = await stat(candidate);
    if (!info.isFile()) {
      return false;
    }
    const content = await readFile(candidate);
    const ext = path.extname(candidate).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";

    res.writeHead(200, {
      "Content-Type": mime,
      "Content-Length": content.byteLength,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300",
    });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

export function createAppServer(options: CreateServerOptions = {}): http.Server {
  const envCfg = loadConfigFromEnv();
  const config: AppConfig = {
    rpcUrl: options.config?.rpcUrl ?? envCfg.rpcUrl,
    chainId: options.config?.chainId ?? envCfg.chainId,
    realmPath: options.config?.realmPath ?? envCfg.realmPath,
    port: options.config?.port ?? envCfg.port,
  };

  const rpc =
    options.rpcClient ??
    new GnoRpcClient({
      rpcUrl: config.rpcUrl,
      chainId: config.chainId,
      realmPath: config.realmPath,
    });

  const publicDir = options.publicDir ?? resolveDefaultPublicDir();
  const hashVerifyOptions = options.hashVerifyOptions ?? {};

  const server = http.createServer(async (req, res) => {
    const method = (req.method || "GET").toUpperCase();
    const rawUrl = req.url || "/";
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, "http://localhost");
    } catch {
      sendJson(res, 400, { error: "Malformed request URL" });
      return;
    }

    const pathname = parsedUrl.pathname;

    // Handle CORS preflight cleanly for API routes
    if (method === "OPTIONS" && pathname.startsWith("/api/")) {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    try {
      // GET /api/health
      if (method === "GET" && pathname === "/api/health") {
        const chain = await rpc.getChainStatus();
        sendJson(res, 200, {
          status: "ok",
          service: "veribounty-web",
          chain,
          config: {
            rpc_url: rpc.rpcUrl,
            chain_id: rpc.chainId,
            realm_path: rpc.realmPath,
            gnoweb_url: rpc.gnowebUrl,
          },
        });
        return;
      }

      // GET /api/stats
      if (method === "GET" && pathname === "/api/stats") {
        const [chain, statsRes] = await Promise.all([
          rpc.getChainStatus(),
          rpc.getStats(),
        ]);
        sendJson(res, 200, {
          ok: statsRes.ok,
          deployed: statsRes.deployed,
          chain,
          stats: statsRes.data,
          error: statsRes.ok ? undefined : statsRes.error,
        });
        return;
      }

      // GET /api/bounties
      if (method === "GET" && pathname === "/api/bounties") {
        const statusFilter = (
          parsedUrl.searchParams.get("status") || ""
        )
          .trim()
          .toUpperCase();
        const bountiesRes = await rpc.getBounties();
        let list = bountiesRes.data ?? [];
        if (
          statusFilter &&
          statusFilter !== "ALL" &&
          ["OPEN", "DISPUTED", "COMPLETED", "REFUNDED"].includes(statusFilter)
        ) {
          list = list.filter((b) => b.status === statusFilter);
        }
        sendJson(res, 200, {
          ok: bountiesRes.ok,
          deployed: bountiesRes.deployed,
          chain_height: bountiesRes.chain_height,
          bounties: list,
          error: bountiesRes.ok ? undefined : bountiesRes.error,
        });
        return;
      }

      // GET /api/bounties/:id
      const bountyMatch = /^\/api\/bounties\/([^/]+)$/.exec(pathname);
      if (method === "GET" && bountyMatch) {
        const idStr = bountyMatch[1];
        if (!/^\d+$/.test(idStr)) {
          sendJson(res, 400, { error: "bounty id must be a positive integer" });
          return;
        }
        const id = Number.parseInt(idStr, 10);
        if (id < 1) {
          sendJson(res, 400, { error: "bounty id must be >= 1" });
          return;
        }
        const bountyRes = await rpc.getBounty(id);
        if (!bountyRes.deployed) {
          sendJson(res, 200, {
            ok: false,
            deployed: false,
            chain_height: bountyRes.chain_height,
            bounty: null,
            error: bountyRes.error,
          });
          return;
        }
        if (!bountyRes.ok || !bountyRes.data) {
          const isNotFound = (bountyRes.error || "")
            .toLowerCase()
            .includes("not found");
          sendJson(res, isNotFound ? 404 : 502, {
            ok: false,
            deployed: true,
            chain_height: bountyRes.chain_height,
            bounty: null,
            error: bountyRes.error || "bounty not found",
          });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          deployed: true,
          chain_height: bountyRes.chain_height,
          bounty: bountyRes.data,
        });
        return;
      }

      // GET /api/leaderboard
      if (method === "GET" && pathname === "/api/leaderboard") {
        const lbRes = await rpc.getLeaderboard();
        sendJson(res, 200, {
          ok: lbRes.ok,
          deployed: lbRes.deployed,
          chain_height: lbRes.chain_height,
          leaderboard: lbRes.data ?? [],
          error: lbRes.ok ? undefined : lbRes.error,
        });
        return;
      }

      // POST /api/hash-verify
      if (method === "POST" && pathname === "/api/hash-verify") {
        const body = await readJsonBody<HashVerifyRequest>(req);
        const verifyReq: HashVerifyRequest = { ...body };
        let onChainRef:
          | {
              bounty_id: number;
              milestone_idx: number;
              milestone_title: string;
              deliverable_url: string;
              deliverable_sha256: string;
              status:
                | "OPEN"
                | "SUBMITTED"
                | "DISPUTED"
                | "PAID"
                | "RESOLVED"
                | "REFUNDED";
            }
          | undefined;

        if (
          body.bountyId !== undefined &&
          body.milestoneIdx !== undefined &&
          Number.isInteger(Number(body.bountyId)) &&
          Number.isInteger(Number(body.milestoneIdx))
        ) {
          const bId = Number(body.bountyId);
          const msIdx = Number(body.milestoneIdx);
          const bountyRes = await rpc.getBounty(bId);
          if (!bountyRes.ok || !bountyRes.data) {
            sendJson(res, 404, {
              error:
                bountyRes.error ||
                `Could not load on-chain bounty #${bId} for SHA-256 reference`,
            });
            return;
          }
          const ms = bountyRes.data.milestones.find((m) => m.index === msIdx);
          if (!ms) {
            sendJson(res, 404, {
              error: `Milestone #${msIdx} not found on bounty #${bId}`,
            });
            return;
          }
          onChainRef = {
            bounty_id: bId,
            milestone_idx: ms.index,
            milestone_title: ms.title,
            deliverable_url: ms.deliverable_url,
            deliverable_sha256: ms.deliverable_sha256,
            status: ms.status,
          };
          if (!verifyReq.expectedSha256 && ms.deliverable_sha256) {
            verifyReq.expectedSha256 = ms.deliverable_sha256;
          }
          if (!verifyReq.text && !verifyReq.url && ms.deliverable_url) {
            verifyReq.url = ms.deliverable_url;
          }
        }

        const result = await verifyDeliverableHash(
          verifyReq,
          hashVerifyOptions,
        );
        if (onChainRef) {
          result.on_chain_reference = onChainRef;
        }
        sendJson(res, 200, result);
        return;
      }

      // POST /api/tx-builder
      if (method === "POST" && pathname === "/api/tx-builder") {
        const body = await readJsonBody<TxBuilderRequest>(req);
        const built = buildTransaction(body, {
          realmPath: rpc.realmPath,
          chainId: rpc.chainId,
          rpcUrl: rpc.rpcUrl,
        });
        sendJson(res, 200, built);
        return;
      }

      // Unknown API route
      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
        return;
      }

      // Serve static frontend files
      if (method === "GET" || method === "HEAD") {
        const served = await serveStaticFile(pathname, publicDir, res);
        if (served) {
          return;
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof TxValidationError) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      if (err instanceof HashVerifyError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : "Internal error";
      const isBadRequest =
        message.includes("Malformed JSON") ||
        message.includes("Request body exceeds");
      sendJson(res, isBadRequest ? 400 : 500, { error: message });
    }
  });

  return server;
}
