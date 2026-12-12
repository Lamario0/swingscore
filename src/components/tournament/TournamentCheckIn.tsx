import React, { useState } from "react";
import { Search, Trash2, Shuffle, Lock, Unlock, UserPlus } from "lucide-react";
import type { Competitor, Heat } from "../../types";
import { apiRequest } from "../../utils/api";
import { getBracketRosterProblem, getCoupleName, getHiLowRosterProblem, getHiLowTier, isBracketHeat } from "../../utils/tournament";
import { getHeatStatus, isActiveInHeat } from "../../utils/partners";
import BracketView from "./BracketView";

interface Props {
  heat: Heat;
  competitors: Competitor[];
  isFinalized: boolean;
  onSetFinalized: (finalized: boolean) => Promise<void>;
  onCheckInToggle: (bib: string, heatId: string, checkedIn: boolean, scratched?: boolean) => Promise<void>;
  isDarkMode: boolean;
}

const normalize = (text: string) => text.trim().toLowerCase();

// A Tournament's check-in sheet for the Floor Coordinators. It starts empty:
// they add dancers from registration, at any level, as Leaders or Followers.
// A Bracket Tournament is then drawn here; a Hi-Low is drawn by the Admin.
// A Hi-Low final keeps its prelim's couples, so only check-in happens here.
export default function TournamentCheckIn({ heat, competitors, isFinalized, onSetFinalized, onCheckInToggle, isDarkMode }: Props) {
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  const isBracket = isBracketHeat(heat);
  const isFinal = !!heat.sourceHeatId;
  const allEntries = heat.tournamentEntries || [];
  const byBib = new Map(competitors.map((c) => [c.bib, c]));
  const isIn = (bib: string) => isActiveInHeat(byBib.get(bib) || {}, heat.id);
  // Only checked-in dancers are drawn.
  const entries = allEntries.filter((e) => isIn(e.bib));
  const problem = isBracket ? getBracketRosterProblem(entries) : getHiLowRosterProblem(entries);
  const needsDraw = isBracket && !heat.bracket;
  const canFinalize = isFinal || (!problem && !needsDraw);

  const run = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    setError("");
    try {
      await work();
    } catch (err: any) {
      setError(err?.message || "That didn't work. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const addDancer = (bib: string, role: "Lead" | "Follow") =>
    run(`add-${bib}`, () => apiRequest("/api/tournament/entry", { heatId: heat.id, bib, role })).then(() => setSearch(""));
  const removeDancer = (bib: string) => run(`remove-${bib}`, () => apiRequest("/api/tournament/entry", { heatId: heat.id, bib, remove: true }));
  const draw = () => run("draw", () => apiRequest("/api/tournament/draw", { heatId: heat.id }));

  const card = `rounded-2xl border p-4 ${isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"}`;
  const tierBadge = (tier?: string) => tier && (
    <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border ${tier === "High" ? "text-amber-500 bg-amber-500/10 border-amber-500/20" : "text-sky-500 bg-sky-500/10 border-sky-500/20"}`}>{tier}</span>
  );

  const matches = search.trim()
    ? competitors.filter((c) => !allEntries.some((e) => e.bib === c.bib) && (normalize(c.name).includes(normalize(search)) || c.bib === search.trim())).slice(0, 8)
    : [];

  const sideList = (role: "Lead" | "Follow", title: string) => {
    const list = allEntries.filter((e) => e.role === role);
    const inCount = list.filter((e) => isIn(e.bib)).length;
    return (
      <div>
        <h4 className={`text-xs font-bold uppercase tracking-wider mb-2 ${role === "Lead" ? "text-sky-500" : "text-pink-500"}`}>{title} ({inCount} in{inCount < list.length ? ` of ${list.length}` : ""})</h4>
        {list.length === 0 && <p className="text-xs text-slate-400 italic">None added yet.</p>}
        <ul className="space-y-1.5">
          {list.map((e) => {
            const c = byBib.get(e.bib);
            return (
              <li key={e.bib} id={`tournament-entry-${e.bib}`} className={`flex items-center gap-2 px-3 min-h-[44px] rounded-lg border ${isDarkMode ? "border-slate-800 bg-slate-800/40" : "border-slate-100 bg-slate-50"}`}>
                <span className="font-mono font-bold text-violet-500 text-xs">#{e.bib}</span>
                <span className="text-sm flex-1 min-w-0 truncate">{c?.name || "Unknown dancer"}</span>
                {tierBadge(e.tier)}
                <button
                  type="button"
                  id={`tournament-checkin-${e.bib}`}
                  disabled={isFinalized || busy === `in-${e.bib}`}
                  onClick={() => run(`in-${e.bib}`, () => onCheckInToggle(e.bib, heat.id, !isIn(e.bib)))}
                  className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-bold ${isIn(e.bib) ? "bg-emerald-600 border-emerald-600 text-white" : "border-slate-400/40 text-slate-400"}`}
                >
                  {isIn(e.bib) ? "✓ In" : "Check in"}
                </button>
                {!isFinalized && (
                  <button type="button" aria-label={`Remove ${c?.name || e.bib}`} disabled={busy === `remove-${e.bib}`} onClick={() => removeDancer(e.bib)} className="p-2 rounded-lg text-slate-400 hover:text-rose-500">
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  const couplesList = () => {
    const repeats = new Set(heat.repeatCoupleIds || []);
    return (
      <ol className="space-y-1.5">
        {(heat.couples || []).map((cp, i) => {
          const status = (bib: string) => getHeatStatus(byBib.get(bib) || {}, heat.id).checkedIn;
          return (
            <li key={cp.id} className={`flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg border text-sm ${isDarkMode ? "border-slate-800" : "border-slate-100"}`}>
              <span className="font-mono text-xs text-slate-400 w-6">{i + 1}.</span>
              <span className="flex-1 min-w-0">{getCoupleName(cp.id, competitors)}</span>
              {repeats.has(cp.id) && <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border text-violet-500 bg-violet-500/10 border-violet-500/20">Dancing again</span>}
              {isFinal && [cp.leadBib, cp.followBib].map((bib) => (
                <button
                  key={bib}
                  type="button"
                  disabled={isFinalized || busy === `check-${bib}`}
                  onClick={() => run(`check-${bib}`, () => onCheckInToggle(bib, heat.id, !status(bib)))}
                  className={`min-h-[36px] px-2.5 rounded-lg text-xs font-bold border ${status(bib) ? "bg-emerald-600 border-emerald-600 text-white" : "border-slate-400/40 text-slate-400"}`}
                >
                  {status(bib) ? "✓ " : "Check in "}{byBib.get(bib)?.name.split(" ")[0] || `#${bib}`}{status(bib) ? " in" : ""}
                </button>
              ))}
            </li>
          );
        })}
      </ol>
    );
  };

  return (
    <div id="tournament-check-in" className="space-y-4">
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold">{heat.name}</h3>
            <p className="text-xs text-slate-400">
              {isFinal
                ? "These couples come from the prelim. Check each partner in, then finalize."
                : isBracket
                  ? "Check in the registered dancers (or add others), draw the couples and the bracket, then finalize."
                  : "Check in the registered dancers (or add others), then finalize. The Admin draws the High/Low couples."}
            </p>
          </div>
          <button
            id="tournament-finalize-btn"
            type="button"
            disabled={busy === "finalize" || (!isFinalized && !canFinalize)}
            onClick={() => run("finalize", () => onSetFinalized(!isFinalized))}
            className={`min-h-[44px] px-4 rounded-xl text-sm font-bold flex items-center gap-2 ${
              isFinalized ? "bg-slate-500/15 text-slate-400" : canFinalize ? "bg-violet-600 text-white hover:bg-violet-700" : "bg-slate-500/15 text-slate-400 cursor-not-allowed"
            }`}
          >
            {isFinalized ? <><Unlock className="w-4 h-4" /> Reopen sheet</> : <><Lock className="w-4 h-4" /> Finalize check-in</>}
          </button>
        </div>
        {!isFinal && problem && <p id="tournament-roster-problem" className="mt-3 text-xs text-amber-500 font-semibold">{problem}</p>}
        {!isFinal && !problem && needsDraw && <p className="mt-3 text-xs text-amber-500 font-semibold">Draw the couples and bracket before finalizing.</p>}
        {error && <p role="alert" className="mt-3 text-xs text-rose-500 font-semibold">{error}</p>}
      </div>

      {!isFinal && !isFinalized && (
        <div className={card}>
          <label htmlFor="tournament-search" className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5 mb-2"><UserPlus className="w-4 h-4" /> Add a dancer from registration</label>
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              id="tournament-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name or bib"
              className={`w-full pl-9 pr-3 min-h-[44px] text-sm rounded-xl border focus:outline-none focus:ring-1 focus:ring-violet-500 ${isDarkMode ? "bg-slate-800 border-slate-700" : "bg-slate-50 border-slate-200"}`}
            />
          </div>
          {search.trim() && matches.length === 0 && <p className="text-xs text-slate-400 mt-2">No registered dancer matches, or they're already on this sheet.</p>}
          <ul className="mt-2 space-y-1.5">
            {matches.map((c) => {
              const tier = isBracket ? null : getHiLowTier(heat.hiLowLevels, c.division);
              const blocked = !isBracket && !tier;
              return (
                <li key={c.bib} className={`flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg border ${isDarkMode ? "border-slate-800" : "border-slate-100"}`}>
                  <span className="font-mono font-bold text-violet-500 text-xs">#{c.bib}</span>
                  <span className="text-sm flex-1 min-w-0">{c.name} <span className="text-xs text-slate-400">· {c.division}</span></span>
                  {tierBadge(tier || undefined)}
                  {blocked ? (
                    <span className="text-[11px] text-amber-500">{c.division} isn't a High or Low level</span>
                  ) : (
                    (["Lead", "Follow"] as const).map((role) => (
                      <button
                        key={role}
                        type="button"
                        id={`tournament-add-${c.bib}-${role}`}
                        disabled={busy === `add-${c.bib}`}
                        onClick={() => addDancer(c.bib, role)}
                        className={`min-h-[40px] px-3 rounded-lg text-xs font-bold text-white ${role === "Lead" ? "bg-sky-600 hover:bg-sky-700" : "bg-pink-600 hover:bg-pink-700"}`}
                      >
                        + {role === "Lead" ? "Leader" : "Follower"}
                      </button>
                    ))
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {!isFinal && (
        <div className={`${card} grid grid-cols-1 md:grid-cols-2 gap-5`}>
          {sideList("Lead", "Leaders")}
          {sideList("Follow", "Followers")}
        </div>
      )}

      {isBracket && !isFinal && (
        <div className={card}>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">Bracket</h4>
            {!isFinalized && (
              <button
                id="tournament-draw-btn"
                type="button"
                disabled={!!problem || busy === "draw"}
                onClick={draw}
                className={`min-h-[44px] px-4 rounded-xl text-sm font-bold flex items-center gap-2 ${problem ? "bg-slate-500/15 text-slate-400 cursor-not-allowed" : "bg-violet-600 text-white hover:bg-violet-700"}`}
              >
                <Shuffle className="w-4 h-4" /> {heat.bracket ? "Draw again" : "Draw couples & bracket"}
              </button>
            )}
          </div>
          {heat.bracket
            ? <BracketView bracket={heat.bracket} competitors={competitors} isDarkMode={isDarkMode} />
            : <p className="text-xs text-slate-400">Leaders and followers are paired at random, and each battle puts a red couple against a blue couple.</p>}
        </div>
      )}

      {!isBracket && (heat.couples || []).length > 0 && (
        <div className={card}>
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3">Couples ({heat.couples!.length})</h4>
          {couplesList()}
        </div>
      )}
    </div>
  );
}
