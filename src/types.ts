export type Division = "Newcomer" | "Novice" | "Intermediate" | "Advance" | "All-Star" | "Pro" | "Open";
export type Role = "Lead" | "Follow" | "Mixed";
export type CallbackValue = "Yes" | "No" | "Alt 1" | "Alt 2" | "Alt 3";
export type JudgingStyle = "raw" | "placement" | "callback";

export interface HeatEntryStatus {
  checkedIn?: boolean;
  scratched?: boolean;
}

export interface Competitor {
  bib: string;
  name: string;
  email?: string;
  // Jack & Jill entry: the dancer's main division and the role they dance in it.
  division: string;
  role: "Lead" | "Follow";
  // Check-in and scratch are tracked per contest (heat) in heatStatus, so a
  // dancer can be checked in for one contest and scratched in another. These
  // two fields hold the status for the heat being viewed, filled in by
  // projectCompetitorsForHeat; on their own they're only a legacy fallback.
  checkedIn: boolean;
  scratched?: boolean;
  heatStatus?: Record<string, HeatEntryStatus>;
  // A practice gateway's ready-made dancers, which its Registration can't change.
  isSample?: boolean;
  registryPoints?: number;
  // Optional second Jack & Jill entry in another division, with its own role
  // (e.g. lead in Advance and follow in Intermediate).
  jjSecond?: boolean;
  jjSecondDivision?: string;
  jjSecondRole?: "Lead" | "Follow";
  // Partnered contests: entered with a named partner and that contest's own
  // division. Couples are only ever formed from these pairings (utils/partners).
  // Strictly Swing has its own role and, like Jack & Jill, can be entered a
  // second time in another division. Routines have one entry and no role.
  strictlySwing?: boolean;
  strictlyPartner?: string;
  strictlyDivision?: string;
  strictlyRole?: "Lead" | "Follow";
  strictlySecond?: boolean;
  strictlySecondPartner?: string;
  strictlySecondDivision?: string;
  strictlySecondRole?: "Lead" | "Follow";
  routine?: boolean;
  routinePartner?: string;
  routineDivision?: string;
  // Tournament entries, each with its own role and no partner: couples are
  // drawn at random. A dancer can enter both.
  bracket?: boolean;
  bracketRole?: "Lead" | "Follow";
  hiLow?: boolean;
  hiLowRole?: "Lead" | "Follow";
}

// Every contest entry beyond the main Jack & Jill division/role.
export const CONTEST_ENTRY_KEYS = [
  "jjSecond", "jjSecondDivision", "jjSecondRole",
  "strictlySwing", "strictlyPartner", "strictlyDivision", "strictlyRole",
  "strictlySecond", "strictlySecondPartner", "strictlySecondDivision", "strictlySecondRole",
  "routine", "routinePartner", "routineDivision",
  "bracket", "bracketRole", "hiLow", "hiLowRole"
] as const;

export type ContestEntryFields = Pick<Competitor, (typeof CONTEST_ENTRY_KEYS)[number]>;

export interface Heat {
  id: string;
  name: string;
  division: string;
  role: "Lead" | "Follow" | "Mixed";
  competitorBibs: string[];
  couples?: { id: string; leadBib: string; followBib: string }[];
  // Partnered contests only: dancers on the check-in sheet whose registered
  // partner couldn't be matched. The Floor Coordinator assigns them a partner,
  // which moves them into `couples`; judges only ever see couples.
  unpairedBibs?: string[];
  // Contests created from a previous round's finalists: the dancers who made
  // the cut. The check-in sheet builder offers only these dancers.
  finalistBibs?: string[];
  // That round's alternates, in the order they step in (each side's Alt 1
  // first). They're on the check-in sheet but not the judges' sheets: when a
  // finalist is scratched or hasn't checked in by Finalize, the next checked-in
  // alternate of the same side takes their place (see utils/alternates).
  alternateBibs?: string[];
  // The contest this one was created from, so its results aren't offered for
  // advancing a second time.
  sourceHeatId?: string;
  // The line-up as created, before any alternate was promoted into it, so
  // reopening and re-finalizing check-in works the promotion out afresh.
  lineupBeforePromotion?: { competitorBibs: string[]; couples: { id: string; leadBib: string; followBib: string }[] };
  contestType?: "Jack & Jill" | "Strictly Swing" | "Routine" | "Tournament";
  heatType?: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals";
  isCustom?: boolean;
  splits?: number[];
  // Tournament contests only. Dancers enter by being added to the check-in
  // sheet by a Floor Coordinator (no registration entry), on a side and, for
  // Hi-Low, a tier worked out from their registered level.
  tournamentEntries?: TournamentEntry[];
  // Hi-Low: the levels counted as High and Low, copied from the contest's
  // configuration when its check-in sheet was created.
  hiLowLevels?: { high: string[]; low: string[] };
  // Hi-Low: couples made only so a leftover dancer gets a partner; one of the
  // two partners is dancing a second time. Listed last on the sheets.
  repeatCoupleIds?: string[];
  // Bracket Tournament: the bracket drawn from the couples, decided live by the Chief Judge.
  bracket?: Bracket;
}

export interface TournamentEntry {
  bib: string;
  role: "Lead" | "Follow";
  tier?: "High" | "Low";
}

// One battle: a couple id on each side, and the side the judges chose.
export interface BracketMatch {
  red: string | null;
  blue: string | null;
  winner?: "red" | "blue";
}

// rounds[0] is the first round; each later round's battle i is fed by the
// winners of battles 2i (red) and 2i+1 (blue) of the round before it.
export interface Bracket {
  // Each round is wrapped in an object: Firestore can't store arrays of arrays.
  rounds: { battles: BracketMatch[] }[];
  // Between the two semifinal losers, red from the first semifinal.
  thirdPlace: BracketMatch | null;
}

// The next round's line-up, worked out from a completed round's results and
// waiting in the check-in sheet creator for the Admin to create the sheet.
export interface PendingLineup {
  name: string;
  division: string;
  heatType: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals";
  contestType: "Jack & Jill" | "Strictly Swing" | "Routine" | "Tournament";
  role: "Lead" | "Follow" | "Mixed";
  competitorBibs: string[];
  couples: { id: string; leadBib: string; followBib: string }[];
  finalistBibs: string[];
  alternateBibs: string[];
  sourceHeatId: string;
}

export interface ScoreRecord {
  id: string;
  judgeId: string;
  heatId: string;
  competitorBib: string;
  score: number; // For raw: 0-100, For placement: 1 - N ranking
  isCallback: CallbackValue;
  timestamp: number;
}

// Per-contest options set on the Scoring & Results Ledger, keyed by heat id.
// The name and Chief Judge options also apply to the public Results Terminal.
export interface ContestOptions {
  sortMode?: "score" | "bib";
  sideFilter?: "all" | "leaders" | "followers";
  hideAllNoNames?: boolean;
  hideCutNames?: boolean;
  // false removes the Chief Judge's scores from the contest altogether.
  includeChiefScores?: boolean;
  // A side uses all of the Chief Judge's scores or none of them. Unset follows
  // the default: used when fewer than two other judges score that side, or to
  // settle a tie between the other judges.
  chiefShownLeaders?: boolean;
  chiefShownFollowers?: boolean;
  // CJ Weighted Scores: on (the default), the Chief Judge's score settles a tie.
  chiefWeightLeaders?: boolean;
  chiefWeightFollowers?: boolean;
  // The Chief Judge's order for dancers their scores couldn't separate.
  chiefTieOrder?: string[];
}

export interface AppSettings {
  eventName?: string;
  spreadsheetConnected?: boolean;
  currentHeatId: string | null;
  judgingStyle: JudgingStyle;
  callbackCount: number;
  alternateCount?: number;
  finalizedSheets?: string[];
  callbackCountLeaders?: number;
  callbackCountFollowers?: number;
  alternateCountLeaders?: number;
  alternateCountFollowers?: number;
  isPublished?: boolean;
  registrationEnabled?: boolean;
  checkInEnabled?: boolean;
  judgingEnabled?: boolean;
  contestType?: "Jack & Jill" | "Strictly Swing" | "Routine" | "Tournament";
  division?: string;
  heatType?: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals";
  queuedHeatId?: string | null;
  checkInFinalized?: boolean;
  queuedCheckInFinalized?: boolean;
  // Once true, the Contest Configuration card's contest type/division/phase
  // fields for that slot (live vs queued) become read-only until the
  // matching Reset button clears the slot back to defaults.
  contestConfigLocked?: boolean;
  // The Central Gateway's getting-started steps: hidden, and the one ticked by hand.
  onboardingDismissed?: boolean;
  onboardingShared?: boolean;
  // Scoring Configuration was confirmed for the Live or Next contest. Once its
  // check-in sheet exists that step is done anyway.
  scoringConfirmed?: boolean;
  nextScoringConfirmed?: boolean;
  nextContestConfigLocked?: boolean;
  // A round created from the last round's results, waiting for the Admin to
  // create its check-in sheet: for the Live and the Next Contest.
  pendingLineup?: PendingLineup | null;
  nextPendingLineup?: PendingLineup | null;
  publishedHeatIds?: string[];
  contestOptions?: Record<string, ContestOptions>;
  judgeNames?: string[];
  judgeRoles?: ("Leaders" | "Followers" | "Finals" | "None")[];
  chiefJudgeName?: string;
  chiefJudgeRole?: "Leaders" | "Followers" | "Both" | "Finals" | "None";
  nextContestType?: "Jack & Jill" | "Strictly Swing" | "Routine" | "Tournament" | null;
  nextDivision?: string | null;
  nextHeatType?: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals" | null;
  nextJudgingStyle?: JudgingStyle;
  nextCallbackCount?: number;
  nextAlternateCount?: number;
  nextCallbackCountLeaders?: number;
  nextCallbackCountFollowers?: number;
  nextAlternateCountLeaders?: number;
  nextAlternateCountFollowers?: number;
  nextJudgeNames?: string[];
  nextJudgeRoles?: ("Leaders" | "Followers" | "Finals" | "None")[];
  nextChiefJudgeName?: string;
  nextChiefJudgeRole?: "Leaders" | "Followers" | "Both" | "Finals" | "None";
  completedResults?: CompletedContestResult[];
  // Hi-Low: the levels the admin counts as High and as Low.
  hiLowHighLevels?: string[];
  hiLowLowLevels?: string[];
  lockedDivisions?: string[];
  // Judge names/Chief Judge name that have been "claimed" by entering the scoring
  // console at least once. A claimed name can no longer be selected by a different
  // browser, preventing two people from submitting scores under the same judge.
  claimedJudges?: string[];
}

export interface SheetJob {
  heatId: string;
  status: "queued" | "saving" | "saved" | "failed";
  error?: string | null;
}

export interface CompletedContestResult {
  id: string;
  heatId: string;
  name: string;
  // Stamped at completion: renaming the event later doesn't alter past contests.
  eventName?: string;
  completedAt?: string;
  division: string;
  heatType: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals";
  timestamp: string;
  judgingStyle: JudgingStyle;
  // Bracket Tournaments record only their top 3, and show placements alone.
  placementsOnly?: boolean;
  rankings: {
    rank: number;
    bib: string;
    name: string;
    averageScore?: number;
    averagePlacement?: number;
    prelimPoints?: number;
    qualified?: boolean;
    isAlternate?: boolean;
    alternateRank?: number;
    tieGroup?: number;
  }[];
  // The judging configuration actually in effect when this contest was completed
  // (callback/alternate quotas, judge roster, Chief Judge) -- frozen here so that
  // "advance to next round" can re-run today's scoring engine against the exact
  // quotas/roster used at the time, even if the live settings have since moved on
  // to a different contest. Optional/absent on contests completed before this
  // field existed; callers fall back to live settings in that case.
  configSnapshot?: {
    callbackCount: number;
    alternateCount: number;
    callbackCountLeaders?: number;
    callbackCountFollowers?: number;
    alternateCountLeaders?: number;
    alternateCountFollowers?: number;
    judgeNames?: string[];
    judgeRoles?: ("Leaders" | "Followers" | "Finals" | "None")[];
    chiefJudgeName?: string;
    chiefJudgeRole?: "Leaders" | "Followers" | "Both" | "Finals" | "None";
  };
}

export interface AppState {
  competitors: Competitor[];
  heats: Heat[];
  scores: ScoreRecord[];
  settings: AppSettings;
}

export type ViewRole = "admin" | "coordinator" | "judge" | "competitor" | "results" | "scoring";

// Portals that need a passcode on top of the gateway code. "competitor" is the
// Registration portal, matching its ViewRole.
export type StaffRole = "admin" | "judge" | "coordinator" | "scoring" | "competitor";

export type GatewayStatus = "trial" | "active" | "grace" | "locked";

// The parts of a community's record its devices can read.
export interface CommunityInfo {
  name: string;
  status: GatewayStatus;
  trialEndsAt?: number;
  graceEndsAt?: number;
  organizerEmail?: string;
}

// A gateway as the platform owner's app sees it.
export interface OwnerGateway {
  communityId: string;
  name: string;
  status: GatewayStatus;
  isMine: boolean;
  createdAt?: number;
  organizerEmail?: string;
  // A practice gateway's 48 hours start at its first sign-in; unset until then.
  trialEndsAt?: number;
  trialStartedAt?: number;
  gatewayCode: string;
  slug: string;
  passcodes: Partial<Record<StaffRole, string>>;
}

// What this device is signed in as, carried in its Firebase token.
export interface GatewaySession {
  communityId: string;
  roles: StaffRole[];
  judgeName?: string;
  linkSlug?: string;
}

// One line of a community's activity log, as the owner console reads it.
export interface ActivityLogEntry {
  id: string;
  at: number;
  level: "info" | "warn" | "error";
  kind: string;
  message: string;
  roles?: string[];
  judgeName?: string;
  device?: string;
  route?: string;
  status?: number;
  details?: Record<string, unknown>;
}
