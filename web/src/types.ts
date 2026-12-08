export type BountyStatus = "OPEN" | "DISPUTED" | "COMPLETED" | "REFUNDED";

export type MilestoneStatus =
  | "OPEN"
  | "SUBMITTED"
  | "DISPUTED"
  | "PAID"
  | "RESOLVED"
  | "REFUNDED";

export interface PeerReview {
  reviewer: string;
  approved: boolean;
  comment: string;
  reviewed_block: number;
}

export interface Milestone {
  index: number;
  title: string;
  amount_ugnot: number;
  status: MilestoneStatus;
  contributor: string;
  deliverable_url: string;
  deliverable_sha256: string;
  submission_notes: string;
  submitted_block: number;
  dispute_opened_by: string;
  dispute_reason: string;
  dispute_opened_block: number;
  resolution_summary: string;
  contributor_payout: number;
  sponsor_refund: number;
  settled_block: number;
  reviews: PeerReview[];
}

export interface Bounty {
  id: number;
  title: string;
  description: string;
  repo_url: string;
  category: string;
  sponsor: string;
  arbiter: string;
  total_amount_ugnot: number;
  escrowed_ugnot: number;
  paid_ugnot: number;
  refunded_ugnot: number;
  created_block: number;
  expiry_block: number;
  status: BountyStatus;
  milestones: Milestone[];
}

export interface StatsPayload {
  protocol: string;
  pkg_path: string;
  chain_height: number;
  total_bounties: number;
  open_bounties: number;
  disputed_bounties: number;
  completed_bounties: number;
  refunded_bounties: number;
  total_escrowed_ugnot: number;
  total_paid_ugnot: number;
  total_refunded_ugnot: number;
  reputation_entries: number;
}

export interface LeaderboardEntry {
  rank: number;
  address: string;
  score: number;
  completed_milestones: number;
  total_earned_ugnot: number;
  reviews_submitted: number;
  consensus_reviews: number;
}

export interface ChainStatus {
  connected: boolean;
  rpc_url: string;
  chain_id: string;
  network: string | null;
  latest_block_height: number | null;
  latest_block_time: string | null;
  realm_path: string;
  gnoweb_url: string;
  error?: string;
}

export interface RealmQueryResult<T> {
  ok: boolean;
  deployed: boolean;
  data: T | null;
  chain_height: number | null;
  error?: string;
}

export type TxFunctionName =
  | "CreateBounty"
  | "SubmitMilestone"
  | "AddPeerReview"
  | "ApproveMilestone"
  | "OpenDispute"
  | "ResolveDispute"
  | "ClaimExpiredRefund";

export interface CreateBountyMilestoneInput {
  title: string;
  amountUgnot: number | string;
}

export interface CreateBountyParams {
  title: string;
  description: string;
  repoURL?: string;
  category: string;
  arbiter: string;
  expiryBlocks: number | string;
  milestones?: CreateBountyMilestoneInput[];
  milestoneTitles?: string;
  milestoneAmounts?: string;
}

export interface SubmitMilestoneParams {
  bountyID: number | string;
  milestoneIdx: number | string;
  deliverableURL: string;
  deliverableSHA256: string;
  notes?: string;
}

export interface AddPeerReviewParams {
  bountyID: number | string;
  milestoneIdx: number | string;
  approved: boolean | string;
  comment: string;
}

export interface ApproveMilestoneParams {
  bountyID: number | string;
  milestoneIdx: number | string;
}

export interface OpenDisputeParams {
  bountyID: number | string;
  milestoneIdx: number | string;
  reason: string;
}

export interface ResolveDisputeParams {
  bountyID: number | string;
  milestoneIdx: number | string;
  contributorShareBps: number | string;
  summary: string;
}

export interface ClaimExpiredRefundParams {
  bountyID: number | string;
}

export interface TxBuilderRequest {
  func: TxFunctionName;
  params: Record<string, unknown>;
  caller?: string;
  keyName?: string;
  gasFee?: string;
  gasWanted?: number;
  memo?: string;
}

export interface AdenaContractMessage {
  type: "/vm.m_call";
  value: {
    caller: string;
    send: string;
    pkg_path: string;
    func: TxFunctionName;
    args: string[];
  };
}

export interface AdenaDoContractPayload {
  messages: AdenaContractMessage[];
  gasFee: number;
  gasWanted: number;
  memo: string;
}

export interface TxBuilderResult {
  func: TxFunctionName;
  pkg_path: string;
  chain_id: string;
  rpc_url: string;
  send: string;
  total_ugnot: number;
  args: string[];
  adena_payload: AdenaDoContractPayload;
  gnokey_command: string;
  notes: string[];
}

export interface HashVerifyRequest {
  text?: string;
  url?: string;
  expectedSha256?: string;
  bountyId?: number;
  milestoneIdx?: number;
}

export interface HashVerifyResult {
  mode: "text" | "url";
  source_url?: string;
  content_type?: string;
  byte_length: number;
  computed_sha256: string;
  expected_sha256: string | null;
  matched: boolean | null;
  on_chain_reference?: {
    bounty_id: number;
    milestone_idx: number;
    milestone_title: string;
    deliverable_url: string;
    deliverable_sha256: string;
    status: MilestoneStatus;
  };
}

export interface AppConfig {
  rpcUrl: string;
  chainId: string;
  realmPath: string;
  port: number;
}
