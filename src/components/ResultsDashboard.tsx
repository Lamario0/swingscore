import React, { useEffect, useRef, useState } from "react";
import { Award, Medal, Landmark, Check, AlertCircle, TrendingUp, Users, Lock, ChevronDown } from "lucide-react";
import { Competitor, Heat, ScoreRecord, AppSettings } from "../types";
import { CompetitorResult, CUT_GROUP_LABELS, formatPlacement, formatRelativePlacements, getContestOptions, getContestOutcome, getCutGroup, isResultNameHidden } from "../utils/calculations";
import { getDisplayBib, isCouplesHeat, showsBibs } from "../utils/partners";

interface ResultsDashboardProps {
  competitors: Competitor[];
  heats: Heat[];
  scores: ScoreRecord[];
  settings: AppSettings;
  isDarkMode: boolean;
  onRefresh: () => Promise<void>;
  canPreviewDrafts?: boolean;
}

export default function ResultsDashboard({
  competitors,
  heats,
  scores,
  settings,
  isDarkMode,
  canPreviewDrafts
}: ResultsDashboardProps) {
  const [selectedHeatId, setSelectedHeatId] = useState<string | null>(null);
  const [sideTab, setSideTab] = useState<"Lead" | "Follow">("Lead");
  const [bypassSuccess, setBypassSuccess] = useState(false);
  // The contest picker wraps long names onto more lines, which a plain select
  // can't do on a phone. It closes on a choice, a click outside or Escape.
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isPickerOpen) return;
    const closeOnOutside = (e: PointerEvent) => {
      if (!pickerRef.current?.contains(e.target as Node)) setIsPickerOpen(false);
    };
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsPickerOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isPickerOpen]);

  const visibleHeats = bypassSuccess 
    ? heats 
    : heats.filter(h => 
        (h.id === settings.currentHeatId && settings.isPublished) || 
        (settings.publishedHeatIds && settings.publishedHeatIds.includes(h.id))
      );

  const activeHeatId = selectedHeatId || (visibleHeats.find(h => h.id === settings.currentHeatId)?.id) || (visibleHeats[0]?.id || null);
  const currentHeat = visibleHeats.find((h) => h.id === activeHeatId);

  if (heats.length === 0) {
    return (
      <div className={`p-8 rounded-2xl border text-center transition-all ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 text-slate-800 shadow-sm"}`}>
        <Landmark className="w-12 h-12 mx-auto text-violet-500 mb-4" />
        <h3 className="text-lg font-bold tracking-tight">No Heats Configured Yet</h3>
        <p className="text-xs text-slate-400 mt-2 max-w-sm mx-auto">
          Please navigate to the Admin Panel to create competition heats and assign dancers.
        </p>
      </div>
    );
  }

  // Publication Status Check for Public View
  if (visibleHeats.length === 0 && !bypassSuccess) {
    return (
      <div className="max-w-md w-full mx-auto my-12">
        <div className={`p-8 rounded-3xl border transition-all ${
          isDarkMode 
            ? "bg-slate-900 border-slate-800 text-slate-100 shadow-2xl" 
            : "bg-white border-slate-200 text-slate-800 shadow-xl"
        }`}>
          <div className="flex flex-col items-center text-center">
            <div className="p-4 rounded-2xl mb-4 border border-violet-500/20 text-violet-500 bg-violet-500/5 animate-pulse">
              <Lock className="w-10 h-10" />
            </div>
            
            <h2 className="text-xl font-bold tracking-tight mt-2 text-slate-900 dark:text-slate-100">Results Under Audit</h2>
            <p className="text-xs text-slate-400 mt-2 leading-relaxed">
              The competition coordinators are currently auditing and validating scoresheets. Official results will be published here as soon as they are signed off.
            </p>
          </div>

          {canPreviewDrafts && (
            <button
              id="bypass-submit-btn"
              type="button"
              onClick={() => setBypassSuccess(true)}
              className="w-full mt-6 py-2 bg-violet-600 hover:bg-violet-500 text-white font-semibold text-xs rounded-xl tracking-wider uppercase transition-all cursor-pointer"
            >
              Preview Draft Results
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!currentHeat) {
    return (
      <div className={`p-8 rounded-2xl border text-center transition-all ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 text-slate-800 shadow-sm"}`}>
        <Landmark className="w-12 h-12 mx-auto text-violet-500 mb-4" />
        <h3 className="text-lg font-bold tracking-tight">No Published Heats</h3>
        <p className="text-xs text-slate-400 mt-2 max-w-sm mx-auto">
          No official results have been published yet for your current search.
        </p>
      </div>
    );
  }

  const outcome = getContestOutcome(currentHeat, competitors, scores, settings);
  const { judgingStyle } = outcome;
  const contestOptions = getContestOptions(settings, currentHeat.id);

  // Only Finals are ranked. Every other round lists who advanced in bib order,
  // then the alternates, with the dancers who were cut at the bottom.
  const isFinals = currentHeat.heatType === "Finals";
  const isCallbackHeat = !isFinals;
  const showBibs = showsBibs(currentHeat.contestType);
  // A raw-scored Finals is ranked by the placements its scores give each dancer.
  const isRawFinals = isFinals && judgingStyle === "raw";
  const hasSideTabs = currentHeat.role === "Mixed" && !isCouplesHeat(currentHeat);
  const sheetSide = hasSideTabs ? sideTab : currentHeat.role;
  const sideResults = hasSideTabs
    ? outcome.results.filter((r) => r.competitor.role === sideTab)
    : outcome.results;
  const results: CompetitorResult[] = isFinals
    ? sideResults
    : [...sideResults].sort((a, b) =>
        getCutGroup(a) - getCutGroup(b) || a.competitor.bib.localeCompare(b.competitor.bib, undefined, { numeric: true })
      );

  // The quotas for the sheet being shown
  const hCallbackCount = sheetSide === "Lead"
    ? (outcome.callbackCountLeaders ?? outcome.callbackCount)
    : sheetSide === "Follow"
      ? (outcome.callbackCountFollowers ?? outcome.callbackCount)
      : outcome.callbackCount;
  const hAlternateCount = sheetSide === "Lead"
    ? (outcome.alternateCountLeaders ?? outcome.alternateCount)
    : sheetSide === "Follow"
      ? (outcome.alternateCountFollowers ?? outcome.alternateCount)
      : outcome.alternateCount;

  // Only the judges who scored the sheet being shown
  const judges = outcome.judgeIds.filter((jId) => results.some((r) => r.scoresByJudge[jId]));

  return (
    <div className="space-y-6">
      {settings.isPublished === false && bypassSuccess && (
        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-500 text-xs font-semibold flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-500 flex-shrink-0" />
            <span><strong>UNPUBLISHED AUDIT DRAFT PREVIEW</strong>: This scoresheet is currently saved in draft mode and is hidden from the public Results dashboard.</span>
          </div>
          <button
            id="lock-preview-draft-btn"
            onClick={() => setBypassSuccess(false)}
            className="px-2.5 py-1 bg-amber-500 text-slate-950 font-bold font-mono uppercase text-[9px] rounded hover:bg-amber-400 transition-all cursor-pointer whitespace-nowrap"
          >
            Lock Preview
          </button>
        </div>
      )}

      {/* Contest picker: long contest names wrap instead of being cut off */}
      <div className="rounded-2xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
        <label id="results-heat-selector-label" className="block text-xs font-semibold text-slate-400 font-mono uppercase tracking-wider mb-2">Viewing Results For:</label>
        <div ref={pickerRef} className="relative">
          <button
            id="results-heat-selector"
            type="button"
            aria-haspopup="listbox"
            aria-expanded={isPickerOpen}
            aria-labelledby="results-heat-selector-label results-heat-selector"
            onClick={() => setIsPickerOpen((open) => !open)}
            className={`w-full flex items-start justify-between gap-3 text-left text-sm px-3.5 py-2.5 rounded-xl border focus:outline-none focus:ring-2 focus:ring-violet-500 ${
              isDarkMode
                ? "bg-slate-800 border-slate-700 text-slate-100"
                : "bg-white border-slate-200 text-slate-800 shadow-sm"
            }`}
          >
            <span className="min-w-0 whitespace-normal break-words leading-snug">
              <span className="block font-bold">{currentHeat.name}</span>
              <span className="block text-xs text-slate-400">{currentHeat.division}</span>
            </span>
            <ChevronDown className={`w-4 h-4 mt-0.5 flex-shrink-0 text-slate-400 transition-transform ${isPickerOpen ? "rotate-180" : ""}`} />
          </button>
          {isPickerOpen && (
            <ul
              role="listbox"
              aria-labelledby="results-heat-selector-label"
              className={`absolute z-30 left-0 right-0 mt-1.5 max-h-80 overflow-y-auto rounded-xl border shadow-xl py-1 ${
                isDarkMode ? "bg-slate-800 border-slate-700" : "bg-white border-slate-200"
              }`}
            >
              {visibleHeats.map((h) => {
                const isSelected = h.id === activeHeatId;
                return (
                  <li key={h.id} role="option" aria-selected={isSelected}>
                    <button
                      type="button"
                      id={`results-heat-option-${h.id}`}
                      onClick={() => {
                        setSelectedHeatId(h.id);
                        setIsPickerOpen(false);
                      }}
                      className={`w-full flex items-start justify-between gap-3 text-left px-3.5 py-2.5 text-sm whitespace-normal break-words leading-snug transition-colors ${
                        isSelected
                          ? "bg-violet-600/15 text-violet-500"
                          : isDarkMode ? "text-slate-100 hover:bg-slate-700" : "text-slate-800 hover:bg-slate-50"
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block font-semibold">{h.name}</span>
                        <span className="block text-xs text-slate-400">{h.division}</span>
                      </span>
                      {isSelected && <Check className="w-4 h-4 mt-0.5 flex-shrink-0" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Main Results Table Card */}
      <div className={`p-6 rounded-2xl border transition-all ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
        <h3 className="text-lg font-bold tracking-tight mb-4 flex items-center gap-2">
          <Medal className="w-5 h-5 text-violet-500" />
          Scoring Matrix
        </h3>

        {hasSideTabs && (
          <div className="flex p-1 mb-4 w-fit rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
            {(["Lead", "Follow"] as const).map((side) => (
              <button
                key={side}
                id={`results-tab-${side === "Lead" ? "leaders" : "followers"}`}
                onClick={() => setSideTab(side)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  sideTab === side
                    ? `${side === "Lead" ? "bg-emerald-600" : "bg-rose-600"} text-white shadow-sm`
                    : "text-slate-600 dark:text-slate-300 hover:bg-slate-250 dark:hover:bg-slate-700/50"
                }`}
              >
                {side === "Lead" ? "Leaders" : "Followers"} ({outcome.results.filter((r) => r.competitor.role === side).length})
              </button>
            ))}
          </div>
        )}

        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className={`${isDarkMode ? "bg-slate-800/50 text-slate-300" : "bg-slate-50 text-slate-500"} text-xs font-semibold font-mono border-b border-slate-200 dark:border-slate-800`}>
                {isFinals && <th className="p-3 w-16">Rank</th>}
                {showBibs && <th className="p-3 w-16">Bib</th>}
                <th className="p-3">Dancer Name</th>
                
                {/* Individual Judge columns */}
                {judges.map((jId) => (
                  <th key={jId} className="p-3 text-center">{jId}</th>
                ))}
                
                {/* Score stats depending on mode */}
                {isRawFinals ? (
                  <th className="p-3 text-right">Relative Placement</th>
                ) : judgingStyle === "raw" ? (
                  <th className="p-3 text-right">Avg Score</th>
                ) : judgingStyle === "placement" ? (
                  <th className="p-3 text-right">Avg Placement</th>
                ) : (
                  <th className="p-3 text-right">Prelim Points</th>
                )}

                {isCallbackHeat && (
                  <>
                    <th className="p-3 text-center">Yes / Alt / No</th>
                    <th className="p-3 text-right">Qualify Cut</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {results.map((res, index) => {
                const cutGroup = getCutGroup(res);
                const showGroupHeading = isCallbackHeat && (index === 0 || getCutGroup(results[index - 1]) !== cutGroup);
                const isNameHidden = isResultNameHidden(res, contestOptions, isFinals, judgingStyle);
                const isWinner = res.rank === 1 && !isCallbackHeat;
                const isSecond = res.rank === 2 && !isCallbackHeat;
                const isThird = res.rank === 3 && !isCallbackHeat;

                return (
                  <React.Fragment key={res.competitor.bib}>
                  {showGroupHeading && (
                    <tr>
                      <td
                        colSpan={judges.length + 5}
                        className={`px-3 pt-4 pb-1.5 text-[10px] font-bold uppercase tracking-wider font-mono ${
                          cutGroup === 0 ? "text-green-500" : cutGroup === 1 ? "text-rose-500" : cutGroup === 2 ? "text-amber-500" : "text-slate-400"
                        }`}
                      >
                        {CUT_GROUP_LABELS[cutGroup]}
                      </td>
                    </tr>
                  )}
                  <tr
                    className={`hover:bg-slate-50/50 dark:hover:bg-slate-800/20 transition-all ${
                      res.qualified && isCallbackHeat ? "bg-green-500/5 dark:bg-green-500/[0.02]" :
                      res.isAlternate && isCallbackHeat ? "bg-amber-500/5 dark:bg-amber-500/[0.02]" : ""
                    }`}
                  >
                    {isFinals && (
                      <td className="p-3 font-mono font-bold">
                        {isWinner ? (
                          <span className="flex items-center gap-1 text-amber-500">
                            🏆 1st
                          </span>
                        ) : isSecond ? (
                          <span className="text-slate-400">🥈 2nd</span>
                        ) : isThird ? (
                          <span className="text-amber-700">🥉 3rd</span>
                        ) : (
                          <span className="text-slate-500 pl-6">{formatPlacement(res.rank)}</span>
                        )}
                      </td>
                    )}
                    {showBibs && <td className="p-3 font-mono font-bold text-violet-500">#{getDisplayBib(res.competitor.bib, currentHeat.contestType)}</td>}
                    <td className="p-3 font-medium">
                      <div>
                        {isNameHidden ? (
                          <span className="italic text-slate-400">Name hidden</span>
                        ) : (
                          <>
                            <span>{res.competitor.name}</span>
                            <span className="text-[10px] text-slate-400 font-mono block sm:inline sm:ml-2">({res.competitor.division})</span>
                          </>
                        )}
                      </div>
                    </td>

                    {/* Judge scores */}
                    {judges.map((jId) => {
                      const details = res.scoresByJudge[jId];
                      return (
                        <td key={jId} className="p-3 text-center font-mono border-l border-slate-200 dark:border-slate-800">
                          {details ? (
                            <div className="flex flex-col items-center justify-center">
                              {judgingStyle === "raw" && details.score > 0 && (
                                <span className="font-bold text-slate-800 dark:text-slate-100 text-xs">
                                  {details.score.toFixed(1)}
                                </span>
                              )}
                              {judgingStyle === "placement" && details.placement < 999 && (
                                <span className="text-[10px] text-violet-500 bg-violet-500/10 dark:bg-violet-500/20 px-1 py-0.5 rounded font-bold">
                                  {details.placement === 1 ? "1st" : details.placement === 2 ? "2nd" : details.placement === 3 ? "3rd" : `${details.placement}th`}
                                </span>
                              )}
                              {judgingStyle === "callback" && details.isCallback !== "-" && (
                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                  details.isCallback === "Yes" ? "bg-green-500/10 text-green-500" :
                                  details.isCallback.startsWith("Alt") ? "bg-amber-500/10 text-amber-500" :
                                  "bg-slate-500/10 text-slate-500"
                                }`}>
                                  {details.isCallback}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-600 dark:text-slate-600">—</span>
                          )}
                        </td>
                      );
                    })}

                    {/* Final Average */}
                    <td className="p-3 text-right font-mono font-bold">
                      {isRawFinals ? (
                        <span className="text-violet-500">{formatRelativePlacements(res.countedPlacements)}</span>
                      ) : judgingStyle === "raw" ? (
                        <span className="text-violet-500">{res.averageScore.toFixed(2)}</span>
                      ) : judgingStyle === "placement" ? (
                        <span className="text-violet-500">{res.averagePlacement === 999 ? "—" : res.averagePlacement.toFixed(2)}</span>
                      ) : (
                        <span className="text-emerald-500">{res.prelimPoints !== undefined ? `${res.prelimPoints.toFixed(1)} pts` : `${res.yesCount} Yes`}</span>
                      )}
                      {res.isTieSettledByChief && (
                        <span title="Tie settled by the Chief Judge" className="ml-1.5 px-1 py-0.5 rounded bg-amber-500/10 text-amber-500 text-[9px] font-bold border border-amber-500/20">CJ</span>
                      )}
                    </td>

                    {/* Callback metrics if applicable */}
                    {isCallbackHeat && (
                      <>
                        <td className="p-3 text-center font-mono font-semibold">
                          <span className="text-green-500">{res.yesCount}Y</span>
                          <span className="text-slate-400 mx-1">/</span>
                          <span className="text-amber-500">{res.altCount}A</span>
                          <span className="text-slate-400 mx-1">/</span>
                          <span className="text-rose-500">{res.noCount}N</span>
                        </td>
                        <td className="p-3 text-right">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            res.qualified
                              ? "bg-green-500/10 text-green-500"
                              : res.tieGroup !== undefined
                                ? "bg-rose-500/10 text-rose-500"
                                : res.isAlternate
                                  ? "bg-amber-500/10 text-amber-500"
                                  : "bg-slate-500/10 text-slate-500"
                          }`}>
                            {res.qualified ? (
                              <>
                                <Check className="w-3 h-3" />
                                Callback
                              </>
                            ) : res.tieGroup !== undefined ? (
                              "Tied"
                            ) : res.isAlternate ? (
                              <>
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                                Alt {res.alternateRank}
                              </>
                            ) : (
                              "Cut"
                            )}
                          </span>
                        </td>
                      </>
                    )}
                  </tr>
                  </React.Fragment>
                );
              })}
              {results.length === 0 && (
                <tr>
                  <td colSpan={10} className="p-6 text-center text-slate-500">
                    No competitor entries found in this heat directory.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {results.some((r) => r.isTieSettledByChief) && (
          <p id="results-cj-legend" className="mt-3 text-[11px] text-slate-400">
            <span className="px-1 py-0.5 mr-1 rounded bg-amber-500/10 text-amber-500 text-[9px] font-bold border border-amber-500/20">CJ</span>
            Tie settled by the Chief Judge.
          </p>
        )}

        {/* Callback Division Boundary visual indicator */}
        {isCallbackHeat && results.length > 0 && (
          <div className="mt-4 p-4 rounded-xl bg-green-500/[0.03] border border-green-500/10 text-slate-400 text-xs flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-green-500 flex-shrink-0" />
              <span>
                The callback threshold is currently set to <strong>{hCallbackCount}</strong>. Dancers listed as <strong>"Callback"</strong> have qualified for the next rounds.
              </span>
            </div>
            {hAlternateCount > 0 && (
              <div className="flex items-center gap-2 pl-6">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                <span>
                  The alternate threshold is set to <strong>{hAlternateCount}</strong>. Dancers listed as <strong>"Alt 1-{hAlternateCount}"</strong> are designated alternates in order of ranking.
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
