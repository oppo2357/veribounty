import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { HashVerifyRequest, HashVerifyResult } from "./types.js";
import { isValidHttpsUrl, isValidSha256Hex } from "./txBuilder.js";

const MAX_FETCH_BYTES = 10 * 1024 * 1024; // 10 MiB cap for artifact hashing
const FETCH_TIMEOUT_MS = 10_000;

export class HashVerifyError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "HashVerifyError";
    this.statusCode = statusCode;
  }
}

export function sha256Buffer(buf: Buffer | Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

function isPrivateIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    return isPrivateIpv4(ip);
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA
    if (lower.startsWith("fe80")) return true; // link-local
    if (lower.startsWith("::ffff:")) {
      return isPrivateIpv4(lower.slice("::ffff:".length));
    }
    return false;
  }
  return true;
}

async function assertPublicHttpsTarget(rawUrl: string): Promise<URL> {
  if (!isValidHttpsUrl(rawUrl)) {
    throw new HashVerifyError(
      "URL must be a valid public https:// deliverable URL",
      400,
    );
  }
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();

  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    throw new HashVerifyError(
      "Private or local hostnames are blocked for URL hashing",
      400,
    );
  }

  if (isIP(host) !== 0) {
    if (isPrivateIp(host)) {
      throw new HashVerifyError(
        "Private IP addresses are blocked for URL hashing",
        400,
      );
    }
    return parsed;
  }

  try {
    const resolved = await lookup(host, { all: true });
    if (resolved.length === 0) {
      throw new HashVerifyError("Unable to resolve deliverable hostname", 400);
    }
    for (const entry of resolved) {
      if (isPrivateIp(entry.address)) {
        throw new HashVerifyError(
          "Deliverable URL resolves to a private network address and is blocked",
          400,
        );
      }
    }
  } catch (err) {
    if (err instanceof HashVerifyError) throw err;
    throw new HashVerifyError(
      `DNS lookup failed for ${host}: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }

  return parsed;
}

export interface VerifyHashOptions {
  fetchImpl?: typeof fetch;
  allowAnyUrlForTests?: boolean;
}

export async function verifyDeliverableHash(
  req: HashVerifyRequest,
  options: VerifyHashOptions = {},
): Promise<HashVerifyResult> {
  const expectedRaw =
    typeof req.expectedSha256 === "string" ? req.expectedSha256.trim() : "";
  let expectedNormalized: string | null = null;
  if (expectedRaw.length > 0) {
    if (!isValidSha256Hex(expectedRaw)) {
      throw new HashVerifyError(
        "expectedSha256 must be a valid 64-character hexadecimal SHA-256 digest",
        400,
      );
    }
    expectedNormalized = expectedRaw.toLowerCase();
  }

  const hasText = typeof req.text === "string" && req.text.length > 0;
  const hasUrl = typeof req.url === "string" && req.url.trim().length > 0;

  if (!hasText && !hasUrl) {
    throw new HashVerifyError(
      "Provide either 'text' or a public 'url' to compute SHA-256",
      400,
    );
  }

  if (hasText && !hasUrl) {
    const buf = Buffer.from(req.text as string, "utf8");
    const computed = sha256Buffer(buf);
    return {
      mode: "text",
      byte_length: buf.byteLength,
      computed_sha256: computed,
      expected_sha256: expectedNormalized,
      matched:
        expectedNormalized !== null ? computed === expectedNormalized : null,
    };
  }

  const targetUrl = (req.url as string).trim();
  if (!options.allowAnyUrlForTests) {
    await assertPublicHttpsTarget(targetUrl);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetchImpl(targetUrl, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": "VeriBounty-HashVerifier/1.0 (+https://veribounty.gno.land)",
      },
    });

    if (!res.ok) {
      throw new HashVerifyError(
        `Deliverable URL responded with HTTP ${res.status}`,
        502,
      );
    }

    if (!options.allowAnyUrlForTests && res.url && res.url !== targetUrl) {
      await assertPublicHttpsTarget(res.url);
    }

    const contentLengthHeader = res.headers.get("content-length");
    if (contentLengthHeader) {
      const declaredSize = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredSize) && declaredSize > MAX_FETCH_BYTES) {
        throw new HashVerifyError(
          `Deliverable exceeds maximum verification size (${MAX_FETCH_BYTES} bytes)`,
          413,
        );
      }
    }

    const hash = createHash("sha256");
    let totalBytes = 0;

    if (res.body) {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > MAX_FETCH_BYTES) {
            reader.cancel().catch(() => {});
            throw new HashVerifyError(
              `Deliverable exceeds maximum verification size (${MAX_FETCH_BYTES} bytes)`,
              413,
            );
          }
          hash.update(value);
        }
      }
    } else {
      const arr = new Uint8Array(await res.arrayBuffer());
      totalBytes = arr.byteLength;
      if (totalBytes > MAX_FETCH_BYTES) {
        throw new HashVerifyError(
          `Deliverable exceeds maximum verification size (${MAX_FETCH_BYTES} bytes)`,
          413,
        );
      }
      hash.update(arr);
    }

    const computed = hash.digest("hex");
    return {
      mode: "url",
      source_url: res.url || targetUrl,
      content_type: res.headers.get("content-type") || "application/octet-stream",
      byte_length: totalBytes,
      computed_sha256: computed,
      expected_sha256: expectedNormalized,
      matched:
        expectedNormalized !== null ? computed === expectedNormalized : null,
    };
  } catch (err) {
    if (err instanceof HashVerifyError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new HashVerifyError(`Failed to fetch deliverable URL: ${msg}`, 502);
  } finally {
    clearTimeout(timer);
  }
}
