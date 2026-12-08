package veribounty

import (
	"chain"
	"chain/banker"
	"chain/runtime"
	"chain/runtime/unsafe"
	"strconv"
	"strings"
)

const (
	Denom                  = "ugnot"
	MaxBps                 = int64(10000)
	MaxMilestonesPerBounty = 20
	MaxTitleLen            = 160
	MaxDescriptionLen      = 4000
	MaxCommentLen          = 1000

	StatusOpen      = "OPEN"
	StatusSubmitted = "SUBMITTED"
	StatusDisputed  = "DISPUTED"
	StatusPaid      = "PAID"
	StatusResolved  = "RESOLVED"
	StatusRefunded  = "REFUNDED"

	BountyOpen      = "OPEN"
	BountyDisputed  = "DISPUTED"
	BountyCompleted = "COMPLETED"
	BountyRefunded  = "REFUNDED"
)

type PeerReview struct {
	Reviewer      address
	Approved      bool
	Comment       string
	ReviewedBlock int64
}

type Milestone struct {
	Index              int
	Title              string
	AmountUgnot        int64
	Status             string
	Contributor        address
	DeliverableURL     string
	DeliverableSHA256  string
	SubmissionNotes    string
	SubmittedBlock     int64
	Reviews            []*PeerReview
	DisputeOpenedBy    address
	DisputeReason      string
	DisputeOpenedBlock int64
	ResolutionSummary  string
	ContributorPayout  int64
	SponsorRefund      int64
	SettledBlock       int64
}

type Bounty struct {
	ID               int64
	Title            string
	Description      string
	RepoURL          string
	Category         string
	Sponsor          address
	Arbiter          address
	TotalAmountUgnot int64
	EscrowedUgnot    int64
	PaidUgnot        int64
	RefundedUgnot    int64
	CreatedBlock     int64
	ExpiryBlock      int64
	Status           string
	Milestones       []*Milestone
}

type ReputationEntry struct {
	Address             address
	CompletedMilestones int64
	TotalEarnedUgnot    int64
	ReviewsSubmitted    int64
	ConsensusReviews    int64
	Score               int64
}

var (
	nextBountyID       int64 = 1
	bounties           []*Bounty
	reputations        []*ReputationEntry
	reputationIdxByAcc map[address]int
	totalEscrowedUgnot int64
	totalPaidUgnot     int64
	totalRefundedUgnot int64
)

func init() {
	reputationIdxByAcc = make(map[address]int)
}

func requireUserCall(cur realm) address {
	if !cur.IsCurrent() {
		panic("stale realm handle")
	}
	if !cur.Previous().IsUserCall() {
		panic("only user-call accepted")
	}
	return cur.Previous().Address()
}

func isValidHTTPSURL(u string) bool {
	if !strings.HasPrefix(u, "https://") {
		return false
	}
	rest := strings.TrimPrefix(u, "https://")
	if len(rest) == 0 {
		return false
	}
	for i := 0; i < len(u); i++ {
		c := u[i]
		if c <= 0x20 || c == 0x7f {
			return false
		}
	}
	return true
}

func mulDivBps(amount, bps int64) int64 {
	return (amount/MaxBps)*bps + ((amount%MaxBps)*bps)/MaxBps
}

func isValidSha256(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < 64; i++ {
		c := s[i]
		isDigit := c >= '0' && c <= '9'
		isLowerHex := c >= 'a' && c <= 'f'
		isUpperHex := c >= 'A' && c <= 'F'
		if !isDigit && !isLowerHex && !isUpperHex {
			return false
		}
	}
	return true
}

func getBountyOrPanic(bountyID int64) *Bounty {
	if bountyID < 1 || bountyID > int64(len(bounties)) {
		panic("bounty not found")
	}
	b := bounties[bountyID-1]
	if b == nil || b.ID != bountyID {
		panic("bounty not found")
	}
	return b
}

func getMilestoneOrPanic(b *Bounty, milestoneIdx int) *Milestone {
	if milestoneIdx < 0 || milestoneIdx >= len(b.Milestones) {
		panic("milestone index out of range")
	}
	return b.Milestones[milestoneIdx]
}

func getOrCreateReputation(addr address) *ReputationEntry {
	if idx, ok := reputationIdxByAcc[addr]; ok {
		return reputations[idx]
	}
	entry := &ReputationEntry{
		Address: addr,
	}
	reputationIdxByAcc[addr] = len(reputations)
	reputations = append(reputations, entry)
	return entry
}

func recomputeScore(entry *ReputationEntry) {
	// Deterministic integer reputation formula:
	// 100 pts per completed milestone + 25 pts per consensus review
	// + 10 pts per review submitted + 1 pt per full GNOT earned.
	entry.Score = entry.CompletedMilestones*100 +
		entry.ConsensusReviews*25 +
		entry.ReviewsSubmitted*10 +
		(entry.TotalEarnedUgnot / 1000000)
}

func updateBountyStatus(b *Bounty) {
	hasDisputed := false
	hasActive := false
	allRefunded := true

	for _, ms := range b.Milestones {
		switch ms.Status {
		case StatusDisputed:
			hasDisputed = true
			hasActive = true
			allRefunded = false
		case StatusOpen, StatusSubmitted:
			hasActive = true
			allRefunded = false
		case StatusPaid, StatusResolved:
			allRefunded = false
		case StatusRefunded:
			// stays candidate for allRefunded
		}
	}

	if hasDisputed {
		b.Status = BountyDisputed
		return
	}
	if hasActive {
		b.Status = BountyOpen
		return
	}
	if allRefunded {
		b.Status = BountyRefunded
		return
	}
	b.Status = BountyCompleted
}

// CreateBounty creates and funds a milestone-based ugnot escrow bounty.
// milestoneTitles are pipe-delimited ("Spec|Implementation|Audit").
// milestoneAmounts are comma-delimited positive ugnot integers ("1000000,2000000,1000000").
func CreateBounty(
	cur realm,
	title string,
	description string,
	repoURL string,
	category string,
	arbiter address,
	expiryBlocks int64,
	milestoneTitles string,
	milestoneAmounts string,
) int64 {
	sponsor := requireUserCall(cur)

	title = strings.TrimSpace(title)
	description = strings.TrimSpace(description)
	repoURL = strings.TrimSpace(repoURL)
	category = strings.TrimSpace(category)

	if title == "" || len(title) > MaxTitleLen {
		panic("invalid title")
	}
	if description == "" || len(description) > MaxDescriptionLen {
		panic("invalid description")
	}
	if category == "" || len(category) > 64 {
		panic("invalid category")
	}
	if repoURL != "" && !isValidHTTPSURL(repoURL) {
		panic("repo URL must be a valid https:// URL")
	}
	if !arbiter.IsValid() {
		panic("invalid arbiter address")
	}
	if arbiter == sponsor {
		panic("arbiter cannot be the sponsor")
	}
	if expiryBlocks <= 0 {
		panic("expiryBlocks must be positive")
	}

	rawTitles := strings.Split(milestoneTitles, "|")
	rawAmounts := strings.Split(milestoneAmounts, ",")
	if len(rawTitles) == 0 || len(rawTitles) != len(rawAmounts) {
		panic("milestone titles and amounts mismatch")
	}
	if len(rawTitles) > MaxMilestonesPerBounty {
		panic("too many milestones")
	}

	milestones := make([]*Milestone, len(rawTitles))
	var totalAmount int64
	for i := 0; i < len(rawTitles); i++ {
		msTitle := strings.TrimSpace(rawTitles[i])
		if msTitle == "" || len(msTitle) > MaxTitleLen {
			panic("invalid milestone title")
		}
		amtStr := strings.TrimSpace(rawAmounts[i])
		amt, err := strconv.ParseInt(amtStr, 10, 64)
		if err != nil || amt <= 0 {
			panic("milestone amount must be a positive integer")
		}
		if totalAmount > (1<<62)-amt {
			panic("milestone amount overflow")
		}
		totalAmount += amt
		milestones[i] = &Milestone{
			Index:       i,
			Title:       msTitle,
			AmountUgnot: amt,
			Status:      StatusOpen,
		}
	}

	if totalAmount <= 0 {
		panic("total bounty amount must be positive")
	}

	// Verify exact ugnot deposit via OriginSend and realm banker balance.
	coinSent := unsafe.OriginSend()
	if len(coinSent) != 1 || coinSent[0].Denom != Denom {
		panic("must send exact ugnot coins only")
	}
	sentUgnot := coinSent.AmountOf(Denom)
	if sentUgnot != totalAmount {
		panic("sent ugnot must exactly equal total milestone amount")
	}

	realmAddr := cur.Address()
	bkr := banker.NewBanker(banker.BankerTypeRealmSend, cur)
	realmBal := bkr.GetCoin(realmAddr, Denom)
	if realmBal < totalEscrowedUgnot+totalAmount {
		panic("realm escrow balance invariant failed")
	}

	nowHeight := runtime.ChainHeight()
	id := nextBountyID
	nextBountyID++

	bounty := &Bounty{
		ID:               id,
		Title:            title,
		Description:      description,
		RepoURL:          repoURL,
		Category:         category,
		Sponsor:          sponsor,
		Arbiter:          arbiter,
		TotalAmountUgnot: totalAmount,
		EscrowedUgnot:    totalAmount,
		CreatedBlock:     nowHeight,
		ExpiryBlock:      nowHeight + expiryBlocks,
		Status:           BountyOpen,
		Milestones:       milestones,
	}

	bounties = append(bounties, bounty)
	totalEscrowedUgnot += totalAmount

	chain.Emit(
		"VeriBountyCreated",
		"bounty_id", strconv.FormatInt(id, 10),
		"sponsor", string(sponsor),
		"arbiter", string(arbiter),
		"amount_ugnot", strconv.FormatInt(totalAmount, 10),
	)

	return id
}

// SubmitMilestone submits an HTTPS deliverable URL and canonical 64-hex SHA-256 hash.
func SubmitMilestone(
	cur realm,
	bountyID int64,
	milestoneIdx int,
	deliverableURL string,
	deliverableSHA256 string,
	notes string,
) {
	contributor := requireUserCall(cur)
	b := getBountyOrPanic(bountyID)
	ms := getMilestoneOrPanic(b, milestoneIdx)

	if contributor == b.Sponsor {
		panic("sponsor cannot submit own bounty milestone")
	}
	if contributor == b.Arbiter {
		panic("arbiter cannot submit bounty milestone")
	}
	if runtime.ChainHeight() > b.ExpiryBlock {
		panic("bounty has expired")
	}
	if ms.Status != StatusOpen {
		panic("milestone is not open for submission")
	}

	deliverableURL = strings.TrimSpace(deliverableURL)
	deliverableSHA256 = strings.TrimSpace(deliverableSHA256)
	notes = strings.TrimSpace(notes)

	if !isValidHTTPSURL(deliverableURL) {
		panic("deliverable URL must be a valid https:// URL")
	}
	if !isValidSha256(deliverableSHA256) {
		panic("deliverable SHA-256 must be a valid 64-character hex digest")
	}
	if len(notes) > MaxCommentLen {
		panic("submission notes too long")
	}

	ms.Status = StatusSubmitted
	ms.Contributor = contributor
	ms.DeliverableURL = deliverableURL
	ms.DeliverableSHA256 = strings.ToLower(deliverableSHA256)
	ms.SubmissionNotes = notes
	ms.SubmittedBlock = runtime.ChainHeight()

	chain.Emit(
		"VeriBountyMilestoneSubmitted",
		"bounty_id", strconv.FormatInt(bountyID, 10),
		"milestone_idx", strconv.Itoa(milestoneIdx),
		"contributor", string(contributor),
		"sha256", ms.DeliverableSHA256,
	)
}

// AddPeerReview appends an independent peer review to a submitted milestone.
func AddPeerReview(
	cur realm,
	bountyID int64,
	milestoneIdx int,
	approved bool,
	comment string,
) {
	reviewer := requireUserCall(cur)
	b := getBountyOrPanic(bountyID)
	ms := getMilestoneOrPanic(b, milestoneIdx)

	if ms.Status != StatusSubmitted {
		panic("milestone must be submitted before peer review")
	}
	if reviewer == b.Sponsor {
		panic("sponsor cannot peer review own bounty")
	}
	if reviewer == ms.Contributor {
		panic("contributor cannot peer review own submission")
	}
	if reviewer == b.Arbiter {
		panic("arbiter cannot submit peer review")
	}

	for _, existing := range ms.Reviews {
		if existing.Reviewer == reviewer {
			panic("duplicate peer review by reviewer")
		}
	}

	comment = strings.TrimSpace(comment)
	if comment == "" || len(comment) > MaxCommentLen {
		panic("invalid review comment")
	}

	ms.Reviews = append(ms.Reviews, &PeerReview{
		Reviewer:      reviewer,
		Approved:      approved,
		Comment:       comment,
		ReviewedBlock: runtime.ChainHeight(),
	})

	rep := getOrCreateReputation(reviewer)
	rep.ReviewsSubmitted++
	recomputeScore(rep)

	verdict := "REJECT"
	if approved {
		verdict = "APPROVE"
	}
	chain.Emit(
		"VeriBountyPeerReviewed",
		"bounty_id", strconv.FormatInt(bountyID, 10),
		"milestone_idx", strconv.Itoa(milestoneIdx),
		"reviewer", string(reviewer),
		"verdict", verdict,
	)
}

// ApproveMilestone allows the bounty sponsor to approve a submitted milestone and release ugnot.
func ApproveMilestone(cur realm, bountyID int64, milestoneIdx int) {
	caller := requireUserCall(cur)
	b := getBountyOrPanic(bountyID)
	ms := getMilestoneOrPanic(b, milestoneIdx)

	if caller != b.Sponsor {
		panic("only sponsor can approve milestone")
	}
	if ms.Status != StatusSubmitted {
		panic("milestone is not in submitted state")
	}

	amount := ms.AmountUgnot
	contributor := ms.Contributor
	if amount <= 0 || !contributor.IsValid() {
		panic("invalid milestone payout state")
	}
	if b.EscrowedUgnot < amount || totalEscrowedUgnot < amount {
		panic("insufficient escrowed balance")
	}

	// Checks-Effects-Interactions: commit all state mutations before SendCoins.
	ms.Status = StatusPaid
	ms.ContributorPayout = amount
	ms.SettledBlock = runtime.ChainHeight()

	b.EscrowedUgnot -= amount
	b.PaidUgnot += amount
	totalEscrowedUgnot -= amount
	totalPaidUgnot += amount
	updateBountyStatus(b)

	contribRep := getOrCreateReputation(contributor)
	contribRep.CompletedMilestones++
	contribRep.TotalEarnedUgnot += amount
	recomputeScore(contribRep)

	for _, rev := range ms.Reviews {
		if rev.Approved {
			revRep := getOrCreateReputation(rev.Reviewer)
			revRep.ConsensusReviews++
			recomputeScore(revRep)
		}
	}

	bkr := banker.NewBanker(banker.BankerTypeRealmSend, cur)
	bkr.SendCoins(cur.Address(), contributor, chain.NewCoins(chain.NewCoin(Denom, amount)))

	chain.Emit(
		"VeriBountyMilestoneApproved",
		"bounty_id", strconv.FormatInt(bountyID, 10),
		"milestone_idx", strconv.Itoa(milestoneIdx),
		"contributor", string(contributor),
		"amount_ugnot", strconv.FormatInt(amount, 10),
	)
}

// OpenDispute freezes a submitted milestone for arbiter resolution.
func OpenDispute(cur realm, bountyID int64, milestoneIdx int, reason string) {
	caller := requireUserCall(cur)
	b := getBountyOrPanic(bountyID)
	ms := getMilestoneOrPanic(b, milestoneIdx)

	if ms.Status != StatusSubmitted {
		panic("only submitted milestones can be disputed")
	}
	if caller != b.Sponsor && caller != ms.Contributor {
		panic("only sponsor or milestone contributor can open dispute")
	}

	reason = strings.TrimSpace(reason)
	if reason == "" || len(reason) > MaxCommentLen {
		panic("invalid dispute reason")
	}

	ms.Status = StatusDisputed
	ms.DisputeOpenedBy = caller
	ms.DisputeReason = reason
	ms.DisputeOpenedBlock = runtime.ChainHeight()
	updateBountyStatus(b)

	chain.Emit(
		"VeriBountyDisputeOpened",
		"bounty_id", strconv.FormatInt(bountyID, 10),
		"milestone_idx", strconv.Itoa(milestoneIdx),
		"opened_by", string(caller),
	)
}

// ResolveDispute lets the designated arbiter split escrowed ugnot by basis points (0..10000).
// Conservation invariant: contributorAmt + sponsorAmt == ms.AmountUgnot (zero dust loss).
func ResolveDispute(
	cur realm,
	bountyID int64,
	milestoneIdx int,
	contributorShareBps int64,
	summary string,
) {
	caller := requireUserCall(cur)
	b := getBountyOrPanic(bountyID)
	ms := getMilestoneOrPanic(b, milestoneIdx)

	if caller != b.Arbiter {
		panic("only designated arbiter can resolve dispute")
	}
	if ms.Status != StatusDisputed {
		panic("milestone is not disputed")
	}
	if contributorShareBps < 0 || contributorShareBps > MaxBps {
		panic("contributorShareBps must be between 0 and 10000")
	}

	summary = strings.TrimSpace(summary)
	if summary == "" || len(summary) > MaxCommentLen {
		panic("invalid resolution summary")
	}

	amount := ms.AmountUgnot
	if b.EscrowedUgnot < amount || totalEscrowedUgnot < amount {
		panic("insufficient escrowed balance")
	}

	contributorAmt := mulDivBps(amount, contributorShareBps)
	sponsorAmt := amount - contributorAmt

	// Checks-Effects-Interactions: commit all state updates before any transfers.
	ms.Status = StatusResolved
	ms.ResolutionSummary = summary
	ms.ContributorPayout = contributorAmt
	ms.SponsorRefund = sponsorAmt
	ms.SettledBlock = runtime.ChainHeight()

	b.EscrowedUgnot -= amount
	b.PaidUgnot += contributorAmt
	b.RefundedUgnot += sponsorAmt
	totalEscrowedUgnot -= amount
	totalPaidUgnot += contributorAmt
	totalRefundedUgnot += sponsorAmt
	updateBountyStatus(b)

	contributorWon := contributorShareBps >= 5000
	if contributorAmt > 0 || contributorWon {
		contribRep := getOrCreateReputation(ms.Contributor)
		contribRep.TotalEarnedUgnot += contributorAmt
		if contributorWon {
			contribRep.CompletedMilestones++
		}
		recomputeScore(contribRep)
	}

	for _, rev := range ms.Reviews {
		if rev.Approved == contributorWon {
			revRep := getOrCreateReputation(rev.Reviewer)
			revRep.ConsensusReviews++
			recomputeScore(revRep)
		}
	}

	bkr := banker.NewBanker(banker.BankerTypeRealmSend, cur)
	realmAddr := cur.Address()
	if contributorAmt > 0 {
		bkr.SendCoins(realmAddr, ms.Contributor, chain.NewCoins(chain.NewCoin(Denom, contributorAmt)))
	}
	if sponsorAmt > 0 {
		bkr.SendCoins(realmAddr, b.Sponsor, chain.NewCoins(chain.NewCoin(Denom, sponsorAmt)))
	}

	chain.Emit(
		"VeriBountyDisputeResolved",
		"bounty_id", strconv.FormatInt(bountyID, 10),
		"milestone_idx", strconv.Itoa(milestoneIdx),
		"contributor_bps", strconv.FormatInt(contributorShareBps, 10),
		"contributor_ugnot", strconv.FormatInt(contributorAmt, 10),
		"sponsor_ugnot", strconv.FormatInt(sponsorAmt, 10),
	)
}

// ClaimExpiredRefund refunds all remaining OPEN (unsubmitted) milestones to the sponsor after ExpiryBlock.
// Submitted or disputed milestones remain protected in escrow until approved or arbitrated.
func ClaimExpiredRefund(cur realm, bountyID int64) int64 {
	caller := requireUserCall(cur)
	b := getBountyOrPanic(bountyID)

	if caller != b.Sponsor {
		panic("only sponsor can claim expired refund")
	}
	if runtime.ChainHeight() <= b.ExpiryBlock {
		panic("bounty has not expired yet")
	}

	var refundAmt int64
	for _, ms := range b.Milestones {
		if ms.Status == StatusOpen {
			refundAmt += ms.AmountUgnot
		}
	}
	if refundAmt <= 0 {
		panic("no open milestones eligible for refund")
	}
	if b.EscrowedUgnot < refundAmt || totalEscrowedUgnot < refundAmt {
		panic("insufficient escrowed balance")
	}

	// Checks-Effects-Interactions: commit all state updates before SendCoins.
	nowHeight := runtime.ChainHeight()
	for _, ms := range b.Milestones {
		if ms.Status == StatusOpen {
			ms.Status = StatusRefunded
			ms.SponsorRefund = ms.AmountUgnot
			ms.SettledBlock = nowHeight
		}
	}

	b.EscrowedUgnot -= refundAmt
	b.RefundedUgnot += refundAmt
	totalEscrowedUgnot -= refundAmt
	totalRefundedUgnot += refundAmt
	updateBountyStatus(b)

	bkr := banker.NewBanker(banker.BankerTypeRealmSend, cur)
	bkr.SendCoins(cur.Address(), b.Sponsor, chain.NewCoins(chain.NewCoin(Denom, refundAmt)))

	chain.Emit(
		"VeriBountyExpiredRefunded",
		"bounty_id", strconv.FormatInt(bountyID, 10),
		"sponsor", string(b.Sponsor),
		"refund_ugnot", strconv.FormatInt(refundAmt, 10),
	)

	return refundAmt
}

// Read-only state queries.

func GetBountyCount() int64 {
	return int64(len(bounties))
}

func GetTotalEscrowedUgnot() int64 {
	return totalEscrowedUgnot
}

func GetTotalPaidUgnot() int64 {
	return totalPaidUgnot
}

func GetTotalRefundedUgnot() int64 {
	return totalRefundedUgnot
}

func getSortedReputations() []*ReputationEntry {
	n := len(reputations)
	sorted := make([]*ReputationEntry, n)
	copy(sorted, reputations)

	// Deterministic insertion sort (no external imports, stable and fast for leaderboard).
	for i := 1; i < n; i++ {
		cur := sorted[i]
		j := i - 1
		for j >= 0 && reputationHigher(cur, sorted[j]) {
			sorted[j+1] = sorted[j]
			j--
		}
		sorted[j+1] = cur
	}
	return sorted
}

func reputationHigher(a, b *ReputationEntry) bool {
	if a.Score != b.Score {
		return a.Score > b.Score
	}
	if a.TotalEarnedUgnot != b.TotalEarnedUgnot {
		return a.TotalEarnedUgnot > b.TotalEarnedUgnot
	}
	if a.CompletedMilestones != b.CompletedMilestones {
		return a.CompletedMilestones > b.CompletedMilestones
	}
	return string(a.Address) < string(b.Address)
}
