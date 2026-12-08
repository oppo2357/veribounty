import type {
  AdenaDoContractPayload,
  CreateBountyMilestoneInput,
  TxBuilderRequest,
  TxBuilderResult,
  TxFunctionName,
} from "./types.js";
import {
  DEFAULT_CHAIN_ID,
  DEFAULT_REALM_PATH,
  DEFAULT_RPC_URL,
  normalizeRealmPath,
} from "./gnoRpc.js";

const MAX_BPS = 10000;
const MAX_MILESTONES_PER_BOUNTY = 20;
const MAX_TITLE_LEN = 160;
const MAX_DESCRIPTION_LEN = 4000;
const MAX_COMMENT_LEN = 1000;
const MAX_CATEGORY_LEN = 64;

const DEFAULT_GAS_FEE_UGNOT = 1_000_000;
const DEFAULT_GAS_WANTED = 5_000_000;

export class TxValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TxValidationError";
  }
}

export function isValidGnoAddress(addr: string): boolean {
  return /^g1[a-z0-9]{38}$/.test(addr.trim());
}

export function isValidHttpsUrl(url: string): boolean {
  if (!url.startsWith("https://")) {
    return false;
  }
  const rest = url.slice("https://".length);
  if (rest.length === 0) {
    return false;
  }
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return false;
    }
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function isValidSha256Hex(value: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(value.trim());
}

function parseStrictInt(value: unknown, fieldName: string): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new TxValidationError(`${fieldName} must be an integer`);
    }
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new TxValidationError(`${fieldName} must be an integer`);
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed)) {
      throw new TxValidationError(`${fieldName} is out of safe integer range`);
    }
    return parsed;
  }
  throw new TxValidationError(`${fieldName} is required and must be an integer`);
}

function parseStrictString(value: unknown, fieldName: string): string {
  if (typeof value !== "string") {
    throw new TxValidationError(`${fieldName} must be a string`);
  }
  return value.trim();
}

function parseOptionalString(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value !== "string") {
    throw new TxValidationError("optional text field must be a string");
  }
  return value.trim();
}

function parseBool(value: unknown, fieldName: string): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  throw new TxValidationError(`${fieldName} must be a boolean (true or false)`);
}

function parseGasFeeUgnot(gasFee?: string): number {
  if (!gasFee) {
    return DEFAULT_GAS_FEE_UGNOT;
  }
  const match = /^(\d+)ugnot$/.exec(gasFee.trim());
  if (!match) {
    throw new TxValidationError('gasFee must be formatted like "1000000ugnot"');
  }
  const num = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new TxValidationError("gasFee must be positive");
  }
  return num;
}

function shellEscapeDoubleQuoted(value: string): string {
  // Double-quote escaping safe for bash/zsh/POSIX shells
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/`/g, "\\`")
    .replace(/\r?\n/g, "\\n");
  return `"${escaped}"`;
}

function normalizeRemoteUrl(rpcUrl: string): string {
  try {
    const u = new URL(rpcUrl);
    if (u.port) {
      return `${u.protocol}//${u.host}`;
    }
    const defaultPort = u.protocol === "https:" ? "443" : "80";
    return `${u.protocol}//${u.hostname}:${defaultPort}`;
  } catch {
    return rpcUrl;
  }
}

export interface TxBuilderContext {
  realmPath?: string;
  chainId?: string;
  rpcUrl?: string;
}

const VALID_FUNCS: ReadonlySet<string> = new Set<TxFunctionName>([
  "CreateBounty",
  "SubmitMilestone",
  "AddPeerReview",
  "ApproveMilestone",
  "OpenDispute",
  "ResolveDispute",
  "ClaimExpiredRefund",
]);

export function buildTransaction(
  request: TxBuilderRequest,
  context: TxBuilderContext = {},
): TxBuilderResult {
  if (!request || typeof request !== "object") {
    throw new TxValidationError("Request body must be a JSON object");
  }
  if (typeof request.func !== "string" || !VALID_FUNCS.has(request.func)) {
    throw new TxValidationError(
      `Unsupported realm function "${String(request.func)}". Expected one of: ${Array.from(VALID_FUNCS).join(", ")}`,
    );
  }
  const func = request.func as TxFunctionName;
  const params =
    request.params && typeof request.params === "object" ? request.params : {};

  const realmPath = normalizeRealmPath(
    context.realmPath || DEFAULT_REALM_PATH,
  );
  const chainId = (context.chainId || DEFAULT_CHAIN_ID).trim();
  const rpcUrl = (context.rpcUrl || DEFAULT_RPC_URL).trim();

  const caller =
    typeof request.caller === "string" ? request.caller.trim() : "";
  if (caller && !isValidGnoAddress(caller)) {
    throw new TxValidationError(
      "caller must be a valid Gno bech32 address (g1...)",
    );
  }

  const gasFeeUgnot = parseGasFeeUgnot(request.gasFee);
  const gasFeeStr = `${gasFeeUgnot}ugnot`;
  const gasWanted =
    request.gasWanted !== undefined
      ? parseStrictInt(request.gasWanted, "gasWanted")
      : DEFAULT_GAS_WANTED;
  if (gasWanted <= 0) {
    throw new TxValidationError("gasWanted must be positive");
  }

  let args: string[] = [];
  let send = "";
  let totalUgnot = 0;
  let defaultKeyPlaceholder = "<KEY_NAME>";
  const notes: string[] = [];

  switch (func) {
    case "CreateBounty": {
      const title = parseStrictString(params.title, "title");
      const description = parseStrictString(params.description, "description");
      const repoURL = parseOptionalString(params.repoURL);
      const category = parseStrictString(params.category, "category");
      const arbiter = parseStrictString(params.arbiter, "arbiter");
      const expiryBlocks = parseStrictInt(params.expiryBlocks, "expiryBlocks");

      if (title.length === 0 || title.length > MAX_TITLE_LEN) {
        throw new TxValidationError(
          `title must be 1..${MAX_TITLE_LEN} characters`,
        );
      }
      if (description.length === 0 || description.length > MAX_DESCRIPTION_LEN) {
        throw new TxValidationError(
          `description must be 1..${MAX_DESCRIPTION_LEN} characters`,
        );
      }
      if (category.length === 0 || category.length > MAX_CATEGORY_LEN) {
        throw new TxValidationError(
          `category must be 1..${MAX_CATEGORY_LEN} characters`,
        );
      }
      if (repoURL !== "" && !isValidHttpsUrl(repoURL)) {
        throw new TxValidationError("repoURL must be empty or a valid https:// URL");
      }
      if (!isValidGnoAddress(arbiter)) {
        throw new TxValidationError(
          "arbiter must be a valid Gno address (g1...)",
        );
      }
      if (caller && caller === arbiter) {
        throw new TxValidationError("arbiter cannot be the sponsor (caller)");
      }
      if (expiryBlocks <= 0) {
        throw new TxValidationError("expiryBlocks must be positive");
      }

      let titles: string[] = [];
      let amounts: number[] = [];

      if (Array.isArray(params.milestones) && params.milestones.length > 0) {
        const list = params.milestones as CreateBountyMilestoneInput[];
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          if (!item || typeof item !== "object") {
            throw new TxValidationError(`milestone[${i}] must be an object`);
          }
          const msTitle = parseStrictString(
            item.title,
            `milestones[${i}].title`,
          );
          if (msTitle.length === 0 || msTitle.length > MAX_TITLE_LEN) {
            throw new TxValidationError(
              `milestones[${i}].title must be 1..${MAX_TITLE_LEN} characters`,
            );
          }
          if (msTitle.includes("|")) {
            throw new TxValidationError(
              `milestones[${i}].title cannot contain the "|" delimiter`,
            );
          }
          const msAmt = parseStrictInt(
            item.amountUgnot,
            `milestones[${i}].amountUgnot`,
          );
          if (msAmt <= 0) {
            throw new TxValidationError(
              `milestones[${i}].amountUgnot must be a positive integer`,
            );
          }
          titles.push(msTitle);
          amounts.push(msAmt);
        }
      } else {
        const rawTitles = parseStrictString(
          params.milestoneTitles,
          "milestoneTitles",
        );
        const rawAmounts = parseStrictString(
          params.milestoneAmounts,
          "milestoneAmounts",
        );
        titles = rawTitles.split("|").map((s) => s.trim());
        const amtTokens = rawAmounts.split(",").map((s) => s.trim());
        if (titles.length === 0 || titles.length !== amtTokens.length) {
          throw new TxValidationError(
            "milestoneTitles (pipe-delimited) and milestoneAmounts (comma-delimited) must have matching lengths",
          );
        }
        for (let i = 0; i < titles.length; i++) {
          if (titles[i].length === 0 || titles[i].length > MAX_TITLE_LEN) {
            throw new TxValidationError(
              `milestone[${i}] title must be 1..${MAX_TITLE_LEN} characters`,
            );
          }
          const msAmt = parseStrictInt(
            amtTokens[i],
            `milestoneAmounts[${i}]`,
          );
          if (msAmt <= 0) {
            throw new TxValidationError(
              `milestoneAmounts[${i}] must be a positive integer`,
            );
          }
          amounts.push(msAmt);
        }
      }

      if (titles.length === 0 || titles.length > MAX_MILESTONES_PER_BOUNTY) {
        throw new TxValidationError(
          `milestones count must be 1..${MAX_MILESTONES_PER_BOUNTY}`,
        );
      }

      totalUgnot = amounts.reduce((acc, a) => acc + a, 0);
      if (!Number.isSafeInteger(totalUgnot) || totalUgnot <= 0) {
        throw new TxValidationError("total bounty ugnot must be a positive safe integer");
      }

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
      defaultKeyPlaceholder = "<SPONSOR_KEY>";
      notes.push(
        `Locks exact deposit ${send} (${(totalUgnot / 1_000_000).toFixed(6).replace(/\.?0+$/, "")} GNOT) across ${titles.length} milestone(s).`,
      );
      break;
    }

    case "SubmitMilestone": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      const milestoneIdx = parseStrictInt(params.milestoneIdx, "milestoneIdx");
      const deliverableURL = parseStrictString(
        params.deliverableURL,
        "deliverableURL",
      );
      const deliverableSHA256 = parseStrictString(
        params.deliverableSHA256,
        "deliverableSHA256",
      );
      const notesText = parseOptionalString(params.notes);

      if (bountyID < 1) {
        throw new TxValidationError("bountyID must be >= 1");
      }
      if (milestoneIdx < 0) {
        throw new TxValidationError("milestoneIdx must be >= 0");
      }
      if (!isValidHttpsUrl(deliverableURL)) {
        throw new TxValidationError(
          "deliverableURL must be a valid https:// URL",
        );
      }
      if (!isValidSha256Hex(deliverableSHA256)) {
        throw new TxValidationError(
          "deliverableSHA256 must be a valid 64-character hex SHA-256 digest",
        );
      }
      if (notesText.length > MAX_COMMENT_LEN) {
        throw new TxValidationError(
          `notes must be <= ${MAX_COMMENT_LEN} characters`,
        );
      }

      args = [
        String(bountyID),
        String(milestoneIdx),
        deliverableURL,
        deliverableSHA256.toLowerCase(),
        notesText,
      ];
      defaultKeyPlaceholder = "<CONTRIBUTOR_KEY>";
      notes.push(
        "Commits canonical lowercase SHA-256 digest on-chain; sponsor and arbiter cannot submit.",
      );
      break;
    }

    case "AddPeerReview": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      const milestoneIdx = parseStrictInt(params.milestoneIdx, "milestoneIdx");
      const approved = parseBool(params.approved, "approved");
      const comment = parseStrictString(params.comment, "comment");

      if (bountyID < 1) {
        throw new TxValidationError("bountyID must be >= 1");
      }
      if (milestoneIdx < 0) {
        throw new TxValidationError("milestoneIdx must be >= 0");
      }
      if (comment.length === 0 || comment.length > MAX_COMMENT_LEN) {
        throw new TxValidationError(
          `comment must be 1..${MAX_COMMENT_LEN} characters`,
        );
      }

      args = [
        String(bountyID),
        String(milestoneIdx),
        approved ? "true" : "false",
        comment,
      ];
      defaultKeyPlaceholder = "<REVIEWER_KEY>";
      notes.push(
        "Independent reviewer only (cannot be sponsor, contributor, or arbiter); one review per reviewer per milestone.",
      );
      break;
    }

    case "ApproveMilestone": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      const milestoneIdx = parseStrictInt(params.milestoneIdx, "milestoneIdx");
      if (bountyID < 1) {
        throw new TxValidationError("bountyID must be >= 1");
      }
      if (milestoneIdx < 0) {
        throw new TxValidationError("milestoneIdx must be >= 0");
      }

      args = [String(bountyID), String(milestoneIdx)];
      defaultKeyPlaceholder = "<SPONSOR_KEY>";
      notes.push(
        "Sponsor-only call: settles milestone and transfers escrowed ugnot directly to the contributor.",
      );
      break;
    }

    case "OpenDispute": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      const milestoneIdx = parseStrictInt(params.milestoneIdx, "milestoneIdx");
      const reason = parseStrictString(params.reason, "reason");
      if (bountyID < 1) {
        throw new TxValidationError("bountyID must be >= 1");
      }
      if (milestoneIdx < 0) {
        throw new TxValidationError("milestoneIdx must be >= 0");
      }
      if (reason.length === 0 || reason.length > MAX_COMMENT_LEN) {
        throw new TxValidationError(
          `reason must be 1..${MAX_COMMENT_LEN} characters`,
        );
      }

      args = [String(bountyID), String(milestoneIdx), reason];
      defaultKeyPlaceholder = "<CALLER_KEY>";
      notes.push(
        "Sponsor or milestone contributor only: freezes submitted milestone for arbiter basis-point resolution.",
      );
      break;
    }

    case "ResolveDispute": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      const milestoneIdx = parseStrictInt(params.milestoneIdx, "milestoneIdx");
      const bps = parseStrictInt(
        params.contributorShareBps,
        "contributorShareBps",
      );
      const summary = parseStrictString(params.summary, "summary");

      if (bountyID < 1) {
        throw new TxValidationError("bountyID must be >= 1");
      }
      if (milestoneIdx < 0) {
        throw new TxValidationError("milestoneIdx must be >= 0");
      }
      if (bps < 0 || bps > MAX_BPS) {
        throw new TxValidationError(
          `contributorShareBps must be between 0 and ${MAX_BPS}`,
        );
      }
      if (summary.length === 0 || summary.length > MAX_COMMENT_LEN) {
        throw new TxValidationError(
          `summary must be 1..${MAX_COMMENT_LEN} characters`,
        );
      }

      args = [String(bountyID), String(milestoneIdx), String(bps), summary];
      defaultKeyPlaceholder = "<ARBITER_KEY>";
      notes.push(
        `Arbiter-only call: splits milestone escrow ${(bps / 100).toFixed(2)}% contributor / ${((MAX_BPS - bps) / 100).toFixed(2)}% sponsor with zero dust loss.`,
      );
      break;
    }

    case "ClaimExpiredRefund": {
      const bountyID = parseStrictInt(params.bountyID, "bountyID");
      if (bountyID < 1) {
        throw new TxValidationError("bountyID must be >= 1");
      }

      args = [String(bountyID)];
      defaultKeyPlaceholder = "<SPONSOR_KEY>";
      notes.push(
        "Sponsor-only call after ExpiryBlock: refunds all remaining OPEN milestones while keeping SUBMITTED/DISPUTED milestones protected.",
      );
      break;
    }
  }

  const keyName =
    typeof request.keyName === "string" && request.keyName.trim().length > 0
      ? request.keyName.trim()
      : defaultKeyPlaceholder;

  const memo =
    typeof request.memo === "string" && request.memo.trim().length > 0
      ? request.memo.trim()
      : `VeriBounty:${func}`;

  const adenaPayload: AdenaDoContractPayload = {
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
    memo,
  };

  const cmdLines: string[] = [
    `gnokey maketx call -pkgpath ${realmPath} \\`,
    `  -func ${func} \\`,
  ];
  for (const arg of args) {
    cmdLines.push(`  -args ${shellEscapeDoubleQuoted(arg)} \\`);
  }
  if (send) {
    cmdLines.push(`  -send ${shellEscapeDoubleQuoted(send)} \\`);
  }
  cmdLines.push(
    `  -gas-fee ${gasFeeStr} -gas-wanted ${gasWanted} \\`,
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
    adena_payload: adenaPayload,
    gnokey_command: cmdLines.join("\n"),
    notes,
  };
}
