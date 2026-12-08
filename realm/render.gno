package veribounty

import (
	"chain/runtime"
	"chain/runtime/unsafe"
	"strconv"
	"strings"
)

func currentPkgPath() string {
	pkg := unsafe.CurrentRealm().PkgPath()
	if pkg == "" {
		return "gno.land/r/veribounty/escrow"
	}
	return pkg
}

func currentWebBase() string {
	pkg := currentPkgPath()
	if strings.HasPrefix(pkg, "gno.land") {
		return strings.TrimPrefix(pkg, "gno.land")
	}
	return pkg
}

func realmLink(subpath string) string {
	base := currentWebBase()
	if subpath == "" {
		return base
	}
	return base + ":" + subpath
}

func formatGnot(ugnot int64) string {
	if ugnot == 0 {
		return "0 GNOT"
	}
	neg := false
	v := ugnot
	if v < 0 {
		neg = true
		v = -v
	}
	whole := v / 1000000
	frac := v % 1000000
	sign := ""
	if neg {
		sign = "-"
	}
	if frac == 0 {
		return sign + strconv.FormatInt(whole, 10) + " GNOT"
	}
	fracStr := strconv.FormatInt(frac, 10)
	for len(fracStr) < 6 {
		fracStr = "0" + fracStr
	}
	fracStr = strings.TrimRight(fracStr, "0")
	return sign + strconv.FormatInt(whole, 10) + "." + fracStr + " GNOT"
}

func shortAddr(a address) string {
	s := string(a)
	if len(s) <= 16 {
		return s
	}
	return s[:10] + "..." + s[len(s)-6:]
}

func mdEscapeCell(s string) string {
	s = strings.ReplaceAll(s, "|", "\\|")
	s = strings.ReplaceAll(s, "\r\n", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, "\r", " ")
	return s
}

func jsonEscape(s string) string {
	var sb strings.Builder
	sb.WriteByte('"')
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch c {
		case '"':
			sb.WriteString(`\"`)
		case '\\':
			sb.WriteString(`\\`)
		case '\b':
			sb.WriteString(`\b`)
		case '\f':
			sb.WriteString(`\f`)
		case '\n':
			sb.WriteString(`\n`)
		case '\r':
			sb.WriteString(`\r`)
		case '\t':
			sb.WriteString(`\t`)
		default:
			if c < 0x20 {
				const hexDigits = "0123456789abcdef"
				sb.WriteString(`\u00`)
				sb.WriteByte(hexDigits[c>>4])
				sb.WriteByte(hexDigits[c&0x0f])
			} else {
				sb.WriteByte(c)
			}
		}
	}
	sb.WriteByte('"')
	return sb.String()
}

func countBountiesByStatus() (openCnt, disputedCnt, completedCnt, refundedCnt int64) {
	for _, b := range bounties {
		switch b.Status {
		case BountyOpen:
			openCnt++
		case BountyDisputed:
			disputedCnt++
		case BountyCompleted:
			completedCnt++
		case BountyRefunded:
			refundedCnt++
		}
	}
	return
}

// Render serves both human-readable gnoweb Markdown views and machine-readable JSON routes.
func Render(path string) string {
	path = strings.TrimPrefix(path, "/")

	switch {
	case path == "":
		return renderDashboard()
	case path == "leaderboard":
		return renderLeaderboard()
	case path == "api/stats.json":
		return renderStatsJSON()
	case path == "api/bounties.json":
		return renderBountiesJSON()
	case path == "api/leaderboard.json":
		return renderLeaderboardJSON()
	case strings.HasPrefix(path, "api/bounty/") && strings.HasSuffix(path, ".json"):
		idStr := strings.TrimSuffix(strings.TrimPrefix(path, "api/bounty/"), ".json")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id < 1 || id > int64(len(bounties)) {
			return `{"error":"bounty not found"}`
		}
		return renderBountyJSON(bounties[id-1])
	case strings.HasPrefix(path, "bounty/"):
		idStr := strings.TrimPrefix(path, "bounty/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id < 1 || id > int64(len(bounties)) {
			return renderNotFound(path)
		}
		return renderBountyDetail(bounties[id-1])
	default:
		if strings.HasPrefix(path, "api/") {
			return `{"error":"unknown api route"}`
		}
		return renderNotFound(path)
	}
}

func renderNotFound(path string) string {
	var sb strings.Builder
	sb.WriteString("# VeriBounty — Page Not Found\n\n")
	sb.WriteString("Unknown path: `" + path + "`\n\n")
	sb.WriteString("[Back to Dashboard](" + realmLink("") + ") | [Leaderboard](" + realmLink("leaderboard") + ")\n")
	return sb.String()
}

func renderDashboard() string {
	openCnt, disputedCnt, completedCnt, refundedCnt := countBountiesByStatus()
	pkg := currentPkgPath()

	var sb strings.Builder
	sb.WriteString("# VeriBounty — Verifiable Milestone Escrow on Gno.land\n\n")
	sb.WriteString("Trust-minimized `ugnot` milestone escrow with SHA-256 deliverable commitments, independent peer review trails, basis-point dispute arbitration, and on-chain reputation.\n\n")
	sb.WriteString("[Leaderboard](" + realmLink("leaderboard") + ") | ")
	sb.WriteString("[API: Stats](" + realmLink("api/stats.json") + ") | ")
	sb.WriteString("[API: Bounties](" + realmLink("api/bounties.json") + ") | ")
	sb.WriteString("[API: Leaderboard](" + realmLink("api/leaderboard.json") + ")\n\n")

	sb.WriteString("## Protocol Metrics\n\n")
	sb.WriteString("| Metric | Value |\n")
	sb.WriteString("| --- | --- |\n")
	sb.WriteString("| Total Value Locked (TVL) | **" + formatGnot(totalEscrowedUgnot) + "** (`" + strconv.FormatInt(totalEscrowedUgnot, 10) + " ugnot`) |\n")
	sb.WriteString("| Total Paid Out | **" + formatGnot(totalPaidUgnot) + "** (`" + strconv.FormatInt(totalPaidUgnot, 10) + " ugnot`) |\n")
	sb.WriteString("| Total Refunded | **" + formatGnot(totalRefundedUgnot) + "** (`" + strconv.FormatInt(totalRefundedUgnot, 10) + " ugnot`) |\n")
	sb.WriteString("| Total Bounties | " + strconv.Itoa(len(bounties)) + " |\n")
	sb.WriteString("| Open / Disputed / Completed / Refunded | " +
		strconv.FormatInt(openCnt, 10) + " / " +
		strconv.FormatInt(disputedCnt, 10) + " / " +
		strconv.FormatInt(completedCnt, 10) + " / " +
		strconv.FormatInt(refundedCnt, 10) + " |\n")
	sb.WriteString("| Current Block Height | `" + strconv.FormatInt(runtime.ChainHeight(), 10) + "` |\n\n")

	sb.WriteString("## Bounties\n\n")
	if len(bounties) == 0 {
		sb.WriteString("_No bounties created yet. Create the first verifiable bounty using `gnokey maketx call` below._\n\n")
	} else {
		sb.WriteString("| ID | Title | Category | Status | Milestones | Total | Escrowed | Expiry Block |\n")
		sb.WriteString("| --- | --- | --- | --- | --- | --- | --- | --- |\n")
		for i := len(bounties) - 1; i >= 0; i-- {
			b := bounties[i]
			settled := 0
			for _, ms := range b.Milestones {
				if ms.Status == StatusPaid || ms.Status == StatusResolved || ms.Status == StatusRefunded {
					settled++
				}
			}
			idStr := strconv.FormatInt(b.ID, 10)
			link := realmLink("bounty/" + idStr)
			sb.WriteString("| [#" + idStr + "](" + link + ") ")
			sb.WriteString("| [" + mdEscapeCell(b.Title) + "](" + link + ") ")
			sb.WriteString("| `" + mdEscapeCell(b.Category) + "` ")
			sb.WriteString("| **" + b.Status + "** ")
			sb.WriteString("| " + strconv.Itoa(settled) + "/" + strconv.Itoa(len(b.Milestones)) + " ")
			sb.WriteString("| " + formatGnot(b.TotalAmountUgnot) + " ")
			sb.WriteString("| " + formatGnot(b.EscrowedUgnot) + " ")
			sb.WriteString("| `" + strconv.FormatInt(b.ExpiryBlock, 10) + "` |\n")
		}
		sb.WriteString("\n")
	}

	sb.WriteString("## Quick Start — Create a Bounty\n\n")
	sb.WriteString("```bash\n")
	sb.WriteString("gnokey maketx call -pkgpath " + pkg + " \\\n")
	sb.WriteString("  -func CreateBounty \\\n")
	sb.WriteString("  -args \"Audit Escrow Realm\" \\\n")
	sb.WriteString("  -args \"Security review and fuzz tests for VeriBounty\" \\\n")
	sb.WriteString("  -args \"https://github.com/veribounty/escrow\" \\\n")
	sb.WriteString("  -args \"Security\" \\\n")
	sb.WriteString("  -args \"g1<ARBITER_ADDRESS>\" \\\n")
	sb.WriteString("  -args \"10000\" \\\n")
	sb.WriteString("  -args \"Threat Model|PoC & Report\" \\\n")
	sb.WriteString("  -args \"2000000,3000000\" \\\n")
	sb.WriteString("  -send \"5000000ugnot\" \\\n")
	sb.WriteString("  -gas-fee 1000000ugnot -gas-wanted 5000000 \\\n")
	sb.WriteString("  -broadcast -chainid onyx-1 <SPONSOR_KEY>\n")
	sb.WriteString("```\n")

	return sb.String()
}

func renderBountyDetail(b *Bounty) string {
	idStr := strconv.FormatInt(b.ID, 10)
	pkg := currentPkgPath()

	var sb strings.Builder
	sb.WriteString("# Bounty #" + idStr + ": " + b.Title + "\n\n")
	sb.WriteString("[Back to Dashboard](" + realmLink("") + ") | ")
	sb.WriteString("[Leaderboard](" + realmLink("leaderboard") + ") | ")
	sb.WriteString("[JSON API](" + realmLink("api/bounty/"+idStr+".json") + ")\n\n")

	sb.WriteString("## Overview\n\n")
	sb.WriteString(b.Description + "\n\n")

	sb.WriteString("| Field | Value |\n")
	sb.WriteString("| --- | --- |\n")
	sb.WriteString("| Status | **" + b.Status + "** |\n")
	sb.WriteString("| Category | `" + mdEscapeCell(b.Category) + "` |\n")
	sb.WriteString("| Sponsor | `" + string(b.Sponsor) + "` |\n")
	sb.WriteString("| Arbiter | `" + string(b.Arbiter) + "` |\n")
	if b.RepoURL != "" {
		sb.WriteString("| Repository | [" + b.RepoURL + "](" + b.RepoURL + ") |\n")
	}
	sb.WriteString("| Total Funded | " + formatGnot(b.TotalAmountUgnot) + " (`" + strconv.FormatInt(b.TotalAmountUgnot, 10) + " ugnot`) |\n")
	sb.WriteString("| Currently Escrowed | " + formatGnot(b.EscrowedUgnot) + " (`" + strconv.FormatInt(b.EscrowedUgnot, 10) + " ugnot`) |\n")
	sb.WriteString("| Paid to Contributors | " + formatGnot(b.PaidUgnot) + " (`" + strconv.FormatInt(b.PaidUgnot, 10) + " ugnot`) |\n")
	sb.WriteString("| Refunded to Sponsor | " + formatGnot(b.RefundedUgnot) + " (`" + strconv.FormatInt(b.RefundedUgnot, 10) + " ugnot`) |\n")
	sb.WriteString("| Created / Expiry Block | `" + strconv.FormatInt(b.CreatedBlock, 10) + "` / `" + strconv.FormatInt(b.ExpiryBlock, 10) + "` |\n\n")

	sb.WriteString("## Milestones\n\n")
	sb.WriteString("| # | Title | Reward | Status | Contributor | Reviews | Settled Payout |\n")
	sb.WriteString("| --- | --- | --- | --- | --- | --- | --- |\n")
	for _, ms := range b.Milestones {
		contribCell := "-"
		if ms.Contributor != "" {
			contribCell = "`" + shortAddr(ms.Contributor) + "`"
		}
		settledCell := "-"
		if ms.Status == StatusPaid || ms.Status == StatusResolved || ms.Status == StatusRefunded {
			settledCell = "Contrib: " + formatGnot(ms.ContributorPayout) + " / Sponsor: " + formatGnot(ms.SponsorRefund)
		}
		sb.WriteString("| " + strconv.Itoa(ms.Index) + " ")
		sb.WriteString("| " + mdEscapeCell(ms.Title) + " ")
		sb.WriteString("| " + formatGnot(ms.AmountUgnot) + " ")
		sb.WriteString("| **" + ms.Status + "** ")
		sb.WriteString("| " + contribCell + " ")
		sb.WriteString("| " + strconv.Itoa(len(ms.Reviews)) + " ")
		sb.WriteString("| " + settledCell + " |\n")
	}
	sb.WriteString("\n")

	for _, ms := range b.Milestones {
		sb.WriteString("### Milestone " + strconv.Itoa(ms.Index) + " — " + ms.Title + " (" + ms.Status + ")\n\n")
		sb.WriteString("- **Reward:** " + formatGnot(ms.AmountUgnot) + " (`" + strconv.FormatInt(ms.AmountUgnot, 10) + " ugnot`)\n")
		if ms.Contributor != "" {
			sb.WriteString("- **Contributor:** `" + string(ms.Contributor) + "`\n")
			sb.WriteString("- **Deliverable URL:** [" + ms.DeliverableURL + "](" + ms.DeliverableURL + ")\n")
			sb.WriteString("- **SHA-256 Commitment:** `" + ms.DeliverableSHA256 + "`\n")
			if ms.SubmissionNotes != "" {
				sb.WriteString("- **Submission Notes:** " + ms.SubmissionNotes + "\n")
			}
			sb.WriteString("- **Submitted Block:** `" + strconv.FormatInt(ms.SubmittedBlock, 10) + "`\n")
		}
		if ms.DisputeOpenedBy != "" {
			sb.WriteString("- **Dispute Opened By:** `" + string(ms.DisputeOpenedBy) + "` at block `" + strconv.FormatInt(ms.DisputeOpenedBlock, 10) + "`\n")
			sb.WriteString("- **Dispute Reason:** " + ms.DisputeReason + "\n")
		}
		if ms.ResolutionSummary != "" {
			sb.WriteString("- **Arbiter Resolution:** " + ms.ResolutionSummary + "\n")
		}
		if ms.SettledBlock > 0 {
			sb.WriteString("- **Settled Block:** `" + strconv.FormatInt(ms.SettledBlock, 10) + "` (Contributor: `" +
				strconv.FormatInt(ms.ContributorPayout, 10) + " ugnot`, Sponsor: `" +
				strconv.FormatInt(ms.SponsorRefund, 10) + " ugnot`)\n")
		}
		sb.WriteString("\n")

		if len(ms.Reviews) > 0 {
			sb.WriteString("#### Peer Review Audit Trail\n\n")
			sb.WriteString("| Reviewer | Verdict | Comment | Block |\n")
			sb.WriteString("| --- | --- | --- | --- |\n")
			for _, rev := range ms.Reviews {
				verdict := "REJECT"
				if rev.Approved {
					verdict = "APPROVE"
				}
				sb.WriteString("| `" + string(rev.Reviewer) + "` | **" + verdict + "** | " +
					mdEscapeCell(rev.Comment) + " | `" + strconv.FormatInt(rev.ReviewedBlock, 10) + "` |\n")
			}
			sb.WriteString("\n")
		}
	}

	sb.WriteString("## Interact via `gnokey`\n\n")
	sb.WriteString("```bash\n")
	sb.WriteString("# 1. Submit a milestone deliverable (with 64-hex SHA-256 commitment)\n")
	sb.WriteString("gnokey maketx call -pkgpath " + pkg + " -func SubmitMilestone \\\n")
	sb.WriteString("  -args \"" + idStr + "\" -args \"0\" \\\n")
	sb.WriteString("  -args \"https://github.com/org/repo/pull/1\" \\\n")
	sb.WriteString("  -args \"<64_HEX_SHA256>\" -args \"Deliverable notes\" \\\n")
	sb.WriteString("  -gas-fee 1000000ugnot -gas-wanted 5000000 -broadcast -chainid onyx-1 <CONTRIBUTOR_KEY>\n\n")

	sb.WriteString("# 2. Add an independent peer review\n")
	sb.WriteString("gnokey maketx call -pkgpath " + pkg + " -func AddPeerReview \\\n")
	sb.WriteString("  -args \"" + idStr + "\" -args \"0\" -args \"true\" -args \"Verified tests and SHA-256 artifact\" \\\n")
	sb.WriteString("  -gas-fee 1000000ugnot -gas-wanted 5000000 -broadcast -chainid onyx-1 <REVIEWER_KEY>\n\n")

	sb.WriteString("# 3. Approve milestone and release ugnot (Sponsor only)\n")
	sb.WriteString("gnokey maketx call -pkgpath " + pkg + " -func ApproveMilestone \\\n")
	sb.WriteString("  -args \"" + idStr + "\" -args \"0\" \\\n")
	sb.WriteString("  -gas-fee 1000000ugnot -gas-wanted 5000000 -broadcast -chainid onyx-1 <SPONSOR_KEY>\n\n")

	sb.WriteString("# 4. Open dispute (Sponsor or Contributor) / Resolve dispute (Arbiter only, bps 0..10000)\n")
	sb.WriteString("gnokey maketx call -pkgpath " + pkg + " -func OpenDispute \\\n")
	sb.WriteString("  -args \"" + idStr + "\" -args \"0\" -args \"Scope discrepancy\" \\\n")
	sb.WriteString("  -gas-fee 1000000ugnot -gas-wanted 5000000 -broadcast -chainid onyx-1 <CALLER_KEY>\n")
	sb.WriteString("gnokey maketx call -pkgpath " + pkg + " -func ResolveDispute \\\n")
	sb.WriteString("  -args \"" + idStr + "\" -args \"0\" -args \"6000\" -args \"60/40 split based on delivered milestones\" \\\n")
	sb.WriteString("  -gas-fee 1000000ugnot -gas-wanted 5000000 -broadcast -chainid onyx-1 <ARBITER_KEY>\n\n")

	sb.WriteString("# 5. Claim expired refund for OPEN milestones after block " + strconv.FormatInt(b.ExpiryBlock, 10) + " (Sponsor only)\n")
	sb.WriteString("gnokey maketx call -pkgpath " + pkg + " -func ClaimExpiredRefund \\\n")
	sb.WriteString("  -args \"" + idStr + "\" \\\n")
	sb.WriteString("  -gas-fee 1000000ugnot -gas-wanted 5000000 -broadcast -chainid onyx-1 <SPONSOR_KEY>\n")
	sb.WriteString("```\n")

	return sb.String()
}

func renderLeaderboard() string {
	sorted := getSortedReputations()

	var sb strings.Builder
	sb.WriteString("# VeriBounty — Reputation Leaderboard\n\n")
	sb.WriteString("[Back to Dashboard](" + realmLink("") + ") | ")
	sb.WriteString("[API: Leaderboard JSON](" + realmLink("api/leaderboard.json") + ")\n\n")
	sb.WriteString("Reputation Score = `CompletedMilestones * 100 + ConsensusReviews * 25 + ReviewsSubmitted * 10 + floor(TotalEarnedUgnot / 1_000_000)`.\n\n")

	if len(sorted) == 0 {
		sb.WriteString("_No contributor or reviewer reputation recorded yet._\n")
		return sb.String()
	}

	sb.WriteString("| Rank | Address | Score | Completed Milestones | Total Earned | Reviews Submitted | Consensus Reviews |\n")
	sb.WriteString("| --- | --- | --- | --- | --- | --- | --- |\n")
	for i, entry := range sorted {
		sb.WriteString("| #" + strconv.Itoa(i+1) + " ")
		sb.WriteString("| `" + string(entry.Address) + "` ")
		sb.WriteString("| **" + strconv.FormatInt(entry.Score, 10) + "** ")
		sb.WriteString("| " + strconv.FormatInt(entry.CompletedMilestones, 10) + " ")
		sb.WriteString("| " + formatGnot(entry.TotalEarnedUgnot) + " (`" + strconv.FormatInt(entry.TotalEarnedUgnot, 10) + " ugnot`) ")
		sb.WriteString("| " + strconv.FormatInt(entry.ReviewsSubmitted, 10) + " ")
		sb.WriteString("| " + strconv.FormatInt(entry.ConsensusReviews, 10) + " |\n")
	}

	return sb.String()
}

func renderStatsJSON() string {
	openCnt, disputedCnt, completedCnt, refundedCnt := countBountiesByStatus()
	var sb strings.Builder
	sb.WriteString("{")
	sb.WriteString(`"protocol":"VeriBounty",`)
	sb.WriteString(`"pkg_path":` + jsonEscape(currentPkgPath()) + `,`)
	sb.WriteString(`"chain_height":` + strconv.FormatInt(runtime.ChainHeight(), 10) + `,`)
	sb.WriteString(`"total_bounties":` + strconv.Itoa(len(bounties)) + `,`)
	sb.WriteString(`"open_bounties":` + strconv.FormatInt(openCnt, 10) + `,`)
	sb.WriteString(`"disputed_bounties":` + strconv.FormatInt(disputedCnt, 10) + `,`)
	sb.WriteString(`"completed_bounties":` + strconv.FormatInt(completedCnt, 10) + `,`)
	sb.WriteString(`"refunded_bounties":` + strconv.FormatInt(refundedCnt, 10) + `,`)
	sb.WriteString(`"total_escrowed_ugnot":` + strconv.FormatInt(totalEscrowedUgnot, 10) + `,`)
	sb.WriteString(`"total_paid_ugnot":` + strconv.FormatInt(totalPaidUgnot, 10) + `,`)
	sb.WriteString(`"total_refunded_ugnot":` + strconv.FormatInt(totalRefundedUgnot, 10) + `,`)
	sb.WriteString(`"reputation_entries":` + strconv.Itoa(len(reputations)))
	sb.WriteString("}")
	return sb.String()
}

func writeBountyJSON(sb *strings.Builder, b *Bounty) {
	sb.WriteString("{")
	sb.WriteString(`"id":` + strconv.FormatInt(b.ID, 10) + `,`)
	sb.WriteString(`"title":` + jsonEscape(b.Title) + `,`)
	sb.WriteString(`"description":` + jsonEscape(b.Description) + `,`)
	sb.WriteString(`"repo_url":` + jsonEscape(b.RepoURL) + `,`)
	sb.WriteString(`"category":` + jsonEscape(b.Category) + `,`)
	sb.WriteString(`"sponsor":` + jsonEscape(string(b.Sponsor)) + `,`)
	sb.WriteString(`"arbiter":` + jsonEscape(string(b.Arbiter)) + `,`)
	sb.WriteString(`"total_amount_ugnot":` + strconv.FormatInt(b.TotalAmountUgnot, 10) + `,`)
	sb.WriteString(`"escrowed_ugnot":` + strconv.FormatInt(b.EscrowedUgnot, 10) + `,`)
	sb.WriteString(`"paid_ugnot":` + strconv.FormatInt(b.PaidUgnot, 10) + `,`)
	sb.WriteString(`"refunded_ugnot":` + strconv.FormatInt(b.RefundedUgnot, 10) + `,`)
	sb.WriteString(`"created_block":` + strconv.FormatInt(b.CreatedBlock, 10) + `,`)
	sb.WriteString(`"expiry_block":` + strconv.FormatInt(b.ExpiryBlock, 10) + `,`)
	sb.WriteString(`"status":` + jsonEscape(b.Status) + `,`)
	sb.WriteString(`"milestones":[`)
	for i, ms := range b.Milestones {
		if i > 0 {
			sb.WriteByte(',')
		}
		sb.WriteString("{")
		sb.WriteString(`"index":` + strconv.Itoa(ms.Index) + `,`)
		sb.WriteString(`"title":` + jsonEscape(ms.Title) + `,`)
		sb.WriteString(`"amount_ugnot":` + strconv.FormatInt(ms.AmountUgnot, 10) + `,`)
		sb.WriteString(`"status":` + jsonEscape(ms.Status) + `,`)
		sb.WriteString(`"contributor":` + jsonEscape(string(ms.Contributor)) + `,`)
		sb.WriteString(`"deliverable_url":` + jsonEscape(ms.DeliverableURL) + `,`)
		sb.WriteString(`"deliverable_sha256":` + jsonEscape(ms.DeliverableSHA256) + `,`)
		sb.WriteString(`"submission_notes":` + jsonEscape(ms.SubmissionNotes) + `,`)
		sb.WriteString(`"submitted_block":` + strconv.FormatInt(ms.SubmittedBlock, 10) + `,`)
		sb.WriteString(`"dispute_opened_by":` + jsonEscape(string(ms.DisputeOpenedBy)) + `,`)
		sb.WriteString(`"dispute_reason":` + jsonEscape(ms.DisputeReason) + `,`)
		sb.WriteString(`"dispute_opened_block":` + strconv.FormatInt(ms.DisputeOpenedBlock, 10) + `,`)
		sb.WriteString(`"resolution_summary":` + jsonEscape(ms.ResolutionSummary) + `,`)
		sb.WriteString(`"contributor_payout":` + strconv.FormatInt(ms.ContributorPayout, 10) + `,`)
		sb.WriteString(`"sponsor_refund":` + strconv.FormatInt(ms.SponsorRefund, 10) + `,`)
		sb.WriteString(`"settled_block":` + strconv.FormatInt(ms.SettledBlock, 10) + `,`)
		sb.WriteString(`"reviews":[`)
		for j, rev := range ms.Reviews {
			if j > 0 {
				sb.WriteByte(',')
			}
			approvedStr := "false"
			if rev.Approved {
				approvedStr = "true"
			}
			sb.WriteString("{")
			sb.WriteString(`"reviewer":` + jsonEscape(string(rev.Reviewer)) + `,`)
			sb.WriteString(`"approved":` + approvedStr + `,`)
			sb.WriteString(`"comment":` + jsonEscape(rev.Comment) + `,`)
			sb.WriteString(`"reviewed_block":` + strconv.FormatInt(rev.ReviewedBlock, 10))
			sb.WriteString("}")
		}
		sb.WriteString("]}")
	}
	sb.WriteString("]}")
}

func renderBountiesJSON() string {
	var sb strings.Builder
	sb.WriteByte('[')
	for i, b := range bounties {
		if i > 0 {
			sb.WriteByte(',')
		}
		writeBountyJSON(&sb, b)
	}
	sb.WriteByte(']')
	return sb.String()
}

func renderBountyJSON(b *Bounty) string {
	var sb strings.Builder
	writeBountyJSON(&sb, b)
	return sb.String()
}

func renderLeaderboardJSON() string {
	sorted := getSortedReputations()
	var sb strings.Builder
	sb.WriteByte('[')
	for i, entry := range sorted {
		if i > 0 {
			sb.WriteByte(',')
		}
		sb.WriteString("{")
		sb.WriteString(`"rank":` + strconv.Itoa(i+1) + `,`)
		sb.WriteString(`"address":` + jsonEscape(string(entry.Address)) + `,`)
		sb.WriteString(`"score":` + strconv.FormatInt(entry.Score, 10) + `,`)
		sb.WriteString(`"completed_milestones":` + strconv.FormatInt(entry.CompletedMilestones, 10) + `,`)
		sb.WriteString(`"total_earned_ugnot":` + strconv.FormatInt(entry.TotalEarnedUgnot, 10) + `,`)
		sb.WriteString(`"reviews_submitted":` + strconv.FormatInt(entry.ReviewsSubmitted, 10) + `,`)
		sb.WriteString(`"consensus_reviews":` + strconv.FormatInt(entry.ConsensusReviews, 10))
		sb.WriteString("}")
	}
	sb.WriteByte(']')
	return sb.String()
}
