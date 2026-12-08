package veribounty

import (
	"chain"
	"chain/banker"
	"chain/runtime"
	"strings"
	"testing"
)

var (
	addrSponsor     = chain.PackageAddress("gno.land/r/veribounty/test_sponsor")
	addrArbiter     = chain.PackageAddress("gno.land/r/veribounty/test_arbiter")
	addrContributor = chain.PackageAddress("gno.land/r/veribounty/test_contributor")
	addrReviewer1   = chain.PackageAddress("gno.land/r/veribounty/test_reviewer1")
	addrReviewer2   = chain.PackageAddress("gno.land/r/veribounty/test_reviewer2")
	addrOutsider    = chain.PackageAddress("gno.land/r/veribounty/test_outsider")
	realmAddr       = chain.PackageAddress("gno.land/r/g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p/veribounty")
)

const (
	validSHA256Lower = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	validSHA256Upper = "ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789"
	validDeliverable = "https://github.com/veribounty/submissions/pull/42"
)

func resetState() {
	nextBountyID = 1
	bounties = nil
	reputations = nil
	reputationIdxByAcc = make(map[address]int)
	totalEscrowedUgnot = 0
	totalPaidUgnot = 0
	totalRefundedUgnot = 0
}

func assertPanics(t *testing.T, label string, wantSubstr string, fn func()) {
	t.Helper()
	r := revive(fn)
	if r == nil {
		t.Fatalf("%s: expected panic containing %q, but did not panic", label, wantSubstr)
	}
	var recovered string
	switch v := r.(type) {
	case string:
		recovered = v
	case error:
		recovered = v.Error()
	default:
		recovered = "non-string panic"
	}
	if wantSubstr != "" && !strings.Contains(recovered, wantSubstr) {
		t.Fatalf("%s: expected panic containing %q, got %q", label, wantSubstr, recovered)
	}
}

// setSend sets OriginSend and optionally credits realmAddr (matching live MsgCall ante behavior).
// Callers must invoke testing.SetRealm(...) directly in the test frame so cur is updated.
func setSend(sendAmt int64, denom string, creditRealm bool) {
	if sendAmt > 0 {
		coins := chain.NewCoins(chain.NewCoin(denom, sendAmt))
		if creditRealm {
			testing.IssueCoins(realmAddr, coins)
		}
		testing.SetOriginSend(coins)
	} else {
		testing.SetOriginSend(chain.NewCoins())
	}
}

func balanceOf(addr address) int64 {
	bkr := banker.NewReadonlyBanker()
	return bkr.GetCoin(addr, Denom)
}

func TestCreateBountyExactFunding(cur realm, t *testing.T) {
	resetState()

	setSend(5000000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(
		cross(cur),
		"Build VeriBounty UI",
		"Create an interactive dashboard for Gno.land Onyx",
		"https://github.com/veribounty/ui",
		"Frontend",
		addrArbiter,
		100,
		"Wireframes|Implementation",
		"2000000,3000000",
	)

	if id != 1 {
		t.Fatalf("expected bounty id 1, got %d", id)
	}
	if GetBountyCount() != 1 {
		t.Fatalf("expected bounty count 1, got %d", GetBountyCount())
	}
	if GetTotalEscrowedUgnot() != 5000000 {
		t.Fatalf("expected total escrowed 5000000, got %d", GetTotalEscrowedUgnot())
	}
	if GetTotalPaidUgnot() != 0 || GetTotalRefundedUgnot() != 0 {
		t.Fatalf("expected zero paid and refunded initially")
	}

	b := getBountyOrPanic(id)
	if len(b.Milestones) != 2 {
		t.Fatalf("expected 2 milestones, got %d", len(b.Milestones))
	}
	if b.Milestones[0].AmountUgnot != 2000000 || b.Milestones[1].AmountUgnot != 3000000 {
		t.Fatalf("unexpected milestone amounts")
	}
	if b.Status != BountyOpen {
		t.Fatalf("expected status OPEN, got %s", b.Status)
	}
}

func TestCreateBountyRejectInvalidFundingAndMilestones(cur realm, t *testing.T) {
	resetState()

	// Underfunded
	setSend(4999999, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "underfunded", "must exactly equal", func() {
		CreateBounty(cross(cur), "T", "D", "https://example.com", "Core", addrArbiter, 50, "M1|M2", "2000000,3000000")
	})

	// Overfunded
	setSend(5000001, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "overfunded", "must exactly equal", func() {
		CreateBounty(cross(cur), "T", "D", "https://example.com", "Core", addrArbiter, 50, "M1|M2", "2000000,3000000")
	})

	// Zero sent
	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "zero sent", "exact ugnot coins only", func() {
		CreateBounty(cross(cur), "T", "D", "https://example.com", "Core", addrArbiter, 50, "M1", "1000000")
	})

	// Wrong denom
	setSend(1000000, "uatom", false)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "wrong denom", "exact ugnot coins only", func() {
		CreateBounty(cross(cur), "T", "D", "https://example.com", "Core", addrArbiter, 50, "M1", "1000000")
	})

	// Zero milestone amount
	setSend(1000000, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "zero milestone amount", "positive integer", func() {
		CreateBounty(cross(cur), "T", "D", "https://example.com", "Core", addrArbiter, 50, "M1|M2", "1000000,0")
	})

	// Mismatched milestones
	setSend(1000000, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "mismatched milestones", "mismatch", func() {
		CreateBounty(cross(cur), "T", "D", "https://example.com", "Core", addrArbiter, 50, "M1|M2", "1000000")
	})

	// Sponsor cannot be arbiter
	setSend(1000000, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "sponsor == arbiter", "arbiter cannot be the sponsor", func() {
		CreateBounty(cross(cur), "T", "D", "https://example.com", "Core", addrSponsor, 50, "M1", "1000000")
	})

	// Non-HTTPS repo URL
	setSend(1000000, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "http repo url", "https://", func() {
		CreateBounty(cross(cur), "T", "D", "http://insecure.example.com", "Core", addrArbiter, 50, "M1", "1000000")
	})
}

func TestSubmitMilestoneValidAndRejectInvalid(cur realm, t *testing.T) {
	resetState()

	setSend(1000000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), "CLI Tool", "Build CLI", "https://github.com/org/cli", "Tooling", addrArbiter, 100, "Release v1", "1000000")

	// Sponsor cannot submit
	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "sponsor submit", "sponsor cannot submit", func() {
		SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "notes")
	})

	// Arbiter cannot submit
	testing.SetRealm(testing.NewUserRealm(addrArbiter))
	assertPanics(t, "arbiter submit", "arbiter cannot submit", func() {
		SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "notes")
	})

	// Non-HTTPS URL rejected
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	assertPanics(t, "http url", "https://", func() {
		SubmitMilestone(cross(cur), id, 0, "http://github.com/org/repo/pull/1", validSHA256Lower, "notes")
	})

	// Short SHA-256 rejected
	assertPanics(t, "short sha256", "64-character hex", func() {
		SubmitMilestone(cross(cur), id, 0, validDeliverable, "deadbeef", "notes")
	})

	// Non-hex SHA-256 rejected
	badHex := "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"
	assertPanics(t, "non-hex sha256", "64-character hex", func() {
		SubmitMilestone(cross(cur), id, 0, validDeliverable, badHex, "notes")
	})

	// Valid submission with uppercase SHA-256 -> normalized lowercase
	SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Upper, "All tests passing")
	b := getBountyOrPanic(id)
	ms := b.Milestones[0]
	if ms.Status != StatusSubmitted {
		t.Fatalf("expected SUBMITTED, got %s", ms.Status)
	}
	if ms.DeliverableSHA256 != strings.ToLower(validSHA256Upper) {
		t.Fatalf("expected lowercase sha256, got %s", ms.DeliverableSHA256)
	}
	if ms.Contributor != addrContributor {
		t.Fatalf("expected contributor %s, got %s", addrContributor, ms.Contributor)
	}

	// Resubmission rejected
	assertPanics(t, "resubmit", "not open", func() {
		SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "overwrite attempt")
	})
}

func TestPeerReviewValidAndRejectSelfOrDuplicate(cur realm, t *testing.T) {
	resetState()

	setSend(1000000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), "Docs", "Write docs", "", "Docs", addrArbiter, 100, "Guide", "1000000")

	// Review before submission rejected
	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrReviewer1))
	assertPanics(t, "review open", "must be submitted", func() {
		AddPeerReview(cross(cur), id, 0, true, "premature")
	})

	testing.SetRealm(testing.NewUserRealm(addrContributor))
	SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "done")

	// Sponsor cannot review
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "sponsor review", "sponsor cannot peer review", func() {
		AddPeerReview(cross(cur), id, 0, true, "looks good")
	})

	// Contributor self-review rejected
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	assertPanics(t, "self review", "contributor cannot peer review", func() {
		AddPeerReview(cross(cur), id, 0, true, "self approve")
	})

	// Arbiter review rejected
	testing.SetRealm(testing.NewUserRealm(addrArbiter))
	assertPanics(t, "arbiter review", "arbiter cannot submit peer review", func() {
		AddPeerReview(cross(cur), id, 0, true, "arbiter comment")
	})

	// Valid peer review
	testing.SetRealm(testing.NewUserRealm(addrReviewer1))
	AddPeerReview(cross(cur), id, 0, true, "Verified hash and tests")

	// Duplicate peer review by same address rejected
	assertPanics(t, "duplicate review", "duplicate peer review", func() {
		AddPeerReview(cross(cur), id, 0, false, "second vote")
	})

	// Second independent reviewer allowed
	testing.SetRealm(testing.NewUserRealm(addrReviewer2))
	AddPeerReview(cross(cur), id, 0, false, "Needs edge-case test")

	ms := getBountyOrPanic(id).Milestones[0]
	if len(ms.Reviews) != 2 {
		t.Fatalf("expected 2 reviews, got %d", len(ms.Reviews))
	}
}

func TestApproveMilestonePayoutAndPreventDoublePay(cur realm, t *testing.T) {
	resetState()

	setSend(2500000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), "SDK", "Build SDK", "https://github.com/org/sdk", "SDK", addrArbiter, 100, "Core", "2500000")

	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "ready")

	testing.SetRealm(testing.NewUserRealm(addrReviewer1))
	AddPeerReview(cross(cur), id, 0, true, "LGTM")

	// Outsider cannot approve
	testing.SetRealm(testing.NewUserRealm(addrOutsider))
	assertPanics(t, "outsider approve", "only sponsor", func() {
		ApproveMilestone(cross(cur), id, 0)
	})

	contribBefore := balanceOf(addrContributor)

	// Sponsor approves -> exact ugnot transfer
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	ApproveMilestone(cross(cur), id, 0)

	contribAfter := balanceOf(addrContributor)
	if contribAfter-contribBefore != 2500000 {
		t.Fatalf("expected contributor delta 2500000, got %d", contribAfter-contribBefore)
	}
	if GetTotalEscrowedUgnot() != 0 {
		t.Fatalf("expected 0 escrowed after payout, got %d", GetTotalEscrowedUgnot())
	}
	if GetTotalPaidUgnot() != 2500000 {
		t.Fatalf("expected 2500000 paid, got %d", GetTotalPaidUgnot())
	}

	b := getBountyOrPanic(id)
	if b.Status != BountyCompleted {
		t.Fatalf("expected bounty COMPLETED, got %s", b.Status)
	}

	// Prevent double-pay
	assertPanics(t, "double approve", "not in submitted state", func() {
		ApproveMilestone(cross(cur), id, 0)
	})
}

func TestDisputeArbitrationConservationSplit(cur realm, t *testing.T) {
	resetState()

	// Odd amount (3,333,333 ugnot) proves zero-dust conservation on 6000 bps (60/40).
	const amount = int64(3333333)
	setSend(amount, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), "Audit", "Full audit", "https://github.com/org/audit", "Security", addrArbiter, 100, "Report", "3333333")

	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "submitted")

	testing.SetRealm(testing.NewUserRealm(addrReviewer1))
	AddPeerReview(cross(cur), id, 0, true, "Mostly complete")
	testing.SetRealm(testing.NewUserRealm(addrReviewer2))
	AddPeerReview(cross(cur), id, 0, false, "Missing section 3")

	// Outsider cannot open dispute
	testing.SetRealm(testing.NewUserRealm(addrOutsider))
	assertPanics(t, "outsider dispute", "only sponsor or milestone contributor", func() {
		OpenDispute(cross(cur), id, 0, "random")
	})

	// Sponsor opens dispute
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	OpenDispute(cross(cur), id, 0, "Section 3 missing")

	if getBountyOrPanic(id).Status != BountyDisputed {
		t.Fatalf("expected bounty DISPUTED")
	}

	// Unauthorized arbiter rejected
	assertPanics(t, "sponsor resolve", "only designated arbiter", func() {
		ResolveDispute(cross(cur), id, 0, 5000, "self resolve")
	})

	// Invalid bps rejected
	testing.SetRealm(testing.NewUserRealm(addrArbiter))
	assertPanics(t, "negative bps", "between 0 and 10000", func() {
		ResolveDispute(cross(cur), id, 0, -1, "bad")
	})
	assertPanics(t, "excess bps", "between 0 and 10000", func() {
		ResolveDispute(cross(cur), id, 0, 10001, "bad")
	})

	contribBefore := balanceOf(addrContributor)
	sponsorBefore := balanceOf(addrSponsor)

	// Arbiter resolves 6000 bps (60% contributor, 40% sponsor + dust)
	ResolveDispute(cross(cur), id, 0, 6000, "60/40 split for partial delivery")

	contribAfter := balanceOf(addrContributor)
	sponsorAfter := balanceOf(addrSponsor)

	expectedContrib := (amount * 6000) / 10000  // 1,999,999
	expectedSponsor := amount - expectedContrib // 1,333,334
	if expectedContrib+expectedSponsor != amount {
		t.Fatalf("conservation check failed")
	}
	if contribAfter-contribBefore != expectedContrib {
		t.Fatalf("expected contributor delta %d, got %d", expectedContrib, contribAfter-contribBefore)
	}
	if sponsorAfter-sponsorBefore != expectedSponsor {
		t.Fatalf("expected sponsor delta %d, got %d", expectedSponsor, sponsorAfter-sponsorBefore)
	}
	if GetTotalEscrowedUgnot() != 0 {
		t.Fatalf("expected 0 escrowed after resolution, got %d", GetTotalEscrowedUgnot())
	}
	if GetTotalPaidUgnot() != expectedContrib || GetTotalRefundedUgnot() != expectedSponsor {
		t.Fatalf("unexpected totals: paid=%d refunded=%d", GetTotalPaidUgnot(), GetTotalRefundedUgnot())
	}

	// Cannot resolve twice
	assertPanics(t, "double resolve", "not disputed", func() {
		ResolveDispute(cross(cur), id, 0, 5000, "again")
	})
}

func TestDisputeEdgeSplitsZeroAndFull(cur realm, t *testing.T) {
	resetState()

	setSend(3000000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), "Edge Splits", "Test 0 and 10000 bps", "", "Core", addrArbiter, 100, "M0|M1", "1000000,2000000")

	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "m0")
	SubmitMilestone(cross(cur), id, 1, validDeliverable, validSHA256Lower, "m1")

	testing.SetRealm(testing.NewUserRealm(addrReviewer1))
	AddPeerReview(cross(cur), id, 0, false, "M0 invalid")
	AddPeerReview(cross(cur), id, 1, true, "M1 great")

	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	OpenDispute(cross(cur), id, 0, "M0 rejected")
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	OpenDispute(cross(cur), id, 1, "Sponsor unresponsive")

	sponsorBefore := balanceOf(addrSponsor)
	contribBefore := balanceOf(addrContributor)

	testing.SetRealm(testing.NewUserRealm(addrArbiter))
	ResolveDispute(cross(cur), id, 0, 0, "Full refund to sponsor")
	ResolveDispute(cross(cur), id, 1, 10000, "Full award to contributor")

	if balanceOf(addrSponsor)-sponsorBefore != 1000000 {
		t.Fatalf("expected sponsor full refund 1000000")
	}
	if balanceOf(addrContributor)-contribBefore != 2000000 {
		t.Fatalf("expected contributor full payout 2000000")
	}
	// Reviewer1 agreed with BOTH outcomes (REJECT on 0 bps, APPROVE on 10000 bps) -> 2 consensus reviews!
	rep := getOrCreateReputation(addrReviewer1)
	if rep.ReviewsSubmitted != 2 || rep.ConsensusReviews != 2 {
		t.Fatalf("expected reviewer1 2/2 consensus, got %d/%d", rep.ConsensusReviews, rep.ReviewsSubmitted)
	}
}

func TestExpiredRefundAndPreventPrematureRefund(cur realm, t *testing.T) {
	resetState()

	setSend(3000000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), "Expiring Task", "Two milestones", "", "Core", addrArbiter, 10, "M0|M1", "1000000,2000000")

	// Contributor submits M0 before expiry; M1 remains OPEN
	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "M0 done before expiry")

	// Premature refund rejected
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	assertPanics(t, "premature refund", "not expired yet", func() {
		ClaimExpiredRefund(cross(cur), id)
	})

	// Advance chain height past ExpiryBlock
	testing.SkipHeights(11)

	// Non-sponsor cannot claim refund
	testing.SetRealm(testing.NewUserRealm(addrOutsider))
	assertPanics(t, "outsider refund", "only sponsor", func() {
		ClaimExpiredRefund(cross(cur), id)
	})

	// Sponsor claims refund: ONLY M1 (OPEN, 2000000) is refunded; M0 (SUBMITTED, 1000000) stays protected!
	sponsorBefore := balanceOf(addrSponsor)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	refunded := ClaimExpiredRefund(cross(cur), id)

	if refunded != 2000000 {
		t.Fatalf("expected refund 2000000, got %d", refunded)
	}
	if balanceOf(addrSponsor)-sponsorBefore != 2000000 {
		t.Fatalf("expected sponsor balance delta 2000000")
	}
	if GetTotalEscrowedUgnot() != 1000000 {
		t.Fatalf("expected 1000000 still escrowed for submitted M0, got %d", GetTotalEscrowedUgnot())
	}

	b := getBountyOrPanic(id)
	if b.Milestones[0].Status != StatusSubmitted {
		t.Fatalf("submitted milestone must remain protected, got %s", b.Milestones[0].Status)
	}
	if b.Milestones[1].Status != StatusRefunded {
		t.Fatalf("open milestone should be REFUNDED, got %s", b.Milestones[1].Status)
	}

	// Second refund call fails because no OPEN milestones remain
	assertPanics(t, "double refund", "no open milestones", func() {
		ClaimExpiredRefund(cross(cur), id)
	})
}

func TestSubmitMilestoneAfterExpiryRejected(cur realm, t *testing.T) {
	resetState()

	setSend(1000000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), "Short Window", "Expires quickly", "", "Core", addrArbiter, 5, "M0", "1000000")

	testing.SkipHeights(6)

	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	assertPanics(t, "expired submit", "bounty has expired", func() {
		SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "too late")
	})
}

func TestReputationLeaderboardAccuracy(cur realm, t *testing.T) {
	resetState()

	setSend(5000000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), "Rep Test", "Verify scoring", "", "Protocol", addrArbiter, 100, "M0|M1", "2000000,3000000")

	// M0: contributor submits, reviewer1 approves, reviewer2 rejects, sponsor approves
	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "M0")

	testing.SetRealm(testing.NewUserRealm(addrReviewer1))
	AddPeerReview(cross(cur), id, 0, true, "Great work")
	testing.SetRealm(testing.NewUserRealm(addrReviewer2))
	AddPeerReview(cross(cur), id, 0, false, "Disagree")

	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	ApproveMilestone(cross(cur), id, 0)

	// M1: contributor submits, reviewer1 approves, sponsor approves
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	SubmitMilestone(cross(cur), id, 1, validDeliverable, validSHA256Lower, "M1")
	testing.SetRealm(testing.NewUserRealm(addrReviewer1))
	AddPeerReview(cross(cur), id, 1, true, "Verified")
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	ApproveMilestone(cross(cur), id, 1)

	sorted := getSortedReputations()
	if len(sorted) != 3 {
		t.Fatalf("expected 3 reputation entries, got %d", len(sorted))
	}

	// Contributor: 2 completed (200) + 5 GNOT earned (5) = 205
	if sorted[0].Address != addrContributor || sorted[0].Score != 205 || sorted[0].CompletedMilestones != 2 || sorted[0].TotalEarnedUgnot != 5000000 {
		t.Fatalf("unexpected rank 1 contributor entry: %+v", sorted[0])
	}
	// Reviewer1: 2 reviews (20) + 2 consensus (50) = 70
	if sorted[1].Address != addrReviewer1 || sorted[1].Score != 70 || sorted[1].ReviewsSubmitted != 2 || sorted[1].ConsensusReviews != 2 {
		t.Fatalf("unexpected rank 2 reviewer1 entry: %+v", sorted[1])
	}
	// Reviewer2: 1 review (10) + 0 consensus (0) = 10
	if sorted[2].Address != addrReviewer2 || sorted[2].Score != 10 || sorted[2].ReviewsSubmitted != 1 || sorted[2].ConsensusReviews != 0 {
		t.Fatalf("unexpected rank 3 reviewer2 entry: %+v", sorted[2])
	}
}

func TestRenderMarkdownRoutes(cur realm, t *testing.T) {
	resetState()

	setSend(4000000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), "Gno Indexer", "Build event indexer", "https://github.com/veribounty/indexer", "Infra", addrArbiter, 50, "Parser|API", "1500000,2500000")

	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "Parser complete")

	testing.SetRealm(testing.NewUserRealm(addrReviewer1))
	AddPeerReview(cross(cur), id, 0, true, "SHA-256 verified")

	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	ApproveMilestone(cross(cur), id, 0)

	// Restore code realm context for Render() calls
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/veribounty/escrow"))

	// Dashboard
	dash := Render("")
	for _, want := range []string{
		"# VeriBounty",
		"2.5 GNOT",
		"1.5 GNOT",
		":bounty/1",
		":leaderboard",
		":api/stats.json",
		":api/bounties.json",
		"Gno Indexer",
	} {
		if !strings.Contains(dash, want) {
			t.Fatalf("dashboard missing %q:\n%s", want, dash)
		}
	}

	// Bounty Detail
	detail := Render("bounty/1")
	for _, want := range []string{
		"# Bounty #1: Gno Indexer",
		validSHA256Lower,
		"SHA-256 verified",
		"gnokey maketx call",
		"SubmitMilestone",
		"AddPeerReview",
		"ApproveMilestone",
		"ResolveDispute",
		"ClaimExpiredRefund",
	} {
		if !strings.Contains(detail, want) {
			t.Fatalf("bounty detail missing %q:\n%s", want, detail)
		}
	}

	// Leaderboard
	lb := Render("leaderboard")
	for _, want := range []string{
		"# VeriBounty — Reputation Leaderboard",
		string(addrContributor),
		string(addrReviewer1),
	} {
		if !strings.Contains(lb, want) {
			t.Fatalf("leaderboard missing %q:\n%s", want, lb)
		}
	}

	// Not found
	nf := Render("bounty/999")
	if !strings.Contains(nf, "Page Not Found") {
		t.Fatalf("expected 404 markdown, got:\n%s", nf)
	}
}

func TestRenderJSONRoutesAndEscaping(cur realm, t *testing.T) {
	resetState()

	// Include characters that require strict JSON escaping: quotes, backslashes, newlines.
	trickyTitle := `Build "Safe" \Escrow\ Engine`
	trickyDesc := "Line 1\nLine 2 with \"quotes\" and \\slashes\\"
	setSend(1000000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), trickyTitle, trickyDesc, "https://github.com/veribounty/core", "Core", addrArbiter, 100, "Spec \"A\"", "1000000")

	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrContributor))
	SubmitMilestone(cross(cur), id, 0, validDeliverable, validSHA256Lower, "Notes:\n\"ok\"\\1")

	testing.SetRealm(testing.NewUserRealm(addrReviewer1))
	AddPeerReview(cross(cur), id, 0, true, "Reviewed \"Spec\"\\ok")

	testing.SetRealm(testing.NewCodeRealm("gno.land/r/veribounty/escrow"))

	statsJSON := Render("api/stats.json")
	if !strings.HasPrefix(statsJSON, "{") || !strings.HasSuffix(statsJSON, "}") {
		t.Fatalf("invalid stats JSON envelope: %s", statsJSON)
	}
	for _, want := range []string{
		`"protocol":"VeriBounty"`,
		`"total_bounties":1`,
		`"open_bounties":1`,
		`"total_escrowed_ugnot":1000000`,
		`"reputation_entries":1`,
	} {
		if !strings.Contains(statsJSON, want) {
			t.Fatalf("stats JSON missing %s: %s", want, statsJSON)
		}
	}

	bountyJSON := Render("api/bounty/1.json")
	for _, want := range []string{
		`"title":"Build \"Safe\" \\Escrow\\ Engine"`,
		`"description":"Line 1\nLine 2 with \"quotes\" and \\slashes\\"`,
		`"deliverable_sha256":"` + validSHA256Lower + `"`,
		`"comment":"Reviewed \"Spec\"\\ok"`,
	} {
		if !strings.Contains(bountyJSON, want) {
			t.Fatalf("bounty JSON missing escaped fragment %s:\n%s", want, bountyJSON)
		}
	}

	bountiesJSON := Render("api/bounties.json")
	if !strings.HasPrefix(bountiesJSON, "[{") || !strings.HasSuffix(bountiesJSON, "}]") {
		t.Fatalf("invalid bounties JSON array: %s", bountiesJSON)
	}

	lbJSON := Render("api/leaderboard.json")
	if !strings.HasPrefix(lbJSON, "[{") || !strings.Contains(lbJSON, string(addrReviewer1)) {
		t.Fatalf("invalid leaderboard JSON: %s", lbJSON)
	}

	notFoundJSON := Render("api/bounty/404.json")
	if notFoundJSON != `{"error":"bounty not found"}` {
		t.Fatalf("unexpected 404 JSON: %s", notFoundJSON)
	}
}

func TestRejectNonUserCall(cur realm, t *testing.T) {
	resetState()

	// Simulate a contract-to-contract call (non-EOA code realm)
	setSend(1000000, Denom, false)
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/attacker/caller"))

	assertPanics(t, "non-user call", "only user-call accepted", func() {
		CreateBounty(cross(cur), "Spoof", "Should fail", "", "Security", addrArbiter, 10, "M0", "1000000")
	})
}

func TestFullRefundSetsBountyRefundedStatus(cur realm, t *testing.T) {
	resetState()

	setSend(1500000, Denom, true)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	id := CreateBounty(cross(cur), "Unclaimed", "Nobody submits", "", "Research", addrArbiter, 5, "M0|M1", "500000,1000000")

	testing.SkipHeights(6)
	setSend(0, Denom, false)
	testing.SetRealm(testing.NewUserRealm(addrSponsor))
	refunded := ClaimExpiredRefund(cross(cur), id)

	if refunded != 1500000 {
		t.Fatalf("expected full refund 1500000, got %d", refunded)
	}
	b := getBountyOrPanic(id)
	if b.Status != BountyRefunded {
		t.Fatalf("expected status REFUNDED, got %s", b.Status)
	}
	if b.EscrowedUgnot != 0 || b.RefundedUgnot != 1500000 {
		t.Fatalf("unexpected bounty accounting: escrowed=%d refunded=%d", b.EscrowedUgnot, b.RefundedUgnot)
	}
	if runtime.ChainHeight() <= b.ExpiryBlock {
		t.Fatalf("expected height past expiry")
	}
}
