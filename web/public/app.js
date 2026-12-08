// VeriBounty Companion Dashboard — Live Onyx-1 ABCI + Adena Wallet + gnokey CLI

const state = {
  chain: null,
  deployed: false,
  stats: null,
  bounties: [],
  leaderboard: [],
  statusFilter: "ALL",
  searchQuery: "",
  selectedBountyId: null,
  walletAddress: null,
  walletChainId: null,
  createTxResult: null,
  verifyMode: "url",
  createMilestones: [
    { title: "Specification & Threat Model", amountUgnot: "2000000" },
    { title: "Implementation & Verification Suite", amountUgnot: "3000000" },
  ],
};

// ---------- Formatting Helpers ----------

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatGnot(ugnot) {
  const n = Number(ugnot || 0);
  if (!Number.isFinite(n) || n === 0) return "0 GNOT";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(n));
  const whole = Math.floor(abs / 1_000_000);
  const frac = abs % 1_000_000;
  if (frac === 0) {
    return `${sign}${whole.toLocaleString("en-US")} GNOT`;
  }
  const fracStr = String(frac).padStart(6, "0").replace(/0+$/, "");
  return `${sign}${whole.toLocaleString("en-US")}.${fracStr} GNOT`;
}

function formatUgnot(ugnot) {
  const n = Number(ugnot || 0);
  return `${Math.trunc(n).toLocaleString("en-US")} ugnot`;
}

function shortAddr(addr) {
  if (!addr) return "—";
  if (addr.length <= 18) return addr;
  return `${addr.slice(0, 10)}…${addr.slice(-6)}`;
}

function statusBadgeClass(status) {
  const s = String(status || "").toLowerCase();
  if (s === "open") return "badge badge--open";
  if (s === "submitted") return "badge badge--submitted";
  if (s === "disputed") return "badge badge--disputed";
  if (s === "paid" || s === "completed") return "badge badge--paid";
  if (s === "resolved") return "badge badge--resolved";
  if (s === "refunded") return "badge badge--refunded";
  return "badge";
}

function showToast(message, variant = "info") {
  const el = document.getElementById("toast-bar");
  el.textContent = message;
  el.className = "toast-bar";
  if (variant === "error") el.classList.add("toast-bar--error");
  if (variant === "success") el.classList.add("toast-bar--success");
  el.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.classList.add("hidden");
  }, 6000);
}

async function copyText(text, label = "Copied to clipboard") {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label, "success");
  } catch {
    showToast("Clipboard permission unavailable — select text manually.", "error");
  }
}

// ---------- Adena Wallet Integration ----------

async function connectAdena() {
  const btn = document.getElementById("adena-btn");
  if (state.walletAddress) {
    state.walletAddress = null;
    state.walletChainId = null;
    btn.textContent = "Connect Adena";
    btn.classList.remove("btn--emerald");
    btn.classList.add("btn--primary");
    showToast("Disconnected Adena session in dashboard.", "info");
    return;
  }

  if (!window.adena) {
    showToast(
      "Adena Wallet browser extension not detected. Install Adena or use the copy-paste gnokey CLI commands.",
      "error",
    );
    return;
  }

  try {
    btn.disabled = true;
    btn.textContent = "Connecting…";
    await window.adena.AddEstablish("VeriBounty Escrow Terminal");
    const acc = await window.adena.GetAccount();
    const addr = acc?.data?.address || acc?.address;
    const chainId = acc?.data?.chainId || acc?.chainId || null;
    if (!addr) {
      throw new Error(acc?.message || "Could not read Adena account address");
    }
    state.walletAddress = addr;
    state.walletChainId = chainId;
    btn.textContent = shortAddr(addr);
    btn.classList.remove("btn--primary");
    btn.classList.add("btn--emerald");

    const targetChain = state.chain?.chain_id || "onyx-1";
    if (chainId && chainId !== targetChain) {
      showToast(
        `Connected ${shortAddr(addr)} (note: Adena is on "${chainId}", switch to "${targetChain}" before signing).`,
        "info",
      );
    } else {
      showToast(`Connected Adena Wallet: ${addr}`, "success");
    }
  } catch (err) {
    btn.textContent = "Connect Adena";
    showToast(`Adena connection failed: ${err.message || err}`, "error");
  } finally {
    btn.disabled = false;
  }
}

async function executeAdenaContract(txResult) {
  if (!window.adena) {
    showToast(
      "Adena Wallet extension not installed — copy and run the gnokey command instead.",
      "error",
    );
    return;
  }
  try {
    if (!state.walletAddress) {
      await connectAdena();
    }
    if (!state.walletAddress) {
      return;
    }
    const payload = JSON.parse(JSON.stringify(txResult.adena_payload));
    if (payload.messages?.[0]?.value) {
      payload.messages[0].value.caller = state.walletAddress;
    }
    const res = await window.adena.DoContract(payload);
    if (res?.status === "success" || res?.code === 0) {
      const txHash = res?.data?.hash || res?.hash || "";
      showToast(
        `Transaction broadcast via Adena${txHash ? ` (hash: ${txHash})` : ""}! Refreshing on-chain state…`,
        "success",
      );
      setTimeout(() => refreshAll(), 2200);
    } else {
      throw new Error(res?.message || JSON.stringify(res));
    }
  } catch (err) {
    showToast(`Adena transaction rejected or failed: ${err.message || err}`, "error");
  }
}

// ---------- Data Fetching ----------

async function apiGet(path) {
  const res = await fetch(path, { headers: { Accept: "application/json" } });
  const data = await res.json();
  if (!res.ok && !data.error) {
    throw new Error(`HTTP ${res.status}`);
  }
  return data;
}

async function apiPost(path, payload) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function refreshAll() {
  const refreshBtn = document.getElementById("refresh-btn");
  refreshBtn.disabled = true;
  refreshBtn.textContent = "Syncing…";

  try {
    const [statsRes, bountiesRes, lbRes] = await Promise.all([
      apiGet("/api/stats"),
      apiGet("/api/bounties"),
      apiGet("/api/leaderboard"),
    ]);

    state.chain = statsRes.chain || null;
    state.deployed = Boolean(statsRes.deployed);
    state.stats = statsRes.stats || null;
    state.bounties = Array.isArray(bountiesRes.bounties) ? bountiesRes.bounties : [];
    state.leaderboard = Array.isArray(lbRes.leaderboard) ? lbRes.leaderboard : [];

    renderChainHeader();
    renderRealmBanner(statsRes.error);
    renderKpis();
    renderBountiesTable();
    renderLeaderboard();
    populateVerifierMilestones();

    if (state.selectedBountyId !== null) {
      const updated = state.bounties.find((b) => b.id === state.selectedBountyId);
      if (updated) {
        renderBountyDrawer(updated);
      }
    }
  } catch (err) {
    showToast(`Sync failed: ${err.message}`, "error");
  } finally {
    refreshBtn.disabled = false;
    refreshBtn.textContent = "Sync";
  }
}

// ---------- Render Functions ----------

function renderChainHeader() {
  const chain = state.chain;
  const dot = document.getElementById("chain-dot");
  const netEl = document.getElementById("chain-network");
  const heightEl = document.getElementById("chain-height");
  const gnowebEl = document.getElementById("gnoweb-link");
  const footerChain = document.getElementById("footer-chain");

  if (!chain) return;

  netEl.textContent = chain.network || chain.chain_id || "onyx-1";
  footerChain.textContent = chain.network || chain.chain_id || "onyx-1";

  dot.className = "status-dot";
  if (chain.connected) {
    dot.classList.add("status-dot--live");
  } else {
    dot.classList.add("status-dot--offline");
  }

  heightEl.textContent =
    chain.latest_block_height !== null && chain.latest_block_height !== undefined
      ? `#${Number(chain.latest_block_height).toLocaleString("en-US")}`
      : "Unreachable";

  gnowebEl.href = chain.gnoweb_url;
  gnowebEl.textContent = `${chain.realm_path} ↗`;
  document.getElementById("realm-banner-gnoweb").href = chain.gnoweb_url;
}

function renderRealmBanner(errorMsg) {
  const banner = document.getElementById("realm-banner");
  const titleEl = document.getElementById("realm-banner-title");
  const descEl = document.getElementById("realm-banner-desc");
  const chain = state.chain;

  if (chain && !chain.connected) {
    banner.classList.remove("hidden");
    titleEl.textContent = `RPC Endpoint Unreachable (${chain.rpc_url})`;
    descEl.textContent =
      chain.error ||
      "Unable to reach the configured Gno.land RPC endpoint. Check GNO_RPC_URL or network connectivity.";
    return;
  }

  if (!state.deployed) {
    banner.classList.remove("hidden");
    const heightText =
      chain?.latest_block_height != null
        ? `live at block #${Number(chain.latest_block_height).toLocaleString("en-US")}`
        : "reachable";
    titleEl.textContent = `Onyx-1 (${chain?.network || "onyx-1"}) is ${heightText} — Realm ${chain?.realm_path || ""} is not deployed yet.`;
    descEl.textContent =
      "Zero synthetic or placeholder bounties are displayed. Once the VeriBounty realm is deployed (or VERIBOUNTY_REALM_PATH is pointed to a deployed realm), live escrow data will stream automatically via ABCI vm/qrender. Meanwhile, the Create Funded Bounty builder and SHA-256 Verifier are fully operational.";
    return;
  }

  if (errorMsg) {
    banner.classList.remove("hidden");
    titleEl.textContent = "Realm Query Notice";
    descEl.textContent = errorMsg;
    return;
  }

  banner.classList.add("hidden");
}

function renderKpis() {
  const tvlGnot = document.getElementById("kpi-tvl-gnot");
  const tvlUgnot = document.getElementById("kpi-tvl-ugnot");
  const paidGnot = document.getElementById("kpi-paid-gnot");
  const paidUgnot = document.getElementById("kpi-paid-ugnot");
  const activeCount = document.getElementById("kpi-active-count");
  const activeBreak = document.getElementById("kpi-active-breakdown");
  const verifiedMs = document.getElementById("kpi-verified-ms");
  const reviewsSub = document.getElementById("kpi-reviews-sub");

  if (!state.deployed || !state.stats) {
    tvlGnot.textContent = "0 GNOT";
    tvlUgnot.textContent = "0 ugnot (realm not yet live)";
    paidGnot.textContent = "0 GNOT";
    paidUgnot.textContent = "0 ugnot settled";
    activeCount.textContent = "0";
    activeBreak.textContent = "0 Open · 0 Disputed · 0 Completed";
    verifiedMs.textContent = "0";
    reviewsSub.textContent = "0 peer reviews recorded";
    document.getElementById("tab-bounties-count").textContent = "0";
    document.getElementById("tab-lb-count").textContent = "0";
    return;
  }

  const s = state.stats;
  tvlGnot.textContent = formatGnot(s.total_escrowed_ugnot);
  tvlUgnot.textContent = `${formatUgnot(s.total_escrowed_ugnot)} locked`;

  paidGnot.textContent = formatGnot(s.total_paid_ugnot);
  const refundNote =
    s.total_refunded_ugnot > 0 ? ` · ${formatGnot(s.total_refunded_ugnot)} refunded` : "";
  paidUgnot.textContent = `${formatUgnot(s.total_paid_ugnot)}${refundNote}`;

  const activeTotal = (s.open_bounties || 0) + (s.disputed_bounties || 0);
  activeCount.textContent = String(activeTotal);
  activeBreak.textContent = `${s.open_bounties} Open · ${s.disputed_bounties} Disputed · ${s.completed_bounties} Done`;

  let settledMilestones = 0;
  let totalReviews = 0;
  for (const b of state.bounties) {
    for (const ms of b.milestones || []) {
      if (ms.status === "PAID" || ms.status === "RESOLVED") {
        settledMilestones++;
      }
      totalReviews += (ms.reviews || []).length;
    }
  }
  verifiedMs.textContent = String(settledMilestones);
  reviewsSub.textContent = `${totalReviews} independent peer review${totalReviews === 1 ? "" : "s"}`;

  document.getElementById("tab-bounties-count").textContent = String(state.bounties.length);
  document.getElementById("tab-lb-count").textContent = String(state.leaderboard.length);
}

function renderBountiesTable() {
  const tbody = document.getElementById("bounties-tbody");

  if (!state.deployed) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">
      Realm <code class="mono">${escapeHtml(state.chain?.realm_path || "gno.land/r/veribounty/escrow")}</code>
      is not deployed on <code class="mono">${escapeHtml(state.chain?.chain_id || "onyx-1")}</code> yet.
      Deploy the realm or switch to <strong>Create Funded Bounty</strong> / <strong>SHA-256 Verifier</strong>.
    </td></tr>`;
    return;
  }

  const q = state.searchQuery.trim().toLowerCase();
  const filtered = [...state.bounties]
    .reverse()
    .filter((b) => {
      if (state.statusFilter !== "ALL" && b.status !== state.statusFilter) {
        return false;
      }
      if (!q) return true;
      const hay = `#${b.id} ${b.title} ${b.category} ${b.sponsor} ${b.arbiter} ${b.description}`.toLowerCase();
      return hay.includes(q);
    });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">
      No bounties match the current filter.
    </td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((b) => {
      const totalMs = (b.milestones || []).length;
      const settledMs = (b.milestones || []).filter((m) =>
        ["PAID", "RESOLVED", "REFUNDED"].includes(m.status),
      ).length;
      return `
        <tr class="clickable-row" data-bounty-id="${b.id}">
          <td class="mono tabular"><strong>#${b.id}</strong></td>
          <td>
            <div class="bounty-title-cell">${escapeHtml(b.title)}</div>
            <div class="bounty-meta-cell">
              <span class="chain-tag">${escapeHtml(b.category)}</span>
              <span class="mono">Sponsor ${escapeHtml(shortAddr(b.sponsor))}</span>
            </div>
          </td>
          <td><span class="${statusBadgeClass(b.status)}">${escapeHtml(b.status)}</span></td>
          <td class="mono tabular">${settledMs} / ${totalMs} settled</td>
          <td class="num-col mono tabular">
            <div><strong>${escapeHtml(formatGnot(b.total_amount_ugnot))}</strong></div>
            <div class="muted-sm">${escapeHtml(formatGnot(b.escrowed_ugnot))} locked</div>
          </td>
          <td class="num-col mono tabular">#${Number(b.expiry_block).toLocaleString("en-US")}</td>
          <td class="num-col">
            <button class="btn btn--outline btn--xs" type="button" data-open-bounty="${b.id}">Inspect</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

function renderLeaderboard() {
  const tbody = document.getElementById("leaderboard-tbody");

  if (!state.deployed) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">
      No on-chain reputation entries yet (realm not deployed on ${escapeHtml(state.chain?.chain_id || "onyx-1")}).
    </td></tr>`;
    return;
  }

  if (state.leaderboard.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">
      No contributor or peer reviewer reputation recorded on-chain yet.
    </td></tr>`;
    return;
  }

  tbody.innerHTML = state.leaderboard
    .map(
      (entry) => `
      <tr>
        <td class="mono tabular"><strong>#${entry.rank}</strong></td>
        <td class="mono">${escapeHtml(entry.address)}</td>
        <td class="num-col mono tabular"><strong>${Number(entry.score).toLocaleString("en-US")}</strong></td>
        <td class="num-col mono tabular">${entry.completed_milestones}</td>
        <td class="num-col mono tabular">
          <div><strong>${escapeHtml(formatGnot(entry.total_earned_ugnot))}</strong></div>
          <div class="muted-sm">${escapeHtml(formatUgnot(entry.total_earned_ugnot))}</div>
        </td>
        <td class="num-col mono tabular">${entry.reviews_submitted}</td>
        <td class="num-col mono tabular">${entry.consensus_reviews}</td>
      </tr>
    `,
    )
    .join("");
}

function populateVerifierMilestones() {
  const select = document.getElementById("vf-milestone-select");
  const prev = select.value;
  const options = ['<option value="">Manual SHA-256 comparison (or compute only)</option>'];

  for (const b of state.bounties) {
    for (const ms of b.milestones || []) {
      if (ms.deliverable_sha256) {
        const val = `${b.id}:${ms.index}`;
        options.push(
          `<option value="${val}">Bounty #${b.id} · M${ms.index}: ${escapeHtml(ms.title)} (${ms.status})</option>`,
        );
      }
    }
  }
  select.innerHTML = options.join("");
  if (prev) select.value = prev;
}

// ---------- Bounty Detail Slide-Over Drawer ----------

function openBountyDrawer(bountyId) {
  const bounty = state.bounties.find((b) => b.id === bountyId);
  if (!bounty) return;
  state.selectedBountyId = bountyId;
  renderBountyDrawer(bounty);
  document.getElementById("drawer-backdrop").classList.remove("hidden");
  document.getElementById("bounty-drawer").classList.remove("hidden");
}

function closeBountyDrawer() {
  state.selectedBountyId = null;
  document.getElementById("drawer-backdrop").classList.add("hidden");
  document.getElementById("bounty-drawer").classList.add("hidden");
}

function renderBountyDrawer(bounty) {
  document.getElementById("drawer-id").textContent = `BOUNTY #${bounty.id}`;
  const badge = document.getElementById("drawer-status-badge");
  badge.className = statusBadgeClass(bounty.status);
  badge.textContent = bounty.status;
  document.getElementById("drawer-category").textContent = bounty.category;
  document.getElementById("drawer-title").textContent = bounty.title;

  const baseGnoweb = state.chain?.gnoweb_url || "https://onyx.testnets.gno.land/r/veribounty/escrow";
  document.getElementById("drawer-gnoweb-link").href = `${baseGnoweb}:bounty/${bounty.id}`;

  const liveH = state.chain?.latest_block_height;
  const blocksLeft =
    liveH != null ? bounty.expiry_block - liveH : null;
  const expiryHint =
    blocksLeft === null
      ? ""
      : blocksLeft > 0
        ? ` (${blocksLeft.toLocaleString("en-US")} blocks remaining)`
        : " (EXPIRED)";

  const hasOpenMs = (bounty.milestones || []).some((m) => m.status === "OPEN");

  const overviewHtml = `
    <div class="drawer-card">
      <div style="white-space: pre-wrap;">${escapeHtml(bounty.description)}</div>
      <div class="kv-grid">
        <div class="kv-item">
          <div class="kv-key">SPONSOR</div>
          <div class="kv-val mono">${escapeHtml(bounty.sponsor)}</div>
        </div>
        <div class="kv-item">
          <div class="kv-key">DESIGNATED ARBITER</div>
          <div class="kv-val mono">${escapeHtml(bounty.arbiter)}</div>
        </div>
        <div class="kv-item">
          <div class="kv-key">TOTAL FUNDED / ESCROWED</div>
          <div class="kv-val mono tabular">
            <strong>${escapeHtml(formatGnot(bounty.total_amount_ugnot))}</strong>
            (${escapeHtml(formatUgnot(bounty.escrowed_ugnot))} locked)
          </div>
        </div>
        <div class="kv-item">
          <div class="kv-key">PAID / REFUNDED</div>
          <div class="kv-val mono tabular">
            ${escapeHtml(formatGnot(bounty.paid_ugnot))} paid · ${escapeHtml(formatGnot(bounty.refunded_ugnot))} refunded
          </div>
        </div>
        <div class="kv-item">
          <div class="kv-key">CREATED / EXPIRY BLOCK</div>
          <div class="kv-val mono tabular">#${bounty.created_block} / #${bounty.expiry_block}${escapeHtml(expiryHint)}</div>
        </div>
        <div class="kv-item">
          <div class="kv-key">REPOSITORY</div>
          <div class="kv-val mono">
            ${
              bounty.repo_url
                ? `<a href="${escapeHtml(bounty.repo_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(bounty.repo_url)} ↗</a>`
                : "—"
            }
          </div>
        </div>
      </div>
      ${
        hasOpenMs
          ? `<div class="ms-actions" style="margin-top: 12px;">
              <button class="btn btn--outline btn--sm" type="button" data-action-func="ClaimExpiredRefund" data-bounty-id="${bounty.id}">
                ClaimExpiredRefund (Sponsor, post-expiry)
              </button>
            </div>`
          : ""
      }
    </div>
  `;

  const milestonesHtml = (bounty.milestones || [])
    .map((ms) => {
      const reviewsHtml =
        ms.reviews && ms.reviews.length > 0
          ? `
            <div>
              <div class="kv-key" style="margin-bottom:4px;">PEER REVIEW AUDIT TRAIL (${ms.reviews.length})</div>
              <table class="review-table">
                <thead>
                  <tr><th>Reviewer</th><th>Verdict</th><th>Comment</th><th>Block</th></tr>
                </thead>
                <tbody>
                  ${ms.reviews
                    .map(
                      (r) => `
                    <tr>
                      <td class="mono">${escapeHtml(shortAddr(r.reviewer))}</td>
                      <td><span class="${r.approved ? "badge badge--paid" : "badge badge--disputed"}">${r.approved ? "APPROVE" : "REJECT"}</span></td>
                      <td>${escapeHtml(r.comment)}</td>
                      <td class="mono tabular">#${r.reviewed_block}</td>
                    </tr>
                  `,
                    )
                    .join("")}
                </tbody>
              </table>
            </div>
          `
          : "";

      const actionButtons = [];
      if (ms.status === "OPEN") {
        actionButtons.push(
          `<button class="btn btn--primary btn--sm" type="button" data-action-func="SubmitMilestone" data-bounty-id="${bounty.id}" data-ms-idx="${ms.index}">SubmitMilestone</button>`,
        );
      }
      if (ms.status === "SUBMITTED") {
        actionButtons.push(
          `<button class="btn btn--outline btn--sm" type="button" data-action-func="AddPeerReview" data-bounty-id="${bounty.id}" data-ms-idx="${ms.index}">AddPeerReview</button>`,
          `<button class="btn btn--emerald btn--sm" type="button" data-action-func="ApproveMilestone" data-bounty-id="${bounty.id}" data-ms-idx="${ms.index}">ApproveMilestone</button>`,
          `<button class="btn btn--danger btn--sm" type="button" data-action-func="OpenDispute" data-bounty-id="${bounty.id}" data-ms-idx="${ms.index}">OpenDispute</button>`,
        );
      }
      if (ms.status === "DISPUTED") {
        actionButtons.push(
          `<button class="btn btn--primary btn--sm" type="button" data-action-func="ResolveDispute" data-bounty-id="${bounty.id}" data-ms-idx="${ms.index}" data-ms-amount="${ms.amount_ugnot}">ResolveDispute (Arbiter)</button>`,
        );
      }

      return `
        <article class="ms-card">
          <div class="ms-card-head">
            <div>
              <span class="mono muted-sm">MILESTONE #${ms.index}</span>
              <div class="ms-card-title">${escapeHtml(ms.title)}</div>
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <span class="mono tabular"><strong>${escapeHtml(formatGnot(ms.amount_ugnot))}</strong> (${escapeHtml(formatUgnot(ms.amount_ugnot))})</span>
              <span class="${statusBadgeClass(ms.status)}">${escapeHtml(ms.status)}</span>
            </div>
          </div>

          ${
            ms.contributor
              ? `
            <div class="kv-grid" style="margin-top:0;">
              <div class="kv-item">
                <div class="kv-key">CONTRIBUTOR</div>
                <div class="kv-val mono">${escapeHtml(ms.contributor)}</div>
              </div>
              <div class="kv-item">
                <div class="kv-key">SUBMITTED BLOCK</div>
                <div class="kv-val mono tabular">#${ms.submitted_block}</div>
              </div>
              <div class="kv-item" style="grid-column: 1 / -1;">
                <div class="kv-key">DELIVERABLE URL</div>
                <div class="kv-val mono">
                  <a href="${escapeHtml(ms.deliverable_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ms.deliverable_url)} ↗</a>
                </div>
              </div>
              <div class="kv-item" style="grid-column: 1 / -1;">
                <div class="kv-key">ON-CHAIN SHA-256 COMMITMENT</div>
                <div class="hash-row">
                  <code class="mono hash-code">${escapeHtml(ms.deliverable_sha256)}</code>
                  <button
                    class="btn btn--outline btn--xs"
                    type="button"
                    data-jump-verify="${bounty.id}:${ms.index}"
                  >
                    Verify SHA-256 ↗
                  </button>
                </div>
              </div>
              ${
                ms.submission_notes
                  ? `<div class="kv-item" style="grid-column: 1 / -1;">
                      <div class="kv-key">SUBMISSION NOTES</div>
                      <div class="kv-val">${escapeHtml(ms.submission_notes)}</div>
                    </div>`
                  : ""
              }
            </div>
          `
              : ""
          }

          ${
            ms.dispute_opened_by
              ? `
            <div class="kv-item">
              <div class="kv-key">DISPUTE RECORD (BLOCK #${ms.dispute_opened_block})</div>
              <div class="kv-val">
                Opened by <code class="mono">${escapeHtml(ms.dispute_opened_by)}</code>: ${escapeHtml(ms.dispute_reason)}
              </div>
            </div>
          `
              : ""
          }

          ${
            ms.resolution_summary || ms.settled_block > 0
              ? `
            <div class="kv-item">
              <div class="kv-key">SETTLEMENT (BLOCK #${ms.settled_block})</div>
              <div class="kv-val mono tabular">
                Contributor: <strong>${escapeHtml(formatGnot(ms.contributor_payout))}</strong> (${ms.contributor_payout} ugnot) ·
                Sponsor Refund: <strong>${escapeHtml(formatGnot(ms.sponsor_refund))}</strong> (${ms.sponsor_refund} ugnot)
              </div>
              ${ms.resolution_summary ? `<div class="kv-val" style="margin-top:4px;">Arbiter Note: ${escapeHtml(ms.resolution_summary)}</div>` : ""}
            </div>
          `
              : ""
          }

          ${reviewsHtml}

          ${
            actionButtons.length > 0
              ? `<div class="ms-actions">${actionButtons.join("")}</div>`
              : ""
          }
        </article>
      `;
    })
    .join("");

  const bodyEl = document.getElementById("drawer-body");
  bodyEl.innerHTML = `
    ${overviewHtml}
    <div id="drawer-action-host"></div>
    ${milestonesHtml}
  `;
}

function renderDrawerActionConsole(func, bountyId, msIdx, msAmount = 0) {
  const host = document.getElementById("drawer-action-host");
  if (!host) return;

  let fieldsHtml = "";
  if (func === "SubmitMilestone") {
    fieldsHtml = `
      <div class="field">
        <label class="label">Deliverable HTTPS URL *</label>
        <input id="act-url" class="input mono" type="url" required placeholder="https://github.com/org/repo/pull/42" />
      </div>
      <div class="field">
        <label class="label">Deliverable SHA-256 Digest (64 hex chars) *</label>
        <input id="act-sha" class="input mono" type="text" maxlength="64" required placeholder="64-character lowercase hex digest" />
      </div>
      <div class="field">
        <label class="label">Submission Notes</label>
        <textarea id="act-notes" class="input textarea" rows="2" maxlength="1000" placeholder="Test results, commit hash, reproduction instructions..."></textarea>
      </div>
    `;
  } else if (func === "AddPeerReview") {
    fieldsHtml = `
      <div class="field">
        <label class="label">Verdict *</label>
        <select id="act-approved" class="input">
          <option value="true">APPROVE — Deliverable verified against specification &amp; SHA-256</option>
          <option value="false">REJECT — Material issues or hash mismatch found</option>
        </select>
      </div>
      <div class="field">
        <label class="label">Independent Review Comment *</label>
        <textarea id="act-comment" class="input textarea" rows="2" maxlength="1000" required placeholder="Document verification steps and findings..."></textarea>
      </div>
    `;
  } else if (func === "ApproveMilestone") {
    fieldsHtml = `
      <p class="section-desc">Sponsor releases escrowed <code class="mono">ugnot</code> for Bounty #${bountyId}, Milestone #${msIdx} directly to the contributor.</p>
    `;
  } else if (func === "OpenDispute") {
    fieldsHtml = `
      <div class="field">
        <label class="label">Dispute Reason *</label>
        <textarea id="act-reason" class="input textarea" rows="2" maxlength="1000" required placeholder="Explain scope discrepancy or verification failure for the arbiter..."></textarea>
      </div>
    `;
  } else if (func === "ResolveDispute") {
    fieldsHtml = `
      <div class="field">
        <label class="label">Contributor Share (Basis Points: 0–10000) *</label>
        <input id="act-bps" type="range" min="0" max="10000" step="100" value="5000" />
        <div id="act-bps-preview" class="bps-preview mono tabular"></div>
      </div>
      <div class="field">
        <label class="label">Arbiter Resolution Summary *</label>
        <textarea id="act-summary" class="input textarea" rows="2" maxlength="1000" required placeholder="Record objective basis for split allocation..."></textarea>
      </div>
    `;
  } else if (func === "ClaimExpiredRefund") {
    fieldsHtml = `
      <p class="section-desc">Sponsor reclaims all remaining <code class="mono">OPEN</code> milestones for Bounty #${bountyId} once chain height exceeds ExpiryBlock.</p>
    `;
  }

  host.innerHTML = `
    <div class="action-console">
      <div class="ms-card-head" style="margin-bottom: 10px;">
        <div>
          <span class="mono muted-sm">TRANSACTION BUILDER</span>
          <h3 class="subhead mono">${escapeHtml(func)}(bounty #${bountyId}${msIdx !== undefined ? `, milestone #${msIdx}` : ""})</h3>
        </div>
        <button id="act-close" class="btn btn--ghost btn--xs" type="button">Close</button>
      </div>
      <form id="drawer-action-form" class="form-stack">
        ${fieldsHtml}
        <div id="act-err" class="form-error hidden"></div>
        <div class="form-actions">
          <button class="btn btn--primary btn--sm" type="submit">Generate gnokey &amp; Adena Payload</button>
          <button id="act-adena-btn" class="btn btn--emerald btn--sm hidden" type="button">Sign via Adena Wallet</button>
        </div>
      </form>
      <div id="act-out" class="tx-output hidden" style="margin-top:12px;">
        <div class="code-block-head">
          <span class="code-label">GNOKEY CLI COMMAND</span>
          <button id="act-copy-cmd" class="btn btn--ghost btn--xs" type="button">Copy CLI</button>
        </div>
        <pre id="act-cmd-pre" class="code-pre mono"></pre>
      </div>
    </div>
  `;

  host.scrollIntoView({ behavior: "smooth", block: "nearest" });

  document.getElementById("act-close").addEventListener("click", () => {
    host.innerHTML = "";
  });

  if (func === "ResolveDispute") {
    const slider = document.getElementById("act-bps");
    const preview = document.getElementById("act-bps-preview");
    const updateSplit = () => {
      const bps = Number(slider.value);
      const contrib = Math.floor(msAmount / 10000) * bps + Math.floor(((msAmount % 10000) * bps) / 10000);
      const sponsor = msAmount - contrib;
      preview.innerHTML = `
        <span>Contributor: <strong>${(bps / 100).toFixed(2)}%</strong> (${formatGnot(contrib)})</span>
        <span>Sponsor: <strong>${((10000 - bps) / 100).toFixed(2)}%</strong> (${formatGnot(sponsor)})</span>
      `;
    };
    slider.addEventListener("input", updateSplit);
    updateSplit();
  }

  let builtTx = null;
  const form = document.getElementById("drawer-action-form");
  const errEl = document.getElementById("act-err");
  const outEl = document.getElementById("act-out");
  const adenaBtn = document.getElementById("act-adena-btn");

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.classList.add("hidden");

    const params = { bountyID: bountyId };
    if (msIdx !== undefined) params.milestoneIdx = msIdx;

    if (func === "SubmitMilestone") {
      params.deliverableURL = document.getElementById("act-url").value.trim();
      params.deliverableSHA256 = document.getElementById("act-sha").value.trim();
      params.notes = document.getElementById("act-notes").value.trim();
    } else if (func === "AddPeerReview") {
      params.approved = document.getElementById("act-approved").value === "true";
      params.comment = document.getElementById("act-comment").value.trim();
    } else if (func === "OpenDispute") {
      params.reason = document.getElementById("act-reason").value.trim();
    } else if (func === "ResolveDispute") {
      params.contributorShareBps = Number(document.getElementById("act-bps").value);
      params.summary = document.getElementById("act-summary").value.trim();
    }

    try {
      builtTx = await apiPost("/api/tx-builder", {
        func,
        params,
        caller: state.walletAddress || undefined,
      });
      document.getElementById("act-cmd-pre").textContent = builtTx.gnokey_command;
      outEl.classList.remove("hidden");
      adenaBtn.classList.remove("hidden");
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }
  });

  document.getElementById("act-copy-cmd").addEventListener("click", () => {
    if (builtTx) copyText(builtTx.gnokey_command, "gnokey command copied!");
  });

  adenaBtn.addEventListener("click", () => {
    if (builtTx) executeAdenaContract(builtTx);
  });
}

// ---------- Create Funded Bounty Builder ----------

function renderCreateMilestones() {
  const listEl = document.getElementById("create-milestones-list");
  listEl.innerHTML = state.createMilestones
    .map(
      (ms, idx) => `
      <div class="ms-input-row" data-ms-row="${idx}">
        <span class="ms-index-pill">#${idx}</span>
        <input
          class="input input--sm"
          type="text"
          maxlength="160"
          data-ms-field="title"
          data-ms-index="${idx}"
          value="${escapeHtml(ms.title)}"
          placeholder="Milestone title"
        />
        <input
          class="input input--sm mono tabular"
          type="number"
          min="1"
          step="1"
          data-ms-field="amountUgnot"
          data-ms-index="${idx}"
          value="${escapeHtml(ms.amountUgnot)}"
          placeholder="ugnot"
        />
        <button
          class="btn btn--ghost btn--xs"
          type="button"
          data-remove-ms="${idx}"
          title="Remove milestone"
          ${state.createMilestones.length <= 1 ? "disabled" : ""}
        >
          ✕
        </button>
      </div>
    `,
    )
    .join("");

  updateCreateTally();
}

function updateCreateTally() {
  let total = 0;
  for (const ms of state.createMilestones) {
    const n = Number.parseInt(String(ms.amountUgnot || "0"), 10);
    if (Number.isFinite(n) && n > 0) total += n;
  }
  document.getElementById("cb-total-ugnot").textContent = formatUgnot(total);
  document.getElementById("cb-total-gnot").textContent = formatGnot(total);
}

// ---------- Tab Switching ----------

function switchTab(tabName) {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("is-active", panel.id === `panel-${tabName}`);
  });
}

// ---------- Event Wiring ----------

function wireEvents() {
  document.getElementById("refresh-btn").addEventListener("click", refreshAll);
  document.getElementById("adena-btn").addEventListener("click", connectAdena);

  // Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Status filter pills
  document.querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      state.statusFilter = pill.dataset.status;
      document.querySelectorAll(".filter-pill").forEach((p) => {
        p.classList.toggle("is-active", p === pill);
      });
      renderBountiesTable();
    });
  });

  // Search
  document.getElementById("bounty-search").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderBountiesTable();
  });

  // Bounties table row clicks
  document.getElementById("bounties-tbody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-open-bounty]");
    const row = e.target.closest("tr[data-bounty-id]");
    const idStr = btn?.dataset.openBounty || row?.dataset.bountyId;
    if (idStr) {
      openBountyDrawer(Number(idStr));
    }
  });

  // Drawer close
  document.getElementById("drawer-close-btn").addEventListener("click", closeBountyDrawer);
  document.getElementById("drawer-backdrop").addEventListener("click", closeBountyDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeBountyDrawer();
  });

  // Drawer delegated actions
  document.getElementById("drawer-body").addEventListener("click", (e) => {
    const verifyBtn = e.target.closest("[data-jump-verify]");
    if (verifyBtn) {
      const [bId, mIdx] = verifyBtn.dataset.jumpVerify.split(":").map(Number);
      const bounty = state.bounties.find((b) => b.id === bId);
      const ms = bounty?.milestones?.find((m) => m.index === mIdx);
      closeBountyDrawer();
      switchTab("verifier");
      setVerifyMode("url");
      if (ms) {
        document.getElementById("vf-url").value = ms.deliverable_url || "";
        document.getElementById("vf-expected").value = ms.deliverable_sha256 || "";
        document.getElementById("vf-milestone-select").value = `${bId}:${mIdx}`;
      }
      return;
    }

    const actBtn = e.target.closest("[data-action-func]");
    if (actBtn) {
      const func = actBtn.dataset.actionFunc;
      const bId = Number(actBtn.dataset.bountyId);
      const msIdx =
        actBtn.dataset.msIdx !== undefined ? Number(actBtn.dataset.msIdx) : undefined;
      const msAmt =
        actBtn.dataset.msAmount !== undefined ? Number(actBtn.dataset.msAmount) : 0;
      renderDrawerActionConsole(func, bId, msIdx, msAmt);
    }
  });

  // Create Bounty milestones builder
  document.getElementById("add-ms-btn").addEventListener("click", () => {
    if (state.createMilestones.length >= 20) {
      showToast("Maximum 20 milestones per bounty (realm limit).", "error");
      return;
    }
    state.createMilestones.push({ title: "", amountUgnot: "1000000" });
    renderCreateMilestones();
  });

  document.getElementById("create-milestones-list").addEventListener("input", (e) => {
    const field = e.target.dataset.msField;
    const idx = Number(e.target.dataset.msIndex);
    if (field && Number.isInteger(idx) && state.createMilestones[idx]) {
      state.createMilestones[idx][field] = e.target.value;
      if (field === "amountUgnot") updateCreateTally();
    }
  });

  document.getElementById("create-milestones-list").addEventListener("click", (e) => {
    const rmBtn = e.target.closest("[data-remove-ms]");
    if (rmBtn && state.createMilestones.length > 1) {
      state.createMilestones.splice(Number(rmBtn.dataset.removeMs), 1);
      renderCreateMilestones();
    }
  });

  // Create Bounty form submit
  document.getElementById("create-bounty-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("cb-error");
    errEl.classList.add("hidden");

    const payload = {
      func: "CreateBounty",
      caller: state.walletAddress || undefined,
      keyName: document.getElementById("cb-keyname").value.trim() || undefined,
      params: {
        title: document.getElementById("cb-title").value.trim(),
        description: document.getElementById("cb-description").value.trim(),
        repoURL: document.getElementById("cb-repo").value.trim(),
        category: document.getElementById("cb-category").value.trim(),
        arbiter: document.getElementById("cb-arbiter").value.trim(),
        expiryBlocks: document.getElementById("cb-expiry").value.trim(),
        milestones: state.createMilestones.map((m) => ({
          title: m.title.trim(),
          amountUgnot: m.amountUgnot,
        })),
      },
    };

    try {
      const built = await apiPost("/api/tx-builder", payload);
      state.createTxResult = built;
      document.getElementById("cb-output-empty").classList.add("hidden");
      document.getElementById("cb-output-ready").classList.remove("hidden");
      document.getElementById("cb-out-send").textContent = `DEPOSIT: ${built.send} (${formatGnot(built.total_ugnot)})`;
      document.getElementById("cb-out-pkg").textContent = `${built.pkg_path} · ${built.chain_id}`;
      document.getElementById("cb-out-cmd").textContent = built.gnokey_command;
      document.getElementById("cb-out-adena").textContent = JSON.stringify(
        built.adena_payload,
        null,
        2,
      );
      document.getElementById("cb-adena-exec").classList.remove("hidden");
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }
  });

  document.getElementById("cb-copy-cmd").addEventListener("click", () => {
    if (state.createTxResult) {
      copyText(state.createTxResult.gnokey_command, "gnokey CreateBounty command copied!");
    }
  });

  document.getElementById("cb-copy-adena").addEventListener("click", () => {
    if (state.createTxResult) {
      copyText(
        JSON.stringify(state.createTxResult.adena_payload, null, 2),
        "Adena DoContract JSON copied!",
      );
    }
  });

  document.getElementById("cb-adena-exec").addEventListener("click", () => {
    if (state.createTxResult) {
      executeAdenaContract(state.createTxResult);
    }
  });

  // SHA-256 Verifier mode toggle
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => setVerifyMode(btn.dataset.mode));
  });

  document.getElementById("vf-milestone-select").addEventListener("change", (e) => {
    const val = e.target.value;
    if (!val) return;
    const [bId, mIdx] = val.split(":").map(Number);
    const bounty = state.bounties.find((b) => b.id === bId);
    const ms = bounty?.milestones?.find((m) => m.index === mIdx);
    if (ms) {
      document.getElementById("vf-expected").value = ms.deliverable_sha256 || "";
      if (state.verifyMode === "url" && ms.deliverable_url) {
        document.getElementById("vf-url").value = ms.deliverable_url;
      }
    }
  });

  let lastComputedHash = "";
  document.getElementById("verify-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("vf-error");
    const btn = document.getElementById("vf-submit-btn");
    errEl.classList.add("hidden");

    const body = {};
    if (state.verifyMode === "url") {
      body.url = document.getElementById("vf-url").value.trim();
    } else {
      body.text = document.getElementById("vf-text").value;
    }

    const expected = document.getElementById("vf-expected").value.trim();
    if (expected) body.expectedSha256 = expected;

    const msRef = document.getElementById("vf-milestone-select").value;
    if (msRef) {
      const [bId, mIdx] = msRef.split(":").map(Number);
      body.bountyId = bId;
      body.milestoneIdx = mIdx;
    }

    try {
      btn.disabled = true;
      btn.textContent = "Computing SHA-256…";
      const result = await apiPost("/api/hash-verify", body);
      lastComputedHash = result.computed_sha256;

      document.getElementById("vf-output-empty").classList.add("hidden");
      document.getElementById("vf-output-ready").classList.remove("hidden");

      const banner = document.getElementById("vf-verdict-banner");
      banner.className = "verdict-banner";
      if (result.matched === true) {
        banner.classList.add("verdict-banner--match");
        banner.textContent = "✓ CRYPTOGRAPHIC MATCH — Artifact SHA-256 equals on-chain commitment";
      } else if (result.matched === false) {
        banner.classList.add("verdict-banner--mismatch");
        banner.textContent = "✕ SHA-256 MISMATCH — Artifact bytes do NOT match expected commitment";
      } else {
        banner.classList.add("verdict-banner--neutral");
        banner.textContent = "SHA-256 DIGEST COMPUTED (no expected digest supplied)";
      }

      document.getElementById("vf-res-computed").textContent = result.computed_sha256;
      document.getElementById("vf-res-expected").textContent =
        result.expected_sha256 || "— (not provided)";
      document.getElementById("vf-res-bytes").textContent = `${Number(result.byte_length).toLocaleString("en-US")} bytes${result.content_type ? ` · ${result.content_type}` : ""}`;
      document.getElementById("vf-res-source").textContent =
        result.mode === "url" ? result.source_url : "Raw UTF-8 text input";
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Compute & Verify SHA-256";
    }
  });

  document.getElementById("vf-copy-hash").addEventListener("click", () => {
    if (lastComputedHash) copyText(lastComputedHash, "SHA-256 digest copied!");
  });
}

function setVerifyMode(mode) {
  state.verifyMode = mode;
  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.mode === mode);
  });
  document.getElementById("vf-url-wrap").classList.toggle("hidden", mode !== "url");
  document.getElementById("vf-text-wrap").classList.toggle("hidden", mode !== "text");
}

// ---------- Boot ----------

renderCreateMilestones();
wireEvents();
refreshAll();
setInterval(refreshAll, 15_000);
