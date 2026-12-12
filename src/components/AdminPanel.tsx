import React, { useState, useEffect, useRef, useMemo } from "react";
import { Shield, Sparkles, RefreshCw, Trash2, PlusCircle, CheckSquare, Settings, AlertTriangle, Play, Eye, EyeOff, Lock, Unlock, Trophy, Calendar, ArrowUp, ArrowDown, Plus, ChevronDown, ChevronUp, SortAsc, Scissors, Edit, X, FileText, Award, ExternalLink } from "lucide-react";
import { Competitor, Heat, JudgingStyle, AppSettings, ScoreRecord, CallbackValue, CompletedContestResult, ContestEntryFields, PendingLineup } from "../types";
import { calculateHeatResults, checkSheetQuota, formatRelativePlacements, getContestOptions, getJudgeHeatCompetitors, getQueuedPromotion, getSheetQuotas } from "../utils/calculations";
import { getOriginalLineup } from "../utils/alternates";
import { buildRegisteredCouples, isFixedCouplesContest, findRegisteredPartner, getDisplayBib, getDivisionLockKey, getEntrantSides, getHeatStatus, isActiveInHeat, isCouplesHeat, isPartneredContest, isRegisteredFor, projectCompetitorsForHeat, roleUpdateForEntry, showsBibs, validateContestEntries } from "../utils/partners";
import ContestEntryInputs, { emptyContestEntries, contestEntriesFrom } from "./ContestEntryInputs";
import HiLowLevelPicker from "./tournament/HiLowLevelPicker";
import TournamentAdminCard from "./tournament/TournamentAdminCard";
import { TOURNAMENT_DIVISIONS, getContestName, getHiLowTier, getBracketPlacements, getCoupleName, isBracketComplete, isBracketHeat } from "../utils/tournament";

function shuffle<T>(array: T[]): T[] {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Which phase(s) a completed non-Finals round can advance to, per the
// contest's own progression rules. Finals is terminal (no further round).
function getNextPhaseOptions(heatType: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals" | undefined): ("Prelim" | "Semi-Final" | "Quarter Final" | "Finals")[] {
  if (heatType === "Prelim") return ["Semi-Final", "Finals"];
  if (heatType === "Semi-Final") return ["Quarter Final", "Finals"];
  if (heatType === "Quarter Final") return ["Semi-Final", "Finals"];
  return [];
}

interface AdminPanelProps {
  competitors: Competitor[];
  heats: Heat[];
  scores: ScoreRecord[];
  settings: AppSettings;
  onUpdateSettings: (newSettings: Partial<AppSettings>) => Promise<void>;
  onCreateHeat: (heat: { name: string; division: string; role: "Lead" | "Follow" | "Mixed"; competitorBibs: string[]; couples?: { id: string; leadBib: string; followBib: string }[]; unpairedBibs?: string[]; finalistBibs?: string[]; alternateBibs?: string[]; sourceHeatId?: string; heatType?: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals"; contestType?: "Jack & Jill" | "Strictly Swing" | "Routine" | "Tournament"; tournamentEntries?: { bib: string; role: "Lead" | "Follow"; tier?: "High" | "Low" }[] }, target?: "live" | "next") => Promise<void>;
  onDeleteHeat: (heatId: string) => Promise<void>;
  onUpdateHeat: (heatId: string, updates: { name?: string; division?: string; role?: "Lead" | "Follow" | "Mixed"; competitorBibs?: string[]; couples?: any[]; isCustom?: boolean; splits?: number[]; heatType?: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals"; contestType?: "Jack & Jill" | "Strictly Swing" | "Routine" | "Tournament" }) => Promise<void>;
  onSimulateScores: (heatId: string) => Promise<void>;
  onResetDatabase: () => Promise<void>;
  onClearAllDatabase?: () => Promise<void>;
  onSaveScore: (scoreData: {
    judgeId: string;
    heatId: string;
    competitorBib: string;
    score: number;
    isCallback: CallbackValue;
  }) => Promise<void>;
  isDarkMode: boolean;
  onUpdateCompetitor?: (oldBib: string, updates: { bib: string; name: string; email?: string; division: string; role: "Lead" | "Follow"; checkedIn?: boolean; scratched?: boolean; heatId?: string } & ContestEntryFields) => Promise<void>;
}

type GuideStatus = "todo" | "done" | "waiting" | null;

const guideRing = (status: GuideStatus) =>
  status === "todo" ? "ring-2 ring-amber-400" : status === "done" ? "ring-2 ring-green-500" : status === "waiting" ? "ring-2 ring-rose-500" : "";

export default function AdminPanel({
  competitors,
  heats,
  scores,
  settings,
  onUpdateSettings,
  onCreateHeat,
  onDeleteHeat,
  onUpdateHeat,
  onSimulateScores,
  onResetDatabase,
  onClearAllDatabase,
  onSaveScore,
  isDarkMode,
  onUpdateCompetitor
}: AdminPanelProps) {
  // Create Heat Form States
  const [newHeatName, setNewHeatName] = useState("");
  const [newHeatRole, setNewHeatRole] = useState<"Lead" | "Follow" | "Mixed">("Mixed");
  const [selectedBibs, setSelectedBibs] = useState<string[]>([]);
  const [activeHeatControlTab, setActiveHeatControlTab] = useState<"live" | "next">("live");
  const [contestEditorTab, setContestEditorTab] = useState<"sheet" | "judges">("sheet");
  const [isFloatingBarHovered, setIsFloatingBarHovered] = useState<boolean>(false);
  const [sliderIndex, setSliderIndex] = useState(1);

  // Competitor editing state
  const [editingCompetitor, setEditingCompetitor] = useState<Competitor | null>(null);
  const [editBib, setEditBib] = useState("");
  const [editName, setEditName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editRole, setEditRole] = useState<"Lead" | "Follow">("Lead");
  const [editDivision, setEditDivision] = useState("");
  const [editCheckedIn, setEditCheckedIn] = useState(false);
  const [editScratched, setEditScratched] = useState(false);
  const [editEntryFields, setEditEntryFields] = useState<ContestEntryFields>(emptyContestEntries());
  const [editError, setEditError] = useState("");
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const handleOpenEditModal = (sheetEntry: Competitor) => {
    // Sheet rows can be copies stamped with the heat's division; always edit
    // the stored registration.
    const c = competitors.find((x) => x.bib === sheetEntry.bib) || sheetEntry;
    // Check-in/scratch shown and saved here are the active contest's only.
    const status = activeHeatView.find((x) => x.bib === c.bib) || sheetEntry;
    setEditingCompetitor(c);
    setEditEntryFields(contestEntriesFrom(c));
    setEditBib(c.bib);
    setEditName(c.name);
    setEditEmail(c.email || "");
    setEditRole(c.role);
    setEditDivision(c.division);
    setEditCheckedIn(status.checkedIn);
    setEditScratched(!!status.scratched);
    setEditError("");
  };

  const handleSaveEdit = async () => {
    if (!editBib.trim()) {
      setEditError("Bib number is required.");
      return;
    }
    if (!editName.trim()) {
      setEditError("Dancer name is required.");
      return;
    }
    if (!editEmail.trim()) {
      setEditError("Email address is required.");
      return;
    }
    if (!editDivision) {
      setEditError("Division is required.");
      return;
    }
    const entryError = validateContestEntries({ ...editEntryFields, division: editDivision, role: editRole });
    if (entryError) {
      setEditError(entryError);
      return;
    }
    
    setIsSavingEdit(true);
    setEditError("");
    try {
      if (editingCompetitor && onUpdateCompetitor) {
        await onUpdateCompetitor(editingCompetitor.bib, {
          bib: editBib.trim(),
          name: editName.trim(),
          email: editEmail.trim(),
          division: editDivision,
          role: editRole,
          checkedIn: editCheckedIn,
          scratched: editScratched,
          heatId: activeHeat?.id,
          ...editEntryFields
        });
        setEditingCompetitor(null);
      }
    } catch (err: any) {
      setEditError(err.message || "Failed to update competitor");
    } finally {
      setIsSavingEdit(false);
    }
  };

  // Scoring Sheet Editor Form States
  const [addBibSelection, setAddBibSelection] = useState("");
  const [addLeadBib, setAddLeadBib] = useState("");
  const [addFollowBib, setAddFollowBib] = useState("");
  const [isDrawMode, setIsDrawMode] = useState(false);
  const [sortingMode, setSortingMode] = useState<"bib" | "manual">("bib");
  const [draggedOverRowIndex, setDraggedOverRowIndex] = useState<number | null>(null);
  // Draw mode (Finals partnering): the leader row a follower is dragged over.
  const [drawDropIndex, setDrawDropIndex] = useState<number | null>(null);
  const [expandedHeatId, setExpandedHeatId] = useState<string | null>(null);
  const [reviewJudgeForHeat, setReviewJudgeForHeat] = useState<Record<string, string | null>>({});
  const [createNextPhaseBusy, setCreateNextPhaseBusy] = useState<string | null>(null);

  const [collapsedCards, setCollapsedCards] = useState<Record<string, boolean>>({
    contestConfig: true,
    portalAccess: true,
    scoringConfig: true,
    devUtils: true,
    createHeat: true,
    heatsCatalog: true,
    scoringSheetEditor: true,
    heatFlowControls: true,
    advanceCompleted: true,
  });

  // Local states for Judging Configuration
  const [localJudgeNames, setLocalJudgeNames] = useState<string[]>([]);
  const [localJudgeRoles, setLocalJudgeRoles] = useState<("Leaders" | "Followers" | "Finals" | "None")[]>([]);
  const [localChiefJudgeRole, setLocalChiefJudgeRole] = useState<"Leaders" | "Followers" | "Both" | "Finals" | "None">("Both");
  const [localChiefJudgeName, setLocalChiefJudgeName] = useState("");

  const lastSyncedSettingsRef = useRef<string>("");
  const lastSyncedContestParamsRef = useRef<string>("");
  const lastPopulatedDivRef = useRef<string>("");
  const lastPopulatedRoleRef = useRef<string>("");
  const hasPopulatedRef = useRef<boolean>(false);

  useEffect(() => {
    const isNext = activeHeatControlTab === "next";
    const currentSettingsStr = JSON.stringify({
      judgeNames: isNext ? settings.nextJudgeNames : settings.judgeNames,
      judgeRoles: isNext ? settings.nextJudgeRoles : settings.judgeRoles,
      chiefJudgeName: isNext ? settings.nextChiefJudgeName : settings.chiefJudgeName,
      chiefJudgeRole: isNext ? settings.nextChiefJudgeRole : settings.chiefJudgeRole,
      activeTab: activeHeatControlTab
    });
    if (currentSettingsStr !== lastSyncedSettingsRef.current) {
      if (isNext) {
        setLocalJudgeNames(settings.nextJudgeNames || ["Judge A", "Judge B", "Judge C", "Judge D", "Judge E"]);
        setLocalJudgeRoles(settings.nextJudgeRoles || ["None", "None", "None", "None", "None"]);
        setLocalChiefJudgeName(settings.nextChiefJudgeName || "Chief Judge");
        setLocalChiefJudgeRole(settings.nextChiefJudgeRole || "Both");
      } else {
        setLocalJudgeNames(settings.judgeNames || ["Judge A", "Judge B", "Judge C", "Judge D", "Judge E"]);
        setLocalJudgeRoles(settings.judgeRoles || ["None", "None", "None", "None", "None"]);
        setLocalChiefJudgeName(settings.chiefJudgeName || "Chief Judge");
        setLocalChiefJudgeRole(settings.chiefJudgeRole || "Both");
      }
      lastSyncedSettingsRef.current = currentSettingsStr;
    }
  }, [settings, activeHeatControlTab]);

  const toggleCard = (cardKey: string) => {
    setCollapsedCards((prev) => ({
      ...prev,
      [cardKey]: !prev[cardKey],
    }));
  };

  const activeHeat = activeHeatControlTab === "live"
    ? heats.find((h) => h.id === settings.currentHeatId)
    : heats.find((h) => h.id === settings.queuedHeatId);
  // This slot's round set up from the last round's results, before its sheet exists.
  const activePendingLineup = activeHeatControlTab === "live" ? settings.pendingLineup : settings.nextPendingLineup;

  // The roster as the active heat sees it: each entrant carries the division
  // and role of their entry for this contest+division (a dancer's second
  // Jack & Jill division can be danced on the other side).
  const activeHeatView = useMemo(
    () => activeHeat ? projectCompetitorsForHeat(competitors, activeHeat) : competitors,
    [competitors, activeHeat]
  );

  // Inline role changes on the scoring sheet edit the dancer's entry for the
  // active heat, which isn't always their main Jack & Jill role.
  const updateRoleForActiveHeat = async (bib: string, newRole: "Lead" | "Follow") => {
    const comp = competitors.find((c) => c.bib === bib);
    if (!comp || !activeHeat || !onUpdateCompetitor) return;
    await onUpdateCompetitor(comp.bib, {
      bib: comp.bib,
      name: comp.name,
      division: comp.division,
      role: comp.role,
      ...roleUpdateForEntry(comp, activeHeat.contestType, activeHeat.division, newRole)
    });
  };

  // Entrants of the active heat's contest+division and the role each entered
  // it in, for the scoring sheet's manual "add dancer" pickers.
  const activeHeatSides = useMemo(
    () => activeHeat ? getEntrantSides(competitors, activeHeat.contestType || "Jack & Jill", activeHeat.division) : new Map<string, "Lead" | "Follow">(),
    [competitors, activeHeat?.contestType, activeHeat?.division]
  );

  // ---- Judges tab: live per-judge quota/submission status for the active heat ----
  const defaultJudgeNamesForStatus = ["Judge A", "Judge B", "Judge C", "Judge D", "Judge E"];
  const defaultJudgeRolesForStatus = ["None", "None", "None", "None", "None"];
  const judgeNamesForStatus = settings.judgeNames || defaultJudgeNamesForStatus;
  const judgeRolesForStatus = settings.judgeRoles || defaultJudgeRolesForStatus;
  const chiefNameForStatus = settings.chiefJudgeName || "Chief Judge";
  const chiefRoleForStatus = settings.chiefJudgeRole || "Both";

  const expectedJudgesForActiveHeat: { name: string; role: "Leaders" | "Followers" | "Finals" | "Both" | "None" }[] =
    judgeNamesForStatus
      .map((name, idx) => ({
        name,
        role: (judgeRolesForStatus[idx] || "None") as "Leaders" | "Followers" | "Finals" | "Both" | "None"
      }))
      .filter((j) => j.role !== "None");
  if (chiefRoleForStatus !== "None") {
    expectedJudgesForActiveHeat.push({ name: chiefNameForStatus, role: chiefRoleForStatus });
  }

  // Independent of whether a heat is currently live -- the admin needs to be able to
  // see and unlock any judge slot at any time, not just while a heat is active.
  // Heat-specific stats (submitted count, judging side, quota, finalized) simply read
  // as empty/neutral when there is no active heat; isClaimed/Log Out always work.
  const judgeStatusRows = expectedJudgesForActiveHeat.map((j) => {
    const heatCompetitorsForJudge = activeHeat ? getJudgeHeatCompetitors(activeHeat, competitors, j.role) : [];
    const recordByBib: Record<string, ScoreRecord> = {};
    if (activeHeat) {
      scores
        .filter((s) => s.judgeId === j.name && s.heatId === activeHeat.id)
        .forEach((s) => { recordByBib[s.competitorBib] = s; });
    }

    // A finalized callback sheet counts dancers the judge left untouched as
    // "No", as the judge's own sheet and the results do.
    const isFinalizedCallbackSheet = !!activeHeat && settings.judgingStyle === "callback"
      && !!settings.finalizedSheets?.includes(`${activeHeat.id}:${j.name}`);
    const scoredCount = isFinalizedCallbackSheet
      ? heatCompetitorsForJudge.length
      : heatCompetitorsForJudge.filter((c) => !!recordByBib[c.bib]).length;
    const totalCount = heatCompetitorsForJudge.length;

    const quotaStatuses = (activeHeat ? getSheetQuotas(activeHeat, heatCompetitorsForJudge, settings) : [])
      .map((quota) => ({ quota, ...checkSheetQuota(quota, (bib) => recordByBib[bib]?.isCallback) }));

    // What this judge is ACTUALLY judging for the current heat, distinct from
    // their persistent config role (which may just say "Both" or "Finals") --
    // derived from who they actually see, so "Both" resolves to a concrete
    // Leaders/Followers/Both answer for this specific heat. Couples heats read
    // "Couples"; with no active heat (or nobody to judge yet) it falls back to
    // the configured role, so every judge row always shows what they judge.
    const isHeatFinalsForBadge = activeHeat ? isCouplesHeat(activeHeat) : false;
    const rolesSeen = new Set(heatCompetitorsForJudge.map((c) => c.role));
    const judgingSide: "Leaders" | "Followers" | "Both" | "Finals" | "Couples" =
      !activeHeat || heatCompetitorsForJudge.length === 0
        ? (j.role === "None" ? "Both" : j.role)
        : isHeatFinalsForBadge
          ? "Couples"
          : rolesSeen.size === 1 && rolesSeen.has("Lead")
            ? "Leaders"
            : rolesSeen.size === 1 && rolesSeen.has("Follow")
              ? "Followers"
              : "Both";

    return {
      name: j.name,
      role: j.role,
      judgingSide,
      scoredCount,
      totalCount,
      quotaStatuses,
      isQuotaSatisfied: quotaStatuses.length > 0 && quotaStatuses.every((status) => status.isMet),
      isFinalized: activeHeat ? (settings.finalizedSheets || []).includes(`${activeHeat.id}:${j.name}`) : false,
      isClaimed: (settings.claimedJudges || []).includes(j.name)
    };
  });

  // Unified rows for the active heat editor
  const currentSplits = activeHeat ? [...(activeHeat.splits || [])].sort((a,b) => a - b) : [];
  const split1 = currentSplits[0];
  const split2 = currentSplits[1];

  const activeHeatRows = activeHeat
    ? activeHeat.competitorBibs.flatMap((bibOrId, idx) => {
        if (bibOrId.includes("_")) {
          // Backward compatibility or custom paired couple representation
          const [leadBib, followBib] = bibOrId.split("_");
          const lead = competitors.find(c => c.bib === leadBib);
          const follow = competitors.find(c => c.bib === followBib);
          
          const leadName = lead ? lead.name : (leadBib ? `Lead #${leadBib}` : "—");
          const followName = follow ? follow.name : (followBib ? `Follow #${followBib}` : "—");
          
          return [
            {
              id: leadBib,
              name: leadName,
              bibLabel: leadBib || "—",
              division: activeHeat.division,
              role: "Lead" as const,
              index: idx,
              subHeat: 1
            },
            {
              id: followBib,
              name: followName,
              bibLabel: followBib || "—",
              division: activeHeat.division,
              role: "Follow" as const,
              index: idx,
              subHeat: 1
            }
          ];
        } else {
          // Flat individual competitor (Modern, correct way)
          const comp = activeHeatView.find(c => c.bib === bibOrId);
          const name = comp ? comp.name : `Dancer #${bibOrId}`;
          const bibLabel = bibOrId;
          const division = comp ? comp.division : activeHeat.division;
          const role = comp ? comp.role : "Lead"; // default fallback
          
          // Calculate sub-heat
          let subHeat = 1;
          if (split1 !== undefined && idx >= split1) {
            if (split2 !== undefined && idx >= split2) {
              subHeat = 3;
            } else {
              subHeat = 2;
            }
          } else if (split1 === undefined && split2 !== undefined && idx >= split2) {
            subHeat = 2;
          }

          return [{
            id: bibOrId,
            name,
            bibLabel,
            division,
            role,
            index: idx,
            subHeat
          }];
        }
      })
    : [];

  // A Routine sheet has no bibs: couples are known by name and run in saved order.
  const showSheetBibs = showsBibs(activeHeat?.contestType);
  const isSortedByBib = sortingMode === "bib" && showSheetBibs;

  // Bib order sorts a couple by its leader's bib, so both partners stay on
  // the same row of the Leaders and Followers lists.
  const getBibSortKey = (row: { index: number; bibLabel: string }) => {
    const entry = activeHeat?.competitorBibs[row.index] || "";
    if (!entry.includes("_")) return row.bibLabel;
    const [leadBib, followBib] = entry.split("_");
    return leadBib || followBib || "";
  };
  const orderedHeatRows = activeHeat
    ? (isSortedByBib
        ? [...activeHeatRows].sort((a, b) => getBibSortKey(a).localeCompare(getBibSortKey(b), undefined, { numeric: true }))
        : activeHeatRows)
    : [];

  // `index` is the row's position as shown; `heatIndex` its place in the saved order.
  const leadRows = activeHeat
    ? orderedHeatRows
        .filter(row => row.role === "Lead")
        .map((row, idx) => ({ ...row, heatIndex: row.index, index: idx }))
    : [];

  const followRows = activeHeat
    ? orderedHeatRows
        .filter(row => row.role === "Follow")
        .map((row, idx) => ({ ...row, heatIndex: row.index, index: idx }))
    : [];

  // Running-order controls (arrows, Randomize) work on the order shown. They
  // save that order and switch the editor to Manual Order, since a sheet
  // shown by bib number would hide the change.
  const isCouplesSheet = !!activeHeat && activeHeat.competitorBibs.some((id) => id.includes("_"));
  const saveSheetOrder = async (update: { competitorBibs: string[]; couples?: { id: string; leadBib: string; followBib: string }[] }) => {
    if (!activeHeat) return;
    setSortingMode("manual");
    await onUpdateHeat(activeHeat.id, { ...update, isCustom: true });
  };

  // Moves the dancer shown at `from` to `to`. `side` is their list (Leaders or
  // Followers), or null for the single-list sheet. On a couples sheet each row
  // is one couple's leader or follower, so moving a dancer swaps them with the
  // neighbouring couple's dancer on that side, re-partnering both couples.
  // Routine partners are fixed, so there the whole couple moves.
  const moveSheetDancer = async (side: "Lead" | "Follow" | null, from: number, to: number) => {
    if (!activeHeat) return;
    if (isCouplesSheet) {
      if (!side) return;
      const shownCouples = leadRows.map((row) => {
        const [leadBib = "", followBib = ""] = activeHeat.competitorBibs[row.heatIndex].split("_");
        return { leadBib, followBib };
      });
      if (to < 0 || to >= shownCouples.length) return;
      if (showSheetBibs) {
        const key = side === "Lead" ? "leadBib" : "followBib";
        [shownCouples[from][key], shownCouples[to][key]] = [shownCouples[to][key], shownCouples[from][key]];
      } else {
        [shownCouples[from], shownCouples[to]] = [shownCouples[to], shownCouples[from]];
      }
      const couples = shownCouples.map((couple) => ({ id: `${couple.leadBib}_${couple.followBib}`, ...couple }));
      await saveSheetOrder({ competitorBibs: couples.map((couple) => couple.id), couples });
      return;
    }
    const swap = (ids: string[]) => {
      if (to < 0 || to >= ids.length) return null;
      [ids[from], ids[to]] = [ids[to], ids[from]];
      return ids;
    };
    if (!side) {
      const ids = swap(orderedHeatRows.map((row) => row.id));
      if (ids) await saveSheetOrder({ competitorBibs: ids });
      return;
    }
    const leadIds = leadRows.map((row) => row.id);
    const followIds = followRows.map((row) => row.id);
    if (!swap(side === "Lead" ? leadIds : followIds)) return;
    await saveSheetOrder({ competitorBibs: [...leadIds, ...followIds] });
  };

  // Shuffles a Routine's running order, with partners staying together. The
  // final check-in rebuilds the sheet, so this waits until it's finalized.
  const isSheetCheckInFinalized = activeHeatControlTab === "next" ? !!settings.queuedCheckInFinalized : !!settings.checkInFinalized;
  const handleRandomizeRoutineOrder = async () => {
    if (!activeHeat) return;
    if (!window.confirm("Randomize the running order? The current order will be replaced.")) return;
    const couples = shuffle(activeHeat.competitorBibs).map((id) => {
      const [leadBib = "", followBib = ""] = id.split("_");
      return { id, leadBib, followBib };
    });
    await saveSheetOrder({ competitorBibs: couples.map((couple) => couple.id), couples });
  };

  // Draw mode partners a Jack & Jill Finals: followers, listed in bib order at
  // the bottom of the card, are dragged onto leaders. A follower dropped on a
  // leader who already has a partner swaps places with that partner.
  const isDrawSheet = isDrawMode && !!activeHeat && activeHeat.heatType === "Finals" && !isFixedCouplesContest(activeHeat.contestType);
  const drawFollowers = (activeHeat?.couples || [])
    .map((couple) => couple.followBib)
    .filter((bib): bib is string => !!bib)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const DRAW_FOLLOWER_PREFIX = "draw-follower:";

  const assignDrawFollower = async (followBib: string, targetIndex: number) => {
    if (!activeHeat) return;
    const couplesList = (activeHeat.couples || []).map((couple) => ({ ...couple }));
    const target = couplesList[targetIndex];
    const sourceIndex = couplesList.findIndex((couple) => couple.followBib === followBib);
    if (!target || sourceIndex === targetIndex) return;
    const displaced = target.followBib;
    target.followBib = followBib;
    if (sourceIndex !== -1) couplesList[sourceIndex].followBib = displaced || "";
    couplesList.forEach((couple) => { couple.id = `${couple.leadBib}_${couple.followBib}`; });
    await onUpdateHeat(activeHeat.id, {
      couples: couplesList,
      competitorBibs: couplesList.map((couple) => couple.id),
      isCustom: true
    });
  };

  const handleMoveToHeat = async (idx: number, targetHeat: 1 | 2 | 3) => {
    if (!activeHeat) return;
    
    // Distribute current rows (excluding the one we are moving) into 3 sub-heats based on activeHeatRows
    const heat1: string[] = [];
    const heat2: string[] = [];
    const heat3: string[] = [];

    activeHeatRows.forEach((row) => {
      if (row.index === idx) return; // skip the moving one
      if (row.subHeat === 1) {
        heat1.push(row.id);
      } else if (row.subHeat === 2) {
        heat2.push(row.id);
      } else {
        heat3.push(row.id);
      }
    });

    const movingId = activeHeatRows[idx].id;

    if (targetHeat === 1) {
      heat1.push(movingId);
    } else if (targetHeat === 2) {
      heat2.push(movingId);
    } else {
      heat3.push(movingId);
    }

    const newBibs = [...heat1, ...heat2, ...heat3];

    // Recalculate split indices
    const newSplits: number[] = [];
    if (heat1.length > 0 && (heat2.length > 0 || heat3.length > 0)) {
      newSplits.push(heat1.length);
    }
    if (heat2.length > 0 && heat3.length > 0) {
      newSplits.push(heat1.length + heat2.length);
    }

    await onUpdateHeat(activeHeat.id, {
      competitorBibs: newBibs,
      ...(activeHeat.role === "Mixed" ? {
        couples: newBibs.map(id => {
          const [leadBib, followBib] = id.split("_");
          return { id, leadBib: leadBib || "", followBib: followBib || "" };
        })
      } : {}),
      splits: newSplits.sort((a, b) => a - b),
      isCustom: true
    });
  };

  const handleSetCutOffPoint = async (index: number, type: "none" | "split1" | "split2") => {
    if (!activeHeat) return;
    let newSplits = [...(activeHeat.splits || [])];

    if (type === "none") {
      newSplits = newSplits.filter(s => s !== index);
    } else if (type === "split1") {
      newSplits = newSplits.filter(s => s !== index);
      if (newSplits.length === 0) {
        newSplits = [index];
      } else {
        newSplits = [index, newSplits[0]];
      }
    } else if (type === "split2") {
      newSplits = newSplits.filter(s => s !== index);
      if (newSplits.length === 0) {
        newSplits = [index];
      } else {
        newSplits = [newSplits[0], index];
      }
    }

    const finalSplits = Array.from(new Set(newSplits)).sort((a,b) => a - b).slice(0, 2);
    await onUpdateHeat(activeHeat.id, { splits: finalSplits, isCustom: true });
  };

  // Heat cut-offs sit in the gaps between rows. A gap's number is how many rows
  // come before it, so gap 1 falls after the first row.
  const lastSplitGap = Math.max(leadRows.length, followRows.length) - 1;
  const saveSplits = async (splits: number[]) => {
    if (!activeHeat) return;
    await onUpdateHeat(activeHeat.id, { splits: [...splits].sort((a, b) => a - b), isCustom: true });
  };

  const moveSplit = async (from: number, to: number) => {
    const others = currentSplits.filter((split) => split !== from);
    if (to < 1 || to > lastSplitGap || others.includes(to)) return;
    await saveSplits([...others, to]);
  };

  const HEAT_SPLIT_PREFIX = "heat-split:";
  const handleSplitDrop = async (e: React.DragEvent, gap: number) => {
    e.preventDefault();
    setDraggedOverRowIndex(null);
    const data = e.dataTransfer.getData("text/plain");
    if (data.startsWith(HEAT_SPLIT_PREFIX)) {
      await moveSplit(Number(data.slice(HEAT_SPLIT_PREFIX.length)), gap);
      return;
    }
    if (currentSplits.length >= 2) {
      alert("Maximum of 2 splits (creating up to 3 heats) is allowed.");
      return;
    }
    if (!currentSplits.includes(gap)) await saveSplits([...currentSplits, gap]);
  };

  // The gap after a row: a drop target, or the cut-off placed there, which can
  // be dragged to another gap or moved a row at a time with its arrows.
  const renderSplitGap = (rowIndex: number) => {
    const gap = rowIndex + 1;
    const isOver = draggedOverRowIndex === rowIndex;
    const arrowClass = (isDisabled: boolean) => `p-1.5 rounded-lg border border-violet-500/30 text-violet-500 transition-all ${
      isDisabled ? "opacity-30 cursor-not-allowed" : "hover:bg-violet-500/10 cursor-pointer"
    }`;
    return (
      <tr
        onDragOver={(e) => {
          e.preventDefault();
          setDraggedOverRowIndex(rowIndex);
        }}
        onDragLeave={() => setDraggedOverRowIndex(null)}
        onDrop={(e) => handleSplitDrop(e, gap)}
        className={`transition-all duration-300 ${isOver ? "bg-violet-500/10" : "hover:bg-violet-500/[0.01]"}`}
      >
        <td colSpan={5} className="p-1 text-center font-mono text-xs">
          {currentSplits.includes(gap) ? (
            <div
              id={`heat-split-${gap}`}
              draggable
              onDragStart={(e) => e.dataTransfer.setData("text/plain", `${HEAT_SPLIT_PREFIX}${gap}`)}
              className="px-2 py-1.5 flex flex-wrap items-center justify-center gap-2 bg-violet-600/5 dark:bg-violet-600/[0.03] border-t border-b border-violet-500/20 rounded-lg cursor-grab active:cursor-grabbing"
            >
              <span className="px-2 py-0.5 bg-violet-600 text-white font-mono font-bold text-[9px] uppercase tracking-wider rounded-md shadow-sm">
                Heat {currentSplits.filter((split) => split <= gap).length + 1} starting here
              </span>
              <div className="flex items-center gap-1">
                <button type="button" disabled={gap <= 1 || currentSplits.includes(gap - 1)} onClick={() => moveSplit(gap, gap - 1)} className={arrowClass(gap <= 1 || currentSplits.includes(gap - 1))} title="Move this cut-off up a row">
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button type="button" disabled={gap >= lastSplitGap || currentSplits.includes(gap + 1)} onClick={() => moveSplit(gap, gap + 1)} className={arrowClass(gap >= lastSplitGap || currentSplits.includes(gap + 1))} title="Move this cut-off down a row">
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => saveSplits(currentSplits.filter((split) => split !== gap))}
                  className="px-2 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-bold rounded-lg cursor-pointer transition-all shadow-sm flex items-center gap-1"
                  title="Remove this cut-off"
                >
                  <Trash2 className="w-3 h-3" />
                  Remove
                </button>
              </div>
            </div>
          ) : (
            <div className={`w-full py-1 flex items-center justify-center gap-2 border-t border-dashed border-slate-200 dark:border-slate-800/60 opacity-30 group-hover:opacity-100 transition-all ${
              isOver ? "opacity-100 border-violet-500 text-violet-500 font-bold bg-violet-500/[0.04] py-2 rounded-lg" : ""
            }`}>
              {isOver ? (
                <span className="text-[9px] uppercase font-bold tracking-widest text-violet-500 animate-pulse flex items-center gap-1">
                  <Scissors className="w-3 h-3 animate-bounce" />
                  Drop to split
                </span>
              ) : (
                <span className="text-[8px] uppercase font-bold tracking-widest text-slate-400 dark:text-slate-500 select-none opacity-0 hover:opacity-100 transition-opacity">
                  [ Drop Cut-off Line Here ]
                </span>
              )}
            </div>
          )}
        </td>
      </tr>
    );
  };

  useEffect(() => {
    if (activeHeat) {
      setSliderIndex(1);
    }
  }, [activeHeat?.id]);
  const activeHeatScores = activeHeat ? scores.filter((s) => s.heatId === activeHeat.id) : [];
  const activeJudges = Array.from(new Set(activeHeatScores.map((s) => s.judgeId)));
  const rawActiveHeatCompetitors = activeHeat 
    ? activeHeat.competitorBibs.map((bib) => activeHeatView.find((c) => c.bib === bib)).filter((c): c is Competitor => !!c)
    : [];
  const activeHeatCompetitors = activeHeat
    ? (isSortedByBib
        ? [...rawActiveHeatCompetitors].sort((a, b) => a.bib.localeCompare(b.bib, undefined, { numeric: true }))
        : rawActiveHeatCompetitors)
    : [];

  const getExpectedJudgesForHeat = (heat: Heat) => {
    const defaultNames = ["Judge A", "Judge B", "Judge C", "Judge D", "Judge E"];
    const defaultRoles = ["None", "None", "None", "None", "None"];
    const names = settings.judgeNames || defaultNames;
    const roles = settings.judgeRoles || defaultRoles;
    const chiefName = settings.chiefJudgeName || "Chief Judge";
    const chiefRole = settings.chiefJudgeRole || "Both";

    const expected: string[] = [];

    const isRoleExpected = (role: string) => {
      if (role === "None") return false;
      // Tournaments are judged as couples in every round, by the Finals panel.
      const isHeatFinals = heat.heatType === "Finals" || heat.contestType === "Tournament";
      if (isHeatFinals) {
        return role === "Finals" || role === "Both";
      } else {
        if (role === "Finals") return false;
        if (heat.role === "Lead") return role === "Leaders" || role === "Both";
        if (heat.role === "Follow") return role === "Followers" || role === "Both";
        if (heat.role === "Mixed") return role === "Leaders" || role === "Followers" || role === "Both";
      }
      return false;
    };

    names.forEach((name, idx) => {
      const role = roles[idx] || "Finals";
      if (isRoleExpected(role)) {
        expected.push(name);
      }
    });

    if (isRoleExpected(chiefRole)) {
      expected.push(chiefName);
    }

    return expected;
  };

  // settings.judgingStyle belongs to the Live Contest. Any other contest keeps
  // the style it was scored with, or queued with.
  const getHeatJudgingStyle = (heat: Heat): JudgingStyle =>
    settings.completedResults?.find((r) => r.heatId === heat.id)?.judgingStyle
    || (heat.id === settings.queuedHeatId ? settings.nextJudgingStyle : undefined)
    || settings.judgingStyle
    || "raw";

  const getExpectedCompetitorsForJudge = (heat: Heat, judgeId: string) => {
    const heatCompetitors = projectCompetitorsForHeat(competitors, heat);
    const defaultNames = ["Judge A", "Judge B", "Judge C", "Judge D", "Judge E"];
    const defaultRoles = ["None", "None", "None", "None", "None"];
    const names = settings.judgeNames || defaultNames;
    const roles = settings.judgeRoles || defaultRoles;
    const chiefName = settings.chiefJudgeName || "Chief Judge";
    const chiefRole = settings.chiefJudgeRole || "Both";

    let judgeRole: "Leaders" | "Followers" | "Finals" | "Both" | "None" = "None";
    if (judgeId === chiefName) {
      judgeRole = chiefRole;
    } else {
      const idx = names.indexOf(judgeId);
      if (idx !== -1) {
        judgeRole = roles[idx] as any;
      }
    }

    const isHeatFinals = isCouplesHeat(heat);
    const rawHeatCompetitors = heat.competitorBibs
      .map((bib) => {
        const comp = heatCompetitors.find((c) => c.bib === bib);
        if (comp) {
          if (comp.checkedIn && !comp.scratched) {
            return comp;
          }
          return undefined;
        }

        if (bib.includes("_")) {
          const [leadBib, followBib] = bib.split("_");
          const lead = heatCompetitors.find((c) => c.bib === leadBib);
          const follow = heatCompetitors.find((c) => c.bib === followBib);

          const isLeadOk = lead ? (lead.checkedIn && !lead.scratched) : false;
          const isFollowOk = follow ? (follow.checkedIn && !follow.scratched) : false;
          if (!isLeadOk || !isFollowOk) {
            return undefined;
          }

          if (isHeatFinals || judgeRole === "Both") {
            const leadName = lead ? lead.name : `Lead #${leadBib}`;
            const followName = follow ? follow.name : `Follow #${followBib}`;
            return {
              bib,
              name: `${leadName} & ${followName}`,
              division: heat.division,
              role: "Lead" as const,
              checkedIn: true
            } as Competitor;
          } else if (judgeRole === "Leaders") {
            return lead;
          } else if (judgeRole === "Followers") {
            return follow;
          } else {
            const leadName = lead ? lead.name : `Lead #${leadBib}`;
            const followName = follow ? follow.name : `Follow #${followBib}`;
            return {
              bib,
              name: `${leadName} & ${followName}`,
              division: heat.division,
              role: "Lead" as const,
              checkedIn: true
            } as Competitor;
          }
        }
        return undefined;
      })
      .filter((c): c is Competitor => !!c);

    return rawHeatCompetitors.filter((c) => {
      if (isHeatFinals) {
        return true;
      }
      if (judgeRole === "Leaders") {
        return c.role === "Lead";
      }
      if (judgeRole === "Followers") {
        return c.role === "Follow";
      }
      return true;
    });
  };

  const expectedJudges = activeHeat ? getExpectedJudgesForHeat(activeHeat) : [];

  const isNextTab = activeHeatControlTab === "next";
  const currentJudgingStyle = isNextTab ? (settings.nextJudgingStyle || "raw") : settings.judgingStyle;
  // Once the respective Contest Configuration button has been pressed for this
  // slot (live vs queued), its type/division/phase fields are locked until the
  // matching Reset button clears that slot.
  // On the Live tab the same fields also feed "Prepare Next", so they stay
  // editable until both the Live slot is configured and a Next is queued.
  const isLiveConfigLocked = !!settings.contestConfigLocked;
  const isNextContestQueued = !!settings.queuedHeatId || !!settings.nextContestConfigLocked;
  const isContestConfigLocked = isNextTab ? !!settings.nextContestConfigLocked : (isLiveConfigLocked && isNextContestQueued);
  // The Next Contest tab only opens once a contest has been queued ("Prepare
  // Next"), and locks again when that contest is promoted to Live. Its check-in
  // sheet can be created once the Floor Coordinators finalize the Live check-in.
  const isNextTabAvailable = isNextContestQueued;
  const nextTabUnavailableTitle = "Queue a contest with Prepare Next to open the Next Contest tab";
  const nextCheckInBlocker = !settings.checkInFinalized
    ? "The Live Contest's check-in sheet must be finalized by the Floor Coordinator before the Next Contest's check-in sheet can be created."
    : settings.queuedHeatId
      ? "A check-in sheet already exists for the queued contest."
      : null;

  const isAllJudgesComplete = !!(
    activeHeat && 
    activeHeat.competitorBibs.length > 0 && 
    expectedJudges.length > 0 && 
    expectedJudges.every(judgeId => {
      const isFinalized = !!settings.finalizedSheets?.includes(`${activeHeat.id}:${judgeId}`);
      const judgeScores = activeHeatScores.filter(s => s.judgeId === judgeId);
      const expectedCompetitors = getExpectedCompetitorsForJudge(activeHeat, judgeId);
      const scoresComplete = currentJudgingStyle === "callback"
        ? true
        : expectedCompetitors.every(comp => 
            judgeScores.some(s => s.competitorBib === comp.bib)
          );
      return isFinalized && scoresComplete;
    })
  );

  useEffect(() => {
    if (activeHeatControlTab === "next" && !isNextTabAvailable) setActiveHeatControlTab("live");
  }, [activeHeatControlTab, isNextTabAvailable]);

  // Where the selected contest is in its setup. Each setup panel is outlined
  // yellow when it's the next step, green once done, and red while the Floor
  // Coordinator still has to finalize check-in. The yellow panel opens and the
  // rest close whenever a step is reached; between steps the Admin can open
  // and close them freely.
  const isContestCreated = !!activeHeat || (isNextTab ? !!settings.nextContestConfigLocked : !!settings.contestConfigLocked);
  // A check-in sheet built by hand comes after Scoring Configurations, so it
  // being there means that step is done. A round created from the previous
  // round's finalists gets its sheet at once, and still needs its judges confirmed.
  const isScoringConfirmed = isNextTab ? !!settings.nextScoringConfirmed : !!settings.scoringConfirmed;
  const isScoringConfigured = isScoringConfirmed || (!!activeHeat && !activeHeat.finalistBibs);
  const guide: Record<"contestConfig" | "scoringConfig" | "createHeat" | "scoringSheetEditor", GuideStatus> = {
    contestConfig: isContestCreated ? "done" : "todo",
    scoringConfig: !isContestCreated ? null : isScoringConfigured ? "done" : "todo",
    createHeat: !isScoringConfigured || !isContestCreated ? null : !activeHeat ? "todo" : isSheetCheckInFinalized ? "done" : "waiting",
    // Nothing to do in the editor while the Floor Coordinator still has the sheet.
    scoringSheetEditor: isNextTab || !activeHeat || !isSheetCheckInFinalized ? null : isAllJudgesComplete ? "done" : "todo"
  };
  const guideStep = `${activeHeatControlTab}|${Object.values(guide).join("|")}`;

  // One line saying where the selected contest is and what it's waiting on.
  const finalizedJudgeCount = activeHeat
    ? expectedJudges.filter((judgeId) => settings.finalizedSheets?.includes(`${activeHeat.id}:${judgeId}`)).length
    : 0;
  const contestPhase: { step: string; detail: string; tone: "todo" | "waiting" | "done" } =
    !isContestCreated ? { step: "Setup", detail: "Choose the contest in Contest Configuration.", tone: "todo" }
    : !isScoringConfigured ? { step: "Judges", detail: "Confirm this contest's judges in Scoring Configurations, outlined in orange.", tone: "todo" }
    : !activeHeat ? { step: "Check-in sheet", detail: "Create the check-in sheet.", tone: "todo" }
    : !isSheetCheckInFinalized ? { step: "Check-in", detail: "Waiting for the Floor Coordinator to finalize check-in.", tone: "waiting" }
    : isNextTab ? { step: "Ready", detail: "Goes Live when the Live Contest is completed.", tone: "done" }
    : !isAllJudgesComplete ? { step: "Judging", detail: `Waiting for the judges to finalize their sheets (${finalizedJudgeCount} of ${expectedJudges.length} done).`, tone: "waiting" }
    : { step: "Ready to complete", detail: "Every judge has finalized. Complete the contest below.", tone: "done" };

  // The selected slot's check-in sheet once it exists: who's on it, how check-in
  // is going and what happens next. A slot holds one sheet, so there's nothing
  // to create here until its contest is completed or deleted.
  const renderCheckInSheetSummary = (heat: Heat) => {
    const lineup = getOriginalLineup(heat);
    const dancerBibs = [...new Set(lineup.competitorBibs.flatMap((id) => id.split("_")).filter(Boolean))];
    const byBib = new Map(competitors.map((c) => [c.bib, c]));
    const statusOf = (bib: string) => {
      const dancer = byBib.get(bib);
      return dancer ? getHeatStatus(dancer, heat.id) : { checkedIn: false, scratched: false };
    };
    const presentCount = dancerBibs.filter((bib) => statusOf(bib).checkedIn && !statusOf(bib).scratched).length;
    return (
      <div id="checkin-sheet-summary" className="space-y-4">
        <div className={`p-3 rounded-xl border text-xs font-medium ${
          isSheetCheckInFinalized
            ? "bg-green-500/10 border-green-500/25 text-green-600 dark:text-green-400"
            : "bg-rose-500/10 border-rose-500/25 text-rose-600 dark:text-rose-400"
        }`}>
          {isSheetCheckInFinalized
            ? "Check-in is finalized. The judges' sheets hold the checked-in dancers."
            : "This contest's check-in sheet is with the Floor Coordinator. Waiting for them to check dancers in and finalize check-in."}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
          <div className={`p-2.5 rounded-xl border ${isDarkMode ? "border-slate-800 bg-slate-950/40" : "border-slate-200 bg-slate-50"}`}>
            <span className="block text-[9px] font-mono uppercase tracking-wider text-slate-400">Check-in sheet</span>
            <span className="font-bold">{heat.name}</span>
          </div>
          <div className={`p-2.5 rounded-xl border ${isDarkMode ? "border-slate-800 bg-slate-950/40" : "border-slate-200 bg-slate-50"}`}>
            <span className="block text-[9px] font-mono uppercase tracking-wider text-slate-400">{heat.finalistBibs ? "Finalists checked in" : "Dancers checked in"}</span>
            <span className="font-bold font-mono">{presentCount} / {dancerBibs.length}</span>
          </div>
        </div>
        <p className="text-[10px] text-slate-400 leading-relaxed">
          A contest has one check-in sheet. To change who's on it, use the Active Contest Editor, or delete the contest and create it again.
        </p>
      </div>
    );
  };

  // A round set up from the last round's results: its finalists and alternates
  // wait here until the Admin creates the check-in sheet for the Floor Coordinator.
  const [pendingSheetBusy, setPendingSheetBusy] = useState(false);
  const [pendingSheetError, setPendingSheetError] = useState("");
  const renderPendingLineup = (lineup: PendingLineup) => {
    const byBib = new Map(competitors.map((c) => [c.bib, c]));
    const nameOf = (bib: string) => byBib.get(bib)?.name || `#${bib}`;
    const sides = getEntrantSides(competitors, lineup.contestType, lineup.division);
    const sideOf = (bib: string) => sides.get(bib) || byBib.get(bib)?.role || "Lead";
    const seen = { Lead: 0, Follow: 0 };
    const alternates = lineup.alternateBibs.map((bib) => {
      const side = sideOf(bib);
      seen[side] += 1;
      return { bib, label: `${side === "Follow" ? "Follower" : "Leader"} Alt ${seen[side]}` };
    });
    const isPartnered = isFixedCouplesContest(lineup.contestType);
    const tab = activeHeatControlTab;

    const createSheet = async () => {
      setPendingSheetError("");
      if (tab === "next" && nextCheckInBlocker) {
        setPendingSheetError(nextCheckInBlocker);
        return;
      }
      setPendingSheetBusy(true);
      try {
        await onCreateHeat({
          name: lineup.name,
          division: lineup.division,
          role: lineup.role,
          competitorBibs: lineup.competitorBibs,
          couples: lineup.couples.length > 0 ? lineup.couples : undefined,
          finalistBibs: lineup.finalistBibs,
          alternateBibs: lineup.alternateBibs,
          sourceHeatId: lineup.sourceHeatId,
          heatType: lineup.heatType,
          contestType: lineup.contestType
        }, tab);
        const alreadyLocked = settings.lockedDivisions || [];
        const lockKey = getDivisionLockKey(lineup.contestType, lineup.division);
        await onUpdateSettings({
          ...(tab === "next" ? { nextPendingLineup: null } : { pendingLineup: null }),
          ...(alreadyLocked.includes(lockKey) ? {} : { lockedDivisions: [...alreadyLocked, lockKey] })
        } as any);
      } catch (err: any) {
        setPendingSheetError(err?.message || "Couldn't create the check-in sheet.");
      } finally {
        setPendingSheetBusy(false);
      }
    };

    return (
      <div id="pending-lineup" className="space-y-4">
        {pendingSheetError && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs font-medium">{pendingSheetError}</div>
        )}
        <div className={`p-3 rounded-xl border text-xs font-medium ${isDarkMode ? "border-violet-500/30 bg-violet-500/10 text-violet-300" : "border-violet-200 bg-violet-50 text-violet-700"}`}>
          {lineup.name} is set up from the last round's results. Check the line-up, then create its check-in sheet for the Floor Coordinator.
        </div>
        <div>
          <h4 className="text-[10px] font-bold font-mono uppercase tracking-wider text-violet-500 mb-2">
            Line-up ({lineup.couples.length > 0 ? `${lineup.couples.length} couple${lineup.couples.length === 1 ? "" : "s"}` : `${lineup.competitorBibs.length} dancer${lineup.competitorBibs.length === 1 ? "" : "s"}`}{alternates.length > 0 ? `, ${alternates.length} alternate${alternates.length === 1 ? "" : "s"}` : ""})
          </h4>
          <ul className="space-y-1.5">
            {lineup.couples.length > 0
              ? lineup.couples.map((couple) => (
                  <li key={couple.id} id={`pending-finalist-${couple.id}`} className="text-xs">
                    <span className="font-mono text-violet-500 mr-1">#{couple.leadBib}</span>{nameOf(couple.leadBib)}
                    <span className="text-slate-400 mx-1.5">&amp;</span>
                    <span className="font-mono text-violet-500 mr-1">#{couple.followBib}</span>{nameOf(couple.followBib)}
                  </li>
                ))
              : lineup.competitorBibs.map((bib) => (
                  <li key={bib} id={`pending-finalist-${bib}`} className="text-xs">
                    <span className="font-mono text-violet-500 mr-1">#{bib}</span>{nameOf(bib)}
                  </li>
                ))}
            {!isPartnered && alternates.map(({ bib, label }) => (
              <li key={bib} id={`pending-alternate-${bib}`} className="text-xs">
                <span className="font-mono text-violet-500 mr-1">#{bib}</span>{nameOf(bib)}
                <span className="ml-2 text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border text-amber-500 bg-amber-500/10 border-amber-500/15">{label}</span>
              </li>
            ))}
          </ul>
        </div>
        <button
          id="create-pending-sheet"
          type="button"
          disabled={pendingSheetBusy}
          onClick={createSheet}
          className="w-full py-3 bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-sm font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer"
        >
          <PlusCircle className="w-4 h-4" />
          {pendingSheetBusy ? "Creating..." : "Create Check-In Sheet"}
        </button>
      </div>
    );
  };
  useEffect(() => {
    setCollapsedCards((prev) => ({
      ...prev,
      ...Object.fromEntries(Object.entries(guide).map(([card, status]) => [card, status !== "todo"]))
    }));
  }, [guideStep]);

  const liveHeat = heats.find((h) => h.id === settings.currentHeatId);
  // A Bracket Tournament has no sheets: it's complete once 1st to 3rd are decided.
  const isLiveHeatComplete = isBracketHeat(liveHeat) ? !!liveHeat?.bracket && isBracketComplete(liveHeat.bracket) : !!(
    liveHeat && 
    liveHeat.competitorBibs.length > 0 && 
    (() => {
      const expectedLiveJudges = getExpectedJudgesForHeat(liveHeat);
      const liveHeatScores = scores.filter((s) => s.heatId === liveHeat.id);
      return expectedLiveJudges.length > 0 && expectedLiveJudges.every(judgeId => {
        const isFinalized = !!settings.finalizedSheets?.includes(`${liveHeat.id}:${judgeId}`);
        const judgeScores = liveHeatScores.filter(s => s.judgeId === judgeId);
        const expectedCompetitors = getExpectedCompetitorsForJudge(liveHeat, judgeId);
        const scoresComplete = settings.judgingStyle === "callback"
          ? true
          : expectedCompetitors.every(comp => 
              judgeScores.some(s => s.competitorBib === comp.bib)
            );
        return isFinalized && scoresComplete;
      });
    })()
  );

  const canCompleteHeat = isLiveHeatComplete;

  // Live ranking preview: once a non-Finals heat is complete, show competitors
  // ranked highest to lowest with a clear pass/fail (green/grey) cut, and offer
  // to auto-create the next round from just the qualifiers. Finals has no
  // callback cut (it's the last round), so this is skipped for it entirely.
  const hLiveCallbackCount = liveHeat && liveHeat.role === "Lead"
    ? (settings.callbackCountLeaders !== undefined ? settings.callbackCountLeaders : settings.callbackCount)
    : liveHeat && liveHeat.role === "Follow"
      ? (settings.callbackCountFollowers !== undefined ? settings.callbackCountFollowers : settings.callbackCount)
      : (settings.callbackCount || 5);

  const hLiveAlternateCount = liveHeat && liveHeat.role === "Lead"
    ? (settings.alternateCountLeaders !== undefined ? settings.alternateCountLeaders : (settings.alternateCount !== undefined ? settings.alternateCount : 2))
    : liveHeat && liveHeat.role === "Follow"
      ? (settings.alternateCountFollowers !== undefined ? settings.alternateCountFollowers : (settings.alternateCount !== undefined ? settings.alternateCount : 2))
      : (settings.alternateCount !== undefined ? settings.alternateCount : 2);

  const liveHeatIsFinals = liveHeat?.heatType === "Finals";

  const liveHeatResults = (liveHeat && !liveHeatIsFinals)
    ? calculateHeatResults(
        liveHeat,
        competitors,
        scores,
        settings.judgingStyle || "raw",
        hLiveCallbackCount,
        hLiveAlternateCount,
        settings.callbackCountLeaders,
        settings.callbackCountFollowers,
        settings.alternateCountLeaders,
        settings.alternateCountFollowers,
        settings
      )
    : [];

  // Mixed, non-Finals heats are computed as separate Leader/Follower fields
  // (see calculateHeatResults), so group the ranked list the same way.
  const liveHeatHasDistinctRoles = !!liveHeat && liveHeat.role === "Mixed" && !isCouplesHeat(liveHeat);
  const liveHeatHasChiefScores = !!liveHeat && scores.some((s) => s.heatId === liveHeat.id && s.judgeId === (settings.chiefJudgeName || "Chief Judge"));
  const liveHeatRankedLeads = liveHeatHasDistinctRoles
    ? [...liveHeatResults].filter(r => r.competitor.role === "Lead").sort((a, b) => a.rank - b.rank)
    : [];
  const liveHeatRankedFollows = liveHeatHasDistinctRoles
    ? [...liveHeatResults].filter(r => r.competitor.role === "Follow").sort((a, b) => a.rank - b.rank)
    : [];
  const liveHeatRankedFlat = liveHeatHasDistinctRoles
    ? []
    : [...liveHeatResults].sort((a, b) => a.rank - b.rank);

  // A Hi-Low goes straight from its Prelim to its Final.
  const nextPhaseOptions = liveHeat ? (liveHeat.contestType === "Tournament" ? (liveHeat.heatType === "Prelim" ? ["Finals" as const] : []) : getNextPhaseOptions(liveHeat.heatType)) : [];

  // Fallback advancement source: once "Complete Heat" is clicked, the heat
  // stops being `liveHeat` (currentHeatId moves on/clears), so the section
  // above disappears. Without this, there'd be no way to create the next
  // round from a heat's finalists after completing it -- the admin would
  // have to manually rebuild the roster in the Next tab. This mirrors the
  // live section but re-derives from the last entry in completedResults
  // instead of the live heat. It deliberately RECOMPUTES via calculateHeatResults
  // (today's scoring engine) rather than trusting that entry's frozen `rankings`
  // snapshot: `rankings` is the historical announcement record (and should never
  // change retroactively -- PlatformPortal displays it as-is), but if it was
  // captured under an older/buggier build, advancing the WRONG competitors from
  // a stale snapshot would be a real, consequential mistake. Re-running the
  // current engine against the original heat/scores plus the quotas and judge
  // roster actually in effect at completion time (frozen on configSnapshot;
  // falls back to live settings for contests completed before that field
  // existed) gives the correct call either way. Hidden once a Next Contest has
  // actually been locked in, and naturally never overlaps with the live section
  // above (a heat only enters completedResults at the same moment it stops
  // being liveHeat).
  const lastCompletedResult = settings.completedResults && settings.completedResults.length > 0
    ? settings.completedResults[settings.completedResults.length - 1]
    : null;
  const lastCompletedHeat = lastCompletedResult ? heats.find((h) => h.id === lastCompletedResult.heatId) : undefined;
  const lastCompletedConfig = lastCompletedResult?.configSnapshot;
  const lastCompletedCallbackCount = lastCompletedConfig?.callbackCount ?? (settings.callbackCount || 5);
  const lastCompletedAlternateCount = lastCompletedConfig?.alternateCount ?? (settings.alternateCount !== undefined ? settings.alternateCount : 2);
  const lastCompletedSettingsForCalc: AppSettings = lastCompletedConfig
    ? {
        ...settings,
        judgeNames: lastCompletedConfig.judgeNames ?? settings.judgeNames,
        judgeRoles: lastCompletedConfig.judgeRoles ?? settings.judgeRoles,
        chiefJudgeName: lastCompletedConfig.chiefJudgeName ?? settings.chiefJudgeName,
        chiefJudgeRole: lastCompletedConfig.chiefJudgeRole ?? settings.chiefJudgeRole
      }
    : settings;
  const lastCompletedResults = (lastCompletedResult && lastCompletedHeat)
    ? calculateHeatResults(
        lastCompletedHeat,
        competitors,
        scores,
        lastCompletedResult.judgingStyle,
        lastCompletedCallbackCount,
        lastCompletedAlternateCount,
        lastCompletedConfig?.callbackCountLeaders,
        lastCompletedConfig?.callbackCountFollowers,
        lastCompletedConfig?.alternateCountLeaders,
        lastCompletedConfig?.alternateCountFollowers,
        lastCompletedSettingsForCalc
      )
    : [];
  const lastCompletedIsMixed = !!lastCompletedHeat && lastCompletedHeat.role === "Mixed" && lastCompletedResult?.heatType !== "Finals" && !isCouplesHeat(lastCompletedHeat);
  const lastCompletedRankedLeads = lastCompletedIsMixed
    ? lastCompletedResults.filter((r) => r.competitor.role === "Lead").sort((a, b) => a.rank - b.rank)
    : [];
  const lastCompletedRankedFollows = lastCompletedIsMixed
    ? lastCompletedResults.filter((r) => r.competitor.role === "Follow").sort((a, b) => a.rank - b.rank)
    : [];
  const lastCompletedRankedFlat = lastCompletedIsMixed
    ? []
    : [...lastCompletedResults].sort((a, b) => a.rank - b.rank);
  // Hidden once the next round has been created from these results.
  const showAdvanceCompletedCard = !!lastCompletedResult
    && lastCompletedResult.heatType !== "Finals"
    && !settings.nextContestConfigLocked
    && !heats.some((h) => h.sourceHeatId === lastCompletedResult.heatId)
    && settings.pendingLineup?.sourceHeatId !== lastCompletedResult.heatId
    && settings.nextPendingLineup?.sourceHeatId !== lastCompletedResult.heatId;
  const lastCompletedNextPhaseOptions = lastCompletedResult ? getNextPhaseOptions(lastCompletedResult.heatType) : [];

  // One row of the rankings preview -- shared by the still-live heat's rankings
  // and the last-completed-contest advancement card. rank, bib, name, points,
  // and a clear pass/fail cut: green for qualified, amber for alternate, grey
  // for cut. `judgingStyleOverride` lets the completed-contest card show its
  // own frozen judging style even if the live settings have since moved on to
  // a different contest.
  const renderLiveRankRow = (r: (typeof liveHeatResults)[number], contestType?: string | null, judgingStyleOverride?: JudgingStyle) => (
    <tr
      key={r.competitor.bib}
      className={`border-b last:border-0 ${isDarkMode ? "border-slate-800/50" : "border-slate-100"} ${
        r.qualified
          ? "bg-green-500/10 dark:bg-green-500/[0.06]"
          : r.isAlternate
            ? "bg-amber-500/10 dark:bg-amber-500/[0.06]"
            : isDarkMode ? "bg-slate-800/30 text-slate-500" : "bg-slate-100/60 text-slate-400"
      }`}
    >
      <td className={`p-2 text-center font-mono font-bold ${r.qualified ? "text-green-500" : r.isAlternate ? "text-amber-500" : "text-slate-400"}`}>
        {r.rank}
      </td>
      <td className="p-2 text-center font-mono font-bold text-violet-500">#{getDisplayBib(r.competitor.bib, contestType)}</td>
      <td className={`p-2 font-medium ${r.qualified ? "" : "opacity-70"}`}>{r.competitor.name}</td>
      <td className="p-2 text-right font-mono font-semibold">
        {(judgingStyleOverride || settings.judgingStyle || "raw") === "raw" ? r.averageScore.toFixed(2) : `${(r.prelimPoints || 0).toFixed(1)} pts`}
        {r.isTieSettledByChief && (
          <span title="Tie settled by the Chief Judge" className="ml-1.5 px-1 py-0.5 rounded bg-amber-500/10 text-amber-500 text-[9px] font-bold border border-amber-500/20">CJ</span>
        )}
      </td>
      <td className="p-2 text-right">
        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
          r.qualified
            ? "bg-green-500/15 text-green-500"
            : r.isAlternate
              ? "bg-amber-500/15 text-amber-500"
              : "bg-slate-500/15 text-slate-400"
        }`}>
          {r.qualified ? "Callback" : r.tieGroup !== undefined ? "Tied" : r.isAlternate ? `Alt ${r.alternateRank}` : "Cut"}
        </span>
      </td>
    </tr>
  );

  // Current / Next Contest Parameters States
  const [contestType, setContestType] = useState<"Jack & Jill" | "Strictly Swing" | "Routine" | "Tournament">(settings.contestType || "Jack & Jill");
  const [division, setDivision] = useState<string>(settings.division || "Novice");
  const [heatType, setHeatType] = useState<"Prelim" | "Semi-Final" | "Quarter Final" | "Finals">(settings.heatType || "Prelim");

  const currentCallbackCount = isNextTab ? (settings.nextCallbackCount || 5) : settings.callbackCount;
  const currentAlternateCount = isNextTab ? (settings.nextAlternateCount !== undefined ? settings.nextAlternateCount : 2) : (settings.alternateCount !== undefined ? settings.alternateCount : 2);

  const currentCallbackCountLeaders = isNextTab
    ? (settings.nextCallbackCountLeaders !== undefined ? settings.nextCallbackCountLeaders : currentCallbackCount)
    : (settings.callbackCountLeaders !== undefined ? settings.callbackCountLeaders : settings.callbackCount);

  const currentAlternateCountLeaders = isNextTab
    ? (settings.nextAlternateCountLeaders !== undefined ? settings.nextAlternateCountLeaders : currentAlternateCount)
    : (settings.alternateCountLeaders !== undefined ? settings.alternateCountLeaders : (settings.alternateCount !== undefined ? settings.alternateCount : 2));

  const currentCallbackCountFollowers = isNextTab
    ? (settings.nextCallbackCountFollowers !== undefined ? settings.nextCallbackCountFollowers : currentCallbackCount)
    : (settings.callbackCountFollowers !== undefined ? settings.callbackCountFollowers : settings.callbackCount);

  const currentAlternateCountFollowers = isNextTab
    ? (settings.nextAlternateCountFollowers !== undefined ? settings.nextAlternateCountFollowers : currentAlternateCount)
    : (settings.alternateCountFollowers !== undefined ? settings.alternateCountFollowers : (settings.alternateCount !== undefined ? settings.alternateCount : 2));

  // Sync state with settings changes
  useEffect(() => {
    const isNext = activeHeatControlTab === "next";
    const currentParamsStr = JSON.stringify({
      contestType: isNext ? (settings.nextContestType || settings.contestType || "Jack & Jill") : (settings.contestType || "Jack & Jill"),
      division: isNext ? (settings.nextDivision || settings.division || "Novice") : (settings.division || "Novice"),
      heatType: isNext ? (settings.nextHeatType || settings.heatType || "Prelim") : (settings.heatType || "Prelim"),
      activeTab: activeHeatControlTab
    });

    if (currentParamsStr !== lastSyncedContestParamsRef.current) {
      if (isNext) {
        setContestType(settings.nextContestType || settings.contestType || "Jack & Jill");
        setDivision(settings.nextDivision || settings.division || "Novice");
        setHeatType(settings.nextHeatType || settings.heatType || "Prelim");
      } else {
        setContestType(settings.contestType || "Jack & Jill");
        setDivision(settings.division || "Novice");
        setHeatType(settings.heatType || "Prelim");
      }
      lastSyncedContestParamsRef.current = currentParamsStr;
    }
  }, [settings, activeHeatControlTab]);

  // The role each dancer entered the configured contest in (Strictly Swing has
  // its own role; Routine couples take their side of the pairing), which can
  // differ from their Jack & Jill role.
  const formEntrantSides = useMemo(() => getEntrantSides(competitors, contestType, division), [competitors, contestType, division]);
  // A contest created from a previous round's finalists only offers those
  // finalists; dancers who were cut stay off its check-in sheet.
  const builderFinalistBibs = activeHeat?.finalistBibs;
  const isInBuilderPool = (c: Competitor) => !builderFinalistBibs || builderFinalistBibs.includes(c.bib);
  const getFormSide = (c: Competitor) => formEntrantSides.get(c.bib) || c.role;
  // Hi-Low: each dancer's tier comes from their level, unless the admin placed
  // a dancer whose level is in neither group.
  const isHiLowForm = contestType === "Tournament" && division === "Hi-Low";
  const formHiLowLevels = { high: settings.hiLowHighLevels || [], low: settings.hiLowLowLevels || [] };
  const [tierOverrides, setTierOverrides] = useState<Record<string, "High" | "Low">>({});
  const getFormTier = (c: Competitor) => getHiLowTier(formHiLowLevels, c.division) || tierOverrides[c.bib] || null;
  const placeOffLevel = (bib: string, tier: "High" | "Low" | null) => {
    setTierOverrides((prev) => {
      const next = { ...prev };
      if (tier) next[bib] = tier;
      else delete next[bib];
      return next;
    });
    setSelectedBibs((prev) => tier ? [...new Set([...prev, bib])] : prev.filter((b) => b !== bib));
  };

  // Auto-sync the Create Heat Sheet division and pre-populate selected dancers matching the division from registration
  const builderPoolKey = `${contestType}:${division}:${builderFinalistBibs ? builderFinalistBibs.join(",") : "all"}`;
  useEffect(() => {
    const isNewDivOrRole = builderPoolKey !== lastPopulatedDivRef.current || newHeatRole !== lastPopulatedRoleRef.current;
    const initialLoadOccurred = competitors.length > 0 && !hasPopulatedRef.current;

    if (isNewDivOrRole || initialLoadOccurred) {
      const matching = competitors.filter((c) => {
        const matchesDiv = isRegisteredFor(c, contestType, division);
        const matchesRole = newHeatRole === "Mixed" || contestType === "Routine" || getFormSide(c) === newHeatRole;
        const hasTier = !isHiLowForm || !!getHiLowTier(formHiLowLevels, c.division);
        return matchesDiv && matchesRole && hasTier && isInBuilderPool(c);
      });
      setSelectedBibs(matching.map((c) => c.bib));
      lastPopulatedDivRef.current = builderPoolKey;
      lastPopulatedRoleRef.current = newHeatRole;
      if (competitors.length > 0) {
        hasPopulatedRef.current = true;
      }
    }
  }, [builderPoolKey, division, contestType, competitors, newHeatRole, formEntrantSides]);

  const getDivisionsForContest = (contest: string) => {
    if (contest === "Routine") {
      return ["Novice", "Intermediate", "Open"];
    }
    if (contest === "Tournament") return TOURNAMENT_DIVISIONS;
    return ["Newcomer", "Novice", "Intermediate", "Advance", "All-Star", "Pro", "Open"];
  };

  const isBracketConfig = contestType === "Tournament" && division === "Bracket Tournament";

  const handleContestTypeChange = (newContest: "Jack & Jill" | "Strictly Swing" | "Routine" | "Tournament") => {
    setContestType(newContest);
    const validDivs = getDivisionsForContest(newContest);
    if (!validDivs.includes(division)) {
      setDivision(validDivs[0]);
    }
    // Routines are always judged as a Finals-phase couples round, with no roles.
    if (newContest === "Routine" && heatType !== "Finals") {
      setHeatType("Finals");
    }
    if (newContest === "Routine" || newContest === "Tournament") {
      setNewHeatRole("Mixed");
    }
    if (newContest === "Tournament") applyTournamentDivision(validDivs.includes(division) ? division : validDivs[0]);
  };

  // A Bracket Tournament is one live round decided battle by battle, so its
  // phase is always Finals; a Hi-Low has a Prelim and a Final.
  const applyTournamentDivision = (div: string) => {
    if (div === "Bracket Tournament") setHeatType("Finals");
    else if (div === "Hi-Low") setHeatType("Prelim");
  };

  const handleApplyContestParameters = async () => {
    setLoading(true);
    try {
      if (activeHeatControlTab === "next") {
        await onUpdateSettings({
          nextContestType: contestType,
          nextDivision: division,
          nextHeatType: heatType,
          nextContestConfigLocked: true
        } as any);
      } else {
        // If there is an active Live Heat and floor coordinator check-in has not been finalized, adjust the current heat
        // A Tournament's roster is whoever the Floor Coordinators added, never registration.
        if (settings.currentHeatId && !settings.checkInFinalized && contestType !== "Tournament" && heats.find((h) => h.id === settings.currentHeatId)?.contestType !== "Tournament") {
          const formattedName = getContestName(contestType, division, heatType);
          const computedRole = "Mixed";
          const isCouplesContest = isCouplesHeat({ contestType, heatType });

          const matchingBibs = competitors
            .filter((c) => {
              const matchesDiv = isRegisteredFor(c, contestType, division);
              return matchesDiv && isActiveInHeat(c, settings.currentHeatId!);
            })
            .map((c) => c.bib);

          // Build couples only if it's a couples heat. Partnered contests use
          // the registered pairings; Jack & Jill Finals keeps its draw order.
          let matchingCouples: any[] = [];
          if (isPartneredContest(contestType)) {
            matchingCouples = buildRegisteredCouples(competitors, contestType, division, (c) => isActiveInHeat(c, settings.currentHeatId!)).couples;
          } else if (isCouplesContest) {
            const activeSides = getEntrantSides(competitors.filter(c => isActiveInHeat(c, settings.currentHeatId!)), contestType, division);
            const leads = [...activeSides].filter(([, side]) => side === "Lead").map(([bib]) => bib);
            const follows = [...activeSides].filter(([, side]) => side === "Follow").map(([bib]) => bib);
            const couplesCount = Math.max(leads.length, follows.length);
            for (let i = 0; i < couplesCount; i++) {
              const lead = leads[i] || "";
              const follow = follows[i] || "";
              matchingCouples.push({ id: `${lead}_${follow}`, leadBib: lead, followBib: follow });
            }
          }

          await onUpdateHeat(settings.currentHeatId, {
            name: formattedName,
            division: division,
            role: computedRole,
            competitorBibs: isCouplesContest ? matchingCouples.map(c => c.id) : matchingBibs,
            couples: matchingCouples,
            heatType,
            contestType,
            isCustom: false
          });
        }

        await onUpdateSettings({
          contestType,
          division,
          heatType,
          contestConfigLocked: true,
          scoringConfirmed: false
        });
      }
    } catch (err) {
      alert("Failed to update contest parameters.");
    } finally {
      setLoading(false);
    }
  };

  // "Prepare Next": queues the configured contest as the Next Contest. Its
  // check-in sheet is then created from the Next Contest tab once the Floor
  // Coordinators have finalized the Live Contest's check-in.
  const handleAutoFillHeatForm = async () => {
    setLoading(true);
    try {
      await onUpdateSettings({
        nextContestType: contestType,
        nextDivision: division,
        nextHeatType: heatType,
        nextJudgingStyle: heatType === "Finals" ? "placement" : "raw",
        nextContestConfigLocked: true,
        nextScoringConfirmed: false
      } as any);
      setNewHeatName(getContestName(contestType, division, heatType));
      setNewHeatRole("Mixed");
      setActiveHeatControlTab("next");
    } catch (err) {
      console.error("Failed to queue the next contest:", err);
      alert("Failed to queue the next contest.");
    } finally {
      setLoading(false);
    }
  };

  // Shared by both advancement paths below (still-live heat, and the last
  // completed heat once "Complete Heat" has already moved past it): builds
  // and queues the next round's heat from a pre-computed set of qualified
  // bibs. Finals targets pair qualified Leads/Follows into couples the same
  // way Auto-fill Next Heat already does for Finals/Routine heats.
  // Promotes the already-queued Next Contest into the Live slot, exactly the
  // way "Complete Heat" does when a queued heat exists -- but without touching
  // completedResults, since no contest is being completed here. Only called
  // when there's no Live Contest to protect (guarded by the caller), so this
  // never displaces an in-progress round.
  // A round's alternates in the order they step in: each side's Alt 1, then Alt 2...
  const getAlternatesInOrder = (rankings: { isAlternate?: boolean; alternateRank?: number; competitor: { bib: string } }[]) =>
    rankings
      .filter((r) => r.isAlternate)
      .sort((a, b) => (a.alternateRank || 99) - (b.alternateRank || 99))
      .map((r) => r.competitor.bib);

  const promoteQueuedToLive = async () => {
    await onUpdateSettings(getQueuedPromotion(settings) as any);
  };

  const createAdvancementHeat = async (
    targetHeatType: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals",
    opts: {
      isMixed: boolean;
      qualifiedLeadBibs: string[];
      qualifiedFollowBibs: string[];
      qualifiedFlatBibs: string[];
      // The round's alternates, Alt 1 first, ready to step in at check-in.
      alternateBibs: string[];
      // The round these finalists come from.
      sourceHeatId: string;
      contestTypeForNext: "Jack & Jill" | "Strictly Swing" | "Routine" | "Tournament";
      divisionForNext: string;
      // Set when the caller has just completed the Live Contest, since
      // `settings` here still describes the slots from before that.
      slotsAfterCompletion?: { hasLive: boolean; hasQueued: boolean; completedNote: string };
    }
  ): Promise<boolean> => {
    const isPartneredNext = isFixedCouplesContest(opts.contestTypeForNext);
    const isCouplesTarget = targetHeatType === "Finals" || isPartneredNext;

    let finalBibs: string[] = [];
    let finalCouples: { id: string; leadBib: string; followBib: string }[] = [];

    if (isPartneredNext) {
      // Partnered contests were judged as couple units, so the qualifiers are
      // already "lead_follow" couple ids -- carry those exact pairings forward.
      finalCouples = opts.qualifiedFlatBibs
        .filter((id) => id.includes("_"))
        .map((id) => {
          const [leadBib, followBib] = id.split("_");
          return { id, leadBib, followBib };
        });
      finalBibs = finalCouples.map(c => c.id);
    } else if (opts.isMixed) {
      if (isCouplesTarget) {
        const couplesCount = Math.max(opts.qualifiedLeadBibs.length, opts.qualifiedFollowBibs.length);
        for (let i = 0; i < couplesCount; i++) {
          const lead = opts.qualifiedLeadBibs[i] || "";
          const follow = opts.qualifiedFollowBibs[i] || "";
          finalCouples.push({ id: `${lead}_${follow}`, leadBib: lead, followBib: follow });
        }
        finalBibs = finalCouples.map(c => c.id);
      } else {
        finalBibs = [...opts.qualifiedLeadBibs, ...opts.qualifiedFollowBibs];
      }
    } else if (isCouplesTarget) {
      alert("Can't create a Finals (couples) round directly from this heat: it isn't a Mixed Leaders+Followers heat, so there's no way to pair qualifiers into couples automatically. Build the Finals heat manually in the Next tab instead.");
      return false;
    } else {
      finalBibs = opts.qualifiedFlatBibs;
    }

    if (finalBibs.length === 0) {
      alert("No qualified competitors were found to carry forward. Check the callback/alternate quotas before creating the next round.");
      return false;
    }

    // Decide where the new heat lands. Read once, up front, so the decision
    // is based on state as it was when the button was clicked:
    //  - Nothing live or queued -> the new heat becomes Live directly, so it
    //    doesn't sit around queued for no reason with nothing ahead of it.
    //  - A contest is already queued (and nothing's currently Live to protect)
    //    -> promote that queued contest to Live first, then queue this new
    //    one behind it -- instead of silently overwriting the queued slot.
    //  - A Live Contest is already running -> queue the new heat as before
    //    (unchanged, existing behavior); this is the normal "prep the next
    //    round while judges finish the current one" case.
    //  - Both slots are already full -> refuse rather than silently bumping
    //    whichever one would otherwise get clobbered.
    // A line-up still waiting for its check-in sheet holds its slot too.
    const hasLive = opts.slotsAfterCompletion ? opts.slotsAfterCompletion.hasLive : !!(settings.currentHeatId || settings.pendingLineup);
    const hasQueued = opts.slotsAfterCompletion ? opts.slotsAfterCompletion.hasQueued : !!(settings.queuedHeatId || settings.nextPendingLineup);

    if (hasLive && hasQueued) {
      alert("Both a Live Contest and a Next Contest are already set up. Complete the Live Contest (or promote/clear the Next Contest) before creating another round.");
      return false;
    }

    if (!hasLive && hasQueued) {
      await promoteQueuedToLive();
    }

    const createAsLive = !hasLive && !hasQueued;
    const formattedName = getContestName(opts.contestTypeForNext, opts.divisionForNext, targetHeatType);

    // The line-up waits in the check-in sheet creator, finalists and alternates
    // together, until the Admin creates the sheet for the Floor Coordinator.
    const lineup: PendingLineup = {
      name: formattedName,
      division: opts.divisionForNext,
      heatType: targetHeatType,
      contestType: opts.contestTypeForNext,
      role: "Mixed",
      competitorBibs: finalBibs,
      couples: finalCouples,
      finalistBibs: [...new Set(finalBibs.flatMap((id) => id.split("_")).filter(Boolean))],
      // Partnered couples can't be split, so only Jack & Jill carries alternates.
      alternateBibs: isPartneredNext ? [] : opts.alternateBibs,
      sourceHeatId: opts.sourceHeatId
    };

    // The new round's judges still need confirming (a Finals is judged by the
    // Finals panel), so Scoring Configurations is the next step.
    if (createAsLive) {
      await onUpdateSettings({
        contestType: opts.contestTypeForNext,
        division: opts.divisionForNext,
        heatType: targetHeatType,
        judgingStyle: targetHeatType === "Finals" ? "placement" : "raw",
        contestConfigLocked: true,
        scoringConfirmed: false,
        checkInFinalized: false,
        finalizedSheets: [],
        pendingLineup: lineup
      } as any);
      setActiveHeatControlTab("live");
    } else {
      await onUpdateSettings({
        nextContestType: opts.contestTypeForNext,
        nextDivision: opts.divisionForNext,
        nextHeatType: targetHeatType,
        nextJudgingStyle: targetHeatType === "Finals" ? "placement" : "raw",
        nextContestConfigLocked: true,
        nextScoringConfirmed: false,
        nextPendingLineup: lineup
      } as any);
      setActiveHeatControlTab("next");
    }

    const totalFinalists = isCouplesTarget ? finalCouples.length * 2 : finalBibs.length;
    const entryNoun = isCouplesTarget ? `${finalBibs.length} couple${finalBibs.length === 1 ? "" : "s"}` : `${finalBibs.length} competitor${finalBibs.length === 1 ? "" : "s"}`;
    const destinationNoun = createAsLive ? "the Live Contest" : "the Next Contest";
    const promotionNote = (!hasLive && hasQueued) ? " The previously queued contest is now Live." : "";
    const alternateCount = lineup.alternateBibs.length;
    const alternateNote = isPartneredNext ? "" : alternateCount > 0
      ? ` ${alternateCount} alternate${alternateCount === 1 ? " is" : "s are"} listed with them.`
      : " There are no alternates: the round they come from had 0 alternates set in Scoring Configurations.";
    alert(`${opts.slotsAfterCompletion?.completedNote || ""}${targetHeatType} set up as ${destinationNoun} with ${totalFinalists} finalist${totalFinalists === 1 ? "" : "s"} (${entryNoun}).${alternateNote} Next, confirm its judges in Scoring Configurations, then create its check-in sheet.${promotionNote}`);
    return true;
  };

  // "Complete Contest": records the Live Contest's results, then promotes the
  // queued Next Contest to Live, or resets the Live slot when nothing is
  // queued. Returns the promoted contest's name (null when none was queued).
  const completeLiveContest = async (): Promise<{ promotedName: string | null }> => {
    let updatedCompletedResults = settings.completedResults || [];

    // 1. End/score/record contest: calculate results for the live heat
    const liveHeatToComplete = heats.find(h => h.id === settings.currentHeatId);
    if (liveHeatToComplete) {
      const hCallbackCount = liveHeatToComplete.role === "Lead"
        ? (settings.callbackCountLeaders !== undefined ? settings.callbackCountLeaders : settings.callbackCount)
        : liveHeatToComplete.role === "Follow"
          ? (settings.callbackCountFollowers !== undefined ? settings.callbackCountFollowers : settings.callbackCount)
          : (settings.callbackCount || 5);

      const hAlternateCount = liveHeatToComplete.role === "Lead"
        ? (settings.alternateCountLeaders !== undefined ? settings.alternateCountLeaders : (settings.alternateCount !== undefined ? settings.alternateCount : 2))
        : liveHeatToComplete.role === "Follow"
          ? (settings.alternateCountFollowers !== undefined ? settings.alternateCountFollowers : (settings.alternateCount !== undefined ? settings.alternateCount : 2))
          : (settings.alternateCount !== undefined ? settings.alternateCount : 2);

      const results = calculateHeatResults(
        liveHeatToComplete,
        competitors,
        scores,
        settings.judgingStyle || "raw",
        hCallbackCount,
        hAlternateCount,
        settings.callbackCountLeaders,
        settings.callbackCountFollowers,
        settings.alternateCountLeaders,
        settings.alternateCountFollowers,
        settings
      );

      const completedItem: CompletedContestResult = {
        id: `${liveHeatToComplete.id}_${Date.now()}`,
        heatId: liveHeatToComplete.id,
        name: liveHeatToComplete.name,
        division: liveHeatToComplete.division,
        heatType: liveHeatToComplete.heatType || "Prelim",
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        completedAt: new Date().toLocaleString([], { dateStyle: "medium", timeStyle: "short" }),
        eventName: settings.eventName || "",
        judgingStyle: settings.judgingStyle || "raw",
        rankings: results.map((r, index) => ({
          rank: r.rank || (index + 1),
          bib: r.competitor.bib,
          name: r.competitor.name,
          averageScore: r.averageScore,
          averagePlacement: r.averagePlacement,
          prelimPoints: r.prelimPoints,
          qualified: r.qualified,
          isAlternate: r.isAlternate,
          alternateRank: r.alternateRank,
          tieGroup: r.tieGroup
        })),
        configSnapshot: {
          callbackCount: hCallbackCount,
          alternateCount: hAlternateCount,
          callbackCountLeaders: settings.callbackCountLeaders,
          callbackCountFollowers: settings.callbackCountFollowers,
          alternateCountLeaders: settings.alternateCountLeaders,
          alternateCountFollowers: settings.alternateCountFollowers,
          judgeNames: settings.judgeNames,
          judgeRoles: settings.judgeRoles,
          chiefJudgeName: settings.chiefJudgeName,
          chiefJudgeRole: settings.chiefJudgeRole
        }
      };

      // A Bracket Tournament records its top 3 only, as placements.
      if (isBracketHeat(liveHeatToComplete)) {
        const placed = liveHeatToComplete.bracket ? getBracketPlacements(liveHeatToComplete.bracket) : [];
        completedItem.placementsOnly = true;
        completedItem.judgingStyle = "placement";
        completedItem.rankings = placed.flatMap((id, i) => id ? [{ rank: i + 1, bib: id, name: getCoupleName(id, competitors) }] : []);
        delete completedItem.configSnapshot;
      }

      updatedCompletedResults = [
        ...updatedCompletedResults.filter(r => r.heatId !== liveHeatToComplete.id), // replace if already exists
        completedItem
      ];
    }

    // 2. Advance / Reset logic
    if (settings.queuedHeatId || settings.nextPendingLineup) {
      const nextHeat = heats.find(h => h.id === settings.queuedHeatId);
      await onUpdateSettings({ completedResults: updatedCompletedResults, ...getQueuedPromotion(settings) } as any);
      setActiveHeatControlTab("live");
      return { promotedName: nextHeat ? nextHeat.name : settings.nextPendingLineup?.name || "Queued heat" };
    } else {
      // No Next Heat exists, reset admin panel!
      await onUpdateSettings({
        completedResults: updatedCompletedResults,
        currentHeatId: null,
        checkInFinalized: false,
        finalizedSheets: [],
        contestType: "Jack & Jill",
        division: "Novice",
        heatType: "Prelim",
        queuedHeatId: null,
        contestConfigLocked: false,
        nextContestConfigLocked: false,
        pendingLineup: null
      });
      setContestType("Jack & Jill");
      setDivision("Novice");
      setHeatType("Prelim");
      setActiveHeatControlTab("live");
      return { promotedName: null };
    }
  };

  // Advances the Live Contest's finalists in one step: completes the Live
  // Contest (recording its results, as "Complete Contest" does), promotes the
  // queued Next Contest to Live, and queues a new round of the chosen phase
  // pre-populated with ONLY the qualified (callback-cut) competitors. With
  // nothing queued, the new round becomes the Live Contest instead.
  const handleCreateNextContestFromFinalists = async (targetHeatType: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals") => {
    if (!liveHeat) return;
    if (!canCompleteHeat) {
      alert("Every judge must submit and finalize their sheet before the Live Contest can be completed.");
      return;
    }
    if (liveHeatResults.some((r) => r.tieGroup !== undefined)) {
      alert("Scores don't separate some dancers at the cut. Run Complete Contest, settle the tie in the Scoring & Results Ledger, then create the next round from Advance Last Completed Contest.");
      return;
    }
    setCreateNextPhaseBusy(targetHeatType);
    try {
      // Read the finalists before completing: afterwards this round is no longer Live.
      const advancement = {
        isMixed: liveHeatHasDistinctRoles,
        qualifiedLeadBibs: liveHeatRankedLeads.filter(r => r.qualified).map(r => r.competitor.bib),
        qualifiedFollowBibs: liveHeatRankedFollows.filter(r => r.qualified).map(r => r.competitor.bib),
        qualifiedFlatBibs: liveHeatRankedFlat.filter(r => r.qualified).map(r => r.competitor.bib),
        alternateBibs: getAlternatesInOrder([...liveHeatRankedLeads, ...liveHeatRankedFollows, ...liveHeatRankedFlat]),
        sourceHeatId: liveHeat.id,
        contestTypeForNext: liveHeat.contestType || settings.contestType || "Jack & Jill",
        divisionForNext: liveHeat.division
      };
      const completedName = liveHeat.name;
      const { promotedName } = await completeLiveContest();
      await createAdvancementHeat(targetHeatType, {
        ...advancement,
        slotsAfterCompletion: {
          hasLive: !!promotedName,
          hasQueued: false,
          completedNote: `${completedName} completed and recorded.${promotedName ? ` ${promotedName} is now Live.` : ""} `
        }
      });
    } catch (err) {
      console.error("Failed to create next contest from finalists:", err);
      alert("Failed to create the next contest from finalists.");
    } finally {
      setCreateNextPhaseBusy(null);
    }
  };

  // Same as above, but for when "Complete Heat" has already been clicked and
  // the round is no longer `liveHeat` -- sources qualified bibs from the last
  // entry in completedResults instead of live scores.
  const handleCreateNextContestFromCompleted = async (targetHeatType: "Prelim" | "Semi-Final" | "Quarter Final" | "Finals") => {
    if (!lastCompletedResult) return;
    if (lastCompletedResults.some((r) => r.tieGroup !== undefined)) {
      alert("Scores don't separate some dancers at the cut. Settle the tie in the Scoring & Results Ledger first.");
      return;
    }
    setCreateNextPhaseBusy(targetHeatType);
    try {
      await createAdvancementHeat(targetHeatType, {
        isMixed: lastCompletedIsMixed,
        qualifiedLeadBibs: lastCompletedRankedLeads.filter(r => r.qualified).map(r => r.competitor.bib),
        qualifiedFollowBibs: lastCompletedRankedFollows.filter(r => r.qualified).map(r => r.competitor.bib),
        qualifiedFlatBibs: lastCompletedRankedFlat.filter(r => r.qualified).map(r => r.competitor.bib),
        alternateBibs: getAlternatesInOrder([...lastCompletedRankedLeads, ...lastCompletedRankedFollows, ...lastCompletedRankedFlat]),
        sourceHeatId: lastCompletedResult.heatId,
        contestTypeForNext: lastCompletedHeat?.contestType || settings.contestType || "Jack & Jill",
        divisionForNext: lastCompletedResult.division
      });
    } catch (err) {
      console.error("Failed to create next contest from the last completed heat:", err);
      alert("Failed to create the next contest from the last completed heat.");
    } finally {
      setCreateNextPhaseBusy(null);
    }
  };

  // Deletes the Live Contest and its scores, then frees the slot: the server
  // promotes the Next Contest into it, or clears it back to a blank
  // configuration when nothing is queued.
  const handleResetLiveContest = async () => {
    const queuedHeat = heats.find((h) => h.id === settings.queuedHeatId);
    const whatHappensNext = queuedHeat ? ` ${queuedHeat.name} will become the Live Contest.` : "";
    if (!window.confirm(`Delete ${liveHeat?.name || "the Live Contest"}? This permanently deletes it and every score on it, and clears its configuration.${whatHappensNext}`)) {
      return;
    }
    setLoading(true);
    try {
      if (settings.currentHeatId) {
        await onDeleteHeat(settings.currentHeatId);
      } else {
        await onUpdateSettings({
          checkInFinalized: false,
          contestType: "Jack & Jill",
          division: "Novice",
          heatType: "Prelim",
          judgingStyle: "raw",
          contestConfigLocked: false,
          pendingLineup: null
        });
      }
      setActiveHeatControlTab("live");
      if (!queuedHeat) {
        setContestType("Jack & Jill");
        setDivision("Novice");
        setHeatType("Prelim");
      }
    } catch (err) {
      alert("Failed to delete the Live Contest.");
    } finally {
      setLoading(false);
    }
  };

  // Deletes the Queued (Next) Contest, mirroring handleResetLiveContest for
  // the staged "next" fields.
  const handleResetNextContest = async () => {
    const queuedHeat = heats.find((h) => h.id === settings.queuedHeatId);
    if (!window.confirm(`Delete ${queuedHeat?.name || "the Next Contest"}? This permanently deletes it and any scores on it, and clears its staged configuration.`)) {
      return;
    }
    setLoading(true);
    try {
      if (settings.queuedHeatId) {
        await onDeleteHeat(settings.queuedHeatId);
      } else {
        await onUpdateSettings({
          queuedCheckInFinalized: false,
          nextContestType: null,
          nextDivision: null,
          nextHeatType: null,
          nextJudgingStyle: null,
          nextContestConfigLocked: false,
          nextPendingLineup: null
        } as any);
      }
      if (isNextTab) {
        setContestType("Jack & Jill");
        setDivision("Novice");
        setHeatType("Prelim");
      }
    } catch (err) {
      alert("Failed to delete the Next Contest.");
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteCompletedContest = async (heat: Heat) => {
    if (!window.confirm(`Delete ${heat.name}? This permanently deletes it, its scores and its recorded results.`)) {
      return;
    }
    try {
      await onDeleteHeat(heat.id);
    } catch (err) {
      alert(`Failed to delete ${heat.name}.`);
    }
  };

  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState("");
  const [formSuccess, setFormSuccess] = useState("");
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [resetStatus, setResetStatus] = useState<string | null>(null);

  const handleCreateHeatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    setFormSuccess("");

    if (!newHeatName.trim()) {
      setFormError("Heat name is required.");
      return;
    }

    // A Tournament's sheet starts empty: the Floor Coordinators add its dancers.
    const isTournamentSheet = contestType === "Tournament";
    if (selectedBibs.length === 0) {
      setFormError("Please select at least one competitor to assign to this heat.");
      return;
    }
    if (isTournamentSheet && division === "Hi-Low" && (!(settings.hiLowHighLevels || []).length || !(settings.hiLowLowLevels || []).length)) {
      setFormError("Choose the High and Low levels in Contest Configuration first.");
      return;
    }

    if (settings.currentHeatId && settings.queuedHeatId) {
      setFormError("A maximum of 2 contests (1 Live Contest and 1 Next Contest) can be available at a time. Please complete or clear a contest before creating a new one.");
      return;
    }

    if (activeHeatControlTab === "live" && settings.currentHeatId) {
      setFormError("A Live Contest is already active. To prepare the upcoming contest instead, please switch to the 'Next Contest' tab or complete the current Live Contest.");
      return;
    }

    if (activeHeatControlTab === "next" && settings.queuedHeatId) {
      setFormError("A Next Contest is already queued. Please complete the current Live Contest to promote the queued contest before preparing a new one.");
      return;
    }

    if (activeHeatControlTab === "next" && nextCheckInBlocker) {
      setFormError(nextCheckInBlocker);
      return;
    }

    // Partnered contests are danced as couples formed from registered
    // pairings. Selected dancers whose partner can't be matched still go on the
    // sheet, as unpaired, for the Floor Coordinator to assign a partner.
    let sheetBibs = selectedBibs;
    let sheetCouples: { id: string; leadBib: string; followBib: string }[] | undefined;
    let sheetUnpaired: string[] = [];
    if (isPartneredContest(contestType)) {
      const { couples, unpaired } = buildRegisteredCouples(
        competitors.filter((c) => selectedBibs.includes(c.bib)),
        contestType,
        division
      );
      sheetCouples = couples;
      sheetBibs = couples.map((c) => c.id);
      sheetUnpaired = unpaired.map((c) => c.bib);
    }

    setLoading(true);
    try {
      await onCreateHeat({
        name: newHeatName.trim(),
        division: division,
        role: sheetCouples || isTournamentSheet ? "Mixed" : newHeatRole,
        competitorBibs: isTournamentSheet ? [] : sheetBibs,
        ...(isTournamentSheet ? {
          tournamentEntries: selectedBibs.flatMap((bib) => {
            const c = competitors.find((x) => x.bib === bib);
            if (!c) return [];
            const tier = isHiLowForm ? getFormTier(c) : null;
            return [{ bib, role: getFormSide(c), ...(tier ? { tier } : {}) }];
          })
        } : {}),
        couples: sheetCouples,
        unpairedBibs: sheetUnpaired,
        heatType: heatType,
        contestType: contestType
      }, activeHeatControlTab);

      // Once a check-in sheet has been created for this contest+division, close
      // registration for it (regardless of contest phase) so the roster can't shift underneath it.
      const alreadyLocked = settings.lockedDivisions || [];
      const lockKey = getDivisionLockKey(contestType, division);
      if (!alreadyLocked.includes(lockKey)) {
        await onUpdateSettings({ lockedDivisions: [...alreadyLocked, lockKey] });
      }

      setFormSuccess(isTournamentSheet
        ? `Check-in sheet "${newHeatName}" created with ${selectedBibs.length} dancers. Registration for the ${division} is now closed.`
        : `Heat "${newHeatName}" created successfully with ${selectedBibs.length} dancers! Registration for ${division} ${contestType} is now closed.`);
      setNewHeatName("");
      setSelectedBibs([]);
    } catch (err: any) {
      setFormError(err.message || "Failed to create heat.");
    } finally {
      setLoading(false);
    }
  };

  const toggleSelectCompetitor = (bib: string) => {
    if (selectedBibs.includes(bib)) {
      setSelectedBibs((prev) => prev.filter((id) => id !== bib));
    } else {
      setSelectedBibs((prev) => [...prev, bib]);
    }
  };

  const handleSelectAllCheckedIn = () => {
    // Select all competitors that match the chosen division & role
    const matching = competitors.filter((c) => {
      const matchesDiv = isRegisteredFor(c, contestType, division);
      const matchesRole = newHeatRole === "Mixed" || contestType === "Routine" || getFormSide(c) === newHeatRole;
      return matchesDiv && matchesRole && isInBuilderPool(c);
    });

    setSelectedBibs(matching.map((c) => c.bib));
  };

  const handleSimulate = async () => {
    if (!settings.currentHeatId) {
      alert("Please select an active heat first!");
      return;
    }
    setLoading(true);
    try {
      await onSimulateScores(settings.currentHeatId);
      alert("Simulated judges have scored and submitted their sheets.");
    } catch (err) {
      alert("Failed to simulate scores.");
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async () => {
    setLoading(true);
    setResetStatus("Resetting...");
    try {
      await onResetDatabase();
      setResetStatus("Contests and results cleared. Your dancers were kept.");
      setShowResetConfirm(false);
      setTimeout(() => setResetStatus(null), 5000);
    } catch (err) {
      setResetStatus("Failed to reset database.");
      setTimeout(() => setResetStatus(null), 5000);
    } finally {
      setLoading(false);
    }
  };

  const handleClearAll = async () => {
    if (!onClearAllDatabase) return;
    if (!window.confirm("Permanently delete every dancer, contest, score and result in this gateway? This can't be undone.")) return;
    setLoading(true);
    try {
      await onClearAllDatabase();
      setShowClearConfirm(false);
      alert("Database completely cleared.");
    } catch (err) {
      alert("Failed to clear database.");
    } finally {
      setLoading(false);
    }
  };

  // Competitors matching chosen form division & role
  const formMatchingCompetitors = competitors.filter((c) => {
    const matchesDiv = isRegisteredFor(c, contestType, division);
    const matchesRole = newHeatRole === "Mixed" || contestType === "Routine" || getFormSide(c) === newHeatRole;
    return matchesDiv && matchesRole && isInBuilderPool(c);
  });

  return (
    <React.Fragment>
      {/* Floating Admin Heat Control Bar */}
      <div
        id="admin-floating-nav"
        className={`fixed top-4 right-4 z-50 transition-all duration-300 ${
          isFloatingBarHovered
            ? "opacity-100 scale-100"
            : "opacity-40 hover:opacity-100 focus-within:opacity-100 md:opacity-50 scale-95 hover:scale-100"
        }`}
        onMouseEnter={() => setIsFloatingBarHovered(true)}
        onMouseLeave={() => setIsFloatingBarHovered(false)}
      >
        <div className="bg-slate-900/95 dark:bg-slate-950/95 border border-slate-700/50 text-slate-100 px-3 py-1.5 rounded-full shadow-2xl flex items-center gap-1.5 backdrop-blur-md">
          <button
            type="button"
            onClick={() => setActiveHeatControlTab("live")}
            className={`px-3 py-1 text-xs font-bold rounded-full transition-all flex items-center gap-1.5 cursor-pointer ${
              activeHeatControlTab === "live"
                ? "bg-rose-600 text-white shadow-md shadow-rose-600/25"
                : "text-slate-400 hover:text-slate-200"
            }`}
            title="Active Live Contest"
          >
            <span className="relative flex h-1.5 w-1.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-red-500"></span>
            </span>
            Live Contest
          </button>
          <button
            type="button"
            disabled={!isNextTabAvailable}
            onClick={() => setActiveHeatControlTab("next")}
            className={`px-3 py-1 text-xs font-bold rounded-full transition-all flex items-center gap-1.5 ${
              !isNextTabAvailable
                ? "bg-slate-800 text-slate-500 dark:bg-slate-900 text-slate-600 cursor-not-allowed opacity-30"
                : activeHeatControlTab === "next"
                  ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/25"
                  : "text-slate-400 hover:text-slate-200 cursor-pointer"
            }`}
            title={isNextTabAvailable ? "Queued Next Contest" : nextTabUnavailableTitle}
          >
            Next Contest
            {isNextTabAvailable && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            )}
          </button>
        </div>
      </div>

      <div className="space-y-6 max-w-4xl mx-auto pb-16">
        {/* Beautiful Static Admin Header */}
        <div className={`p-6 rounded-2xl border transition-all flex flex-col md:flex-row items-center justify-between gap-4 ${
          isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"
        }`}>
          <div>
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-violet-500 animate-pulse" />
              <h1 className="text-xl font-extrabold tracking-tight">Contest Administration</h1>
              
              {/* Readiness Indicator */}
              {settings.checkInFinalized ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-green-500/10 text-green-500 border border-green-500/25">
                  <span className="w-1 h-1 rounded-full bg-green-500 animate-pulse" />
                  Ready
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-amber-500/10 text-amber-500 border border-amber-500/25">
                  <span className="w-1 h-1 rounded-full bg-amber-500" />
                  Not Ready
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-1">
              {activeHeatControlTab === "live"
                ? `Live Mode — Active Contest: ${activeHeat?.name || "None Selected"}`
                : `Next Mode — Queued Contest: ${activeHeat?.name || "None Prepared"}`}
            </p>
            <p id="contest-phase" className="mt-1.5 text-xs flex flex-wrap items-center gap-1.5">
              <span className={`px-2 py-0.5 rounded-full font-mono font-bold text-[10px] uppercase tracking-wider border ${
                contestPhase.tone === "todo"
                  ? "text-amber-500 bg-amber-500/10 border-amber-500/30"
                  : contestPhase.tone === "waiting"
                    ? "text-rose-500 bg-rose-500/10 border-rose-500/30"
                    : "text-green-500 bg-green-500/10 border-green-500/30"
              }`}>
                Step: {contestPhase.step}
              </span>
              <span className="text-slate-400">{contestPhase.detail}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 w-full md:w-auto justify-end">
            <div className="flex p-0.5 bg-slate-100 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 w-full md:w-56">
              <button
                id="heat-tab-live-btn"
                type="button"
                onClick={() => setActiveHeatControlTab("live")}
                className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                  activeHeatControlTab === "live"
                    ? "bg-rose-600 text-white shadow-sm"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                <span className="relative flex h-1.5 w-1.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-red-500"></span>
                </span>
                Live Contest
              </button>
              <button
                id="heat-tab-next-btn"
                type="button"
                disabled={!isNextTabAvailable}
                title={isNextTabAvailable ? undefined : nextTabUnavailableTitle}
                onClick={() => setActiveHeatControlTab("next")}
                className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 ${
                  !isNextTabAvailable
                    ? "bg-slate-200 dark:bg-slate-900 text-slate-400 dark:text-slate-600 cursor-not-allowed opacity-50"
                    : activeHeatControlTab === "next"
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
                }`}
              >
                Next Contest
                {isNextTabAvailable && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                )}
              </button>
            </div>

            {activeHeatControlTab === "live" && (
              <button
                type="button"
                onClick={() => toggleCard("heatsCatalog")}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl border transition-all flex items-center gap-1.5 cursor-pointer ${
                  !collapsedCards.heatsCatalog
                    ? "bg-violet-600 border-violet-600 text-white"
                    : isDarkMode
                      ? "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750"
                      : "bg-slate-50 border-slate-200 text-slate-750 hover:bg-slate-100"
                }`}
              >
                <Trophy className="w-3.5 h-3.5" />
                Contests ({(settings.completedResults || []).length})
              </button>
            )}
          </div>
        </div>

        {settings.checkInFinalized && (
          <div className="p-4 rounded-xl bg-green-500/10 border border-green-500/20 text-green-600 dark:text-green-400 text-xs flex items-center justify-between gap-3 animate-fade-in shadow-xs">
            <div className="flex items-center gap-2.5">
              <CheckSquare className="w-5 h-5 flex-shrink-0 text-green-500 animate-pulse" />
              <div>
                <strong className="block text-sm font-bold text-green-500">Check-In board finalized by Floor Coordinator!</strong>
                <span className="text-[11px] text-slate-400">All competitor registers are locked. All heats have been auto-populated with active checked-in dancers.</span>
              </div>
            </div>
            <span className="px-2 py-0.5 rounded bg-green-500 text-slate-950 font-mono text-[9px] font-bold uppercase tracking-wider animate-pulse">
              ROSTER ACTIVE
            </span>
          </div>
        )}

        {/* Orchestration & Permissions Control */}
        <div className={`p-6 rounded-2xl border transition-all ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
          <div 
            className="flex items-center justify-between mb-3 cursor-pointer select-none"
            onClick={() => toggleCard("portalAccess")}
          >
            <div className="flex items-center gap-2">
              <Lock className="w-5 h-5 text-violet-500" />
              <h2 className="text-base font-bold tracking-tight">Active Portal Access</h2>
            </div>
            {collapsedCards.portalAccess ? (
              <ChevronDown className="w-4 h-4 text-slate-400" />
            ) : (
              <ChevronUp className="w-4 h-4 text-slate-400" />
            )}
          </div>

          {!collapsedCards.portalAccess && (
            <>
              <p className="text-[11px] text-slate-400 mb-4 leading-relaxed">
                Lock down or open up modules in real-time. Changes apply instantly to active dancer, staff, or public sessions.
              </p>

              <div className="space-y-2.5">
                {/* Registration Permission */}
                <div className="flex items-center justify-between p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40">
                  <div>
                    <span className="text-xs font-bold block">Competitor Registration</span>
                    <span className="text-[9px] text-slate-400">Registration system</span>
                  </div>
                  <button
                    id="toggle-reg-permission-btn"
                    onClick={() => onUpdateSettings({ registrationEnabled: settings.registrationEnabled === false ? true : false })}
                    className={`px-2.5 py-1 text-[9px] font-bold rounded-lg uppercase tracking-wider border cursor-pointer ${
                      settings.registrationEnabled !== false
                        ? "bg-green-600/10 border-green-500/20 text-green-500"
                        : "bg-rose-600/10 border-rose-500/20 text-rose-500"
                    }`}
                  >
                    {settings.registrationEnabled !== false ? "Open" : "Locked"}
                  </button>
                </div>

                {/* Check-In Permission */}
                <div className="flex items-center justify-between p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40">
                  <div>
                    <span className="text-xs font-bold block">Staff Check-In Portal</span>
                    <span className="text-[9px] text-slate-400">Coordinator check-ins</span>
                  </div>
                  <button
                    id="toggle-checkin-permission-btn"
                    onClick={() => onUpdateSettings({ checkInEnabled: settings.checkInEnabled === false ? true : false })}
                    className={`px-2.5 py-1 text-[9px] font-bold rounded-lg uppercase tracking-wider border cursor-pointer ${
                      settings.checkInEnabled !== false
                        ? "bg-green-600/10 border-green-500/20 text-green-500"
                        : "bg-rose-600/10 border-rose-500/20 text-rose-500"
                    }`}
                  >
                    {settings.checkInEnabled !== false ? "Open" : "Locked"}
                  </button>
                </div>

                {/* Judging Permission */}
                <div className="flex items-center justify-between p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40">
                  <div>
                    <span className="text-xs font-bold block">Judges Live Scoring</span>
                    <span className="text-[9px] text-slate-400">Allow sheet submissions</span>
                  </div>
                  <button
                    id="toggle-judging-permission-btn"
                    onClick={() => onUpdateSettings({ judgingEnabled: settings.judgingEnabled === false ? true : false })}
                    className={`px-2.5 py-1 text-[9px] font-bold rounded-lg uppercase tracking-wider border cursor-pointer ${
                      settings.judgingEnabled !== false
                        ? "bg-green-600/10 border-green-500/20 text-green-500"
                        : "bg-rose-600/10 border-rose-500/20 text-rose-500"
                    }`}
                  >
                    {settings.judgingEnabled !== false ? "Open" : "Locked"}
                  </button>
                </div>

                {/* Scoresheet Publication */}
                <div className="flex items-center justify-between p-2 rounded-xl border border-violet-500/25 bg-violet-600/5 mt-1">
                  <div>
                    <span className="text-xs font-bold text-violet-500 block">Scoresheet Publication</span>
                    <span className="text-[9px] text-slate-400 font-mono">Results Dashboard status</span>
                  </div>
                  <button
                    id="toggle-publish-scoreboard-btn"
                    onClick={() => onUpdateSettings({ isPublished: settings.isPublished === false ? true : false })}
                    className={`px-2.5 py-1 text-[9px] font-bold rounded-lg uppercase tracking-wider border flex items-center gap-1.5 cursor-pointer ${
                      settings.isPublished !== false
                        ? "bg-violet-600 border-violet-600 text-white"
                        : "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750"
                    }`}
                  >
                    {settings.isPublished !== false ? (
                      <>
                        <Eye className="w-3.5 h-3.5" />
                        Published
                      </>
                    ) : (
                      <>
                        <EyeOff className="w-3.5 h-3.5" />
                        Draft
                      </>
                    )}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Contest Parameters Setup */}
        <div className={`p-6 rounded-2xl border transition-all ${guideRing(guide.contestConfig)} ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
          <div 
            className="flex items-center justify-between mb-3 cursor-pointer select-none"
            onClick={() => toggleCard("contestConfig")}
          >
            <div className="flex items-center gap-2">
              <Trophy className="w-5 h-5 text-violet-500" />
              <h2 className="text-base font-bold tracking-tight">Contest Configuration</h2>
            </div>
            {collapsedCards.contestConfig ? (
              <ChevronDown className="w-4 h-4 text-slate-400" />
            ) : (
              <ChevronUp className="w-4 h-4 text-slate-400" />
            )}
          </div>

          {!collapsedCards.contestConfig && (
            <>
              <p className="text-[11px] text-slate-400 mb-4 leading-relaxed">
                Specify type, division, and heat round rules. Click apply to save, then auto-fill the builder to construct matched heats.
              </p>

              <div className="space-y-3.5">
                {/* Contest Type */}
                <div>
                  <label className="block text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1.5">Contest Type</label>
                  <select
                    id="contest-type-setup"
                    value={contestType}
                    disabled={isContestConfigLocked}
                    onChange={(e) => handleContestTypeChange(e.target.value as any)}
                    className={`w-full px-3 py-2 text-xs rounded-xl border focus:outline-none focus:ring-1 focus:ring-violet-500 font-medium ${
                      isContestConfigLocked ? "opacity-50 cursor-not-allowed" : ""
                    } ${
                      isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100" : "bg-slate-50 border-slate-200 text-slate-800"
                    }`}
                  >
                    <option value="Jack & Jill">Jack & Jill</option>
                    <option value="Strictly Swing">Strictly Swing</option>
                    <option value="Routine">Routine</option>
                    <option value="Tournament">Tournament</option>
                  </select>
                </div>

                {/* Division Selection */}
                <div>
                  <label className="block text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1.5">Division Type</label>
                  <select
                    id="division-setup"
                    value={division}
                    disabled={isContestConfigLocked}
                    onChange={(e) => {
                      setDivision(e.target.value);
                      if (contestType === "Tournament") applyTournamentDivision(e.target.value);
                    }}
                    className={`w-full px-3 py-2 text-xs rounded-xl border focus:outline-none focus:ring-1 focus:ring-violet-500 font-medium ${
                      isContestConfigLocked ? "opacity-50 cursor-not-allowed" : ""
                    } ${
                      isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100" : "bg-slate-50 border-slate-200 text-slate-800"
                    }`}
                  >
                    {getDivisionsForContest(contestType).map((div) => (
                      <option key={div} value={div}>{div}</option>
                    ))}
                  </select>
                </div>

                {/* Heat Type */}
                <div>
                  <label className="block text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1.5">Contest Phase</label>
                  <select
                    id="heat-type-setup"
                    value={heatType}
                    disabled={contestType === "Routine" || isBracketConfig || isContestConfigLocked}
                    onChange={(e) => {
                      const newHeatType = e.target.value as any;
                      setHeatType(newHeatType);
                      const isNext = activeHeatControlTab === "next";
                      const judgingStyleForPhase = newHeatType === "Finals" ? "placement" : "raw";
                      if (!isNext && isLiveConfigLocked) {
                        // Live slot is locked; this edit is only staging values
                        // for "Prepare Next", which saves them itself.
                        return;
                      }
                      if (isNext) {
                        onUpdateSettings({
                          nextHeatType: newHeatType,
                          nextContestType: contestType,
                          nextDivision: division,
                          nextJudgingStyle: judgingStyleForPhase
                        });
                      } else {
                        onUpdateSettings({
                          heatType: newHeatType,
                          contestType: contestType,
                          division: division,
                          judgingStyle: judgingStyleForPhase
                        });
                      }
                    }}
                    className={`w-full px-3 py-2 text-xs rounded-xl border focus:outline-none focus:ring-1 focus:ring-violet-500 font-medium ${
                      contestType === "Routine" || isBracketConfig || isContestConfigLocked ? "opacity-50 cursor-not-allowed" : ""
                    } ${
                      isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100" : "bg-slate-50 border-slate-200 text-slate-800"
                    }`}
                  >
                    <option value="Prelim">Prelim</option>
                    {contestType !== "Tournament" && <option value="Quarter Final">Quarter Final</option>}
                    {contestType !== "Tournament" && <option value="Semi-Final">Semi-Final</option>}
                    <option value="Finals">Finals</option>
                  </select>
                  {contestType === "Routine" && (
                    <p className="text-[10px] text-slate-400 mt-1 italic">Routines are always judged as Finals.</p>
                  )}
                  {isBracketConfig && (
                    <p className="text-[10px] text-slate-400 mt-1 italic">A bracket is one live round: the judges vote each battle in front of the audience, and the Chief Judge records it on the bracket.</p>
                  )}
                  {isContestConfigLocked && (
                    <p className="text-[10px] text-violet-400 mt-1.5 flex items-center gap-1 font-semibold">
                      <Lock className="w-3 h-3" />
                      Locked — use the reset button to make changes.
                    </p>
                  )}
                  {!isNextTab && isLiveConfigLocked && !isNextContestQueued && (
                    <p className="text-[10px] text-violet-400 mt-1.5 flex items-center gap-1 font-semibold">
                      <Lock className="w-3 h-3" />
                      Live Contest locked — these settings apply to Prepare Next.
                    </p>
                  )}
                </div>

                {contestType === "Tournament" && division === "Hi-Low" && (
                  <HiLowLevelPicker
                    high={settings.hiLowHighLevels || []}
                    low={settings.hiLowLowLevels || []}
                    disabled={isContestConfigLocked}
                    isDarkMode={isDarkMode}
                    onChange={(high, low) => onUpdateSettings({ hiLowHighLevels: high, hiLowLowLevels: low })}
                  />
                )}

                <div className="space-y-2 pt-1.5">
                  <div className="flex items-center gap-2">
                    <button
                      id="save-contest-params-btn"
                      onClick={handleApplyContestParameters}
                      disabled={loading || (isNextTab ? (!settings.currentHeatId || isContestConfigLocked) : isLiveConfigLocked)}
                      className={`flex-1 py-2 text-white text-xs font-bold rounded-xl shadow-sm flex items-center justify-center gap-1.5 transition-all ${
                        loading || (isNextTab ? (!settings.currentHeatId || isContestConfigLocked) : isLiveConfigLocked)
                          ? "bg-slate-300 dark:bg-slate-800 text-slate-500 cursor-not-allowed opacity-50"
                          : "bg-violet-600 hover:bg-violet-700 cursor-pointer"
                      }`}
                    >
                      <Settings className="w-3.5 h-3.5" />
                      {activeHeatControlTab === "next" ? "Prepare Heat" : "Configure Now"}
                    </button>
                    <button
                      type="button"
                      id="reset-contest-config-btn"
                      onClick={() => (isNextTab ? handleResetNextContest() : handleResetLiveContest())}
                      disabled={loading}
                      title={isNextTab ? "Delete the Next Contest" : "Delete the Live Contest"}
                      className={`flex-shrink-0 p-2.5 rounded-xl border transition-all ${
                        loading ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
                      } ${
                        isDarkMode
                          ? "bg-slate-800 hover:bg-rose-500/10 border-slate-700 text-slate-400 hover:text-rose-400"
                          : "bg-slate-100 hover:bg-rose-500/10 border-slate-200 text-slate-500 hover:text-rose-500"
                      }`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {activeHeatControlTab !== "next" && (
                    <div className="flex items-center gap-2">
                      <button
                        id="autofill-heat-builder-btn"
                        onClick={handleAutoFillHeatForm}
                        disabled={loading || isNextContestQueued || !settings.currentHeatId}
                        title={!settings.currentHeatId ? "A Live Contest must be configured first" : (isNextContestQueued ? "A Next Contest is already queued" : undefined)}
                        className={`flex-1 py-2 text-xs font-semibold rounded-xl border flex items-center justify-center gap-1.5 transition-all ${
                          (loading || isNextContestQueued || !settings.currentHeatId)
                            ? "bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-600 border-slate-200 dark:border-slate-800 cursor-not-allowed opacity-50"
                            : "bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-750 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 cursor-pointer"
                        }`}
                      >
                        <PlusCircle className="w-3.5 h-3.5 text-violet-500" />
                        Prepare Next
                      </button>
                      <button
                        type="button"
                        id="reset-next-contest-config-btn"
                        onClick={handleResetNextContest}
                        disabled={loading}
                        title="Delete the Next Contest"
                        className={`flex-shrink-0 p-2.5 rounded-xl border transition-all ${
                          loading ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
                        } ${
                          isDarkMode
                            ? "bg-slate-800 hover:bg-rose-500/10 border-slate-700 text-slate-400 hover:text-rose-400"
                            : "bg-slate-100 hover:bg-rose-500/10 border-slate-200 text-slate-500 hover:text-rose-500"
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Scoring Style */}
        <div className={`p-6 rounded-2xl border transition-all ${guideRing(guide.scoringConfig)} ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
          <div 
            className="flex items-center justify-between mb-4 cursor-pointer select-none"
            onClick={() => toggleCard("scoringConfig")}
          >
            <div className="flex items-center gap-2">
              <Shield className="w-5 h-5 text-violet-500" />
              <h2 className="text-lg font-bold tracking-tight">Scoring Configurations</h2>
            </div>
            {collapsedCards.scoringConfig ? (
              <ChevronDown className="w-4 h-4 text-slate-400" />
            ) : (
              <ChevronUp className="w-4 h-4 text-slate-400" />
            )}
          </div>

          {!collapsedCards.scoringConfig && (
            <div className="space-y-4 font-sans text-xs">
              {/* Judging Style */}
              <div>
                <label className="block text-xs font-semibold text-slate-400 font-mono uppercase tracking-wider mb-2">Judging System</label>
                {/* Jack & Jill / Strictly Swing + Finals: Placement only (forced).
                    Jack & Jill / Strictly Swing + any other phase: choice of Raw or Call-Back.
                    Routine (always Finals): choice of Raw or Placement. */}
                <div className="grid grid-cols-2 gap-2">
                  {(contestType === "Routine" || heatType !== "Finals") && (
                    <button
                      id="style-raw-btn"
                      onClick={() => onUpdateSettings(isNextTab ? { nextJudgingStyle: "raw" } : { judgingStyle: "raw" })}
                      className={`py-2 text-[11px] font-semibold rounded-xl border transition-all ${
                        currentJudgingStyle === "raw"
                          ? "bg-violet-600 border-violet-600 text-white shadow-sm"
                          : isDarkMode
                            ? "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750"
                            : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      Raw Score
                    </button>
                  )}
                  {(contestType === "Routine" || heatType === "Finals") && (
                    <button
                      id="style-placement-btn"
                      onClick={() => onUpdateSettings(isNextTab ? { nextJudgingStyle: "placement" } : { judgingStyle: "placement" })}
                      className={`py-2 text-[11px] font-semibold rounded-xl border transition-all ${
                        currentJudgingStyle === "placement"
                          ? "bg-violet-600 border-violet-600 text-white shadow-sm"
                          : isDarkMode
                            ? "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750"
                            : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      Placement
                    </button>
                  )}
                  {contestType !== "Routine" && heatType !== "Finals" && (
                    <button
                      id="style-callback-btn"
                      onClick={() => onUpdateSettings(isNextTab ? { nextJudgingStyle: "callback" } : { judgingStyle: "callback" })}
                      className={`py-2 text-[11px] font-semibold rounded-xl border transition-all ${
                        currentJudgingStyle === "callback"
                          ? "bg-violet-600 border-violet-600 text-white shadow-sm"
                          : isDarkMode
                            ? "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750"
                            : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      Call-Back
                    </button>
                  )}
                </div>
                {contestType !== "Routine" && heatType === "Finals" && (
                  <p className="text-[10px] text-slate-400 mt-1.5 italic">Jack & Jill / Strictly Swing finals are always scored by relative Placement.</p>
                )}
              </div>

              {/* Callbacks & Alternates Quotas */}
              {heatType !== "Finals" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                    <h3 className="text-xs font-bold font-mono text-slate-400 uppercase tracking-wider">
                      {isFixedCouplesContest(contestType) ? "Couple Quotas" : "Separate Role Quotas (Leaders & Followers)"}
                    </h3>
                    <span className="text-[10px] font-medium text-violet-400 font-mono">Real-time Individual Cuts</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Leaders Quota */}
                    <div className={`p-3.5 rounded-xl border ${isDarkMode ? "bg-slate-900/50 border-slate-800/80" : "bg-slate-50 border-slate-200"}`}>
                      <div className="flex items-center gap-1.5 mb-2.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        <h4 className="text-xs font-bold text-slate-300">{isFixedCouplesContest(contestType) ? "Couples Quotas" : "Leaders Quotas"}</h4>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">
                            Callback (Yes)
                          </label>
                          <select
                            id="leader-callback-quota-select"
                            value={currentCallbackCountLeaders}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              onUpdateSettings(isNextTab ? { nextCallbackCountLeaders: val, nextCallbackCount: val } : { callbackCountLeaders: val, callbackCount: val });
                            }}
                            className={`w-full px-2.5 py-1.5 text-xs font-mono font-bold rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all cursor-pointer ${
                              isDarkMode 
                                ? "bg-slate-950 border-slate-800 text-slate-100" 
                                : "bg-white border-slate-200 text-slate-800"
                            }`}
                          >
                            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20].map((num) => (
                              <option key={num} value={num}>
                                {num} {isFixedCouplesContest(contestType) ? "Couple" : "Lead"}{num > 1 ? "s" : ""}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">
                            Alternates
                          </label>
                          <select
                            id="leader-alternate-quota-select"
                            value={currentAlternateCountLeaders}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              onUpdateSettings(isNextTab ? { nextAlternateCountLeaders: val, nextAlternateCount: val } : { alternateCountLeaders: val, alternateCount: val });
                            }}
                            className={`w-full px-2.5 py-1.5 text-xs font-mono font-bold rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all cursor-pointer ${
                              isDarkMode 
                                ? "bg-slate-950 border-slate-800 text-slate-100" 
                                : "bg-white border-slate-200 text-slate-800"
                            }`}
                          >
                            {[0, 1, 2, 3].map((num) => (
                              <option key={num} value={num}>
                                {num === 0 ? "None" : `${num} Alt`}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>

                    {/* Followers Quota */}
                    {!isFixedCouplesContest(contestType) && (
                    <div className={`p-3.5 rounded-xl border ${isDarkMode ? "bg-slate-900/50 border-slate-800/80" : "bg-slate-50 border-slate-200"}`}>
                      <div className="flex items-center gap-1.5 mb-2.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                        <h4 className="text-xs font-bold text-slate-300">Followers Quotas</h4>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">
                            Callback (Yes)
                          </label>
                          <select
                            id="follower-callback-quota-select"
                            value={currentCallbackCountFollowers}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              onUpdateSettings(isNextTab ? { nextCallbackCountFollowers: val } : { callbackCountFollowers: val });
                            }}
                            className={`w-full px-2.5 py-1.5 text-xs font-mono font-bold rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all cursor-pointer ${
                              isDarkMode 
                                ? "bg-slate-950 border-slate-800 text-slate-100" 
                                : "bg-white border-slate-200 text-slate-800"
                            }`}
                          >
                            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20].map((num) => (
                              <option key={num} value={num}>
                                {num} Follow{num > 1 ? "s" : ""}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">
                            Alternates
                          </label>
                          <select
                            id="follower-alternate-quota-select"
                            value={currentAlternateCountFollowers}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              onUpdateSettings(isNextTab ? { nextAlternateCountFollowers: val } : { alternateCountFollowers: val });
                            }}
                            className={`w-full px-2.5 py-1.5 text-xs font-mono font-bold rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all cursor-pointer ${
                              isDarkMode 
                                ? "bg-slate-950 border-slate-800 text-slate-100" 
                                : "bg-white border-slate-200 text-slate-800"
                            }`}
                          >
                            {[0, 1, 2, 3].map((num) => (
                              <option key={num} value={num}>
                                {num === 0 ? "None" : `${num} Alt`}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                    )}
                  </div>

                  <div className="text-[10px] text-slate-400 leading-tight">
                    Independent targets ensure judges can finalize lead sheets and follow sheets with custom role counts.
                  </div>
                </div>
              )}

              {/* Judging Configuration section */}
              <div className="border-t border-slate-200 dark:border-slate-800 pt-4 mt-4">
                <h3 className="text-xs font-bold tracking-tight mb-3 flex items-center gap-1.5 text-violet-500 uppercase font-mono">
                  Judging Configuration
                </h3>
                
                <div className="space-y-4">
                  {/* Up to 5 judges */}
                  <div className="space-y-3">
                    <label className="block text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider">
                      Judges & Roles (Up to 5)
                    </label>
                    
                    {localJudgeNames.map((name, idx) => (
                      <div key={idx} className="flex flex-col sm:flex-row gap-2 items-center">
                        <span className="text-[11px] font-bold font-mono text-slate-400 w-16">Judge {idx + 1}:</span>
                        <input
                          id={`judge-name-input-${idx}`}
                          type="text"
                          value={name}
                          onChange={(e) => {
                            const updated = [...localJudgeNames];
                            updated[idx] = e.target.value;
                            setLocalJudgeNames(updated);
                          }}
                          className={`flex-1 px-3 py-1.5 text-xs font-semibold rounded-xl border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all ${
                            isDarkMode 
                              ? "bg-slate-950 border-slate-800 text-slate-100 placeholder-slate-600" 
                              : "bg-slate-50 border-slate-200 text-slate-800 placeholder-slate-400"
                          }`}
                          placeholder={`Enter name for Judge ${idx + 1}`}
                        />
                        <select
                          id={`judge-role-select-${idx}`}
                          value={localJudgeRoles[idx] || "Finals"}
                          onChange={(e) => {
                            const updated = [...localJudgeRoles];
                            updated[idx] = e.target.value as "Leaders" | "Followers" | "Finals" | "None";
                            setLocalJudgeRoles(updated);
                          }}
                          className={`w-36 px-2.5 py-1.5 text-xs font-semibold rounded-xl border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all cursor-pointer ${
                            isDarkMode 
                              ? "bg-slate-950 border-slate-800 text-slate-100" 
                              : "bg-slate-50 border-slate-200 text-slate-800"
                          }`}
                        >
                          <option value="Leaders">Leaders</option>
                          <option value="Followers">Followers</option>
                          <option value="Finals">Finals</option>
                          <option value="None">None (Disabled)</option>
                        </select>
                      </div>
                    ))}
                  </div>

                  {/* 6th Chief Judge */}
                  <div className="border-t border-slate-200 dark:border-slate-800 pt-3 mt-3">
                    <label className="block text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-2">
                      Chief Judge Configuration (6th Judge)
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2 items-center">
                      <span className="text-[11px] font-bold font-mono text-violet-500 w-16 font-semibold">Chief:</span>
                      <input
                        id="chief-judge-name-input"
                        type="text"
                        value={localChiefJudgeName}
                        onChange={(e) => setLocalChiefJudgeName(e.target.value)}
                        className={`flex-1 px-3 py-1.5 text-xs font-semibold rounded-xl border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all ${
                          isDarkMode 
                            ? "bg-slate-950 border-slate-800 text-slate-100 placeholder-slate-600" 
                            : "bg-slate-50 border-slate-200 text-slate-800 placeholder-slate-400"
                        }`}
                        placeholder="Enter Chief Judge name"
                      />
                      <select
                        id="chief-judge-role-select"
                        value={localChiefJudgeRole}
                        onChange={(e) => setLocalChiefJudgeRole(e.target.value as any)}
                        className={`w-36 px-2.5 py-1.5 text-xs font-semibold rounded-xl border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all cursor-pointer ${
                          isDarkMode
                            ? "bg-slate-950 border-slate-800 text-slate-100"
                            : "bg-slate-50 border-slate-200 text-slate-800"
                        }`}
                      >
                        <option value="Leaders">Leaders</option>
                        <option value="Followers">Followers</option>
                        <option value="Both">Both</option>
                        <option value="Finals">Finals</option>
                        <option value="None">None (Disabled)</option>
                      </select>
                    </div>
                  </div>

                  {/* Save button for Scoring and Judging configurations */}
                  <button
                    id="save-scoring-config-btn"
                    type="button"
                    onClick={async () => {
                      // A Finals needs a panel of at least two, and the Chief Judge can be the second.
                      const slotHeatType = isNextTab ? settings.nextHeatType : settings.heatType;
                      const judgesFinals = (role: string) => role === "Finals" || role === "Both";
                      const finalsPanelSize = localJudgeRoles.filter(judgesFinals).length + (judgesFinals(localChiefJudgeRole) ? 1 : 0);
                      if (slotHeatType === "Finals" && finalsPanelSize < 2) {
                        alert("A Finals needs at least 2 judges. Give another judge the Finals role, or set the Chief Judge to Finals or Both.");
                        return;
                      }
                      setLoading(true);
                      try {
                        const updatePayload = isNextTab ? {
                          nextJudgeNames: localJudgeNames,
                          nextJudgeRoles: localJudgeRoles,
                          nextChiefJudgeName: localChiefJudgeName,
                          nextChiefJudgeRole: localChiefJudgeRole,
                          nextScoringConfirmed: true
                        } : {
                          judgeNames: localJudgeNames,
                          judgeRoles: localJudgeRoles,
                          chiefJudgeName: localChiefJudgeName,
                          chiefJudgeRole: localChiefJudgeRole,
                          scoringConfirmed: true
                        };
                        await onUpdateSettings(updatePayload);
                        alert("Scoring & Judging configurations saved successfully.");
                      } catch (err) {
                        alert("Failed to save scoring configurations.");
                      } finally {
                        setLoading(false);
                      }
                    }}
                    className="w-full mt-2 py-2 bg-violet-600 hover:bg-violet-750 text-white text-xs font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <CheckSquare className="w-4 h-4" />
                    Save & Confirm Configurations
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className={`p-6 rounded-2xl border transition-all ${guideRing(guide.createHeat)} ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
          <div 
            className="flex items-center justify-between mb-4 cursor-pointer select-none"
            onClick={() => toggleCard("createHeat")}
          >
            <div className="flex items-center gap-2">
              <PlusCircle className="w-5 h-5 text-violet-500" />
              <div>
                <h2 className="text-lg font-bold tracking-tight">{getContestName(contestType, division, heatType).replace(" - ", " — ")} Check-In Sheet</h2>
                <p className="text-[10px] text-slate-400 font-medium">Generate check-in sheets for floor coordinators to manage & check-in competitors</p>
              </div>
            </div>
            {collapsedCards.createHeat ? (
              <ChevronDown className="w-4 h-4 text-slate-400" />
            ) : (
              <ChevronUp className="w-4 h-4 text-slate-400" />
            )}
          </div>

          {!collapsedCards.createHeat && activeHeat && renderCheckInSheetSummary(activeHeat)}

          {!collapsedCards.createHeat && !activeHeat && activePendingLineup && renderPendingLineup(activePendingLineup)}

          {!collapsedCards.createHeat && !activeHeat && !activePendingLineup && (
            <form onSubmit={handleCreateHeatSubmit} className="space-y-5">
              {formError && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs font-medium">
                  {formError}
                </div>
              )}
              {formSuccess && (
                <div className="p-3 rounded-xl bg-green-500/10 border border-green-500/20 text-green-500 text-xs font-medium">
                  {formSuccess}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Heat Name */}
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1.5">Heat Title</label>
                  <input
                    id="new-heat-name"
                    type="text"
                    required
                    placeholder="e.g. Novice Prelims - Heat A"
                    value={newHeatName}
                    onChange={(e) => setNewHeatName(e.target.value)}
                    className={`w-full px-3.5 py-2 text-xs rounded-xl border focus:outline-none focus:ring-1 focus:ring-violet-500 ${
                      isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 placeholder-slate-500" : "bg-slate-50 border-slate-200 text-slate-800"
                    }`}
                  />
                </div>

                {/* Division (Synced to Contest Config) */}
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1.5">Division (from Contest Configuration)</label>
                  <div className={`w-full px-3.5 py-2.5 text-xs rounded-xl border flex items-center font-extrabold ${
                    isDarkMode ? "bg-slate-800 border-slate-700 text-violet-400" : "bg-slate-50 border-slate-200 text-violet-600"
                  }`}>
                    {division}
                  </div>
                </div>

                {/* Role Select (Routines have no roles) */}
                {contestType !== "Routine" && contestType !== "Tournament" && (
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-400 mb-1.5">Roles</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(["Mixed", "Lead", "Follow"] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => {
                          setNewHeatRole(r);
                          setSelectedBibs([]);
                        }}
                        className={`py-2 text-xs font-semibold rounded-xl border transition-all ${
                          newHeatRole === r
                            ? "bg-violet-600 border-violet-600 text-white shadow-sm"
                            : isDarkMode
                              ? "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750"
                              : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                        }`}
                      >
                        {r === "Lead" ? "Leaders" : r === "Follow" ? "Follows" : "Both"}
                      </button>
                    ))}
                  </div>
                </div>
                )}
              </div>



              {/* Competitor Selection Block */}
              <div className="border-t border-slate-100 dark:border-slate-800 pt-4">
                <div className="flex items-center justify-between gap-4 mb-3">
                  <div>
                    <h3 className="text-xs font-bold font-mono text-slate-400 uppercase tracking-wider">Select Dancers</h3>
                    <p className="text-[10px] text-slate-400">
                      {builderFinalistBibs
                        ? `Finalists from the previous round only (${builderFinalistBibs.length}); dancers who were cut aren't listed.`
                        : contestType === "Tournament"
                          ? `Pulling names registered for the ${division}${isHiLowForm ? ". Dancers at a level that's neither High nor Low are left out unless you place them." : ""}`
                          : `Pulling names registered for ${division} ${contestType}${contestType === "Routine" ? "" : ` (${newHeatRole})`}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleSelectAllCheckedIn}
                    className="text-xs font-bold text-violet-500 hover:text-violet-600 flex items-center gap-1.5"
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                    Select All
                  </button>
                </div>

                {/* Routine couples have no roles, so their dancers are one list. */}
                <div className={`grid grid-cols-1 ${contestType === "Routine" ? "" : "md:grid-cols-2"} gap-6`}>
                  {(contestType === "Routine"
                    ? [{ side: null, title: "Dancers", titleClass: "text-violet-500 border-violet-500/10", badgeClass: "bg-violet-500/10 text-violet-500 border-violet-500/10", selectedLabel: "Selected", empty: "No matching dancers." }]
                    : [
                        { side: "Lead", title: "Leaders", titleClass: "text-violet-500 border-violet-500/10", badgeClass: "bg-sky-500/10 text-sky-500 border-sky-500/10", selectedLabel: "Leader", empty: "No matching Leaders." },
                        { side: "Follow", title: "Followers", titleClass: "text-pink-500 border-pink-500/10", badgeClass: "bg-pink-500/10 text-pink-500 border-pink-500/10", selectedLabel: "Follower", empty: "No matching Followers." }
                      ]
                  ).map((column) => {
                    const columnDancers = formMatchingCompetitors.filter((c) => !column.side || getFormSide(c) === column.side);
                    return (
                      <div key={column.title}>
                        <h4 className={`text-[10px] font-bold font-mono uppercase tracking-wider mb-2 pb-1 border-b ${column.titleClass}`}>{column.title}</h4>
                        <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                          {columnDancers.map((c) => {
                            const isSelected = selectedBibs.includes(c.bib);
                            const tier = isHiLowForm ? getFormTier(c) : null;
                            // The admin can place a dancer whose level is in neither group.
                            if (isHiLowForm && !getHiLowTier(formHiLowLevels, c.division)) {
                              return (
                                <div key={c.bib} id={`hilow-override-${c.bib}`} className={`w-full p-2.5 rounded-xl border text-xs flex flex-wrap items-center gap-2 ${isSelected ? "bg-violet-600/15 border-violet-500" : "border-slate-400/30"}`}>
                                  <span className="font-mono bg-violet-600/10 text-violet-500 px-1.5 py-0.5 rounded text-[10px] font-bold">#{c.bib}</span>
                                  <span className="truncate flex-1 min-w-0">{c.name} <span className="text-[10px] text-slate-400">· {c.division}, not High or Low</span></span>
                                  {(["High", "Low"] as const).map((t) => (
                                    <button
                                      key={t}
                                      type="button"
                                      onClick={() => placeOffLevel(c.bib, tier === t ? null : t)}
                                      className={`px-2 py-1 rounded-lg border text-[10px] font-bold ${tier === t ? (t === "High" ? "bg-amber-500 border-amber-500 text-white" : "bg-sky-500 border-sky-500 text-white") : "border-slate-400/40 text-slate-400"}`}
                                    >
                                      {tier === t ? `✓ ${t}` : `Place as ${t}`}
                                    </button>
                                  ))}
                                </div>
                              );
                            }
                            return (
                              <button
                                key={c.bib}
                                type="button"
                                onClick={() => toggleSelectCompetitor(c.bib)}
                                className={`w-full p-2.5 rounded-xl border text-left text-xs flex items-center justify-between transition-all ${
                                  isSelected
                                    ? "bg-violet-600/15 border-violet-500 text-violet-500 font-bold"
                                    : "bg-yellow-400/15 border-yellow-500/40 text-yellow-700 dark:text-yellow-400 hover:bg-yellow-400/25"
                                }`}
                              >
                                <div className="flex items-center gap-2">
                                  {showsBibs(contestType) && <span className="font-mono bg-violet-600/10 text-violet-500 px-1.5 py-0.5 rounded text-[10px] font-bold">#{c.bib}</span>}
                                  <span className="truncate">{c.name}</span>
                                  {tier && <span className={`text-[9px] px-1.5 py-0.5 rounded font-mono font-bold ${tier === "High" ? "text-amber-500 bg-amber-500/10" : "text-sky-500 bg-sky-500/10"}`}>{tier}</span>}
                                  {isPartneredContest(contestType) && (() => {
                                    const partner = findRegisteredPartner(c, competitors, contestType, division);
                                    return partner
                                      ? <span className="text-[9px] text-slate-400 truncate">w/ {showsBibs(contestType) ? `#${partner.bib} ` : ""}{partner.name}</span>
                                      : <span className="text-[9px] text-amber-500 font-semibold truncate">No registered partner</span>;
                                  })()}
                                </div>
                                <span className={`text-[9px] px-1.5 py-0.5 rounded font-mono font-semibold ${column.badgeClass}`}>
                                  {isSelected ? column.selectedLabel : "Not Selected"}
                                </span>
                              </button>
                            );
                          })}
                          {columnDancers.length === 0 && (
                            <p className="text-slate-500 text-[10px] py-3 text-center">{column.empty}</p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {contestType === "Tournament" && (
                  <p id="tournament-sheet-note" className="text-[11px] text-slate-400 mt-3 leading-relaxed">
                    The Floor Coordinators check these dancers in, and can add anyone else from registration.
                    {division === "Bracket Tournament" ? " They then draw the couples and the bracket." : " Once they finalize the sheet, you draw the High/Low couples here."}
                  </p>
                )}
              </div>

              {activeHeatControlTab === "next" && nextCheckInBlocker && (
                <p className="text-[11px] text-amber-500 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">
                  {nextCheckInBlocker}
                </p>
              )}
              <button
                id="submit-new-heat-btn"
                type="submit"
                disabled={loading || (activeHeatControlTab === "next" && !!nextCheckInBlocker)}
                title={activeHeatControlTab === "next" && nextCheckInBlocker ? nextCheckInBlocker : undefined}
                className={`w-full py-2.5 rounded-xl text-white text-xs font-bold shadow-md shadow-violet-600/15 flex items-center justify-center gap-2 transition-all ${
                  loading || (activeHeatControlTab === "next" && !!nextCheckInBlocker)
                    ? "bg-slate-400 dark:bg-slate-700 cursor-not-allowed opacity-60"
                    : "bg-violet-600 hover:bg-violet-750"
                }`}
              >
                <PlusCircle className="w-4 h-4" />
                {loading ? "Creating..." : "Create"}
              </button>
            </form>
          )}
        </div>

        {/* Contests Directory (Live Contest tab only) */}
        {activeHeatControlTab === "live" && (
        <div className={`p-6 rounded-2xl border transition-all ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
          <div 
            className="flex items-center justify-between mb-4 cursor-pointer select-none"
            onClick={() => toggleCard("heatsCatalog")}
          >
            <div>
              <h2 className="text-lg font-bold tracking-tight">Contests</h2>
              <p className="text-[10px] text-slate-400 font-medium">All contests completed (scored) since the last database reset</p>
            </div>
            {collapsedCards.heatsCatalog ? (
              <ChevronDown className="w-4 h-4 text-slate-400" />
            ) : (
              <ChevronUp className="w-4 h-4 text-slate-400" />
            )}
          </div>

          {!collapsedCards.heatsCatalog && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-xs font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                    <th className="p-3">Name</th>
                    <th className="p-3">Division</th>
                    <th className="p-3 font-mono">No. of Competitors (total)</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {heats.filter((h) => (settings.completedResults || []).some((cr) => cr.heatId === h.id)).map((h) => {
                    const isExpanded = expandedHeatId === h.id;
                    const isPublished = settings.publishedHeatIds?.includes(h.id);
                    const isCurrent = settings.currentHeatId === h.id;
                    const isQueued = settings.queuedHeatId === h.id;
                    return (
                      <React.Fragment key={h.id}>
                        <tr className="hover:bg-slate-50/50 dark:hover:bg-slate-800/20 transition-all">
                          <td className="p-3 font-semibold">
                            <div className="flex items-center gap-2">
                              {isCurrent && (
                                <span className="relative flex h-2 w-2 flex-shrink-0" title="Current Contest">
                                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                                  <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span>
                                </span>
                              )}
                              {isQueued && (
                                <span className="h-2 w-2 rounded-full bg-emerald-500 flex-shrink-0" title="Queued Contest"></span>
                              )}
                              <span>{h.name}</span>
                            </div>
                          </td>
                          <td className="p-3">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                              h.division === "Novice" ? "bg-sky-500/10 text-sky-500 border-sky-500/20" :
                              h.division === "Intermediate" ? "bg-amber-500/10 text-amber-500 border-amber-500/20" :
                              "bg-purple-500/10 text-purple-500 border-purple-500/20"
                            }`}>
                              {h.division}
                            </span>
                          </td>
                          <td className="p-3 font-mono font-bold text-violet-500">{h.competitorBibs.length}</td>
                          <td className="p-3 text-right flex items-center justify-end gap-1.5">
                            {/* Publish Status Toggle */}
                            <button
                              type="button"
                              onClick={async () => {
                                const isFinalized = settings.completedResults?.some(cr => cr.heatId === h.id);
                                if (!isFinalized) {
                                  alert("This contest must be completed and finalized before results can be published.");
                                  return;
                                }
                                const currentPublished = settings.publishedHeatIds || [];
                                const isPub = currentPublished.includes(h.id);
                                const updatedPublished = isPub
                                  ? currentPublished.filter(id => id !== h.id)
                                  : [...currentPublished, h.id];
                                  await onUpdateSettings({ publishedHeatIds: updatedPublished });
                              }}
                              className={`px-2 py-1 text-[10px] font-bold rounded border cursor-pointer transition-colors ${
                                isPublished
                                  ? "bg-violet-600/10 border-violet-500/25 text-violet-500 dark:bg-violet-650/15"
                                  : "bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-200"
                              }`}
                            >
                              {isPublished ? "Published" : "Draft"}
                            </button>

                            {/* Review Results Toggle */}
                            <button
                              type="button"
                              onClick={() => setExpandedHeatId(isExpanded ? null : h.id)}
                              className={`px-2 py-1 text-[10px] font-bold rounded border cursor-pointer transition-colors ${
                                isExpanded
                                  ? "bg-amber-500/10 border-amber-500/25 text-amber-500 dark:bg-amber-650/15"
                                  : "bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-200"
                              }`}
                            >
                              {isExpanded ? "Hide" : "Review"}
                            </button>

                            {/* Delete Heat */}
                            <button
                              type="button"
                              id={`delete-heat-${h.id}`}
                              onClick={() => handleDeleteCompletedContest(h)}
                              className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg transition-colors border border-transparent hover:border-rose-500/25 cursor-pointer"
                              title="Delete Contest"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/50 dark:bg-slate-950/40">
                            <td colSpan={5} className="p-4 border-t border-b border-slate-200 dark:border-slate-800/80">
                              <div className="space-y-4">
                                <div className="space-y-3">
                                  <h4 className="text-xs font-bold font-mono text-slate-400 uppercase tracking-wider">Submitted Judges Sheets</h4>
                                  <div className="flex flex-wrap gap-2">
                                    {getExpectedJudgesForHeat(h).map((judgeId) => {
                                      const isFinalized = !!settings.finalizedSheets?.includes(`${h.id}:${judgeId}`);
                                      const hasScores = scores.some(s => s.heatId === h.id && s.judgeId === judgeId) || isFinalized;
                                      const isSelected = reviewJudgeForHeat[h.id] === judgeId;

                                      const jNames = settings.judgeNames || ["Judge A", "Judge B", "Judge C", "Judge D", "Judge E"];
                                      const jRoles = settings.judgeRoles || ["None", "None", "None", "None", "None"];
                                      let judgeRole = "Both";
                                      const idx = jNames.indexOf(judgeId);
                                      if (idx !== -1) {
                                        judgeRole = jRoles[idx] || "Both";
                                      } else if (judgeId === (settings.chiefJudgeName || "Chief Judge")) {
                                        judgeRole = settings.chiefJudgeRole || "Both";
                                      }

                                      return (
                                        <button
                                          type="button"
                                          key={judgeId}
                                          onClick={() => {
                                            if (hasScores) {
                                              setReviewJudgeForHeat(prev => ({
                                                ...prev,
                                                [h.id]: isSelected ? null : judgeId
                                              }));
                                            }
                                          }}
                                          className={`px-3 py-1.5 rounded-lg text-[10px] font-bold border font-mono transition-all flex items-center gap-1.5 ${
                                            hasScores
                                              ? isSelected
                                                ? "bg-violet-600 border-violet-600 text-white shadow-sm cursor-pointer"
                                                : isFinalized
                                                  ? "bg-green-500/10 border-green-500/25 text-green-500 hover:bg-green-500/20 cursor-pointer"
                                                  : "bg-amber-500/10 border-amber-500/25 text-amber-500 hover:bg-amber-500/20 cursor-pointer"
                                              : "bg-rose-500/10 border-rose-500/25 text-rose-500 animate-pulse cursor-not-allowed"
                                          }`}
                                        >
                                          <FileText className="w-3.5 h-3.5" />
                                          {judgeId} ({judgeRole}): {
                                            !hasScores 
                                              ? "Not Started" 
                                              : isSelected 
                                                ? "Selected (Click to Close)" 
                                                : isFinalized 
                                                  ? "Finalized ✓ (Click to Review)" 
                                                  : "Draft Sheet (Click to Review)"
                                          }
                                        </button>
                                      );
                                    })}
                                  </div>

                                  {reviewJudgeForHeat[h.id] && (
                                    <div className={`p-4 rounded-xl border mt-3 transition-all ${isDarkMode ? "bg-slate-950 border-slate-800" : "bg-slate-50 border-slate-200"}`}>
                                      <div className="flex items-center justify-between mb-3 border-b border-slate-200 dark:border-slate-800 pb-2">
                                        <h5 className="text-xs font-bold font-mono uppercase text-violet-500 tracking-wider flex items-center gap-1.5">
                                          <FileText className="w-4 h-4" />
                                          {reviewJudgeForHeat[h.id]} ({(() => {
                                            const jNames = settings.judgeNames || ["Judge A", "Judge B", "Judge C", "Judge D", "Judge E"];
                                            const jRoles = settings.judgeRoles || ["None", "None", "None", "None", "None"];
                                            const idx = jNames.indexOf(reviewJudgeForHeat[h.id]!);
                                            if (idx !== -1) return jRoles[idx] || "Both";
                                            if (reviewJudgeForHeat[h.id] === (settings.chiefJudgeName || "Chief Judge")) return settings.chiefJudgeRole || "Both";
                                            return "Both";
                                          })()}) Scoring Sheet for Heat: {h.name}
                                        </h5>
                                        <button
                                          type="button"
                                          onClick={() => setReviewJudgeForHeat(prev => ({ ...prev, [h.id]: null }))}
                                          className="text-[10px] font-bold text-slate-400 hover:text-slate-300 cursor-pointer border border-transparent hover:border-slate-700/50 px-2 py-0.5 rounded transition-all"
                                        >
                                          Close Sheet
                                        </button>
                                      </div>
                                      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                                        <table className="w-full text-left border-collapse text-xs">
                                          <thead>
                                            <tr className="bg-slate-50 dark:bg-slate-850 font-mono text-[10px] font-semibold border-b border-slate-200 dark:border-slate-800">
                                              {showsBibs(h.contestType) && <th className="p-2 w-16 text-center">Bib</th>}
                                              <th className="p-2">Competitor</th>
                                              <th className="p-2 text-center w-24">Mark Type</th>
                                              <th className="p-2 text-center w-28">Score / Value</th>
                                              <th className="p-2 text-center w-28">Callback Status</th>
                                            </tr>
                                          </thead>
                                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                                            {scores
                                              .filter(s => s.heatId === h.id && s.judgeId === reviewJudgeForHeat[h.id])
                                              .map((record) => {
                                                let competitorName = "—";
                                                if (h.role === "Mixed" && isCouplesHeat(h)) {
                                                  const [leadBib, followBib] = record.competitorBib.split("_");
                                                  const lead = competitors.find(c => c.bib === leadBib);
                                                  const follow = competitors.find(c => c.bib === followBib);
                                                  const leadName = lead ? lead.name : (leadBib ? `Lead #${leadBib}` : "—");
                                                  const followName = follow ? follow.name : (followBib ? `Follow #${followBib}` : "—");
                                                  competitorName = `${leadName} & ${followName}`;
                                                } else {
                                                  const comp = competitors.find(c => c.bib === record.competitorBib);
                                                  if (comp) competitorName = comp.name;
                                                }

                                                return (
                                                  <tr key={record.id} className="hover:bg-slate-50/20">
                                                    {showsBibs(h.contestType) && <td className="p-2 text-center font-bold text-slate-400">#{getDisplayBib(record.competitorBib, h.contestType)}</td>}
                                                    <td className="p-2 font-sans font-medium text-slate-700 dark:text-slate-200">{competitorName}</td>
                                                    <td className="p-2 text-center">
                                                      <span className="text-[10px] uppercase font-bold text-slate-400">
                                                        {h.heatType !== "Finals" ? "Qualifying" : getHeatJudgingStyle(h) === "raw" ? "Raw Score" : "Placement"}
                                                      </span>
                                                    </td>
                                                    <td className="p-2 text-center font-bold text-violet-500">
                                                      {getHeatJudgingStyle(h) === "placement"
                                                        ? record.score !== undefined ? `Placement: #${record.score}` : "—"
                                                        : getHeatJudgingStyle(h) === "callback"
                                                          ? `Marked: ${record.isCallback}`
                                                          : record.score !== undefined ? `Score: ${record.score} pts` : "—"
                                                      }
                                                    </td>
                                                    <td className="p-2 text-center">
                                                      {h.heatType !== "Finals" && record.isCallback === "Yes" ? (
                                                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-green-500/10 border border-green-500/25 text-green-500">
                                                          Callback
                                                        </span>
                                                      ) : h.heatType !== "Finals" && record.isCallback && record.isCallback.startsWith("Alt") ? (
                                                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/10 border border-amber-500/25 text-amber-500 font-mono">
                                                          {record.isCallback}
                                                        </span>
                                                      ) : (
                                                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-500/10 border border-slate-500/25 text-slate-400">
                                                          —
                                                        </span>
                                                      )}
                                                    </td>
                                                  </tr>
                                                );
                                              })}
                                          </tbody>
                                        </table>
                                      </div>
                                    </div>
                                  )}
                                </div>

                                <div>
                                  <h4 className="text-xs font-bold font-mono text-slate-400 uppercase tracking-wider mb-2">Calculated Heat Results Matrix</h4>
                                  {(() => {
                                    const hCallbackCount = h.role === "Lead"
                                      ? (settings.callbackCountLeaders !== undefined ? settings.callbackCountLeaders : (settings.callbackCount || 5))
                                      : h.role === "Follow"
                                        ? (settings.callbackCountFollowers !== undefined ? settings.callbackCountFollowers : (settings.callbackCount || 5))
                                        : (settings.callbackCount || 5);
                                    const hAlternateCount = h.role === "Lead"
                                      ? (settings.alternateCountLeaders !== undefined ? settings.alternateCountLeaders : (settings.alternateCount !== undefined ? settings.alternateCount : 2))
                                      : h.role === "Follow"
                                        ? (settings.alternateCountFollowers !== undefined ? settings.alternateCountFollowers : (settings.alternateCount !== undefined ? settings.alternateCount : 2))
                                        : (settings.alternateCount !== undefined ? settings.alternateCount : 2);

                                    const results = calculateHeatResults(
                                      h,
                                      competitors,
                                      scores,
                                      getHeatJudgingStyle(h),
                                      hCallbackCount,
                                      hAlternateCount,
                                      settings.callbackCountLeaders,
                                      settings.callbackCountFollowers,
                                      settings.alternateCountLeaders,
                                      settings.alternateCountFollowers,
                                      settings
                                    );
                                    if (results.length === 0) {
                                      return <p className="text-xs text-slate-500 font-mono italic">No competitor scores have been recorded for this heat yet.</p>;
                                    }
                                    const heatExpectedJudges = getExpectedJudgesForHeat(h);

                                    // Finals have no callbacks: show the raw score with the judge's
                                    // placement, or just the placement on a placement sheet.
                                    const getJudgeMark = (scoreObj: { score: number; isCallback: string }) => {
                                      if (h.heatType !== "Finals") return scoreObj.isCallback || scoreObj.score;
                                      return getHeatJudgingStyle(h) === "raw" && scoreObj.score > 0 ? scoreObj.score : "";
                                    };

                                    const renderResultsTable = (resList: typeof results) => {
                                      if (resList.length === 0) {
                                        return <p className="text-xs text-slate-500 font-mono italic p-4 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">No scores recorded yet.</p>;
                                      }
                                      return (
                                        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                                          {/* Results Matrix Header */}
                                          <div className="mb-4 border-b border-slate-100 dark:border-slate-800 pb-3 flex flex-wrap items-center justify-between gap-4">
                                            <div>
                                              <h5 className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                                                <Award className="w-4 h-4 text-violet-500" />
                                                Calculated Standings & Placements Matrix
                                              </h5>
                                              <p className="text-[10px] text-slate-400 mt-0.5">
                                                Active Round: <span className="font-semibold text-slate-600 dark:text-slate-300">{h.division} {h.heatType} ({h.role})</span>
                                              </p>
                                            </div>
                                            <div className="flex gap-2 text-[10px] font-mono text-slate-500">
                                              <span>Active Panel:</span>
                                              <span className="font-bold text-violet-500">
                                                {heatExpectedJudges.join(", ") || "No Judges Assigned"}
                                              </span>
                                            </div>
                                          </div>
                                          <table className="w-full text-left border-collapse text-xs text-slate-700 dark:text-slate-300">
                                            <thead>
                                              <tr className="bg-slate-50 dark:bg-slate-850 font-mono text-[10px] font-semibold border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                                                <th className="p-2 w-12 text-center">Rank</th>
                                                {showsBibs(h.contestType) && <th className="p-2 w-20 text-center">Bib Number</th>}
                                                <th className="p-2">Name</th>
                                                {heatExpectedJudges.map((j) => (
                                                  <th key={j} className="p-2 text-center font-mono">{j}</th>
                                                ))}
                                                <th className="p-2 text-center">Results/Placements</th>
                                                {h.heatType === "Finals" && <th className="p-2 text-center">Relative Placement</th>}
                                              </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                                              {resList.map((res) => (
                                                <tr key={res.competitor.bib} className="hover:bg-slate-50/20">
                                                  <td className="p-2 font-bold text-center text-violet-500">#{res.rank}</td>
                                                  {showsBibs(h.contestType) && <td className="p-2 text-center text-slate-700 dark:text-slate-300">#{getDisplayBib(res.competitor.bib, h.contestType)}</td>}
                                                  <td className="p-2 font-sans font-bold text-slate-800 dark:text-slate-100">{res.competitor.name}</td>
                                                  {heatExpectedJudges.map((j) => {
                                                    const scoreObj = res.scoresByJudge[j];
                                                    return (
                                                      <td key={j} className="p-2 text-center">
                                                        {scoreObj ? (
                                                          <span className="text-slate-800 dark:text-slate-200">
                                                            {getJudgeMark(scoreObj)}
                                                            {scoreObj.placement < 999 ? ` (${scoreObj.placement})` : ""}
                                                          </span>
                                                        ) : (
                                                          <span className="text-slate-400">—</span>
                                                        )}
                                                      </td>
                                                    );
                                                  })}
                                                  <td className="p-2 text-center font-bold">
                                                    {h.heatType === "Finals" ? (
                                                      <span className="text-violet-500">
                                                        {res.rank === 1 ? "🏆 1st" : res.rank === 2 ? "🥈 2nd" : res.rank === 3 ? "🥉 3rd" : `${res.rank}th`}
                                                      </span>
                                                    ) : res.qualified ? (
                                                      <span className="text-green-500">QUALIFIED</span>
                                                    ) : res.isAlternate ? (
                                                      <span className="text-amber-500">ALT ({res.alternateRank})</span>
                                                    ) : (
                                                      <span className="text-slate-400 font-normal">Cut</span>
                                                    )}
                                                  </td>
                                                  {h.heatType === "Finals" && (
                                                    <td className="p-2 text-center font-bold">{formatRelativePlacements(res.countedPlacements)}</td>
                                                  )}
                                                </tr>
                                              ))}
                                            </tbody>
                                          </table>
                                        </div>
                                      );
                                    };

                                    const isMixedSplit = h.role === "Mixed" && !isCouplesHeat(h);
                                    if (isMixedSplit) {
                                      const leadResults = results.filter(res => res.competitor.role === "Lead");
                                      const followResults = results.filter(res => res.competitor.role === "Follow");
                                      return (
                                        <div className="grid grid-cols-2 gap-4 w-full">
                                          {/* Leaders (Left) */}
                                          <div className="space-y-2">
                                            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-1.5">
                                              <span className="text-xs font-bold text-emerald-500 font-mono uppercase tracking-wider">Leaders</span>
                                              <span className="text-[10px] text-slate-400 font-mono">{leadResults.length} Dancers</span>
                                            </div>
                                            {renderResultsTable(leadResults)}
                                          </div>
                                          {/* Followers (Right) */}
                                          <div className="space-y-2">
                                            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-1.5">
                                              <span className="text-xs font-bold text-rose-500 font-mono uppercase tracking-wider">Followers</span>
                                              <span className="text-[10px] text-slate-400 font-mono">{followResults.length} Dancers</span>
                                            </div>
                                            {renderResultsTable(followResults)}
                                          </div>
                                        </div>
                                      );
                                    }

                                    return renderResultsTable(results);
                                  })()}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                  {heats.filter((h) => (settings.completedResults || []).some((cr) => cr.heatId === h.id)).length === 0 && (
                    <tr>
                      <td colSpan={5} className="p-6 text-center text-slate-500">
                        No contests have been completed since the last reset yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
        )}

      {activeHeat?.contestType === "Tournament" && (
        <TournamentAdminCard
          heat={activeHeat}
          competitors={competitors}
          isFinalized={activeHeatControlTab === "live" ? !!settings.checkInFinalized : !!settings.queuedCheckInFinalized}
          hasScores={scores.some((s) => s.heatId === activeHeat.id)}
          isDarkMode={isDarkMode}
        />
      )}

      {/* Active Heat Editor (Full Width at Bottom) */}
      {activeHeatControlTab === "live" && (
        <>
        <div className={`p-6 rounded-2xl border transition-all ${guideRing(guide.scoringSheetEditor)} ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
          <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Trophy className="w-5 h-5 text-amber-500" />
                <h2 className="text-lg font-bold tracking-tight">Active Contest Editor</h2>
              {activeHeat?.finalistBibs && (
                <span id="active-contest-finalists-badge" className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-500/10 text-violet-500">
                  <span className="w-1.5 h-1.5 rounded-full bg-violet-500" />
                  Finalists line-up
                </span>
              )}
              {activeHeat && !activeHeat.finalistBibs && (
                <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  activeHeat.isCustom
                    ? "bg-amber-500/10 text-amber-500"
                    : "bg-emerald-500/10 text-emerald-500"
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${activeHeat.isCustom ? "bg-amber-500 animate-pulse" : "bg-emerald-500"}`} />
                  {activeHeat.isCustom ? "Customized Running Order" : "Synced with Registration"}
                </span>
              )}
              </div>
              <p id="active-contest-editor-name" className="text-xs font-semibold text-violet-500 mt-1 ml-7">
                {activeHeat ? activeHeat.name : "No Live Contest"}
              </p>
            </div>

          <div className="flex items-center gap-3">
            {activeHeat && !showSheetBibs && (
              <button
                type="button"
                id="randomize-order-btn"
                disabled={!isSheetCheckInFinalized}
                onClick={handleRandomizeRoutineOrder}
                title={isSheetCheckInFinalized ? "Shuffle the running order" : "Available once the Floor Coordinator finalizes check-in"}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl border transition-all ${
                  isSheetCheckInFinalized
                    ? "bg-violet-600/15 border-violet-500 text-violet-500 hover:bg-violet-600/25 cursor-pointer"
                    : "bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-400 cursor-not-allowed opacity-60"
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                Randomize Order
              </button>
            )}

            {activeHeat && showSheetBibs && (
              <button
                type="button"
                onClick={() => setSortingMode(prev => prev === "bib" ? "manual" : "bib")}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl border cursor-pointer transition-all ${
                  sortingMode === "bib"
                    ? "bg-violet-600/15 border-violet-500 text-violet-500"
                    : isDarkMode
                      ? "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750"
                      : "bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-50"
                }`}
                title="Toggle competitor sorting"
              >
                <SortAsc className="w-3.5 h-3.5" />
                Sort: {sortingMode === "bib" ? "Bib Number" : "Manual Order"}
              </button>
            )}

            {activeHeat && activeHeat.isCustom && !activeHeat.finalistBibs && activeHeat.contestType !== "Tournament" && (
              <button
                type="button"
                onClick={async () => {
                  if (window.confirm("Reset this heat to automatically sync with the registration sheet? All manual modifications, additions, and ordering overrides will be re-populated based on checked-in/scratched dancers.")) {
                    await onUpdateHeat(activeHeat.id, { isCustom: false });
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl border border-rose-500/10 hover:border-rose-500/30 text-rose-500 hover:bg-rose-500/5 bg-transparent cursor-pointer transition-all font-mono"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reset & Sync with Registration
              </button>
            )}

            <button
              type="button"
              onClick={() => toggleCard("scoringSheetEditor")}
              className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer text-slate-400"
            >
              {collapsedCards.scoringSheetEditor ? (
                <ChevronDown className="w-5 h-5" />
              ) : (
                <ChevronUp className="w-5 h-5" />
              )}
            </button>
          </div>
        </div>

        {!collapsedCards.scoringSheetEditor && (
          <div className="flex p-0.5 bg-slate-100 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 w-full sm:w-72 mb-5">
            <button
              type="button"
              id="contest-editor-tab-sheet-btn"
              onClick={() => setContestEditorTab("sheet")}
              className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                contestEditorTab === "sheet"
                  ? "bg-violet-600 text-white shadow-sm"
                  : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              Scoring Sheet
            </button>
            <button
              type="button"
              id="contest-editor-tab-judges-btn"
              onClick={() => setContestEditorTab("judges")}
              className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                contestEditorTab === "judges"
                  ? "bg-violet-600 text-white shadow-sm"
                  : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              Judges
              {activeHeat && judgeStatusRows.some((r) => r.isClaimed && r.totalCount > 0 && r.scoredCount < r.totalCount) && (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
              )}
            </button>
          </div>
        )}

        {!collapsedCards.scoringSheetEditor && contestEditorTab === "sheet" && (
          <React.Fragment>
            <p className="text-xs text-slate-400 mb-6 leading-relaxed">
          The scoring sheet is what is submitted to judges to score with. You can manually adjust the running order, remove competitors, or add new competitors. By default, it automatically populates based on Checked-In/Scratched statuses on the registration sheet.
        </p>

        {activeHeat ? (
          <div className="space-y-6">
            {/* Table of Competitors/Couples */}
            {activeHeat.role === "Mixed" && (
              // Decoupled Mixed Heat (Leaders & Followers Lists)
              <div className="space-y-6">
                {/* Finals Partnering Controls if heatType is Finals */}
                {activeHeat.heatType === "Finals" && !isFixedCouplesContest(activeHeat.contestType) && (
                  <div className={`p-4 rounded-xl border ${isDarkMode ? "bg-slate-950 border-slate-800" : "bg-slate-50 border-slate-200"}`}>
                    <h3 className="text-xs font-bold font-mono uppercase tracking-wider text-slate-400 mb-3 flex items-center gap-1.5">
                      <Sparkles className="w-4 h-4 text-violet-500" />
                      Finals Partnering Controls
                    </h3>
                    <div className="flex flex-wrap gap-2 items-center">
                      <button
                        type="button"
                        id="draw-mode-toggle-btn"
                        onClick={() => setIsDrawMode(prev => !prev)}
                        className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-all ${
                          isDrawMode
                            ? "bg-amber-600 border-amber-600 text-white"
                            : isDarkMode
                              ? "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750"
                              : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                        }`}
                      >
                        {isDrawMode ? "Disable Draw Mode" : "Draw (Select Partners)"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

                {!isDrawMode || !showSheetBibs ? (
                  <div className="space-y-6">
                    {activeHeat ? (
                      <div className="space-y-4">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 animate-fade-in">
                        {/* Left Side: Leaders */}
                        <div className="space-y-3">
                          <div className="flex items-center justify-between">
                            <h3 className="text-sm font-bold font-mono text-emerald-500 uppercase tracking-wider flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                              {activeHeat.contestType === "Routine" ? "Partners" : "Leaders (Leads)"}
                            </h3>
                            {activeHeat.heatType === "Finals" && !isFixedCouplesContest(activeHeat.contestType) && (
                              <button
                                type="button"
                                id="rand-leads-direct-btn"
                                onClick={async () => {
                                  const leads = activeHeatRows.filter(r => r.role === "Lead" && r.bibLabel && r.bibLabel !== "—" && r.bibLabel !== "").map(r => r.bibLabel);
                                  const follows = activeHeatRows.filter(r => r.role === "Follow" && r.bibLabel && r.bibLabel !== "—" && r.bibLabel !== "").map(r => r.bibLabel);
                                  
                                  const shuffledLeads = shuffle(leads);
                                  const newCouples = follows.map((follow, idx) => {
                                    const lead = shuffledLeads[idx] || "";
                                    return {
                                      id: `${lead}_${follow || ""}`,
                                      leadBib: lead,
                                      followBib: follow || ""
                                    };
                                  });
                                  
                                  if (shuffledLeads.length > follows.length) {
                                    for (let i = follows.length; i < shuffledLeads.length; i++) {
                                      const lead = shuffledLeads[i];
                                      newCouples.push({ id: `${lead}_`, leadBib: lead, followBib: "" });
                                    }
                                  }
                                  
                                  await saveSheetOrder({ competitorBibs: newCouples.map(cp => cp.id), couples: newCouples });
                                }}
                                className="px-2 py-1 bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-[10px] font-bold rounded-lg transition-all flex items-center gap-1 cursor-pointer"
                              >
                                <Sparkles className="w-3 h-3" />
                                Randomize Leaders
                              </button>
                            )}
                          </div>
                          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-[10px] font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                                  <th className="p-2.5 w-10 text-center">No.</th>
                                  <th className="p-2.5 w-32">{activeHeat.contestType === "Routine" ? "Contest" : "Role"}</th>
                                  {showSheetBibs && <th className="p-2.5 w-16 text-center">Bib #</th>}
                                  <th className="p-2.5">Competitor Name</th>
                                  <th className="p-2.5 text-right w-36">Actions</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                {leadRows.map((row, idx) => {
                                  const leadComp = activeHeatView.find(c => c.bib === row.bibLabel);
                                  return (
                                    <React.Fragment key={`lead-${row.id}`}>
                                      <tr className="hover:bg-slate-50/20">
                                        <td className="p-2.5 text-center font-mono font-bold text-slate-400">{row.index + 1}</td>
                                        <td className="p-2.5">
                                          {activeHeat.contestType === "Routine" ? (
                                            <span className="text-[10px] font-semibold text-slate-400">Routine</span>
                                          ) : (
                                          <select
                                            value="Lead"
                                            onChange={async (e) => {
                                              const newRole = e.target.value as "Lead" | "Follow";
                                              if (newRole !== "Lead" && leadComp) {
                                                await updateRoleForActiveHeat(leadComp.bib, newRole);
                                              }
                                            }}
                                            className={`text-[10px] px-1.5 py-0.5 rounded border focus:outline-none focus:ring-1 focus:ring-violet-500 font-medium ${
                                              isDarkMode
                                                ? "bg-slate-850 border-slate-700 text-slate-100"
                                                : "bg-white border-slate-250 text-slate-800 shadow-xs"
                                            }`}
                                          >
                                            <option value="Lead">Leader</option>
                                            <option value="Follow">Follower</option>
                                          </select>
                                          )}
                                        </td>
                                        {showSheetBibs && (
                                          <td className="p-2.5 text-center">
                                            <span className="font-mono bg-emerald-500/10 text-emerald-500 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                              #{row.bibLabel}
                                            </span>
                                          </td>
                                        )}
                                        <td className="p-2.5 font-semibold text-slate-700 dark:text-slate-200 truncate max-w-[140px]" title={row.name}>
                                          {row.name}
                                        </td>
                                        <td className="p-2.5 text-right">
                                          <div className="flex items-center justify-end gap-1">
                                            <button
                                              type="button"
                                              disabled={row.index === 0}
                                              onClick={() => moveSheetDancer("Lead", row.index, row.index - 1)}
                                              className={`p-1 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all ${
                                                row.index === 0 ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                                              }`}
                                              title="Move Up"
                                            >
                                              <ArrowUp className="w-3 h-3 text-slate-400" />
                                            </button>
                                            <button
                                              type="button"
                                              disabled={row.index === leadRows.length - 1}
                                              onClick={() => moveSheetDancer("Lead", row.index, row.index + 1)}
                                              className={`p-1 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all ${
                                                row.index === leadRows.length - 1 ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                                              }`}
                                              title="Move Down"
                                            >
                                              <ArrowDown className="w-3 h-3 text-slate-400" />
                                            </button>
                                            <button
                                              type="button"
                                              onClick={async () => {
                                                const newBibs = activeHeat.competitorBibs.filter(bib => bib !== row.id);
                                                await onUpdateHeat(activeHeat.id, {
                                                  competitorBibs: newBibs,
                                                  isCustom: true
                                                });
                                              }}
                                              className="p-1 rounded border border-slate-200 dark:border-slate-800 hover:bg-rose-500/10 text-rose-500 transition-all cursor-pointer"
                                              title="Remove Leader"
                                            >
                                              <Trash2 className="w-3 h-3" />
                                            </button>
                                          </div>
                                        </td>
                                      </tr>
                                      {idx < leadRows.length - 1 && renderSplitGap(row.index)}
                                    </React.Fragment>
                                  );
                                })}
                                {leadRows.length === 0 && (
                                  <tr>
                                    <td colSpan={5} className="p-4 text-center text-slate-500 italic">{activeHeat.contestType === "Routine" ? "No couples on roster" : "No Leaders on Roster"}</td>
                                  </tr>
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        {/* Followers Side */}
                        <div className="space-y-3">
                          <div className="flex items-center justify-between">
                            <h3 className="text-sm font-bold font-mono text-rose-500 uppercase tracking-wider flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                              {activeHeat.contestType === "Routine" ? "Their Partners" : "Followers (Follows)"}
                            </h3>
                            {activeHeat.heatType === "Finals" && !isFixedCouplesContest(activeHeat.contestType) && (
                              <button
                                type="button"
                                id="rand-follows-direct-btn"
                                onClick={async () => {
                                  const leads = activeHeatRows.filter(r => r.role === "Lead" && r.bibLabel && r.bibLabel !== "—" && r.bibLabel !== "").map(r => r.bibLabel);
                                  const follows = activeHeatRows.filter(r => r.role === "Follow" && r.bibLabel && r.bibLabel !== "—" && r.bibLabel !== "").map(r => r.bibLabel);
                                  
                                  const shuffledFollows = shuffle(follows);
                                  const newCouples = leads.map((lead, idx) => {
                                    const follow = shuffledFollows[idx] || "";
                                    return {
                                      id: `${lead}_${follow}`,
                                      leadBib: lead,
                                      followBib: follow
                                    };
                                  });
                                  
                                  if (shuffledFollows.length > leads.length) {
                                    for (let i = leads.length; i < shuffledFollows.length; i++) {
                                      const follow = shuffledFollows[i];
                                      newCouples.push({ id: `_${follow}`, leadBib: "", followBib: follow });
                                    }
                                  }
                                  
                                  await saveSheetOrder({ competitorBibs: newCouples.map(cp => cp.id), couples: newCouples });
                                }}
                                className="px-2 py-1 bg-rose-500 hover:bg-rose-600 text-slate-950 text-[10px] font-bold rounded-lg transition-all flex items-center gap-1 cursor-pointer"
                              >
                                <Sparkles className="w-3 h-3" />
                                Randomize Followers
                              </button>
                            )}
                          </div>
                          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-[10px] font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                                  <th className="p-2.5 w-10 text-center">No.</th>
                                  <th className="p-2.5 w-32">{activeHeat.contestType === "Routine" ? "Contest" : "Role"}</th>
                                  {showSheetBibs && <th className="p-2.5 w-16 text-center">Bib #</th>}
                                  <th className="p-2.5">Competitor Name</th>
                                  <th className="p-2.5 text-right w-36">Actions</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                {followRows.map((row, idx) => {
                                  const followComp = activeHeatView.find(c => c.bib === row.bibLabel);
                                  return (
                                    <React.Fragment key={`follow-${row.id}`}>
                                      <tr className="hover:bg-slate-50/20">
                                        <td className="p-2.5 text-center font-mono font-bold text-slate-400">{row.index + 1}</td>
                                        <td className="p-2.5">
                                          {activeHeat.contestType === "Routine" ? (
                                            <span className="text-[10px] font-semibold text-slate-400">Routine</span>
                                          ) : (
                                          <select
                                            value="Follow"
                                            onChange={async (e) => {
                                              const newRole = e.target.value as "Lead" | "Follow";
                                              if (newRole !== "Follow" && followComp) {
                                                await updateRoleForActiveHeat(followComp.bib, newRole);
                                              }
                                            }}
                                            className={`text-[10px] px-1.5 py-0.5 rounded border focus:outline-none focus:ring-1 focus:ring-violet-500 font-medium ${
                                              isDarkMode
                                                ? "bg-slate-850 border-slate-700 text-slate-100"
                                                : "bg-white border-slate-250 text-slate-800 shadow-xs"
                                            }`}
                                          >
                                            <option value="Lead">Leader</option>
                                            <option value="Follow">Follower</option>
                                          </select>
                                          )}
                                        </td>
                                        {showSheetBibs && (
                                          <td className="p-2.5 text-center">
                                            <span className="font-mono bg-rose-500/10 text-rose-500 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                              {activeHeat.contestType === "Strictly Swing" ? "—" : `#${row.bibLabel}`}
                                            </span>
                                          </td>
                                        )}
                                        <td className="p-2.5 font-semibold text-slate-700 dark:text-slate-200 truncate max-w-[140px]" title={row.name}>
                                          {row.name}
                                        </td>
                                        <td className="p-2.5 text-right">
                                          <div className="flex items-center justify-end gap-1">
                                            <button
                                              type="button"
                                              disabled={row.index === 0}
                                              onClick={() => moveSheetDancer("Follow", row.index, row.index - 1)}
                                              className={`p-1 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all ${
                                                row.index === 0 ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                                              }`}
                                              title="Move Up"
                                            >
                                              <ArrowUp className="w-3 h-3 text-slate-400" />
                                            </button>
                                            <button
                                              type="button"
                                              disabled={row.index === followRows.length - 1}
                                              onClick={() => moveSheetDancer("Follow", row.index, row.index + 1)}
                                              className={`p-1 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all ${
                                                row.index === followRows.length - 1 ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                                              }`}
                                              title="Move Down"
                                            >
                                              <ArrowDown className="w-3 h-3 text-slate-400" />
                                            </button>
                                            <button
                                              type="button"
                                              onClick={async () => {
                                                const newBibs = activeHeat.competitorBibs.filter(bib => bib !== row.id);
                                                await onUpdateHeat(activeHeat.id, {
                                                  competitorBibs: newBibs,
                                                  isCustom: true
                                                });
                                              }}
                                              className="p-1 rounded border border-slate-200 dark:border-slate-800 hover:bg-rose-500/10 text-rose-500 transition-all cursor-pointer"
                                              title="Remove Follower"
                                            >
                                              <Trash2 className="w-3 h-3" />
                                            </button>
                                          </div>
                                        </td>
                                      </tr>
                                      {idx < followRows.length - 1 && renderSplitGap(row.index)}
                                    </React.Fragment>
                                  );
                                })}
                                {followRows.length === 0 && (
                                  <tr>
                                    <td colSpan={5} className="p-4 text-center text-slate-500 italic">{activeHeat.contestType === "Routine" ? "No couples on roster" : "No Followers on Roster"}</td>
                                  </tr>
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>

                      </div>
                    ) : (
                    <>
                    <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-xs font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                            <th className="p-3 w-12">No.</th>
                            <th className="p-3 w-28">Sub-Heat</th>
                            <th className="p-3 w-24 font-mono">Bib #</th>
                            <th className="p-3">Competitor Name(s)</th>
                            <th className="p-3 w-40">Move to Heat</th>
                            <th className="p-3 text-right w-44">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                        {orderedHeatRows.map((row, idx) => {
                          const nextGlobalIndex = orderedHeatRows[idx + 1] ? orderedHeatRows[idx + 1].index : -1;
                          const isSplitActive = nextGlobalIndex !== -1 && currentSplits.includes(nextGlobalIndex);
                          const individualComp = activeHeat.role !== "Mixed"
                            ? activeHeatView.find(c => c.bib === row.id)
                            : null;

                          return (
                            <React.Fragment key={row.id}>
                              <tr className="hover:bg-slate-50/50 dark:hover:bg-slate-800/20 transition-all">
                                <td className="p-3 font-mono font-bold text-slate-400">{row.index + 1}</td>
                                <td className="p-3">
                                  <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                                    row.subHeat === 1 ? "bg-violet-500/10 text-violet-500 border-violet-500/20" :
                                    row.subHeat === 2 ? "bg-indigo-500/10 text-indigo-500 border-indigo-500/20" :
                                    "bg-fuchsia-500/10 text-fuchsia-500 border-fuchsia-500/20"
                                  }`}>
                                    🔥 Heat {row.subHeat}
                                  </span>
                                </td>
                                <td className="p-3">
                                  <span className="font-mono bg-violet-600/10 text-violet-500 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                    #{row.bibLabel}
                                  </span>
                                </td>
                                <td className="p-3 font-semibold text-slate-700 dark:text-slate-200">
                                  {row.name}
                                </td>
                                <td className="p-3">
                                  <select
                                    value={row.subHeat}
                                    onChange={(e) => handleMoveToHeat(row.index, parseInt(e.target.value) as 1 | 2 | 3)}
                                    className={`text-xs px-2 py-1 rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 font-medium ${
                                      isDarkMode
                                        ? "bg-slate-850 border-slate-700 text-slate-100"
                                        : "bg-white border-slate-250 text-slate-800 shadow-xs"
                                    }`}
                                  >
                                    <option value={1}>Heat 1</option>
                                    <option value={2}>Heat 2</option>
                                    <option value={3}>Heat 3</option>
                                  </select>
                                </td>
                                <td className="p-3 text-right">
                                  <div className="flex items-center justify-end gap-1.5">
                                    <button
                                      type="button"
                                      disabled={idx === 0}
                                      onClick={() => moveSheetDancer(null, idx, idx - 1)}
                                      className={`p-1.5 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all ${
                                        idx === 0 ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                                      }`}
                                      title="Move Up"
                                    >
                                      <ArrowUp className="w-3.5 h-3.5 text-slate-400" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={idx === orderedHeatRows.length - 1}
                                      onClick={() => moveSheetDancer(null, idx, idx + 1)}
                                      className={`p-1.5 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all ${
                                        idx === orderedHeatRows.length - 1 ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                                      }`}
                                      title="Move Down"
                                    >
                                      <ArrowDown className="w-3.5 h-3.5 text-slate-400" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const list = activeHeat.competitorBibs.filter(b => b !== row.id);
                                        await onUpdateHeat(activeHeat.id, { competitorBibs: list, isCustom: true });
                                      }}
                                      className="p-1.5 rounded border border-slate-200 dark:border-slate-800 hover:bg-rose-500/10 text-rose-500 transition-all cursor-pointer"
                                      title="Remove Competitor"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                    {individualComp && (
                                      <button
                                        type="button"
                                        onClick={() => handleOpenEditModal(individualComp)}
                                        className="p-1.5 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-350 transition-all cursor-pointer"
                                        title="Edit Dancer Profile"
                                      >
                                        <Edit className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                              {idx < orderedHeatRows.length - 1 && (
                                <tr
                                  onDragOver={(e) => {
                                    e.preventDefault();
                                    setDraggedOverRowIndex(row.index);
                                  }}
                                  onDragLeave={() => {
                                    setDraggedOverRowIndex(null);
                                  }}
                                  onDrop={async (e) => {
                                    e.preventDefault();
                                    setDraggedOverRowIndex(null);
                                    const existingSplits = activeHeat.splits || [];
                                    if (existingSplits.length >= 2) {
                                      alert("Maximum of 2 splits (creating up to 3 heats) is allowed.");
                                      return;
                                    }
                                    if (nextGlobalIndex !== -1 && !existingSplits.includes(nextGlobalIndex)) {
                                      const updatedSplits = [...existingSplits, nextGlobalIndex].sort((a,b) => a - b);
                                      await onUpdateHeat(activeHeat.id, { splits: updatedSplits, isCustom: true });
                                    }
                                  }}
                                  className={`transition-all duration-300 ${
                                    draggedOverRowIndex === row.index
                                      ? "bg-violet-500/10"
                                      : "hover:bg-violet-500/[0.01]"
                                  }`}
                                >
                                  <td colSpan={6} className="p-1 text-center relative font-mono text-xs">
                                    {isSplitActive ? (() => {
                                      const nextHeatNum = currentSplits.filter(s => s <= nextGlobalIndex).length + 1;
                                      return (
                                        <div className="py-4 flex flex-col items-center justify-center gap-1 bg-violet-600/5 dark:bg-violet-600/[0.03] border-t border-b border-violet-500/20 relative rounded-xl">
                                          <div className="h-3 w-px bg-violet-500/30 mb-0.5" />
                                          <span className="px-3.5 py-1 bg-violet-600 text-white font-mono font-bold text-xs uppercase tracking-widest rounded-full shadow-md">
                                            HEAT {nextHeatNum} STARTING HERE
                                          </span>
                                          <p className="text-[10px] text-slate-400 font-mono mt-0.5">Split partition for subsequent group flight</p>
                                          <div className="h-3 w-px bg-violet-500/30 mt-0.5" />
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              const updatedSplits = (activeHeat.splits || []).filter(s => s !== nextGlobalIndex);
                                              await onUpdateHeat(activeHeat.id, { splits: updatedSplits, isCustom: true });
                                            }}
                                            className="absolute right-6 top-1/2 -translate-y-1/2 p-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl cursor-pointer transition-all shadow-sm"
                                            title="Remove Cut-off"
                                          >
                                            <Trash2 className="w-3.5 h-3.5" />
                                          </button>
                                        </div>
                                      );
                                    })() : (
                                      <div 
                                        className={`w-full py-1.5 flex items-center justify-center gap-2 border-t border-dashed border-slate-200 dark:border-slate-800/60 opacity-30 group-hover:opacity-100 transition-all ${
                                          draggedOverRowIndex === row.index ? "opacity-100 border-violet-500 text-violet-500 font-bold bg-violet-500/[0.04] py-3 rounded-lg" : ""
                                        }`}
                                      >
                                        {draggedOverRowIndex === row.index ? (
                                          <span className="text-[10px] uppercase font-bold tracking-widest text-violet-500 animate-pulse flex items-center gap-1.5">
                                            <Scissors className="w-3.5 h-3.5 animate-bounce" />
                                            DROP HERE TO CREATE HEAT CUT-OFF PARTITION
                                          </span>
                                        ) : (
                                          <span className="text-[9px] uppercase font-bold tracking-widest text-slate-400 dark:text-slate-500 select-none opacity-0 hover:opacity-100 transition-opacity">
                                            [ Drop Cut-off Line Here ]
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}

                        {orderedHeatRows.length === 0 && (
                          <tr>
                            <td colSpan={7} className="p-6 text-center text-slate-500">
                              No competitors currently on the scoring sheet. Add a competitor below.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          ) : (
            isDrawSheet ? (
                <div className="space-y-3">
                  <h3 className="text-xs font-bold font-mono text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-blue-500" />
                    Leaders
                  </h3>
                  <p className="text-[11px] text-slate-400">Drag a follower from the Followers box at the bottom onto a leader to partner them.</p>
                  <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-xs font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                          <th className="p-3 w-12">No.</th>
                          <th className="p-3">Leader</th>
                          <th className="p-3">Partner (Follower)</th>
                          <th className="p-3 text-right w-28">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                        {(activeHeat.couples || []).map((couple, index) => {
                          const lead = couple.leadBib ? competitors.find(c => c.bib === couple.leadBib) : undefined;
                          const follow = couple.followBib ? competitors.find(c => c.bib === couple.followBib) : undefined;
                          const isDropTarget = drawDropIndex === index;
                          return (
                            <tr key={`draw-${couple.leadBib}-${index}`} id={`draw-leader-row-${index}`} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/20 transition-all">
                              <td className="p-3 font-mono font-bold text-slate-400">{index + 1}</td>
                              <td className="p-3">
                                {couple.leadBib ? (
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono bg-blue-500/10 text-blue-500 px-1.5 py-0.5 rounded text-[10px] font-bold">#{couple.leadBib}</span>
                                    <span className="font-semibold">{lead ? lead.name : "Unknown"}</span>
                                  </div>
                                ) : (
                                  <span className="text-slate-400 italic">No leader</span>
                                )}
                              </td>
                              <td className="p-3">
                                <div
                                  id={`draw-partner-slot-${index}`}
                                  onDragOver={(e) => {
                                    e.preventDefault();
                                    setDrawDropIndex(index);
                                  }}
                                  onDragLeave={() => setDrawDropIndex((prev) => (prev === index ? null : prev))}
                                  onDrop={async (e) => {
                                    e.preventDefault();
                                    setDrawDropIndex(null);
                                    const data = e.dataTransfer.getData("text/plain");
                                    if (data.startsWith(DRAW_FOLLOWER_PREFIX)) {
                                      await assignDrawFollower(data.slice(DRAW_FOLLOWER_PREFIX.length), index);
                                    }
                                  }}
                                  className={`min-h-[34px] px-2 py-1.5 rounded-lg border-2 border-dashed flex items-center gap-2 transition-all ${
                                    isDropTarget
                                      ? "border-violet-500 bg-violet-500/10"
                                      : couple.followBib
                                        ? "border-transparent bg-rose-500/5"
                                        : "border-slate-300 dark:border-slate-700"
                                  }`}
                                >
                                  {couple.followBib ? (
                                    <>
                                      <span className="font-mono bg-rose-500/10 text-rose-500 px-1.5 py-0.5 rounded text-[10px] font-bold">#{couple.followBib}</span>
                                      <span className="font-semibold">{follow ? follow.name : "Unknown"}</span>
                                    </>
                                  ) : (
                                    <span className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">Drop a follower here</span>
                                  )}
                                </div>
                              </td>
                              <td className="p-3 text-right">
                                <div className="flex items-center justify-end gap-1">
                                  <button
                                    type="button"
                                    disabled={index === 0}
                                    onClick={async () => {
                                      const couplesList = (activeHeat.couples || []).map(c => ({ ...c }));
                                      [couplesList[index - 1], couplesList[index]] = [couplesList[index], couplesList[index - 1]];
                                      await onUpdateHeat(activeHeat.id, { couples: couplesList, competitorBibs: couplesList.map(c => c.id), isCustom: true });
                                    }}
                                    className={`p-1 rounded border border-slate-250 dark:border-slate-850 hover:bg-slate-100 dark:hover:bg-slate-800 ${
                                      index === 0 ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                                    }`}
                                    title="Move Couple Up"
                                  >
                                    <ArrowUp className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={index === (activeHeat.couples || []).length - 1}
                                    onClick={async () => {
                                      const couplesList = (activeHeat.couples || []).map(c => ({ ...c }));
                                      [couplesList[index], couplesList[index + 1]] = [couplesList[index + 1], couplesList[index]];
                                      await onUpdateHeat(activeHeat.id, { couples: couplesList, competitorBibs: couplesList.map(c => c.id), isCustom: true });
                                    }}
                                    className={`p-1 rounded border border-slate-250 dark:border-slate-850 hover:bg-slate-100 dark:hover:bg-slate-800 ${
                                      index === (activeHeat.couples || []).length - 1 ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                                    }`}
                                    title="Move Couple Down"
                                  >
                                    <ArrowDown className="w-3 h-3" />
                                  </button>
                                  {lead && (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenEditModal(lead)}
                                      className="p-1 rounded border border-slate-250 dark:border-slate-850 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                      title="Edit Leader Profile"
                                    >
                                      <Edit className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                        {(!activeHeat.couples || activeHeat.couples.length === 0) && (
                          <tr>
                            <td colSpan={4} className="p-6 text-center text-slate-500">
                              No leaders assigned to sheet.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
              <>
                <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-xs font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                        <th className="p-3 w-12">No.</th>
                        <th className="p-3 w-32">Role</th>
                        <th className="p-3 w-24 font-mono">Bib #</th>
                        <th className="p-3">Competitor Name(s)</th>
                        <th className="p-3 text-right w-44">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                    {orderedHeatRows.map((row, idx) => {
                      const nextGlobalIndex = orderedHeatRows[idx + 1] ? orderedHeatRows[idx + 1].index : -1;
                      const isSplitActive = nextGlobalIndex !== -1 && currentSplits.includes(nextGlobalIndex);
                      const individualComp = activeHeat.role !== "Mixed"
                        ? activeHeatView.find(c => c.bib === row.id)
                        : null;

                      return (
                        <React.Fragment key={row.id}>
                          <tr className="hover:bg-slate-50/50 dark:hover:bg-slate-800/20 transition-all">
                            <td className="p-3 font-mono font-bold text-slate-400">{row.index + 1}</td>
                            <td className="p-3">
                              {individualComp ? (
                                <select
                                  value={individualComp.role}
                                  onChange={async (e) => {
                                    const newRole = e.target.value as "Lead" | "Follow";
                                    await updateRoleForActiveHeat(individualComp.bib, newRole);
                                  }}
                                  className={`text-xs px-2 py-1 rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 font-medium ${
                                    isDarkMode
                                      ? "bg-slate-850 border-slate-700 text-slate-100"
                                      : "bg-white border-slate-200 text-slate-800 shadow-xs"
                                  }`}
                                >
                                  <option value="Lead">Leader</option>
                                  <option value="Follow">Follower</option>
                                </select>
                              ) : (
                                <span className="text-slate-400 font-medium italic">Couple</span>
                              )}
                            </td>
                            <td className="p-3">
                              <span className="font-mono bg-violet-600/10 text-violet-500 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                #{row.bibLabel}
                              </span>
                            </td>
                            <td className="p-3 font-semibold text-slate-700 dark:text-slate-200">
                              {row.name}
                            </td>
                            <td className="p-3 text-right">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => moveSheetDancer(null, idx, idx - 1)}
                                  className={`p-1.5 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all ${
                                    idx === 0 ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                                  }`}
                                  title="Move Up"
                                >
                                  <ArrowUp className="w-3.5 h-3.5 text-slate-400" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === orderedHeatRows.length - 1}
                                  onClick={() => moveSheetDancer(null, idx, idx + 1)}
                                  className={`p-1.5 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all ${
                                    idx === orderedHeatRows.length - 1 ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                                  }`}
                                  title="Move Down"
                                >
                                  <ArrowDown className="w-3.5 h-3.5 text-slate-400" />
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const list = activeHeat.competitorBibs.filter(b => b !== row.id);
                                    await onUpdateHeat(activeHeat.id, { competitorBibs: list, isCustom: true });
                                  }}
                                  className="p-1.5 rounded border border-slate-200 dark:border-slate-800 hover:bg-rose-500/10 text-rose-500 transition-all cursor-pointer"
                                  title="Remove Competitor"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                                {individualComp && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditModal(individualComp)}
                                    className="p-1.5 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-350 transition-all cursor-pointer"
                                    title="Edit Dancer Profile"
                                  >
                                    <Edit className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>

                          {idx < orderedHeatRows.length - 1 && (
                            <tr
                              onDragOver={(e) => {
                                e.preventDefault();
                                setDraggedOverRowIndex(row.index);
                              }}
                              onDragLeave={() => {
                                setDraggedOverRowIndex(null);
                              }}
                              onDrop={async (e) => {
                                e.preventDefault();
                                setDraggedOverRowIndex(null);
                                const existingSplits = activeHeat.splits || [];
                                if (existingSplits.length >= 2) {
                                  alert("Maximum of 2 splits (creating up to 3 heats) is allowed.");
                                  return;
                                }
                                if (nextGlobalIndex !== -1 && !existingSplits.includes(nextGlobalIndex)) {
                                  const updatedSplits = [...existingSplits, nextGlobalIndex].sort((a,b) => a - b);
                                  await onUpdateHeat(activeHeat.id, { splits: updatedSplits, isCustom: true });
                                }
                              }}
                              className={`transition-all duration-300 ${
                                draggedOverRowIndex === row.index
                                  ? "bg-violet-500/10"
                                  : "hover:bg-violet-500/[0.01]"
                              }`}
                            >
                              <td colSpan={5} className="p-1 text-center relative font-mono text-xs">
                                {isSplitActive ? (() => {
                                  const nextHeatNum = currentSplits.filter(s => s <= nextGlobalIndex).length + 1;
                                  return (
                                    <div className="py-4 flex flex-col items-center justify-center gap-1 bg-violet-600/5 dark:bg-violet-600/[0.03] border-t border-b border-violet-500/20 relative rounded-xl">
                                      <div className="h-3 w-px bg-violet-500/30 mb-0.5" />
                                      <span className="px-3.5 py-1 bg-violet-600 text-white font-mono font-bold text-xs uppercase tracking-widest rounded-full shadow-md">
                                        HEAT {nextHeatNum} STARTING HERE
                                      </span>
                                      <p className="text-[10px] text-slate-400 font-mono mt-0.5">Split partition for subsequent group flight</p>
                                      <div className="h-3 w-px bg-violet-500/30 mt-0.5" />
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const updatedSplits = (activeHeat.splits || []).filter(s => s !== nextGlobalIndex);
                                          await onUpdateHeat(activeHeat.id, { splits: updatedSplits, isCustom: true });
                                        }}
                                        className="absolute right-6 top-1/2 -translate-y-1/2 p-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl cursor-pointer transition-all shadow-sm"
                                        title="Remove Cut-off"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  );
                                })() : (
                                  <div 
                                    className={`w-full py-1.5 flex items-center justify-center gap-2 border-t border-dashed border-slate-200 dark:border-slate-800/60 opacity-30 group-hover:opacity-100 transition-all ${
                                      draggedOverRowIndex === row.index ? "opacity-100 border-violet-500 text-violet-500 font-bold bg-violet-500/[0.04] py-3 rounded-lg" : ""
                                    }`}
                                  >
                                    {draggedOverRowIndex === row.index ? (
                                      <span className="text-[10px] uppercase font-bold tracking-widest text-violet-500 animate-pulse flex items-center gap-1.5">
                                        <Scissors className="w-3.5 h-3.5 animate-bounce" />
                                        DROP HERE TO CREATE HEAT CUT-OFF PARTITION
                                      </span>
                                    ) : (
                                      <span className="text-[9px] uppercase font-bold tracking-widest text-slate-400 dark:text-slate-500 select-none opacity-0 hover:opacity-100 transition-opacity">
                                        [ Drop Cut-off Line Here ]
                                      </span>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}

                    {orderedHeatRows.length === 0 && (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-slate-500">
                          No competitors currently on the scoring sheet. Add a competitor below.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          ))}

            {/* Interactive Heat Sheet Splitter */}
            {(activeHeat?.splits || []).length < 2 && (
              <div className="p-4 bg-violet-500/[0.03] dark:bg-violet-950/20 border border-violet-500/15 rounded-xl flex flex-col items-center gap-2 select-none animate-fade-in mb-6">
                <div className="text-center">
                  <span className="text-xs font-bold text-violet-500 font-mono uppercase tracking-wider block">Interactive Heat Sheet Splitter</span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Drag this line into a gap between the rows above to split the active heat. On a touch screen, press and hold it first.</span>
                </div>
                <div
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData("text/plain", "active-heat-split");
                  }}
                  className="w-full py-2.5 cursor-grab active:cursor-grabbing group hover:opacity-90 transition-opacity"
                >
                  <div className="flex items-center gap-3">
                    <span className="p-1.5 bg-violet-600 text-white rounded-full shadow-md group-hover:scale-105 transition-transform">
                      <Scissors className="w-4 h-4" />
                    </span>
                    <div className="flex-1 border-t-2 border-dashed border-violet-500 relative">
                      <span className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 px-3 py-1 bg-violet-600 text-white text-[10px] font-mono font-bold uppercase rounded-lg tracking-widest shadow-md">
                        Heat Cut-Off
                      </span>
                    </div>
                    <span className="p-1.5 bg-violet-600 text-white rounded-full shadow-md group-hover:scale-105 transition-transform">
                      <Scissors className="w-4 h-4" />
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Form Section to Add Dancer/Couple */}
            <div className={`p-4 rounded-xl border ${
              isDarkMode ? "bg-slate-950 border-slate-800" : "bg-slate-50 border-slate-200"
            }`}>
              <h3 className="text-xs font-bold font-mono uppercase tracking-wider text-slate-400 mb-3 flex items-center gap-1.5">
                <PlusCircle className="w-4 h-4 text-violet-500" />
                Add Competitor manually to Scoring Sheet
              </h3>
              {activeHeat.role === "Mixed" ? (
                // Add Decoupled Leader/Follower Fields
                <div className="flex flex-col md:flex-row gap-4">
                  {/* Add Leader */}
                  <div className="flex-1 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/20 dark:bg-slate-900/40">
                    <label className="block text-[9px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">Add Leader to Heat</label>
                    <div className="flex gap-2">
                      <select
                        id="add-lead-select"
                        value={addLeadBib}
                        onChange={(e) => setAddLeadBib(e.target.value)}
                        className={`flex-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all ${
                          isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 text-slate-800"
                        }`}
                      >
                        <option value="">— Choose Lead to Add —</option>
                        {activeHeatView
                          .filter(c => activeHeatSides.get(c.bib) === "Lead" && c.checkedIn && !c.scratched && !(activeHeat.couples || []).some(cp => cp.leadBib === c.bib))
                          .map(c => (
                            <option key={c.bib} value={c.bib}>{showSheetBibs ? `#${c.bib} ${c.name}` : c.name}</option>
                          ))}
                      </select>
                      <button
                        type="button"
                        id="add-lead-btn"
                        onClick={async () => {
                          if (!addLeadBib) return;
                          const newCouple = { id: `${addLeadBib}_`, leadBib: addLeadBib, followBib: "" };
                          const couplesList = [...(activeHeat.couples || []), newCouple];
                          const bibsList = [...activeHeat.competitorBibs, newCouple.id];
                          await onUpdateHeat(activeHeat.id, { competitorBibs: bibsList, couples: couplesList, isCustom: true });
                          setAddLeadBib("");
                        }}
                        className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg transition-colors whitespace-nowrap"
                      >
                        Add Leader
                      </button>
                    </div>
                  </div>

                  {/* Add Follower */}
                  <div className="flex-1 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/20 dark:bg-slate-900/40">
                    <label className="block text-[9px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">Add Follower to Heat</label>
                    <div className="flex gap-2">
                      <select
                        id="add-follow-select"
                        value={addFollowBib}
                        onChange={(e) => setAddFollowBib(e.target.value)}
                        className={`flex-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all ${
                          isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 text-slate-800"
                        }`}
                      >
                        <option value="">— Choose Follow to Add —</option>
                        {activeHeatView
                          .filter(c => activeHeatSides.get(c.bib) === "Follow" && c.checkedIn && !c.scratched && !(activeHeat.couples || []).some(cp => cp.followBib === c.bib))
                          .map(c => (
                            <option key={c.bib} value={c.bib}>{showSheetBibs ? `#${c.bib} ${c.name}` : c.name}</option>
                          ))}
                      </select>
                      <button
                        type="button"
                        id="add-follow-btn"
                        onClick={async () => {
                          if (!addFollowBib) return;
                          const couplesList = [...(activeHeat.couples || [])];
                          const emptyFollowIndex = couplesList.findIndex(cp => !cp.followBib);
                          if (emptyFollowIndex !== -1) {
                            couplesList[emptyFollowIndex].followBib = addFollowBib;
                            couplesList[emptyFollowIndex].id = `${couplesList[emptyFollowIndex].leadBib}_${addFollowBib}`;
                          } else {
                            couplesList.push({ id: `_${addFollowBib}`, leadBib: "", followBib: addFollowBib });
                          }
                          const bibsList = couplesList.map(cp => cp.id);
                          await onUpdateHeat(activeHeat.id, { competitorBibs: bibsList, couples: couplesList, isCustom: true });
                          setAddFollowBib("");
                        }}
                        className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg transition-colors whitespace-nowrap"
                      >
                        Add Follower
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                // Add Individual Field
                <div className="flex flex-col sm:flex-row gap-3 items-end">
                  <div className="flex-1">
                    <label className="block text-[9px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">Select Registered Dancer ({activeHeat.division} {activeHeat.role})</label>
                    <select
                      value={addBibSelection}
                      onChange={(e) => setAddBibSelection(e.target.value)}
                      className={`w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 transition-all ${
                        isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 text-slate-800"
                      }`}
                    >
                      <option value="">— Choose Competitor to Add —</option>
                      {activeHeatView
                        .filter(c => activeHeatSides.get(c.bib) === activeHeat.role && c.checkedIn && !c.scratched && !activeHeat.competitorBibs.includes(c.bib))
                        .map(c => (
                          <option key={c.bib} value={c.bib}>#{c.bib} {c.name}</option>
                        ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={async () => {
                      if (!addBibSelection) return;
                      const list = [...activeHeat.competitorBibs, addBibSelection];
                      await onUpdateHeat(activeHeat.id, { competitorBibs: list, isCustom: true });
                      setAddBibSelection("");
                    }}
                    className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold rounded-lg flex items-center gap-1.5 cursor-pointer shadow-md transition-colors h-9"
                  >
                    <Plus className="w-4 h-4" />
                    Add Dancer
                  </button>
                </div>
              )}
            </div>

            {/* Draw mode: followers in bib order, dragged onto leaders above */}
            {isDrawSheet && (
              <div id="draw-followers-box" className={`sticky bottom-4 z-10 p-4 rounded-xl border border-rose-500/30 shadow-lg ${isDarkMode ? "bg-slate-950/95" : "bg-white/95"} backdrop-blur-sm`}>
                <h3 className="text-xs font-bold font-mono uppercase tracking-wider text-rose-500 mb-1 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-rose-500" />
                  Followers ({drawFollowers.length})
                </h3>
                <p className="text-[10px] text-slate-400 mb-3">In bib order. Drag a follower onto a leader's partner slot; dropping on a leader who already has a partner swaps the two followers.</p>
                <div className="flex flex-wrap gap-2">
                  {drawFollowers.map((bib) => {
                    const follow = competitors.find(c => c.bib === bib);
                    const partnerLeadBib = (activeHeat.couples || []).find(c => c.followBib === bib)?.leadBib;
                    return (
                      <div
                        key={bib}
                        id={`draw-follower-${bib}`}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/plain", `${DRAW_FOLLOWER_PREFIX}${bib}`);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => setDrawDropIndex(null)}
                        className="px-2.5 py-1.5 rounded-lg border border-rose-500/30 bg-rose-500/5 text-xs flex items-center gap-2 cursor-grab active:cursor-grabbing select-none hover:bg-rose-500/10 transition-all"
                      >
                        <span className="font-mono bg-rose-500/10 text-rose-500 px-1.5 py-0.5 rounded text-[10px] font-bold">#{bib}</span>
                        <span className="font-semibold">{follow ? follow.name : "Unknown"}</span>
                        <span className="text-[9px] text-slate-400">{partnerLeadBib ? `w/ #${partnerLeadBib}` : "No partner"}</span>
                      </div>
                    );
                  })}
                  {drawFollowers.length === 0 && (
                    <p className="text-[11px] text-slate-400">No followers on this sheet yet. Add them with the form above.</p>
                  )}
                </div>
              </div>
            )}

          </div>
        ) : (
          <p className="text-xs text-slate-400 text-center py-4">Select an active heat to view the scoring sheet.</p>
        )}
          </React.Fragment>
        )}

        {!collapsedCards.scoringSheetEditor && contestEditorTab === "judges" && (
          <div className="space-y-4">
            <p className="text-xs text-slate-400 mb-2 leading-relaxed">
              Every judge configured a scoring role, with the ability to log any of them out (immediately freeing their name for someone else to claim) at any time -- whether or not a heat is currently live.{activeHeat ? " Quota progress and who has and hasn't submitted scores reflect the current Live Contest heat." : " Select an active heat to see live submission and quota progress."}
            </p>

            {judgeStatusRows.length === 0 ? (
              <p className="text-xs text-slate-400 text-center py-4">No judges are currently assigned a scoring role. Configure judges in Scoring Configurations.</p>
            ) : (
              <div className="space-y-3">
                {judgeStatusRows.map((row) => (
                  <div
                    key={row.name}
                    id={`judge-status-row-${row.name.replace(/\s+/g, "-").toLowerCase()}`}
                    className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center gap-3 justify-between transition-all ${
                      isDarkMode ? "bg-slate-950 border-slate-800" : "bg-slate-50 border-slate-200"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${row.isClaimed ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold truncate">{row.name}</span>
                          <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-semibold uppercase tracking-wider font-mono ${
                            row.judgingSide === "Leaders"
                              ? "bg-emerald-500/10 text-emerald-500"
                              : row.judgingSide === "Followers"
                                ? "bg-rose-500/10 text-rose-500"
                                : "bg-violet-500/10 text-violet-400"
                          }`}>
                            Judging: {row.judgingSide}
                          </span>
                          {row.isFinalized && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-500 font-semibold uppercase tracking-wider font-mono">
                              Finalized
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                          {row.isClaimed ? "Logged In" : "Not Logged In"}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-4 flex-wrap justify-end">
                      <div className="text-right">
                        <span className="text-[9px] font-mono uppercase tracking-wider text-slate-400 block">Submitted</span>
                        <span className={`text-xs font-bold font-mono ${
                          !activeHeat ? "text-slate-400" : row.totalCount > 0 && row.scoredCount === row.totalCount ? "text-green-500" : "text-amber-500"
                        }`}>
                          {activeHeat ? `${row.scoredCount} / ${row.totalCount}` : "No active heat"}
                        </span>
                      </div>

                      {activeHeat && settings.judgingStyle === "callback" && (
                        <div className="text-right">
                          <span className={`text-[9px] font-mono uppercase tracking-wider block ${row.isQuotaSatisfied ? "text-green-500" : "text-red-500"}`}>
                            Quota
                          </span>
                          {row.quotaStatuses.map(({ quota, yesCount, altCount, isMet }) => (
                            <span key={quota.side || "all"} className={`text-xs font-bold font-mono block ${isMet ? "text-green-500" : "text-red-500"}`}>
                              {quota.side && row.quotaStatuses.length > 1 ? `${quota.side === "Lead" ? "Leaders" : "Followers"}: ` : ""}
                              Callbacks: {yesCount}/{quota.callbackCount} · Alts: {altCount}/{quota.alternateCount}
                            </span>
                          ))}
                        </div>
                      )}

                      <button
                        type="button"
                        id={`judge-logout-btn-${row.name.replace(/\s+/g, "-").toLowerCase()}`}
                        disabled={!row.isClaimed || loading}
                        onClick={async () => {
                          setLoading(true);
                          try {
                            await onUpdateSettings({
                              claimedJudges: (settings.claimedJudges || []).filter((n) => n !== row.name)
                            });
                          } finally {
                            setLoading(false);
                          }
                        }}
                        className={`px-3 py-1.5 text-xs font-bold rounded-xl border transition-all ${
                          row.isClaimed
                            ? "border-rose-500/30 text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                            : "border-slate-300 dark:border-slate-700 text-slate-400 cursor-not-allowed opacity-50"
                        }`}
                      >
                        Log Out
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

    {/* Live Heat Rankings & Advancement (non-Finals only) */}
    {liveHeat && !liveHeatIsFinals && canCompleteHeat && (
      <div className={`p-6 rounded-2xl border transition-all ${guideRing("todo")} ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
        <h2 className="text-sm font-bold tracking-tight mb-1 flex items-center gap-1.5">
          <Trophy className="w-4 h-4 text-violet-500" />
          Live Heat Rankings
        </h2>
        <p className="text-[11px] text-slate-400 mb-4 leading-relaxed">
          Every judge has submitted and finalized. Ranked highest to lowest below —{" "}
          <span className="text-green-500 font-semibold">green</span> rows made the callback cut,{" "}
          <span className="text-amber-500 font-semibold">amber</span> rows are alternates, and{" "}
          <span className="text-slate-400 font-semibold">grey</span> rows did not pass.
        </p>

        {liveHeatHasChiefScores && (
          <label className="mb-4 flex items-start gap-2 text-[11px] text-slate-400 cursor-pointer select-none">
            <input
              id="live-chief-scores-toggle"
              type="checkbox"
              checked={getContestOptions(settings, liveHeat.id).includeChiefScores !== false}
              onChange={(e) => onUpdateSettings({
                contestOptions: {
                  ...(settings.contestOptions || {}),
                  [liveHeat.id]: { ...getContestOptions(settings, liveHeat.id), includeChiefScores: e.target.checked }
                }
              })}
              className="mt-0.5 cursor-pointer"
            />
            <span>
              <span className="font-semibold text-slate-300">Include {settings.chiefJudgeName || "Chief Judge"}'s Scores</span>
              <span className="block">Judging Both sides, they count only where nobody else scores a side, or to settle a tie. Given one side, they count like any judge and settle ties.</span>
            </span>
          </label>
        )}

        {liveHeatHasDistinctRoles ? (
          <div className="space-y-5">
            <div>
              <p className="text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-2">Leaders</p>
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-[10px] font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                      <th className="p-2 w-14 text-center">Rank</th>
                      <th className="p-2 w-16 text-center">Bib</th>
                      <th className="p-2">Name</th>
                      <th className="p-2 text-right">{(settings.judgingStyle || "raw") === "raw" ? "Avg Score" : "Points"}</th>
                      <th className="p-2 text-right">Cut</th>
                    </tr>
                  </thead>
                  <tbody>{liveHeatRankedLeads.map((r) => renderLiveRankRow(r, liveHeat?.contestType))}</tbody>
                </table>
              </div>
            </div>
            <div>
              <p className="text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-2">Followers</p>
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-[10px] font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                      <th className="p-2 w-14 text-center">Rank</th>
                      <th className="p-2 w-16 text-center">Bib</th>
                      <th className="p-2">Name</th>
                      <th className="p-2 text-right">{(settings.judgingStyle || "raw") === "raw" ? "Avg Score" : "Points"}</th>
                      <th className="p-2 text-right">Cut</th>
                    </tr>
                  </thead>
                  <tbody>{liveHeatRankedFollows.map((r) => renderLiveRankRow(r, liveHeat?.contestType))}</tbody>
                </table>
              </div>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-[10px] font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                  <th className="p-2 w-14 text-center">Rank</th>
                  <th className="p-2 w-16 text-center">Bib</th>
                  <th className="p-2">Name</th>
                  <th className="p-2 text-right">{(settings.judgingStyle || "raw") === "raw" ? "Avg Score" : "Points"}</th>
                  <th className="p-2 text-right">Cut</th>
                </tr>
              </thead>
              <tbody>{liveHeatRankedFlat.map((r) => renderLiveRankRow(r, liveHeat?.contestType))}</tbody>
            </table>
          </div>
        )}

        {nextPhaseOptions.length > 0 && (
          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800">
            <p className="text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-2">Create Next Contest With Finalists</p>
            <div className="flex flex-wrap gap-2">
              {nextPhaseOptions.map((phase) => (
                <button
                  key={phase}
                  type="button"
                  id={`create-next-${phase.replace(/\s+/g, "-").toLowerCase()}-btn`}
                  disabled={createNextPhaseBusy !== null}
                  onClick={() => handleCreateNextContestFromFinalists(phase)}
                  className="px-3 py-2 rounded-xl text-xs font-bold bg-violet-600 hover:bg-violet-700 text-white shadow-md transition-all flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {createNextPhaseBusy === phase ? "Creating..." : `Create ${phase} Heat`}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    )}

    {/* Advance Last Completed Contest -- the "Complete Heat" button already ran
        (so the round above is no longer `liveHeat`), but its finalists haven't
        been carried into a Next Contest yet. */}
    {showAdvanceCompletedCard && lastCompletedResult && (
      <div className={`p-6 rounded-2xl border transition-all ${guideRing("done")} ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
        <button
          type="button"
          id="advance-completed-toggle"
          onClick={() => toggleCard("advanceCompleted")}
          aria-expanded={!collapsedCards.advanceCompleted}
          className="w-full flex items-center justify-between gap-2 cursor-pointer select-none text-left"
        >
          <h2 className="text-sm font-bold tracking-tight flex items-center gap-1.5">
            <Trophy className="w-4 h-4 text-violet-500" />
            Advance Last Completed Contest
          </h2>
          {collapsedCards.advanceCompleted ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronUp className="w-4 h-4 text-slate-400" />}
        </button>
        {!collapsedCards.advanceCompleted && (
        <>
        <p className="mt-1 text-[11px] text-slate-400 mb-4 leading-relaxed">
          <span className="font-semibold text-slate-300">{lastCompletedResult.name}</span> was completed at {lastCompletedResult.timestamp}.{" "}
          <span className="text-green-500 font-semibold">green</span> rows made the callback cut,{" "}
          <span className="text-amber-500 font-semibold">amber</span> rows are alternates, and{" "}
          <span className="text-slate-400 font-semibold">grey</span> rows did not pass.
        </p>

        {lastCompletedIsMixed ? (
          <div className="space-y-5">
            <div>
              <p className="text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-2">Leaders</p>
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-[10px] font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                      <th className="p-2 w-14 text-center">Rank</th>
                      <th className="p-2 w-16 text-center">Bib</th>
                      <th className="p-2">Name</th>
                      <th className="p-2 text-right">{lastCompletedResult.judgingStyle === "callback" ? "Points" : "Avg Score"}</th>
                      <th className="p-2 text-right">Cut</th>
                    </tr>
                  </thead>
                  <tbody>{lastCompletedRankedLeads.map((r) => renderLiveRankRow(r, lastCompletedHeat?.contestType, lastCompletedResult.judgingStyle))}</tbody>
                </table>
              </div>
            </div>
            <div>
              <p className="text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-2">Followers</p>
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-[10px] font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                      <th className="p-2 w-14 text-center">Rank</th>
                      <th className="p-2 w-16 text-center">Bib</th>
                      <th className="p-2">Name</th>
                      <th className="p-2 text-right">{lastCompletedResult.judgingStyle === "callback" ? "Points" : "Avg Score"}</th>
                      <th className="p-2 text-right">Cut</th>
                    </tr>
                  </thead>
                  <tbody>{lastCompletedRankedFollows.map((r) => renderLiveRankRow(r, lastCompletedHeat?.contestType, lastCompletedResult.judgingStyle))}</tbody>
                </table>
              </div>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-[10px] font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                  <th className="p-2 w-14 text-center">Rank</th>
                  <th className="p-2 w-16 text-center">Bib</th>
                  <th className="p-2">Name</th>
                  <th className="p-2 text-right">{lastCompletedResult.judgingStyle === "callback" ? "Points" : "Avg Score"}</th>
                  <th className="p-2 text-right">Cut</th>
                </tr>
              </thead>
              <tbody>{lastCompletedRankedFlat.map((r) => renderLiveRankRow(r, lastCompletedHeat?.contestType, lastCompletedResult.judgingStyle))}</tbody>
            </table>
          </div>
        )}

        {lastCompletedNextPhaseOptions.length > 0 && (
          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800">
            <p className="text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-2">Create Next Contest With Finalists</p>
            <div className="flex flex-wrap gap-2">
              {lastCompletedNextPhaseOptions.map((phase) => (
                <button
                  key={phase}
                  type="button"
                  id={`create-next-completed-${phase.replace(/\s+/g, "-").toLowerCase()}-btn`}
                  disabled={createNextPhaseBusy !== null}
                  onClick={() => handleCreateNextContestFromCompleted(phase)}
                  className="px-3 py-2 rounded-xl text-xs font-bold bg-violet-600 hover:bg-violet-700 text-white shadow-md transition-all flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {createNextPhaseBusy === phase ? "Creating..." : `Create ${phase} Heat`}
                </button>
              ))}
            </div>
          </div>
        )}
        </>
        )}
      </div>
    )}

    {/* Standalone Complete Heat Action Card */}
    <div className={`p-6 rounded-2xl border transition-all ${
      canCompleteHeat 
        ? "bg-green-500/5 border-green-500/20" 
        : "bg-amber-500/5 border-amber-500/20"
    }`}>
      <h2 className="text-sm font-bold tracking-tight mb-2 flex items-center gap-1.5">
        <CheckSquare className={`w-4 h-4 ${canCompleteHeat ? "text-green-500" : "text-amber-500"}`} />
        Complete Contest
      </h2>
      <p className="text-[11px] text-slate-400 mb-4 leading-relaxed">
        Clicking <strong>Complete Contest</strong> sends the finalized judge results to Scoring and advances the live rotation floor. It requires all judge scores to be complete.
      </p>

      {!canCompleteHeat ? (
        <div className="p-3 rounded-xl bg-violet-500/10 border border-violet-500/25 text-violet-600 dark:text-violet-400 text-[10px] font-semibold flex items-start gap-2 mb-3">
          <span>ℹ</span>
          <span>Waiting for all judges to submit their sheets before advancing the floor.</span>
        </div>
      ) : (
        <div className="p-3 rounded-xl bg-green-500/10 border border-green-500/25 text-green-600 dark:text-green-400 text-[10px] font-semibold flex items-start gap-2 mb-3">
          <span>✅</span>
          <span>All systems ready. You can now complete and advance this heat.</span>
        </div>
      )}

      <button
        id="complete-heat-btn"
        type="button"
        disabled={!canCompleteHeat || loading}
        onClick={async () => {
          setLoading(true);
          try {
            const { promotedName } = await completeLiveContest();
            alert(promotedName
              ? `Contest ended & recorded! ${promotedName} is now LIVE with promoted configuration settings.`
              : "Contest ended & recorded! No further heats are queued. Admin panel has been reset.");
          } catch (err) {
            console.error(err);
            alert("Failed to complete heat.");
          } finally {
            setLoading(false);
          }
        }}
        className={`w-full py-2.5 rounded-xl font-bold text-xs shadow-md transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
          canCompleteHeat
            ? "bg-emerald-600 hover:bg-emerald-700 text-white"
            : "bg-slate-300 dark:bg-slate-800 text-slate-600 dark:text-slate-500 cursor-not-allowed opacity-60"
        }`}
      >
        <CheckSquare className="w-4 h-4" />
        Complete Contest
      </button>

      <button
        type="button"
        onClick={() => { window.location.search = "?role=scoring"; }}
        className="w-full mt-2 py-2 rounded-xl font-bold text-[11px] border border-violet-500/30 text-violet-500 hover:bg-violet-500/10 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <ExternalLink className="w-3.5 h-3.5" />
        Go to Scoring
      </button>

      {(liveHeat || settings.queuedHeatId) && (
        <div className="mt-2 flex flex-col sm:flex-row gap-2">
          {liveHeat && (
            <button
              id="delete-live-contest-btn"
              type="button"
              disabled={loading}
              onClick={handleResetLiveContest}
              className="flex-1 py-2 rounded-xl font-bold text-[11px] border border-rose-500/30 text-rose-500 hover:bg-rose-500/10 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Live Contest
            </button>
          )}
          {settings.queuedHeatId && (
            <button
              id="delete-next-contest-btn"
              type="button"
              disabled={loading}
              onClick={handleResetNextContest}
              className="flex-1 py-2 rounded-xl font-bold text-[11px] border border-rose-500/30 text-rose-500 hover:bg-rose-500/10 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Next Contest
            </button>
          )}
        </div>
      )}
    </div>
    </>)}

    {/* System Database Reset (Standalone System Control Card) */}
    <div className={`p-6 rounded-2xl border transition-all ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
      <h2 className="text-sm font-bold tracking-tight mb-2 flex items-center gap-1.5">
        <RefreshCw className="w-4 h-4 text-emerald-500" />
        System Database Control
      </h2>
      <p className="text-[11px] text-slate-400 mb-4 leading-relaxed">
        Clear every contest, score and result to start a new event. Your dancers stay registered.
      </p>
      {!showResetConfirm ? (
        <button
          id="reset-database-btn"
          onClick={() => setShowResetConfirm(true)}
          disabled={loading}
          className="w-full py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-750 dark:text-emerald-400 border border-slate-200 dark:border-slate-700 text-xs font-bold transition-all flex items-center justify-center gap-2 cursor-pointer shadow-xs"
        >
          <RefreshCw className="w-4 h-4 animate-spin-slow" />
          Reset System Database
        </button>
      ) : (
        <div className="space-y-2 p-1 bg-slate-50 dark:bg-slate-900/40 rounded-xl border border-slate-100 dark:border-slate-800">
          <p className="text-[11px] text-amber-500 font-semibold text-center">Are you sure? This will delete all contests, scores and results. Dancers are kept.</p>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleReset}
              disabled={loading}
              className="py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition-all cursor-pointer text-center"
            >
              {loading ? "Resetting..." : "Yes, Reset"}
            </button>
            <button
              onClick={() => setShowResetConfirm(false)}
              disabled={loading}
              className="py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-750 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-xs font-bold transition-all cursor-pointer text-center"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {resetStatus && (
        <div className="mt-2 text-center text-[11px] font-semibold text-emerald-500 dark:text-emerald-400 font-mono animate-pulse">
          {resetStatus}
        </div>
      )}
    </div>

    {/* Quick Simulator & Reset */}
    <div className={`p-6 rounded-2xl border transition-all ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
      <div 
        className="flex items-center justify-between mb-3 cursor-pointer select-none"
        onClick={() => toggleCard("devUtils")}
      >
        <h2 className="text-sm font-bold tracking-tight flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-violet-500" />
          Developer Utilities
        </h2>
        {collapsedCards.devUtils ? (
          <ChevronDown className="w-4 h-4 text-slate-400" />
        ) : (
          <ChevronUp className="w-4 h-4 text-slate-400" />
        )}
      </div>

      {!collapsedCards.devUtils && (
        <div className="space-y-3">
          {/* Overwrites real judges' scores, so it never ships to communities */}
          {import.meta.env.DEV && (
            <>
              <button
                id="simulate-scores-btn"
                onClick={handleSimulate}
                disabled={loading}
                className="w-full py-2.5 rounded-xl bg-violet-600 hover:bg-violet-750 text-white text-xs font-bold shadow transition-all flex items-center justify-center gap-2"
              >
                <Play className="w-4 h-4" />
                Simulate 3 Judges Sheets
              </button>
              <p className="text-[10px] text-slate-400 text-center leading-relaxed">
                Instantly populates realistic scores for Judge A, B, and C in the active heat to immediately view completed results matrices!
              </p>
            </>
          )}

          <button
            id="clear-all-database-btn"
            onClick={handleClearAll}
            disabled={loading}
            className="w-full mt-2 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-sm shadow-red-600/15"
          >
            <Trash2 className="w-4 h-4" />
            Wipe & Clear All Database
          </button>
        </div>
      )}
    </div>
    
    {editingCompetitor && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in">
        <div className={`w-full max-w-md rounded-2xl border p-6 shadow-2xl transition-all ${
          isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 text-slate-800"
        }`}>
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 mb-4">
            <h3 className="text-sm font-bold flex items-center gap-1.5 font-mono">
              <Edit className="w-4 h-4 text-violet-500" />
              EDIT COMPETITOR PROFILE
            </h3>
            <button
              onClick={() => setEditingCompetitor(null)}
              className="p-1 hover:bg-slate-150 dark:hover:bg-slate-800 rounded-lg transition-colors"
            >
              <X className="w-4 h-4 text-slate-400 hover:text-slate-200" />
            </button>
          </div>

          {editError && (
            <div className="mb-4 p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs font-medium font-mono">
              {editError}
            </div>
          )}

          <div className="space-y-4 text-xs">
            {/* Bib and Name */}
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-1">
                <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400 mb-1">Bib #</label>
                <input
                  type="text"
                  value={editBib}
                  onChange={(e) => setEditBib(e.target.value)}
                  className={`w-full px-2.5 py-1.5 rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 font-mono font-bold ${
                    isDarkMode ? "bg-slate-950 border-slate-850 text-violet-400" : "bg-slate-50 border-slate-200 text-violet-600"
                  }`}
                />
              </div>
              <div className="col-span-2">
                <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400 mb-1">Dancer Name</label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className={`w-full px-2.5 py-1.5 rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 font-medium ${
                    isDarkMode ? "bg-slate-950 border-slate-850 text-slate-100" : "bg-slate-50 border-slate-200 text-slate-800"
                  }`}
                />
              </div>
            </div>

            {/* Email */}
            <div>
              <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400 mb-1">Email Address</label>
              <input
                type="email"
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
                className={`w-full px-2.5 py-1.5 rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 font-medium ${
                  isDarkMode ? "bg-slate-950 border-slate-850 text-slate-100" : "bg-slate-50 border-slate-200 text-slate-800"
                }`}
              />
            </div>

            {/* Division and Role */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400 mb-1">Jack &amp; Jill Division</label>
                <select
                  value={editDivision}
                  onChange={(e) => setEditDivision(e.target.value)}
                  className={`w-full px-2.5 py-1.5 rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 font-semibold ${
                    isDarkMode ? "bg-slate-950 border-slate-850 text-slate-100" : "bg-slate-50 border-slate-200 text-slate-800"
                  }`}
                >
                  <option value="Newcomer">Newcomer</option>
                  <option value="Novice">Novice</option>
                  <option value="Intermediate">Intermediate</option>
                  <option value="Advance">Advance</option>
                  <option value="All-Star">All-Star</option>
                  <option value="Pro">Pro</option>
                  <option value="Open">Open</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400 mb-1">Jack &amp; Jill Role</label>
                <select
                  value={editRole}
                  onChange={(e) => setEditRole(e.target.value as "Lead" | "Follow")}
                  className={`w-full px-2.5 py-1.5 rounded-lg border focus:outline-none focus:ring-1 focus:ring-violet-500 font-semibold ${
                    isDarkMode ? "bg-slate-950 border-slate-850 text-slate-100" : "bg-slate-50 border-slate-200 text-slate-800"
                  }`}
                >
                  <option value="Lead">Leader (Lead)</option>
                  <option value="Follow">Follower (Follow)</option>
                </select>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-200 dark:border-slate-850">
              <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400 mb-2">More Contest Entries</label>
              <ContestEntryInputs
                value={editEntryFields}
                onChange={setEditEntryFields}
                isDarkMode={isDarkMode}
                mainDivision={editDivision}
                mainRole={editRole}
              />
            </div>

            {/* Status checkboxes */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-850 space-y-3">
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editCheckedIn}
                  onChange={(e) => setEditCheckedIn(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 dark:border-slate-700 text-violet-600 focus:ring-violet-500"
                />
                <div>
                  <span className="font-semibold text-xs">Mark as Checked In</span>
                  <p className="text-[10px] text-slate-400">Checked in for this contest only</p>
                </div>
              </label>

              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editScratched}
                  onChange={(e) => setEditScratched(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 dark:border-slate-700 text-rose-600 focus:ring-rose-500"
                />
                <div>
                  <span className="font-semibold text-xs text-rose-500">Scratch Competitor</span>
                  <p className="text-[10px] text-slate-400">Scratched from this contest only; other contests are unaffected</p>
                </div>
              </label>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 mt-6 border-t border-slate-200 dark:border-slate-800 pt-4">
            <button
              onClick={() => setEditingCompetitor(null)}
              className="px-3.5 py-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl font-bold uppercase tracking-wider text-[10px] text-slate-400 hover:text-slate-200 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleSaveEdit}
              disabled={isSavingEdit}
              className="px-4 py-2 bg-violet-600 hover:bg-violet-750 disabled:opacity-50 text-white rounded-xl font-bold uppercase tracking-wider text-[10px] transition-all shadow-md flex items-center gap-1.5"
            >
              {isSavingEdit ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </div>
      </div>
    )}
</div>
</React.Fragment>
  );
}
