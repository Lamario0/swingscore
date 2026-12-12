import React, { useState, useEffect } from "react";
import { Award, Check, Save, User, Clock, AlertTriangle, ChevronUp, ChevronDown, RefreshCw, Lock, Unlock } from "lucide-react";
import { Competitor, Heat, ScoreRecord, JudgingStyle, CallbackValue, AppSettings } from "../types";
import { checkSheetQuota, getJudgeHeatCompetitors, getSheetQuotas } from "../utils/calculations";
import { getDisplayBib, projectCompetitorsForHeat, showsBibs } from "../utils/partners";
import { isBracketHeat } from "../utils/tournament";
import { apiRequest } from "../utils/api";
import BracketView from "./tournament/BracketView";

interface JudgePortalProps {
  competitors: Competitor[];
  heats: Heat[];
  scores: ScoreRecord[];
  activeHeatId: string | null;
  judgingStyle: JudgingStyle;
  judgeId: string;
  onSaveScore: (scoreData: {
    judgeId: string;
    heatId: string;
    competitorBib: string;
    score: number;
    isCallback: CallbackValue;
  }) => Promise<void>;
  isDarkMode: boolean;
  onRefresh: () => Promise<void>;
  settings: AppSettings;
  onSelectJudge?: (id: string) => void;
  onClaimJudge: (name: string) => Promise<void>;
  onReleaseJudge: (name: string) => Promise<void>;
  onFinalizeSheet: (key: string, name: string) => Promise<void>;
  // Unlocks a finalized sheet so the judge can change it.
  onReopenSheet: (key: string) => Promise<void>;
  // The judge name (if any) that THIS browser has already claimed, so it can
  // still re-select that same name after a logout or refresh even though the
  // name is otherwise locked out for everyone else.
  myClaimedJudge?: string;
}

export default function JudgePortal({
  competitors,
  heats,
  scores,
  activeHeatId,
  judgingStyle,
  judgeId,
  onSaveScore,
  isDarkMode,
  onRefresh,
  settings,
  onSelectJudge,
  onClaimJudge,
  onReleaseJudge,
  onFinalizeSheet,
  onReopenSheet,
  myClaimedJudge,
}: JudgePortalProps) {
  const [claimError, setClaimError] = useState("");
  const [bracketBusy, setBracketBusy] = useState<string | null>(null);
  const [bracketError, setBracketError] = useState("");
  const [localScores, setLocalScores] = useState<{ [bib: string]: number }>({});
  const [localCallbacks, setLocalCallbacks] = useState<{ [bib: string]: CallbackValue }>({});
  const [localRawScores, setLocalRawScores] = useState<{ [bib: string]: string }>({});
  const [savedStatus, setSavedStatus] = useState<{ [bib: string]: "idle" | "saving" | "saved" | "error" }>({});
  const [syncing, setSyncing] = useState(false);
  // What the judge is typing into a score box, saved once they leave the box.
  const [scoreDrafts, setScoreDrafts] = useState<{ [bib: string]: string }>({});
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [isReopening, setIsReopening] = useState(false);
  const [finalizeError, setFinalizeError] = useState("");
  const isSheetFinalized =!!(activeHeatId && settings.finalizedSheets?.includes(`${activeHeatId}:${judgeId}`));

  // Name selection dropdown states
  const [tempSelectedJudge, setTempSelectedJudge] = useState(judgeId || "");

  // Pull down to refresh implementation
  const [pullProgress, setPullProgress] = useState(0);
  const [isPulling, setIsPulling] = useState(false);
  const startYRef = React.useRef(0);
  // Tracks the last heat/judge/style/role context this component initialized local
  // state for, so the sync effect below can tell "the judge (or someone) opened a
  // genuinely different heat/session" apart from "the scores array just changed
  // because a save (possibly this judge's own) round-tripped." Only the former should
  // ever wipe local input state -- see the merge-not-overwrite fix a few lines down.
  const lastJudgeContextRef = React.useRef<string>("");

  // A finger covers the slider's thumb, so the score floats above it mid-drag.
  // The release can land anywhere on the page, so it's watched for there.
  const [draggingBib, setDraggingBib] = useState<string | null>(null);
  useEffect(() => {
    if (!draggingBib) return;
    const stopDragging = () => setDraggingBib(null);
    window.addEventListener("pointerup", stopDragging);
    window.addEventListener("pointercancel", stopDragging);
    return () => {
      window.removeEventListener("pointerup", stopDragging);
      window.removeEventListener("pointercancel", stopDragging);
    };
  }, [draggingBib]);

  useEffect(() => {
    setTempSelectedJudge(judgeId || "");
  }, [judgeId]);

  React.useEffect(() => {
    const handleTouchStart = (e: TouchEvent) => {
      if (window.scrollY === 0) {
        startYRef.current = e.touches[0].clientY;
        setIsPulling(true);
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!isPulling) return;
      const currentY = e.touches[0].clientY;
      const diff = currentY - startYRef.current;
      if (diff > 0) {
        const progress = Math.min(diff / 120, 1);
        setPullProgress(progress);
        if (diff > 10 && e.cancelable) {
          e.preventDefault();
        }
      }
    };

    const handleTouchEnd = async () => {
      if (isPulling) {
        setIsPulling(false);
        if (pullProgress >= 1) {
          setSyncing(true);
          try {
            await onRefresh();
          } finally {
            setTimeout(() => setSyncing(false), 500);
          }
        }
        setPullProgress(0);
      }
    };

    window.addEventListener("touchstart", handleTouchStart, { passive: false });
    window.addEventListener("touchmove", handleTouchMove, { passive: false });
    window.addEventListener("touchend", handleTouchEnd);

    return () => {
      window.removeEventListener("touchstart", handleTouchStart);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("touchend", handleTouchEnd);
    };
  }, [isPulling, pullProgress, onRefresh]);

  const defaultNames = ["Judge A", "Judge B", "Judge C", "Judge D", "Judge E"];
  const defaultRoles = ["None", "None", "None", "None", "None"];
  const names = settings.judgeNames || defaultNames;
  const roles = settings.judgeRoles || defaultRoles;
  const chiefName = settings.chiefJudgeName || "Chief Judge";
  const chiefRole = settings.chiefJudgeRole || "Both";

  const enabledJudges = names
    .map((name, idx) => ({ name, role: roles[idx] || "Finals" }))
    .filter((j) => j.role !== "None");

  const isChiefEnabled = chiefRole !== "None";

  // A name is available to pick if nobody has claimed it yet, OR this browser is
  // the one that claimed it (so the rightful judge can always get back in).
  const claimedJudges = settings.claimedJudges || [];
  const isNameClaimedByOther = (name: string) => claimedJudges.includes(name) && name !== myClaimedJudge;

  // Check if current judgeId is enabled and in active list
  const isCurrentJudgeEnabled = !!judgeId && ((judgeId === chiefName && isChiefEnabled) || 
    enabledJudges.some(j => j.name === judgeId));

  // Get active judge role
  let judgeRole: "Leaders" | "Followers" | "Finals" | "Both" | "None" = "None";
  if (judgeId === chiefName) {
    judgeRole = chiefRole;
  } else {
    const idx = names.indexOf(judgeId);
    if (idx !== -1) {
      judgeRole = roles[idx] as "Leaders" | "Followers" | "Finals" | "None";
    }
  }

  // A plain-language statement of what this judge is scoring, shown prominently
  // on the sheet itself so there's no ambiguity about which competitors they're
  // responsible for.
  const judgeRoleDescription: string =
    judgeRole === "Both" ? "Judging Leaders & Followers (Both Sides)"
    : judgeRole === "Leaders" ? "Judging Leaders Only"
    : judgeRole === "Followers" ? "Judging Followers Only"
    : judgeRole === "Finals" ? "Judging Finals (Couples)"
    : "No Role Assigned";

  const activeHeat = heats.find((h) => h.id === activeHeatId);
  // Tournaments are judged as couples in every round, by the Finals panel.
  const isHeatFinals = activeHeat ? (activeHeat.heatType === "Finals" || activeHeat.name.includes("Finals") || activeHeat.contestType === "Tournament") : false;
  // Routines show their running order where other sheets show a bib.
  const showBibs = showsBibs(activeHeat?.contestType);

  // Shared with AdminPanel's Judges tab so a judge's own sheet always lines up
  // with what the admin's live "who has/hasn't submitted" view expects of them.
  const heatCompetitors = activeHeat
    ? getJudgeHeatCompetitors(activeHeat, competitors, judgeRole)
    : [];
  // The Chief Judge scores both sides of a Leaders+Followers round on one
  // sheet, so quotas and rankings on the sheet are worked out side by side.
  const sheetQuotas = activeHeat ? getSheetQuotas(activeHeat, heatCompetitors, settings) : [];
  const getSideQuota = (bib: string) =>
    sheetQuotas.find((quota) => quota.competitors.some((c) => c.bib === bib)) ||
    { side: null, competitors: heatCompetitors, callbackCount: 0, alternateCount: 0 };
  // Each dancer's entry for this heat's contest+division (division and role).
  const heatRoster = activeHeat ? projectCompetitorsForHeat(competitors, activeHeat) : competitors;

  // Same shared row-position split model as AdminPanel/CoordinatorCheckIn: a stored split
  // value is a local index within each role's own ordered subset, applied identically to
  // leaders and followers. Returns which sub-heat (1, 2, or 3) a competitor falls into.
  const getSplitBucket = (bib: string, role: string): number => {
    if (!activeHeat) return 1;
    const sortedSplits = [...(activeHeat.splits || [])].sort((a, b) => a - b);
    if (sortedSplits.length === 0) return 1;
    const roleBibs = activeHeat.competitorBibs.filter(b => {
      const comp = heatRoster.find(cc => cc.bib === b);
      return (comp?.role || "Lead") === (role || "Lead");
    });
    const roleSpecificIndex = roleBibs.indexOf(bib);
    if (roleSpecificIndex === -1) return 1;
    let bucket = 1;
    for (const s of sortedSplits) {
      if (roleSpecificIndex >= s) bucket++;
    }
    return bucket;
  };

  let isAssignedToThisHeat = true;
  let notAssignedMessage = "";

  if (activeHeat) {
    if (isHeatFinals) {
      if (judgeRole !== "Finals" && judgeRole !== "Both") {
        isAssignedToThisHeat = false;
        notAssignedMessage = `Your assigned role is "${judgeRole}", but this is a Finals heat (which is only judged by Finals or Chief judges).`;
      }
    } else {
      if (judgeRole === "Finals") {
        isAssignedToThisHeat = false;
        notAssignedMessage = `Your assigned role is "Finals", but this is a ${activeHeat.heatType || (activeHeat.name.includes("Finals") ? "Finals" : "Prelim")} heat. Please wait for a Finals heat to be activated.`;
      } else if (judgeRole === "Leaders" && activeHeat.role === "Follow") {
        isAssignedToThisHeat = false;
        notAssignedMessage = `Your assigned role is "Leaders", but this heat is for Followers.`;
      } else if (judgeRole === "Followers" && activeHeat.role === "Lead") {
        isAssignedToThisHeat = false;
        notAssignedMessage = `Your assigned role is "Followers", but this heat is for Leaders.`;
      }
    }
  }

  // Serialize only the scores relevant to this judge and this heat to prevent infinite re-renders.
  // This primitive string will only change when actual database scores for this judge/heat change.
  const relevantScoresKey = JSON.stringify(
    scores
      .filter((s) => s.judgeId === judgeId && s.heatId === activeHeatId)
      .map((s) => `${s.competitorBib}:${s.score}:${s.isCallback}`)
      .sort()
  );

  // Serialize competitor list for this heat to safely track changes
  const competitorBibsKey = activeHeat ? activeHeat.competitorBibs.join(",") : "";

  // Initialize local states when active heat or scores update.
  //
  // IMPORTANT: relevantScoresKey/competitorBibsKey change on every poll that reflects a
  // score save -- including this judge's OWN save, since triggerSave posts the score and
  // then the app refetches state. If this effect unconditionally reinitialized every
  // bib's local score/callback/raw-score/status from server data on every such change, it
  // would stomp any in-progress, not-yet-saved edit on a DIFFERENT row the instant any one
  // row's save round-tripped -- a real "the judge's sheet refreshes / my input vanished"
  // bug, and a violation of "never change a judge's inputs." So: only fully reinitialize
  // when the judge actually switched to a different heat/judge/judging-style/role (a real
  // context switch); otherwise, merge in defaults for any bib we haven't seen yet without
  // touching bibs whose local state already exists.
  useEffect(() => {
    if (!activeHeat) return;

    const contextKey = `${activeHeatId}::${judgeId}::${judgingStyle}::${judgeRole}`;
    const isNewContext = contextKey !== lastJudgeContextRef.current;
    lastJudgeContextRef.current = contextKey;

    const buildExisting = (bib: string) =>
      scores.find((s) => s.judgeId === judgeId && s.heatId === activeHeat.id && s.competitorBib === bib);

    setLocalScores((prev) => {
      const next = isNewContext ? {} : { ...prev };
      heatCompetitors.forEach((c) => {
        if (isNewContext || !(c.bib in next)) {
          const existing = buildExisting(c.bib);
          next[c.bib] = existing ? existing.score : 0;
        }
      });
      return next;
    });
    setLocalCallbacks((prev) => {
      const next = isNewContext ? {} : { ...prev };
      heatCompetitors.forEach((c) => {
        if (isNewContext || !(c.bib in next)) {
          const existing = buildExisting(c.bib);
          next[c.bib] = existing ? existing.isCallback : "No";
        }
      });
      return next;
    });
    setLocalRawScores((prev) => {
      const next = isNewContext ? {} : { ...prev };
      heatCompetitors.forEach((c) => {
        if (isNewContext || !(c.bib in next)) {
          const existing = buildExisting(c.bib);
          next[c.bib] = (judgingStyle === "placement" && existing && existing.isCallback !== "No") ? existing.isCallback : "";
        }
      });
      return next;
    });
    setSavedStatus((prev) => {
      const next = isNewContext ? {} : { ...prev };
      heatCompetitors.forEach((c) => {
        if (isNewContext || !(c.bib in next)) {
          next[c.bib] = "idle";
        }
      });
      return next;
    });
  }, [activeHeatId, judgeId, judgingStyle, relevantScoresKey, competitorBibsKey, judgeRole]);

  // Identity Select Screen
  if (!judgeId || !isCurrentJudgeEnabled) {
    return (
      <div className="max-w-md w-full mx-auto my-12 animate-fade-in">
        <div className={`p-8 rounded-3xl border transition-all ${
          isDarkMode 
            ? "bg-slate-900 border-slate-800 text-slate-100 shadow-2xl" 
            : "bg-white border-slate-200 text-slate-800 shadow-xl"
        }`}>
          <div className="flex flex-col items-center text-center">
            <div className="p-4 rounded-2xl mb-4 border border-violet-500/20 text-violet-500 bg-violet-500/5">
              <User className="w-10 h-10" />
            </div>

            <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-violet-400 bg-violet-500/10 px-2.5 py-1 rounded">
              Adjudicator Verification
            </span>

            <h2 className="text-2xl font-bold tracking-tight mt-4 text-slate-900 dark:text-slate-100 font-sans">
              Select Your Name
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
              Please choose your assigned judge profile to enter the secure real-time WCS scoring console.
            </p>
          </div>

          <div className="mt-6 space-y-4">
            <div>
              <label className="block text-xs font-mono font-bold text-slate-400 uppercase tracking-wider mb-2">
                Judge Profile
              </label>
              <select
                id="judge-identity-select"
                value={tempSelectedJudge}
                onChange={(e) => setTempSelectedJudge(e.target.value)}
                className={`w-full text-sm px-4 py-3 rounded-xl border focus:outline-none focus:ring-1 focus:ring-violet-500 font-sans transition-all cursor-pointer ${
                  isDarkMode
                    ? "bg-slate-800 border-slate-700 text-slate-100"
                    : "bg-slate-50 border-slate-200 text-slate-800"
                }`}
              >
                <option value="">Choose your profile...</option>
                {enabledJudges.map((j) => {
                  const takenByOther = isNameClaimedByOther(j.name);
                  return (
                    <option key={j.name} value={j.name} disabled={takenByOther}>
                      {j.name} ({j.role}){takenByOther ? " — Already Claimed" : ""}
                    </option>
                  );
                })}
                {isChiefEnabled && (() => {
                  const takenByOther = isNameClaimedByOther(chiefName);
                  return (
                    <option value={chiefName} disabled={takenByOther}>
                      {chiefName} (Chief / {chiefRole}){takenByOther ? " — Already Claimed" : ""}
                    </option>
                  );
                })()}
              </select>
            </div>

            <button
              id="enter-scoring-console-btn"
              disabled={!tempSelectedJudge || isNameClaimedByOther(tempSelectedJudge)}
              onClick={async () => {
                if (!tempSelectedJudge || isNameClaimedByOther(tempSelectedJudge)) return;
                try {
                  setClaimError("");
                  await onClaimJudge(tempSelectedJudge);
                  if (onSelectJudge) {
                    onSelectJudge(tempSelectedJudge);
                  }
                } catch (err: any) {
                  setClaimError(err.message);
                }
              }}
              className={`w-full py-3 rounded-xl font-semibold text-xs tracking-wide uppercase transition-all ${
                tempSelectedJudge && !isNameClaimedByOther(tempSelectedJudge)
                  ? "bg-violet-600 hover:bg-violet-500 text-white shadow-lg shadow-violet-500/20 cursor-pointer"
                  : "bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700/50"
              }`}
            >
              Enter Scoring Console
            </button>
            {claimError && <p className="text-[11px] text-rose-500 text-center font-semibold">{claimError}</p>}
          </div>
        </div>
      </div>
    );
  }

  if (settings.judgingEnabled === false) {
    return (
      <div className="space-y-6 animate-fade-in">
        <div className={`p-4 rounded-2xl border flex justify-between items-center transition-all ${
          isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-100 shadow-sm"
        }`}>
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" />
            <span className="text-xs font-mono font-bold text-slate-300">
              Logged in as: <strong className="text-violet-400">{judgeId}</strong> ({judgeRoleDescription})
            </span>
          </div>
          <button
            onClick={async () => {
              if (judgeId) {
                await onReleaseJudge(judgeId);
              }
              if (onSelectJudge) onSelectJudge("");
            }}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold transition-all"
          >
            Switch Judge
          </button>
        </div>

        <div className="max-w-md w-full mx-auto my-12 animate-fade-in">
          <div className={`p-8 rounded-3xl border text-center transition-all ${
            isDarkMode 
              ? "bg-slate-900 border-slate-800 text-slate-100 shadow-2xl" 
              : "bg-white border-slate-200 text-slate-800 shadow-xl"
          }`}>
            <div className="p-4 rounded-2xl mb-4 border border-rose-500/25 text-rose-500 bg-rose-500/5 inline-block">
              <AlertTriangle className="w-10 h-10 animate-pulse" />
            </div>
            
            <h2 className="text-xl font-bold tracking-tight mt-2 text-slate-900 dark:text-slate-100 font-sans">Live Judging Suspended</h2>
            <p className="text-xs text-slate-400 mt-2 leading-relaxed">
              The live judging console for <strong>{judgeId}</strong> has been suspended by the event administrators. Score card entries and callback updates are frozen.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const handleScoreChange = async (bib: string, newScore: number) => {
    // Bound check
    let scoreVal = Number(newScore);
    if (judgingStyle === "raw") {
      if (scoreVal < 0) scoreVal = 0;
      if (scoreVal > 100) scoreVal = 100;
      scoreVal = Number(scoreVal.toFixed(2)); // Standard scores (allowing decimals)
    }

    const tempScores = { ...localScores, [bib]: scoreVal };

    // Auto-calculate callbacks in raw mode
    const nextCallbacks = { ...localCallbacks };
    if (judgingStyle === "raw") {
      sheetQuotas.forEach(({ competitors: sideCompetitors, callbackCount, alternateCount }) => {
        const scored = [...sideCompetitors]
          .map(c => ({ bib: c.bib, score: tempScores[c.bib] || 0 }))
          .sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            return a.bib.localeCompare(b.bib, undefined, { numeric: true });
          });

        scored.forEach((item, index) => {
          let cbStatus: CallbackValue = "No";
          if (item.score > 0) {
            if (index < callbackCount) {
              cbStatus = "Yes";
            } else if (index < callbackCount + alternateCount) {
              const altIndex = index - callbackCount;
              if (altIndex === 0) cbStatus = "Alt 1";
              else if (altIndex === 1) cbStatus = "Alt 2";
              else if (altIndex === 2) cbStatus = "Alt 3";
              else cbStatus = "Alt 1";
            }
          }
          nextCallbacks[item.bib] = cbStatus;
        });
      });
      setLocalCallbacks(nextCallbacks);
    }

    setLocalScores(tempScores);

    // Save the changed competitor's score and computed callback status
    const currentCB = judgingStyle === "raw" ? nextCallbacks[bib] : (localCallbacks[bib] || "No");
    await triggerSave(bib, scoreVal, currentCB);

    // Also trigger save for other competitors whose Callback Status might have shifted in raw mode
    if (judgingStyle === "raw") {
      for (const item of heatCompetitors) {
        if (item.bib !== bib) {
          const oldCB = localCallbacks[item.bib];
          const newCB = nextCallbacks[item.bib];
          if (oldCB !== newCB) {
            await triggerSave(item.bib, tempScores[item.bib] || 0, newCB);
          }
        }
      }
    }
  };

  const commitScoreDraft = (bib: string) => {
    const draft = scoreDrafts[bib];
    if (draft === undefined) return;
    setScoreDrafts((prev) => {
      const { [bib]: _, ...rest } = prev;
      return rest;
    });
    const value = parseFloat(draft);
    if (!isNaN(value) && value !== (localScores[bib] || 0)) handleScoreChange(bib, value);
  };

  const decreaseScore = async (bib: string, currentScore: number) => {
    let scoreVal = currentScore - 0.25;
    if (scoreVal < 0) scoreVal = 0;
    scoreVal = Math.round(scoreVal * 100) / 100;
    await handleScoreChange(bib, scoreVal);
  };

  const increaseScore = async (bib: string, currentScore: number) => {
    let scoreVal = currentScore + 0.25;
    if (scoreVal > 100) scoreVal = 100;
    scoreVal = Math.round(scoreVal * 100) / 100;
    await handleScoreChange(bib, scoreVal);
  };

  const handleRawScoreChangeLocal = async (bib: string, val: string) => {
    // 1. Change commas to decimals
    let filteredVal = val.replace(/,/g, ".");

    // 2. Only allow numbers and a single decimal point.
    // If anything other than digits and '.' is entered, OR if there's more than one '.', clear the field.
    const isValidChar = /^[0-9.]*$/.test(filteredVal);
    const decimalCount = (filteredVal.match(/\./g) || []).length;
    if (!isValidChar || decimalCount > 1) {
      filteredVal = "";
    }

    const updatedRawScores = { ...localRawScores, [bib]: filteredVal };
    setLocalRawScores(updatedRawScores);

    // Auto calculate suggested placements for finalists who have raw scores entered
    const competitorsWithRaw = heatCompetitors
      .map(comp => {
        const rawStr = updatedRawScores[comp.bib] || "";
        const scoreVal = parseFloat(rawStr);
        return {
          bib: comp.bib,
          rawScore: isNaN(scoreVal) ? -1 : scoreVal
        };
      })
      .filter(item => item.rawScore >= 0);

    // Sort descending by raw score
    competitorsWithRaw.sort((a, b) => b.rawScore - a.rawScore);

    const newPlacements = { ...localScores };
    competitorsWithRaw.forEach((item, idx) => {
      newPlacements[item.bib] = idx + 1;
    });

    setLocalScores(newPlacements);

    // Save current competitor's placement and the raw score (stored inside the isCallback field as string)
    const currentPlacement = newPlacements[bib] || 0;
    await triggerSave(bib, currentPlacement, filteredVal as any);

    // Also trigger save for other competitors whose suggested placement shifted
    for (const item of competitorsWithRaw) {
      if (item.bib !== bib) {
        const oldPlacement = localScores[item.bib] || 0;
        const newPlacement = newPlacements[item.bib] || 0;
        if (oldPlacement !== newPlacement) {
          await triggerSave(item.bib, newPlacement, updatedRawScores[item.bib] as any);
        }
      }
    }
  };

  const handlePlacementDropdownChange = async (bib: string, rankVal: number) => {
    setLocalScores((prev) => ({ ...prev, [bib]: rankVal }));
    const rawVal = localRawScores[bib] || "";
    await triggerSave(bib, rankVal, rawVal as any);
  };

  const getOrdinalSuffix = (num: number) => {
    const j = num % 10, k = num % 100;
    if (j === 1 && k !== 11) {
      return "st";
    }
    if (j === 2 && k !== 12) {
      return "nd";
    }
    if (j === 3 && k !== 13) {
      return "rd";
    }
    return "th";
  };

  const getRawPlacement = (bib: string) => {
    const currentScore = localScores[bib] || 0;
    if (currentScore === 0) return "—";

    const scored = getSideQuota(bib).competitors
      .map(c => ({ bib: c.bib, score: localScores[c.bib] || 0 }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score);

    let rank = 1;
    for (let i = 0; i < scored.length; i++) {
      if (scored[i].score > currentScore) {
        rank++;
      }
    }
    return `${rank}${getOrdinalSuffix(rank)} / ${scored.length}`;
  };

  const getRawRankStatus = (bib: string) => {
    const currentScore = localScores[bib] || 0;
    // Untouched: the lowest score, so a No.
    if (currentScore === 0) return "No";

    const { competitors: sideCompetitors, callbackCount, alternateCount } = getSideQuota(bib);
    const scored = [...sideCompetitors]
      .map(c => ({ bib: c.bib, score: localScores[c.bib] || 0 }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.bib.localeCompare(b.bib, undefined, { numeric: true });
      });

    const index = scored.findIndex(item => item.bib === bib);
    if (index === -1) return "—";

    if (index < callbackCount) {
      return "Yes";
    } else if (index < callbackCount + alternateCount) {
      const altIdx = index - callbackCount + 1;
      return `Alt ${altIdx}`;
    } else {
      return "No";
    }
  };

  const getCallbackPlacement = (bib: string) => {
    const cbWeights: Record<CallbackValue, number> = {
      "Yes": 4,
      "Alt 1": 3,
      "Alt 2": 2,
      "Alt 3": 1,
      "No": 0
    };

    const currentWeight = cbWeights[localCallbacks[bib] || "No"];

    const list = getSideQuota(bib).competitors.map(c => ({
      bib: c.bib,
      weight: cbWeights[localCallbacks[c.bib] || "No"]
    }));

    let rank = 1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].weight > currentWeight) {
        rank++;
      }
    }
    return `${rank}${getOrdinalSuffix(rank)} / ${list.length}`;
  };

  const handleCallbackChange = async (bib: string, cbVal: CallbackValue) => {
    // A judge's existing selections are never altered as a side effect of this change.
    // If this creates a conflict (e.g. two competitors both marked "Alt 1"), that conflict
    // is surfaced to the judge (red quota + inline indicators) rather than silently resolved.
    setLocalCallbacks((prev) => ({ ...prev, [bib]: cbVal }));
    await triggerSave(bib, localScores[bib] || 0, cbVal);
  };

  // Returns the other competitors in this heat who currently share the same Alt N
  // slot as `bib` — used to flag callback conflicts inline without ever mutating
  // any judge's stored selection.
  const getAltConflicts = (bib: string): Competitor[] => {
    const val = localCallbacks[bib];
    if (!val || val === "Yes" || val === "No") return [];
    return getSideQuota(bib).competitors.filter((c) => c.bib !== bib && localCallbacks[c.bib] === val);
  };

  const triggerSave = async (bib: string, scoreVal: number, cbVal: CallbackValue) => {
    if (!activeHeat) return;
    setSavedStatus((prev) => ({ ...prev, [bib]: "saving" }));

    try {
      await onSaveScore({
        judgeId,
        heatId: activeHeat.id,
        competitorBib: bib,
        score: scoreVal,
        isCallback: cbVal
      });
      setSavedStatus((prev) => ({ ...prev, [bib]: "saved" }));
      setTimeout(() => {
        setSavedStatus((prev) => ({ ...prev, [bib]: "idle" }));
      }, 1500);
    } catch (err) {
      console.error("Autosave score failed", err);
      setSavedStatus((prev) => ({ ...prev, [bib]: "error" }));
    }
  };

  // Reorder for Placement (swapping rank)
  const handleMoveRank = async (bib: string, direction: "up" | "down") => {
    if (judgingStyle !== "placement" || !activeHeat) return;

    // Get list of current heat competitor bibs ordered by current local placements
    // Competitors with 0 placement are placed at the bottom
    const sortedCompetitors = [...heatCompetitors].sort((a, b) => {
      const pA = localScores[a.bib] || 999;
      const pB = localScores[b.bib] || 999;
      return pA - pB;
    });

    const index = sortedCompetitors.findIndex((c) => c.bib === bib);
    if (index === -1) return;

    let targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= sortedCompetitors.length) return;

    const currentComp = sortedCompetitors[index];
    const swapComp = sortedCompetitors[targetIndex];

    // Swap their ranks (1-indexed ranks based on their indices)
    const currentRank = index + 1;
    const newRank = targetIndex + 1;

    // Update state and trigger save for both
    setLocalScores((prev) => ({
      ...prev,
      [currentComp.bib]: newRank,
      [swapComp.bib]: currentRank
    }));

    await Promise.all([
      triggerSave(currentComp.bib, newRank, localCallbacks[currentComp.bib] || "No"),
      triggerSave(swapComp.bib, currentRank, localCallbacks[swapComp.bib] || "No")
    ]);
  };

  // Initialize placements if they are 0
  const handleInitializePlacements = async () => {
    if (!activeHeat) return;
    const updatedScores = { ...localScores };

    // Simply assign sequential ranks 1 to N
    for (let i = 0; i < heatCompetitors.length; i++) {
      const bib = heatCompetitors[i].bib;
      const rank = i + 1;
      updatedScores[bib] = rank;
      await triggerSave(bib, rank, localCallbacks[bib] || "No");
    }
    setLocalScores(updatedScores);
  };

  const handleManualRefresh = async () => {
    setSyncing(true);
    try {
      await onRefresh();
    } finally {
      setTimeout(() => setSyncing(false), 500);
    }
  };

  // A raw-scored round that isn't a Finals doesn't need every dancer touched:
  // one left alone gets the lowest score and a No. The slider still starts at
  // 75 once the judge moves it. A Finals needs each couple's own score.
  const isRawPrelim = judgingStyle === "raw" && !isHeatFinals;

  // Statistics about current judge sheet
  const scoredCount = judgingStyle === "callback"
    ? heatCompetitors.length
    : heatCompetitors.filter((c) => (localScores[c.bib] || 0) > 0).length;
  const isSheetComplete = judgingStyle === "callback"
    ? true
    : isRawPrelim
      ? heatCompetitors.length > 0
      : heatCompetitors.length > 0 && scoredCount === heatCompetitors.length;

  // Let's check for duplicate ranks in placement style
  const assignedPlacements = (Object.values(localScores) as number[]).filter((v) => v > 0);
  const uniquePlacements = new Set(assignedPlacements);
  const hasDuplicatePlacements = judgingStyle === "placement" && assignedPlacements.length !== uniquePlacements.size;

  if (!activeHeat) {
    return (
      <div className="space-y-6 animate-fade-in">
        <div className={`p-4 rounded-2xl border flex justify-between items-center transition-all ${
          isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-100 shadow-sm"
        }`}>
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-green-500 animate-pulse" />
            <span className="text-xs font-mono font-bold text-slate-300">
              Logged in as: <strong className="text-violet-400">{judgeId}</strong> ({judgeRoleDescription})
            </span>
          </div>
          <button
            onClick={async () => {
              if (judgeId) {
                await onReleaseJudge(judgeId);
              }
              if (onSelectJudge) onSelectJudge("");
            }}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold transition-all"
          >
            Switch Judge
          </button>
        </div>

        <div className={`p-8 rounded-2xl border text-center transition-all ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 text-slate-800 shadow-sm"}`}>
          <Clock className="w-12 h-12 mx-auto text-violet-500 mb-4 animate-spin-slow" />
          <h3 className="text-lg font-bold tracking-tight">No Active Heat</h3>
          <p className="text-xs text-slate-400 mt-2 max-w-sm mx-auto">
            Please wait for the Competition Coordinator or Admin to launch and activate a scoring heat.
          </p>
          <button
            onClick={handleManualRefresh}
            className="mt-6 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold flex items-center gap-2 mx-auto transition-all"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            Force Sync Status
          </button>
        </div>
      </div>
    );
  }

  if (!settings.checkInFinalized) {
    return (
      <div className="space-y-6 animate-fade-in">
        <div className={`p-4 rounded-2xl border flex justify-between items-center transition-all ${
          isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-100 shadow-sm"
        }`}>
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse" />
            <span className="text-xs font-mono font-bold text-slate-300">
              Logged in as: <strong className="text-violet-400">{judgeId}</strong> ({judgeRoleDescription})
            </span>
          </div>
          <button
            onClick={async () => {
              if (judgeId) {
                await onReleaseJudge(judgeId);
              }
              if (onSelectJudge) onSelectJudge("");
            }}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold transition-all"
          >
            Switch Judge
          </button>
        </div>

        <div className={`p-8 rounded-2xl border text-center transition-all ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 text-slate-800 shadow-sm"}`}>
          <Clock className="w-12 h-12 mx-auto text-amber-500 mb-4 animate-pulse" />
          <h3 className="text-lg font-bold tracking-tight">Awaiting Floor Coordinator Check-In</h3>
          <p className="text-xs text-slate-400 mt-2 max-w-sm mx-auto">
            {activeHeat.name} has been created, but the Floor Coordinator has not yet finalized the check-in sheet.
            Judge sheets populate with competitors as soon as check-in is submitted.
          </p>
          <button
            onClick={handleManualRefresh}
            className="mt-6 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold flex items-center gap-2 mx-auto transition-all"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            Force Sync Status
          </button>
        </div>
      </div>
    );
  }

  // A Bracket Tournament has no judges' sheets: every judge votes each battle
  // live, and the Chief Judge records the majority on the bracket.
  if (isBracketHeat(activeHeat)) {
    const isChief = judgeId === chiefName;
    return (
      <div className="space-y-6 animate-fade-in">
        <div className={`p-4 rounded-2xl border flex justify-between items-center ${isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-100 shadow-sm"}`}>
          <span className="text-xs font-mono font-bold text-slate-300">
            Logged in as: <strong className="text-violet-400">{judgeId}</strong>{isChief ? " (Chief Judge)" : ""}
          </span>
          <button
            onClick={async () => {
              if (judgeId) await onReleaseJudge(judgeId);
              if (onSelectJudge) onSelectJudge("");
            }}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold"
          >
            Switch Judge
          </button>
        </div>
        <div className={`p-5 rounded-2xl border ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 text-slate-800 shadow-sm"}`}>
          <h3 className="text-lg font-bold tracking-tight">{activeHeat.name}</h3>
          <p className="text-xs text-slate-400 mt-1 mb-4">
            {isChief
              ? "Tap the couple the judges' majority chooses in each battle to send them through. Tap them again to undo."
              : "No sheet for this contest: vote each battle live, red or blue. The Chief Judge records the majority."}
          </p>
          {bracketError && <p role="alert" className="mb-3 text-xs text-rose-500 font-semibold">{bracketError}</p>}
          {activeHeat.bracket ? (
            <BracketView
              bracket={activeHeat.bracket}
              competitors={competitors}
              isDarkMode={isDarkMode}
              busyKey={bracketBusy}
              onPick={isChief ? async (round, match, winner) => {
                setBracketBusy(`${round}:${match}`);
                setBracketError("");
                try {
                  await apiRequest("/api/tournament/bracket", { heatId: activeHeat.id, round, match, winner });
                } catch (err: any) {
                  setBracketError(err?.message || "That didn't save. Try again.");
                } finally {
                  setBracketBusy(null);
                }
              } : undefined}
            />
          ) : (
            <p className="text-xs text-slate-400">The bracket hasn't been drawn yet.</p>
          )}
        </div>
      </div>
    );
  }

  if (!isAssignedToThisHeat || heatCompetitors.length === 0) {
    const message = notAssignedMessage || `No competitors of your assigned role ("${judgeRole}") are present in this heat.`;
    return (
      <div className="space-y-6 animate-fade-in">
        <div className={`p-4 rounded-2xl border flex justify-between items-center transition-all ${
          isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-100 shadow-sm"
        }`}>
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse" />
            <span className="text-xs font-mono font-bold text-slate-300">
              Logged in as: <strong className="text-violet-400">{judgeId}</strong> ({judgeRoleDescription})
            </span>
          </div>
          <button
            onClick={async () => {
              if (judgeId) {
                await onReleaseJudge(judgeId);
              }
              if (onSelectJudge) onSelectJudge("");
            }}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold transition-all"
          >
            Switch Judge
          </button>
        </div>

        <div className={`p-8 rounded-2xl border text-center transition-all ${
          isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 text-slate-800 shadow-sm"
        }`}>
          <Clock className="w-12 h-12 mx-auto text-amber-500 mb-4 animate-pulse" />
          <h3 className="text-lg font-bold tracking-tight">Active Heat: {activeHeat.name}</h3>
          <p className="text-xs text-slate-400 mt-2 max-w-sm mx-auto leading-relaxed">
            {message}
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <button
              onClick={handleManualRefresh}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold flex items-center gap-2 transition-all"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
              Refresh Status
            </button>
          </div>
        </div>
      </div>
    );
  }



  // Check for duplicate or tied ranks/scores
  const tiedBibs = new Set<string>();
  if (judgingStyle === "raw") {
    sheetQuotas.forEach(({ competitors: sideCompetitors }) => {
      const scoredCompetitors = sideCompetitors.filter(c => (localScores[c.bib] || 0) > 0);
      const scoreMap: Record<number, string[]> = {};
      scoredCompetitors.forEach(c => {
        const s = localScores[c.bib];
        if (!scoreMap[s]) scoreMap[s] = [];
        scoreMap[s].push(c.bib);
      });
      Object.values(scoreMap).forEach(bibs => {
        if (bibs.length > 1) {
          bibs.forEach(b => tiedBibs.add(b));
        }
      });
    });
  } else if (judgingStyle === "placement") {
    const rankedCompetitors = heatCompetitors.filter(c => (localScores[c.bib] || 0) > 0);
    const placementMap: Record<number, string[]> = {};
    rankedCompetitors.forEach(c => {
      const p = localScores[c.bib];
      if (!placementMap[p]) placementMap[p] = [];
      placementMap[p].push(c.bib);
    });
    Object.values(placementMap).forEach(bibs => {
      if (bibs.length > 1) {
        bibs.forEach(b => tiedBibs.add(b));
      }
    });
  }

  // Quota satisfied calculation
  const quotaStatuses = sheetQuotas.map((quota) => ({ quota, ...checkSheetQuota(quota, (bib) => localCallbacks[bib]) }));
  const areAltsSatisfied = quotaStatuses.every((status) => status.areAltsSatisfied);
  const isQuotaSatisfied = quotaStatuses.every((status) => status.isMet);
  // A raw sheet works its Yes and Alt marks out from the scores, so it's ready
  // once enough dancers are scored to fill them; everyone else is a No.
  const isRawQuotaFilled = sheetQuotas.every((quota) =>
    quota.competitors.filter((c) => (localScores[c.bib] || 0) > 0).length >=
      Math.min(quota.callbackCount + quota.alternateCount, quota.competitors.length));
  const isQuotaReady = judgingStyle === "callback" ? isQuotaSatisfied : isRawPrelim ? isRawQuotaFilled : true;
  const canFinalize = isSheetComplete && isQuotaReady && tiedBibs.size === 0 && !isFinalizing && !isSheetFinalized;
  // The callback and alternate tracker shows on every round with callbacks.
  // Under quota on a raw sheet isn't an error: it just means it isn't finished.
  const showQuotas = judgingStyle === "callback" || isRawPrelim;
  // A raw prelim sheet counts its Yes marks against the callback quota.
  const yesTotal = quotaStatuses.reduce((sum, status) => sum + status.yesCount, 0);
  const callbackTotal = quotaStatuses.reduce((sum, status) => sum + status.quota.callbackCount, 0);
  const progressLabel = isRawPrelim ? `${yesTotal} / ${callbackTotal} Yes` : null;
  const unmetQuotaColor = judgingStyle === "callback" ? "text-red-500" : "text-amber-500";

  const hasJudgeStartedInput = !!(
    (activeHeat && scores.some((s) => s.judgeId === judgeId && s.heatId === activeHeat.id)) ||
    Object.values(localScores).some((score) => (score as number) > 0) ||
    Object.values(localCallbacks).some((cb) => cb !== "No")
  );

  const handleFinalizeClick = async () => {
    if (!canFinalize || !activeHeatId) return;
    // A callback sheet shows untouched dancers as "No" without saving anything
    // for them, and a raw sheet gives them the lowest score; record that so the
    // submitted sheet is complete.
    if ((judgingStyle === "callback" || isRawPrelim) && activeHeat) {
      const savedBibs = new Set(scores.filter((s) => s.judgeId === judgeId && s.heatId === activeHeat.id).map((s) => s.competitorBib));
      for (const c of heatCompetitors) {
        if (!savedBibs.has(c.bib)) await triggerSave(c.bib, localScores[c.bib] || 0, localCallbacks[c.bib] || "No");
      }
    }
    // Also releases this judge's claimed-name slot, so the name is immediately
    // available again (e.g. for the next round, or for someone else at a shared
    // station) without forcing this browser's own view away from the
    // "Finalized & Locked" confirmation below.
    setFinalizeError("");
    setIsFinalizing(true);
    try {
      await onFinalizeSheet(`${activeHeatId}:${judgeId}`, judgeId);
    } catch (err: any) {
      setFinalizeError(err.message);
    } finally {
      setIsFinalizing(false);
    }
  };

  // A finalized sheet is locked, like the Floor Coordinator's check-in sheet,
  // until the judge unlocks it to make a change and finalizes it again.
  const handleReopenClick = async () => {
    if (!activeHeatId || !isSheetFinalized) return;
    setFinalizeError("");
    setIsReopening(true);
    try {
      await onReopenSheet(`${activeHeatId}:${judgeId}`);
    } catch (err: any) {
      setFinalizeError(err.message);
    } finally {
      setIsReopening(false);
    }
  };

  // Group rows by which side of the heat split they fall on (same shared row-position split
  // used by the Floor Coordinator check-in sheet), keeping each bucket's original relative order.
  const orderedCompetitorsForRender = (activeHeat?.splits || []).length > 0
    ? [...heatCompetitors].sort((a, b) => getSplitBucket(a.bib, a.role) - getSplitBucket(b.bib, b.role))
    : heatCompetitors;

  // A judge scoring both sides gets a list for each: two columns where there's
  // room, and all the leaders followed by all the followers where there isn't.
  const judgesBothSides = sheetQuotas.length > 1;
  // The columns are too narrow for a row's parts to sit side by side.
  // On a phone: name on the left, placement top right, score box below it,
  // and the drag bar across the whole card underneath.
  const rawRowLayout = judgesBothSides
    ? "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 items-center"
    : "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 items-center lg:flex lg:flex-row lg:justify-between lg:gap-4";
  const callbackRowLayout = judgesBothSides ? "flex flex-col gap-3" : "flex flex-col md:flex-row md:items-center justify-between gap-3 md:gap-4";

  const renderSheetRow = (c: Competitor, index: number, list: Competitor[]) => {
    const score = localScores[c.bib] || 0;
    const callbackVal = localCallbacks[c.bib] || "No";
    const status = savedStatus[c.bib] || "idle";

    const rowBucket = getSplitBucket(c.bib, c.role);
    const prevBucket = index > 0
      ? getSplitBucket(list[index - 1].bib, list[index - 1].role)
      : rowBucket;
    const isSplitActive = rowBucket !== prevBucket;
    const nextHeatNum = rowBucket;

    if (judgingStyle === "raw") {
      const isTied = tiedBibs.has(c.bib);
      // Finals have no callbacks, only this judge's order
      const rawResult = isHeatFinals ? getRawPlacement(c.bib) : getRawRankStatus(c.bib);
      const sliderValue = score > 0 ? score : 75;
      // Raw Score Format
      return (
        <React.Fragment key={c.bib}>
        {isSplitActive && (
          <div className="my-4 py-2.5 px-6 rounded-2xl bg-violet-600/5 dark:bg-violet-600/15 border border-dashed border-violet-500/30 text-center font-mono text-xs uppercase tracking-widest text-violet-500 font-bold flex flex-col items-center justify-center gap-1.5 print:break-before-page">
            <div className="h-3 w-px bg-violet-500/30 mb-0.5" />
            <span>GAP: HEAT {nextHeatNum} STARTING HERE</span>
            <div className="h-3 w-px bg-violet-500/30 mt-0.5" />
          </div>
        )}
          <div
            className={`p-4 sm:p-5 rounded-2xl border transition-all relative ${
              isTied
                ? isDarkMode
                  ? "bg-amber-950/20 border-amber-500 text-slate-100 shadow-md ring-1 ring-amber-500/30"
                  : "bg-amber-50/50 border-amber-500 text-slate-800 shadow-md ring-1 ring-amber-500/20"
                : isDarkMode
                  ? "bg-slate-900 border-slate-800 text-slate-100"
                  : "bg-white border-slate-200 text-slate-800 shadow-sm"
            }`}
          >
          <div className={rawRowLayout}>
            {/* Bib No. & Name */}
            <div className="col-start-1 row-start-1 row-span-2 lg:order-1 flex items-center gap-3 min-w-0 lg:min-w-[200px]">
              <div className="w-10 h-10 rounded-xl bg-violet-600/10 text-violet-500 font-mono font-bold flex items-center justify-center text-sm border border-violet-500/10 shadow-inner">
                {showBibs ? `#${getDisplayBib(c.bib, activeHeat?.contestType)}` : index + 1}
              </div>
              <div>
                <h3 className="font-bold text-sm tracking-tight">{c.name}</h3>
                <p className="text-[10px] text-slate-400 font-mono">
                  {showBibs ? `${c.division} • ${c.role}s` : c.division}
                </p>
              </div>
            </div>

            {/* 0-100 slider, minus button, raw score, + button */}
            <div className={`col-span-2 row-start-3 lg:order-2 flex-1 flex items-center gap-2 sm:gap-3 w-full ${judgesBothSides ? "" : "lg:max-w-md"}`}>
              {/* Minus button */}
              <button
                onClick={() => decreaseScore(c.bib, score > 0 ? score : 75.0)}
                className="w-11 h-11 sm:w-8 sm:h-8 flex-shrink-0 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 font-mono font-bold text-lg sm:text-sm flex items-center justify-center transition-all border border-slate-200 dark:border-slate-700"
                title="Decrease score by 0.25"
              >
                -
              </button>

              {/* Slider */}
              <div className="relative flex-1 min-w-0 flex flex-col">
                {draggingBib === c.bib && (
                  <span
                    id="score-drag-bubble"
                    // The thumb's centre moves 16px less than the track's width.
                    style={{ left: `calc(${sliderValue}% + ${8 - sliderValue * 0.16}px)` }}
                    className="absolute bottom-full mb-5 -translate-x-1/2 z-20 px-3 py-1.5 rounded-lg bg-violet-600 text-white text-base font-mono font-bold shadow-lg pointer-events-none"
                  >
                    {sliderValue.toFixed(2)}
                    <span className="absolute left-1/2 -bottom-1 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-violet-600" />
                  </span>
                )}
                <input
                  id={`score-slider-${c.bib}`}
                  type="range"
                  min="0"
                  max="100"
                  step="0.25"
                  value={sliderValue}
                  onPointerDown={() => setDraggingBib(c.bib)}
                  onChange={(e) => handleScoreChange(c.bib, parseFloat(e.target.value))}
                  className={`w-full h-1.5 rounded-lg appearance-none cursor-pointer touch-pan-y accent-violet-600 bg-slate-200 dark:bg-slate-700 transition-opacity ${score > 0 ? "opacity-100" : "opacity-40"}`}
                />
                <div className="flex justify-between text-[9px] text-slate-400 font-mono mt-1">
                  <span>0</span>
                  <span>50</span>
                  <span>100</span>
                </div>
              </div>

              {/* Plus button */}
              <button
                onClick={() => increaseScore(c.bib, score > 0 ? score : 75.0)}
                className="w-11 h-11 sm:w-8 sm:h-8 flex-shrink-0 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 font-mono font-bold text-lg sm:text-sm flex items-center justify-center transition-all border border-slate-200 dark:border-slate-700"
                title="Increase score by 0.25"
              >
                +
              </button>

            </div>

            {/* Raw score: shown here, and typed here for an exact score */}
            <input
              id={`score-input-${c.bib}`}
              type="text"
              inputMode="decimal"
              aria-label={`Score for ${c.name}`}
              placeholder={isHeatFinals ? "—" : "0.00"}
              value={scoreDrafts[c.bib] ?? (score > 0 ? score.toFixed(2) : "")}
              onFocus={(e) => e.target.select()}
              onChange={(e) => {
                const typed = e.target.value.replace(/,/g, ".");
                setScoreDrafts((prev) => ({ ...prev, [c.bib]: typed }));
              }}
              onBlur={() => commitScoreDraft(c.bib)}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              className={`col-start-2 row-start-2 justify-self-end lg:order-3 w-[76px] flex-shrink-0 px-1 py-2 text-center text-xs font-mono font-bold rounded-lg border focus:outline-none focus:ring-2 focus:ring-violet-500 ${
                score > 0
                  ? "text-violet-500 bg-violet-600/10 border-violet-500/15"
                  : "text-slate-400 bg-slate-500/10 border-slate-500/15"
              }`}
            />

            {/* Yes/No/Alt status placement */}
            <div className="col-start-2 row-start-1 justify-self-end lg:order-4 flex items-center gap-3 lg:gap-4">
              {/* Computed placement rank */}
              <div className="text-right lg:min-w-[95px]">
                <span className="block text-[9px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">Judge Placement</span>
                <span className={`text-xs font-mono font-bold px-2.5 py-1 rounded border ${
                  isHeatFinals && score > 0 ? "text-violet-500 bg-violet-600/10 border-violet-500/15" :
                  rawResult === "Yes" ? "text-green-500 bg-green-500/10 border-green-500/15" :
                  rawResult.startsWith("Alt") ? "text-amber-500 bg-amber-500/10 border-amber-500/15" :
                  rawResult === "No" ? "text-red-500 bg-red-500/10 border-red-500/20" :
                  "text-slate-400 bg-slate-500/10 border-slate-500/15"
                }`}>
                  {rawResult}
                </span>
              </div>

              {/* Save indicator */}
              <div className="flex items-center justify-end min-w-[20px]">
                {status === "saving" && (
                  <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                )}
                {status === "saved" && (
                  <Check className="w-4 h-4 text-green-500" />
                )}
                {status === "error" && (
                  <span className="text-[9px] text-rose-500 font-mono font-bold">Err</span>
                )}
              </div>
            </div>
          </div>
        </div>
        </React.Fragment>
      );
    }

    if (judgingStyle === "callback") {
      // Callback Format
      return (
        <React.Fragment key={c.bib}>
        {isSplitActive && (
          <div className="my-4 py-2.5 px-6 rounded-2xl bg-violet-600/5 dark:bg-violet-600/15 border border-dashed border-violet-500/30 text-center font-mono text-xs uppercase tracking-widest text-violet-500 font-bold flex flex-col items-center justify-center gap-1.5 print:break-before-page">
            <div className="h-3 w-px bg-violet-500/30 mb-0.5" />
            <span>GAP: HEAT {nextHeatNum} STARTING HERE</span>
            <div className="h-3 w-px bg-violet-500/30 mt-0.5" />
          </div>
        )}
          <div
            className={`p-4 sm:p-5 rounded-2xl border transition-all relative ${
              isDarkMode
                ? "bg-slate-900 border-slate-800 text-slate-100"
                : "bg-white border-slate-200 text-slate-800 shadow-sm"
            }`}
          >
          <div className={callbackRowLayout}>
            {/* Bib No. & Name */}
            <div className="flex items-center gap-3 min-w-[200px]">
              <div className="w-10 h-10 rounded-xl bg-violet-600/10 text-violet-500 font-mono font-bold flex items-center justify-center text-sm border border-violet-500/10 shadow-inner">
                #{getDisplayBib(c.bib, activeHeat?.contestType)}
              </div>
              <div>
                <h3 className="font-bold text-sm tracking-tight">{c.name}</h3>
                <p className="text-[10px] text-slate-400 font-mono">
                  {c.division} • {c.role}s
                </p>
              </div>
            </div>

            {/* Yes/No/Alt 1, Alt 2, Alt 3 select dropdown */}
            <div className="min-w-[140px] flex items-center gap-2">
              <div>
                <span className="block text-[9px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">Callback Selection</span>
                <select
                  value={callbackVal}
                  onChange={(e) => handleCallbackChange(c.bib, e.target.value as CallbackValue)}
                  className={`text-xs px-3 py-2 rounded-xl border focus:outline-none focus:ring-2 focus:ring-violet-500 font-mono font-bold w-full ${
                    callbackVal === "No"
                      ? isDarkMode
                        ? "bg-red-500/10 border-red-500/40 text-red-400"
                        : "bg-red-50 border-red-300 text-red-600"
                      : callbackVal === "Yes"
                        ? isDarkMode
                          ? "bg-slate-800 border-green-500/40 text-green-400"
                          : "bg-slate-50 border-green-300 text-green-700"
                        : isDarkMode
                          ? "bg-slate-800 border-amber-500/40 text-amber-400"
                          : "bg-slate-50 border-amber-300 text-amber-700"
                  }`}
                >
                  <option value="No">No (Unselected)</option>
                  <option value="Yes">Yes (Callback)</option>
                  {getSideQuota(c.bib).alternateCount >= 1 && <option value="Alt 1">Alt 1 (Alternate 1)</option>}
                  {getSideQuota(c.bib).alternateCount >= 2 && <option value="Alt 2">Alt 2 (Alternate 2)</option>}
                  {getSideQuota(c.bib).alternateCount >= 3 && <option value="Alt 3">Alt 3 (Alternate 3)</option>}
                </select>
              </div>
              {(() => {
                const conflicts = getAltConflicts(c.bib);
                if (conflicts.length === 0) return null;
                return (
                  <span
                    className="flex items-center gap-1 text-[9px] font-mono font-bold text-red-500 whitespace-nowrap self-end mb-2"
                    title={`Also assigned to ${conflicts.map((cc) => `#${getDisplayBib(cc.bib, activeHeat?.contestType)} ${cc.name}`).join(", ")}`}
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    Conflict: {conflicts.map((cc) => `#${getDisplayBib(cc.bib, activeHeat?.contestType)}`).join(", ")}
                  </span>
                );
              })()}
            </div>

            {/* placement based off other competitors scored */}
            <div className="flex items-center gap-4">
              <div className="text-left md:text-right min-w-[110px]">
                <span className="block text-[9px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">Callback Rank</span>
                <span className="text-xs font-mono font-bold text-emerald-500 bg-emerald-500/10 px-2.5 py-1 rounded border border-emerald-500/15">
                  {getCallbackPlacement(c.bib)}
                </span>
              </div>

              {/* Save indicator */}
              <div className="flex items-center justify-end min-w-[20px]">
                {status === "saving" && (
                  <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                )}
                {status === "saved" && (
                  <Check className="w-4 h-4 text-green-500" />
                )}
                {status === "error" && (
                  <span className="text-[9px] text-rose-500 font-mono font-bold">Err</span>
                )}
              </div>
            </div>
          </div>
        </div>
        </React.Fragment>
      );
    }

    if (judgingStyle === "placement") {
      // Placement (Finals) format
      const [leadBib, followBib] = c.bib.includes("_") ? c.bib.split("_") : [c.bib, ""];
      const lead = competitors.find((comp) => comp.bib === leadBib);
      const follow = competitors.find((comp) => comp.bib === followBib);
      const leadName = lead ? lead.name : `Lead #${leadBib}`;
      const followName = follow ? follow.name : (followBib ? `Follow #${followBib}` : "—");
      const rawScoreStr = localRawScores[c.bib] || "";
      const isTied = tiedBibs.has(c.bib);

      return (
        <React.Fragment key={c.bib}>
        {isSplitActive && (
          <div className="my-4 py-2.5 px-6 rounded-2xl bg-violet-600/5 dark:bg-violet-600/15 border border-dashed border-violet-500/30 text-center font-mono text-xs uppercase tracking-widest text-violet-500 font-bold flex flex-col items-center justify-center gap-1.5 print:break-before-page">
            <div className="h-3 w-px bg-violet-500/30 mb-0.5" />
            <span>GAP: HEAT {nextHeatNum} STARTING HERE</span>
            <div className="h-3 w-px bg-violet-500/30 mt-0.5" />
          </div>
        )}
          <div
            className={`p-4 sm:p-5 rounded-2xl border transition-all relative ${
              isTied
                ? isDarkMode
                  ? "bg-amber-950/20 border-amber-500 text-slate-100 shadow-md ring-1 ring-amber-500/30"
                  : "bg-amber-50/50 border-amber-500 text-slate-800 shadow-md ring-1 ring-amber-500/20"
                : isDarkMode
                  ? "bg-slate-900 border-slate-800 text-slate-100"
                  : "bg-white border-slate-200 text-slate-800 shadow-sm"
            }`}
          >
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
            {/* Leaders Bib No., Leaders Name, Followers Bib No., Followers Name */}
            <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Leader info */}
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-emerald-600/10 text-emerald-500 font-mono font-bold flex items-center justify-center text-xs border border-emerald-500/10 shadow-inner">
                  {showBibs ? `L#${leadBib}` : index + 1}
                </div>
                <div>
                  <span className="text-[9px] text-slate-400 font-mono uppercase tracking-wider block">{showBibs ? "Leader" : "Partner"}</span>
                  <h4 className="font-bold text-sm tracking-tight">{leadName}</h4>
                </div>
              </div>

              {/* Follower info */}
              <div className="flex items-center gap-3">
                {showBibs && (
                  <div className="w-9 h-9 rounded-lg bg-rose-600/10 text-rose-500 font-mono font-bold flex items-center justify-center text-xs border border-rose-500/10 shadow-inner">
                    {activeHeat?.contestType === "Strictly Swing" ? "F" : `F#${followBib || "—"}`}
                  </div>
                )}
                <div>
                  <span className="text-[9px] text-slate-400 font-mono uppercase tracking-wider block">{showBibs ? "Follower" : "Partner"}</span>
                  <h4 className="font-bold text-sm tracking-tight">{followName}</h4>
                </div>
              </div>
            </div>

            {/* text field for entering raw score and dropdown for selecting placement */}
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center gap-3 sm:gap-4">
              {/* Raw score text field */}
              <div className="min-w-[110px]">
                <label className="block text-[9px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">Raw Score</label>
                <input
                  type="text"
                  inputMode="decimal"
                placeholder="e.g. 85.50"
                  value={rawScoreStr}
                  onChange={(e) => handleRawScoreChangeLocal(c.bib, e.target.value)}
                  className={`text-xs px-3 py-2 rounded-xl border focus:outline-none focus:ring-2 focus:ring-violet-500 font-mono w-full ${
                    isDarkMode
                      ? "bg-slate-800 border-slate-700 text-slate-100 placeholder-slate-500"
                      : "bg-slate-50 border-slate-200 text-slate-800 placeholder-slate-400"
                  }`}
                />
              </div>

              {/* Dropdown for selecting placement */}
              <div className="min-w-[130px]">
                <label className="block text-[9px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">Final Placement</label>
                <select
                  value={score}
                  onChange={(e) => handlePlacementDropdownChange(c.bib, Number(e.target.value))}
                  className={`text-xs px-3 py-2 rounded-xl border focus:outline-none focus:ring-2 focus:ring-violet-500 font-mono w-full ${
                    isDarkMode
                      ? "bg-slate-800 border-slate-700 text-slate-100"
                      : "bg-slate-50 border-slate-200 text-slate-800"
                  }`}
                >
                  <option value="0">Unranked</option>
                  {heatCompetitors.map((_, i) => (
                    <option key={i + 1} value={i + 1}>
                      Rank {i + 1} {i === 0 ? "🏆" : ""}
                    </option>
                  ))}
                </select>
              </div>

              {/* Save indicator */}
              <div className="col-span-2 flex items-center justify-end min-w-[20px] sm:pt-4 xl:pt-0">
                {status === "saving" && (
                  <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                )}
                {status === "saved" && (
                  <Check className="w-4 h-4 text-green-500" />
                )}
                {status === "error" && (
                  <span className="text-[9px] text-rose-500 font-mono font-bold">Err</span>
                )}
              </div>
            </div>
          </div>
        </div>
        </React.Fragment>
      );
    }

    return null;
  };

  return (
    <div className="space-y-6 animate-fade-in pb-24 lg:pb-0">
      {/* Pull down to refresh indicator */}
      {pullProgress > 0 && (
        <div 
          className="fixed top-0 left-0 right-0 z-50 flex items-center justify-center pointer-events-none transition-all duration-75"
          style={{ 
            transform: `translateY(${pullProgress * 60}px)`, 
            opacity: pullProgress 
          }}
        >
          <div className="bg-violet-600 text-white px-3 py-1.5 rounded-full shadow-lg flex items-center gap-2 text-xs font-bold border border-violet-500/30">
            <RefreshCw className={`w-3.5 h-3.5 ${pullProgress >= 1 ? "animate-spin" : ""}`} />
            {pullProgress >= 1 ? "Release to Refresh" : "Pull to Refresh"}
          </div>
        </div>
      )}

      {/* Active Judge Status & Profile Switcher */}
      <div className={`p-4 rounded-2xl border flex flex-col sm:flex-row justify-between sm:items-center gap-3 transition-all ${
        isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-100 shadow-sm"
      }`}>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="w-2.5 h-2.5 rounded-full bg-green-500 animate-pulse flex-shrink-0" />
          <span className="text-xs font-mono font-bold text-slate-300">
            Adjudicator Profile: <strong className="text-violet-400">{judgeId}</strong>
          </span>
          <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-violet-600/15 text-violet-500 border border-violet-500/25">
            {judgeRoleDescription}
          </span>
        </div>
        <button
          onClick={async () => {
            if (judgeId) {
              await onReleaseJudge(judgeId);
            }
            if (onSelectJudge) onSelectJudge("");
          }}
          className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold transition-all"
        >
          Switch Judge
        </button>
      </div>
      {/* Active Heat Status Header */}
      <div className={`p-4 sm:p-5 rounded-2xl border transition-all ${isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-100 shadow-sm"}`}>
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] bg-red-500/10 text-red-500 px-2 py-0.5 rounded-full font-mono font-bold uppercase tracking-wider animate-pulse">Live Judging Active</span>
              <span className="hidden sm:inline text-xs font-mono text-slate-400">Heat ID: {activeHeat.id}</span>
            </div>
            <h2 className="text-lg font-bold tracking-tight text-violet-500 mt-1">{activeHeat.name}</h2>
            <div className="flex items-center gap-1.5 mt-1 text-xs text-slate-400">
              <span>{activeHeat.division}</span>
              {activeHeat.role !== "Mixed" && (
                <>
                  <span>•</span>
                  <span className={`px-1.5 py-0.5 rounded font-medium ${
                    activeHeat.role === "Lead" ? "bg-emerald-500/10 text-emerald-500" :
                    "bg-rose-500/10 text-rose-500"
                  }`}>{activeHeat.role}s</span>
                </>
              )}
              <span>•</span>
              <span className="font-mono text-slate-300">Style: {judgingStyle === "raw" ? "Raw Score (0-100)" : (judgingStyle === "placement" ? "Placement Ranks (1-N)" : "Yes / No / Alt Callbacks")}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end border-t sm:border-t-0 pt-3 sm:pt-0 border-slate-200 dark:border-slate-800 flex-wrap sm:flex-nowrap">
            {showQuotas && (
              <div className="text-left sm:text-right pr-3 sm:border-r border-slate-200 dark:border-slate-800">
                <span className={`text-[10px] font-bold font-mono block uppercase tracking-wider ${isQuotaReady && isQuotaSatisfied ? "text-green-500" : unmetQuotaColor}`}>
                  Callback Quota
                </span>
                {quotaStatuses.map(({ quota, yesCount, altCount, isMet }) => (
                  <span key={quota.side || "all"} className="block mb-1 last:mb-0">
                    <span className={`text-xs font-bold font-mono block ${isMet ? "text-green-500" : unmetQuotaColor}`}>
                      {quota.side && quotaStatuses.length > 1 ? `${quota.side === "Lead" ? "Leaders" : "Followers"}: ` : ""}
                      Callbacks: {yesCount}/{quota.callbackCount} · Alts: {altCount}/{quota.alternateCount}
                    </span>
                  </span>
                ))}
                {judgingStyle === "callback" && !areAltsSatisfied && (
                  <span className="block text-[9px] text-rose-500 font-mono mt-0.5 font-bold animate-pulse">
                    Each alternate must be assigned exactly once — see indicator(s) below
                  </span>
                )}
              </div>
            )}

            <div className={`text-left sm:text-right transition-opacity duration-200 ${hasJudgeStartedInput ? "opacity-100" : "opacity-40"}`}>
              <span className="text-[10px] font-medium text-slate-400 font-mono block uppercase tracking-wider">Scored Progress</span>
              <span className={`text-sm font-bold font-mono ${hasJudgeStartedInput ? (isSheetComplete && isQuotaReady ? "text-green-500" : "text-amber-500 animate-pulse") : "text-slate-400"}`}>
                {hasJudgeStartedInput ? (progressLabel || `${scoredCount} / ${heatCompetitors.length} Complete`) : "Deactivated (Not Started)"}
              </span>
            </div>

            <button
              id="judge-finalize-btn"
              disabled={!canFinalize}
              onClick={handleFinalizeClick}
              className={`px-4 py-2.5 text-xs font-bold rounded-xl transition-all flex items-center gap-1.5 cursor-pointer select-none ${
                isSheetFinalized
                  ? "bg-emerald-600 text-white shadow-md cursor-default"
                  : canFinalize
                    ? "bg-green-600 hover:bg-green-700 text-white shadow-md animate-pulse"
                    : "bg-slate-200 dark:bg-slate-800 text-slate-400 dark:text-slate-600 cursor-not-allowed border border-slate-300 dark:border-slate-700"
              }`}
            >
              {isFinalizing ? "Saving..." : isSheetFinalized ? "Finalized ✓" : "Finalize"}
            </button>

            <button
              id="judge-refresh-btn"
              onClick={handleManualRefresh}
              className={`p-2.5 rounded-xl border transition-all ${
                isDarkMode ? "bg-slate-800 border-slate-700 text-slate-200" : "bg-slate-100 border-slate-200 text-slate-700"
              }`}
              title="Force Sync Server State"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {isSheetFinalized && (
          <div id="judge-sheet-locked" className="mt-4 p-4 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs font-medium flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-in">
            <div className="flex items-center gap-2.5">
              <Lock className="w-5 h-5 flex-shrink-0 text-amber-500" />
              <div>
                <strong className="block text-sm font-bold text-amber-500 font-mono uppercase tracking-wider">Sheet Finalized & Locked</strong>
                <span className="text-slate-400">Your scores and callbacks are saved and can't be changed. To fix something, unlock the sheet, then finalize it again.</span>
              </div>
            </div>
            <button
              id="judge-reopen-btn"
              type="button"
              disabled={isReopening}
              onClick={handleReopenClick}
              className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center justify-center gap-1.5 shadow-md transition-all disabled:opacity-60 whitespace-nowrap"
            >
              <Unlock className="w-4 h-4" />
              {isReopening ? "Unlocking..." : "Unlock & Reopen Sheet"}
            </button>
          </div>
        )}

        {finalizeError && (
          <div className="mt-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs font-medium flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>{finalizeError}</span>
          </div>
        )}

        {tiedBibs.size > 0 && (
          <div className="mt-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-500 text-xs font-medium flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>Warning: You have active ties on your sheet! Tied cards are highlighted in orange. Please break any ties to finalize your sheet.</span>
          </div>
        )}

        {hasDuplicatePlacements && (
          <div className="mt-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-500 text-xs font-medium flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>Warning: You have assigned duplicate placement ranks! Under WCS rules, each dancer must have a unique rank.</span>
          </div>
        )}
      </div>

      {!isSheetFinalized && (
        <div className={`lg:hidden fixed bottom-0 inset-x-0 z-30 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex items-center justify-between gap-3 ${
          isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
        }`}>
          <div id="judge-mobile-progress" className="min-w-0 font-mono">
            <span className={`block text-sm font-bold ${isSheetComplete && isQuotaReady ? "text-green-500" : "text-amber-500"}`}>
              {progressLabel || `${scoredCount} / ${heatCompetitors.length} scored`}
            </span>
            {showQuotas && quotaStatuses.map(({ quota, yesCount, altCount, isMet }) => (
              <span key={quota.side || "all"} className="block">
                <span className={`block text-[11px] font-bold ${isMet ? "text-green-500" : unmetQuotaColor}`}>
                  {quota.side && quotaStatuses.length > 1 ? `${quota.side === "Lead" ? "Leaders" : "Followers"}: ` : ""}
                  Callbacks {yesCount}/{quota.callbackCount} · Alts {altCount}/{quota.alternateCount}
                </span>
              </span>
            ))}
          </div>
          <button
            id="judge-finalize-btn-mobile"
            disabled={!canFinalize}
            onClick={handleFinalizeClick}
            className={`px-6 py-3 text-sm font-bold rounded-xl transition-all ${
              canFinalize ? "bg-green-600 text-white shadow-md" : "bg-slate-200 dark:bg-slate-800 text-slate-400 dark:text-slate-600 cursor-not-allowed"
            }`}
          >
            {isFinalizing ? "Saving..." : "Finalize"}
          </button>
        </div>
      )}

      {/* Competitors List for Scoring: read-only while the sheet is finalized */}
      <div
        id="judge-sheet-rows"
        inert={isSheetFinalized}
        className={`space-y-4 transition-all duration-300 ${isSheetFinalized ? "opacity-40 grayscale select-none pointer-events-none" : ""}`}
      >
        {/* Total number of competitors in that role above the first name */}
        <div className="p-3 bg-violet-500/10 border border-violet-500/20 rounded-xl flex items-center justify-between">
          <span className="text-xs font-mono font-bold text-violet-400 uppercase tracking-wider">
            Total Competitors: {heatCompetitors.length}
          </span>
          <span className="text-[10px] font-mono text-slate-400">
            Active Judge Sheet
          </span>
        </div>

        {judgingStyle === "placement" && assignedPlacements.length === 0 && (
          <div className={`p-4 rounded-xl border text-center transition-all ${isDarkMode ? "bg-slate-900 border-slate-800" : "bg-slate-50 border-slate-200"}`}>
            <p className="text-xs text-slate-400 mb-3">Ranks are not initialized for this heat.</p>
            <button
              id="init-placements-btn"
              onClick={handleInitializePlacements}
              className="px-4 py-2 bg-violet-600 hover:bg-violet-750 text-white rounded-xl text-xs font-bold shadow transition-all"
            >
              Initialize Sequential Placements
            </button>
          </div>
        )}

        {judgesBothSides ? (
          <div id="judge-sheet-sides" className="grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-6 items-start">
            {quotaStatuses.map(({ quota, yesCount, altCount, isMet }) => {
              const isLeaders = quota.side === "Lead";
              const sideList = orderedCompetitorsForRender.filter((c) => c.role === quota.side);
              return (
                <section key={quota.side} id={`judge-sheet-${isLeaders ? "leaders" : "followers"}`} className="space-y-3 min-w-0">
                  <div className={`sticky top-0 z-10 px-3 py-2 rounded-xl border flex items-center justify-between gap-3 ${
                    isDarkMode ? "bg-slate-950 border-slate-800" : "bg-white border-slate-200 shadow-sm"
                  }`}>
                    <h3 className={`text-sm font-bold font-mono uppercase tracking-wider ${isLeaders ? "text-emerald-500" : "text-rose-500"}`}>
                      {isLeaders ? "Leaders" : "Followers"} ({sideList.length})
                    </h3>
                    {showQuotas && (
                      <span className={`text-[11px] font-bold font-mono text-right ${isMet ? "text-green-500" : unmetQuotaColor}`}>
                        Callbacks {yesCount}/{quota.callbackCount} · Alts {altCount}/{quota.alternateCount}
                      </span>
                    )}
                  </div>
                  {sideList.map(renderSheetRow)}
                </section>
              );
            })}
          </div>
        ) : (
          orderedCompetitorsForRender.map(renderSheetRow)
        )}
      </div>
    </div>
  );
}
