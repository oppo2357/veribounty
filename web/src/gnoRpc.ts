import type {
  Bounty,
  ChainStatus,
  LeaderboardEntry,
  RealmQueryResult,
  StatsPayload,
} from "./types.js";

export const DEFAULT_RPC_URL = "https://rpc.onyx.testnets.gno.land";
export const DEFAULT_CHAIN_ID = "onyx-1";
export const DEFAULT_REALM_PATH = "gno.land/r/g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p/veribounty";

export interface GnoRpcClientOptions {
  rpcUrl?: string;
  chainId?: string;
  realmPath?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface DecodedAbciResponse {
  ok: boolean;
  deployed: boolean;
  text: string | null;
  height: number | null;
  error?: string;
}

export function normalizeRealmPath(realmPath: string): string {
  return realmPath.trim().replace(/^\/+/, "").replace(/\/+$/, "");
}

export function buildGnowebUrl(
  rpcUrl: string,
  realmPath: string,
  subpath?: string,
): string {
  const normalized = normalizeRealmPath(realmPath);
  const webPath = normalized.startsWith("gno.land/")
    ? normalized.slice("gno.land/".length)
    : normalized;

  let baseOrigin = "https://onyx.testnets.gno.land";
  try {
    const parsed = new URL(rpcUrl);
    if (parsed.hostname.startsWith("rpc.")) {
      baseOrigin = `${parsed.protocol}//${parsed.hostname.slice(4)}`;
    }
  } catch {
    // Keep default onyx.testnets.gno.land
  }

  const cleanSubpath = (subpath ?? "").replace(/^\/+/, "");
  if (cleanSubpath.length > 0) {
    return `${baseOrigin}/${webPath}:${cleanSubpath}`;
  }
  return `${baseOrigin}/${webPath}`;
}

export function encodeRenderQueryData(
  realmPath: string,
  renderSubpath: string,
): string {
  const cleanRealm = normalizeRealmPath(realmPath);
  const cleanSubpath = renderSubpath.trim().replace(/^\/+/, "");
  const payload = `${cleanRealm}:${cleanSubpath}`;
  return Buffer.from(payload, "utf8").toString("base64");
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

export function decodeAbciQueryResponse(body: unknown): DecodedAbciResponse {
  if (!body || typeof body !== "object") {
    return {
      ok: false,
      deployed: false,
      text: null,
      height: null,
      error: "Invalid JSON-RPC response payload",
    };
  }

  const root = body as Record<string, unknown>;
  if (root.error && typeof root.error === "object") {
    const rpcErr = root.error as Record<string, unknown>;
    const msg =
      typeof rpcErr.message === "string"
        ? rpcErr.message
        : JSON.stringify(rpcErr);
    return {
      ok: false,
      deployed: false,
      text: null,
      height: null,
      error: `RPC error: ${msg}`,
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
      error: "Missing ABCI response object",
    };
  }

  // Gno.land TM2 format: result.response.ResponseBase.{Data, Error, Log}, Height
  const responseBase = response.ResponseBase as
    | Record<string, unknown>
    | undefined;
  if (responseBase) {
    const rawHeight = response.Height ?? response.height;
    const height =
      rawHeight !== undefined && rawHeight !== null
        ? Number.parseInt(String(rawHeight), 10)
        : null;
    const safeHeight = Number.isFinite(height) ? height : null;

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
          height: safeHeight,
          error: `Realm not yet deployed on-chain (${errType})`,
        };
      }
      return {
        ok: false,
        deployed: true,
        text: null,
        height: safeHeight,
        error: logText || `ABCI error: ${errType}`,
      };
    }

    const dataB64 = responseBase.Data;
    if (typeof dataB64 !== "string" || dataB64.length === 0) {
      return {
        ok: false,
        deployed: true,
        text: null,
        height: safeHeight,
        error: "Empty ABCI response data",
      };
    }

    const text = Buffer.from(dataB64, "base64").toString("utf8");
    return {
      ok: true,
      deployed: true,
      text,
      height: safeHeight,
    };
  }

  // Standard Tendermint/CometBFT fallback: result.response.{value, code, log, height}
  const rawHeight = response.height ?? response.Height;
  const parsedHeight =
    rawHeight !== undefined && rawHeight !== null
      ? Number.parseInt(String(rawHeight), 10)
      : null;
  const safeHeight = Number.isFinite(parsedHeight) ? parsedHeight : null;

  const code = typeof response.code === "number" ? response.code : 0;
  const logText = typeof response.log === "string" ? response.log : "";
  if (code !== 0) {
    const undeployed = isUndeployedError(logText, "");
    return {
      ok: false,
      deployed: !undeployed,
      text: null,
      height: safeHeight,
      error: logText || `ABCI query failed with code ${code}`,
    };
  }

  const valB64 = response.value;
  if (typeof valB64 !== "string" || valB64.length === 0) {
    return {
      ok: false,
      deployed: true,
      text: null,
      height: safeHeight,
      error: "Empty ABCI response value",
    };
  }

  return {
    ok: true,
    deployed: true,
    text: Buffer.from(valB64, "base64").toString("utf8"),
    height: safeHeight,
  };
}

export class GnoRpcClient {
  public readonly rpcUrl: string;
  public readonly chainId: string;
  public readonly realmPath: string;
  public readonly gnowebUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GnoRpcClientOptions = {}) {
    this.rpcUrl = (options.rpcUrl || DEFAULT_RPC_URL).replace(/\/+$/, "");
    this.chainId = options.chainId || DEFAULT_CHAIN_ID;
    this.realmPath = normalizeRealmPath(
      options.realmPath || DEFAULT_REALM_PATH,
    );
    this.gnowebUrl = buildGnowebUrl(this.rpcUrl, this.realmPath);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async fetchWithTimeout(
    url: string,
    init?: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async getChainStatus(): Promise<ChainStatus> {
    try {
      const res = await this.fetchWithTimeout(`${this.rpcUrl}/status`, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        return {
          connected: false,
          rpc_url: this.rpcUrl,
          chain_id: this.chainId,
          network: null,
          latest_block_height: null,
          latest_block_time: null,
          realm_path: this.realmPath,
          gnoweb_url: this.gnowebUrl,
          error: `RPC /status returned HTTP ${res.status}`,
        };
      }

      const json = (await res.json()) as Record<string, unknown>;
      const result = json.result as Record<string, unknown> | undefined;
      const nodeInfo = result?.node_info as Record<string, unknown> | undefined;
      const syncInfo = result?.sync_info as Record<string, unknown> | undefined;

      const network =
        typeof nodeInfo?.network === "string" ? nodeInfo.network : null;
      const rawHeight = syncInfo?.latest_block_height;
      const parsedHeight =
        rawHeight !== undefined && rawHeight !== null
          ? Number.parseInt(String(rawHeight), 10)
          : null;
      const latestBlockTime =
        typeof syncInfo?.latest_block_time === "string"
          ? syncInfo.latest_block_time
          : null;

      return {
        connected: true,
        rpc_url: this.rpcUrl,
        chain_id: this.chainId,
        network,
        latest_block_height: Number.isFinite(parsedHeight) ? parsedHeight : null,
        latest_block_time: latestBlockTime,
        realm_path: this.realmPath,
        gnoweb_url: this.gnowebUrl,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        connected: false,
        rpc_url: this.rpcUrl,
        chain_id: this.chainId,
        network: null,
        latest_block_height: null,
        latest_block_time: null,
        realm_path: this.realmPath,
        gnoweb_url: this.gnowebUrl,
        error: `Unable to reach ${this.rpcUrl}/status: ${message}`,
      };
    }
  }

  async queryRenderRaw(renderSubpath: string): Promise<DecodedAbciResponse> {
    const dataB64 = encodeRenderQueryData(this.realmPath, renderSubpath);
    try {
      const res = await this.fetchWithTimeout(this.rpcUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "abci_query",
          params: {
            path: "vm/qrender",
            data: dataB64,
          },
        }),
      });

      if (!res.ok) {
        return {
          ok: false,
          deployed: false,
          text: null,
          height: null,
          error: `RPC abci_query returned HTTP ${res.status}`,
        };
      }

      const body = (await res.json()) as unknown;
      return decodeAbciQueryResponse(body);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        deployed: false,
        text: null,
        height: null,
        error: `ABCI query network error: ${message}`,
      };
    }
  }

  async queryRenderJson<T>(renderSubpath: string): Promise<RealmQueryResult<T>> {
    const raw = await this.queryRenderRaw(renderSubpath);
    if (!raw.ok || raw.text === null) {
      return {
        ok: false,
        deployed: raw.deployed,
        data: null,
        chain_height: raw.height,
        error: raw.error,
      };
    }

    try {
      const parsed = JSON.parse(raw.text) as unknown;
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
          chain_height: raw.height,
          error: String((parsed as Record<string, unknown>).error),
        };
      }
      return {
        ok: true,
        deployed: true,
        data: parsed as T,
        chain_height: raw.height,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        deployed: true,
        data: null,
        chain_height: raw.height,
        error: `Realm Render("${renderSubpath}") returned non-JSON: ${message}`,
      };
    }
  }

  async getStats(): Promise<RealmQueryResult<StatsPayload>> {
    return this.queryRenderJson<StatsPayload>("api/stats.json");
  }

  async getBounties(): Promise<RealmQueryResult<Bounty[]>> {
    return this.queryRenderJson<Bounty[]>("api/bounties.json");
  }

  async getBounty(id: number): Promise<RealmQueryResult<Bounty>> {
    if (!Number.isInteger(id) || id < 1) {
      return {
        ok: false,
        deployed: true,
        data: null,
        chain_height: null,
        error: "bounty id must be a positive integer",
      };
    }
    return this.queryRenderJson<Bounty>(`api/bounty/${id}.json`);
  }

  async getLeaderboard(): Promise<RealmQueryResult<LeaderboardEntry[]>> {
    return this.queryRenderJson<LeaderboardEntry[]>("api/leaderboard.json");
  }
}
