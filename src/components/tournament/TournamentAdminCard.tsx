import React, { useState } from "react";
import { Shuffle, Swords } from "lucide-react";
import type { Competitor, Heat } from "../../types";
import { apiRequest } from "../../utils/api";
import { getCoupleName, isBracketHeat } from "../../utils/tournament";
import { isActiveInHeat } from "../../utils/partners";
import BracketView from "./BracketView";

interface Props {
  heat: Heat;
  competitors: Competitor[];
  isFinalized: boolean;
  hasScores: boolean;
  isDarkMode: boolean;
}

// The Admin's view of a Tournament: a Hi-Low's draw (once the Floor
// Coordinators have finalized its sheet), or a Bracket Tournament's bracket,
// which the Admin can correct as well as the Chief Judge.
export default function TournamentAdminCard({ heat, competitors, isFinalized, hasScores, isDarkMode }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState<string[]>([]);
  const isBracket = isBracketHeat(heat);
  // Only checked-in dancers are drawn.
  const entries = (heat.tournamentEntries || []).filter((e) => {
    const dancer = competitors.find((c) => c.bib === e.bib);
    return !!dancer && isActiveInHeat(dancer, heat.id);
  });
  const couples = heat.couples || [];
  const repeats = new Set(heat.repeatCoupleIds || []);

  const run = async (key: string, work: () => Promise<void>) => {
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

  const draw = () => run("draw", async () => {
    const result = await apiRequest<{ notes: string[] }>("/api/tournament/draw", { heatId: heat.id });
    setNotes(result.notes || []);
  });

  const pick = (round: number | "third", match: number, winner: "red" | "blue" | null) =>
    run(`${round}:${match}`, () => apiRequest("/api/tournament/bracket", { heatId: heat.id, round, match, winner }));

  const count = (role: string, tier: string) => entries.filter((e) => e.role === role && e.tier === tier).length;

  return (
    <div id="tournament-admin-card" className={`p-6 rounded-2xl border ${isDarkMode ? "bg-slate-900 border-slate-800 text-slate-100" : "bg-white border-slate-200 shadow-sm text-slate-800"}`}>
      <div className="flex items-center gap-2 mb-1">
        <Swords className="w-5 h-5 text-violet-500" />
        <h2 className="text-lg font-bold tracking-tight">{isBracket ? "Bracket" : "Hi-Low couples"}</h2>
      </div>
      <p className="text-xs text-slate-400 mb-4">{heat.name}</p>
      {error && <p role="alert" className="mb-3 text-xs text-rose-500 font-semibold">{error}</p>}

      {isBracket ? (
        heat.bracket
          ? <BracketView bracket={heat.bracket} competitors={competitors} isDarkMode={isDarkMode} onPick={isFinalized ? pick : undefined} busyKey={busy} />
          : <p className="text-xs text-slate-400">The Floor Coordinators haven't drawn the bracket yet. They add the dancers on the check-in sheet, then draw the couples.</p>
      ) : heat.sourceHeatId ? (
        <ol className="space-y-1 text-sm">
          {couples.map((c, i) => <li key={c.id}><span className="font-mono text-xs text-slate-400">{i + 1}.</span> {getCoupleName(c.id, competitors)}</li>)}
        </ol>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-slate-400">
            On the sheet: {count("Lead", "High")} High leaders, {count("Follow", "Low")} Low followers, {count("Lead", "Low")} Low leaders, {count("Follow", "High")} High followers.
            High leaders dance with Low followers, and Low leaders with High followers.
          </p>
          <button
            id="hilow-draw-btn"
            type="button"
            disabled={!isFinalized || hasScores || busy === "draw"}
            onClick={draw}
            className={`min-h-[44px] px-4 rounded-xl text-sm font-bold flex items-center gap-2 ${
              !isFinalized || hasScores ? "bg-slate-500/15 text-slate-400 cursor-not-allowed" : "bg-violet-600 text-white hover:bg-violet-700"
            }`}
          >
            <Shuffle className="w-4 h-4" /> {couples.length ? "Draw the couples again" : "Draw the couples"}
          </button>
          {!isFinalized && <p className="text-xs text-amber-500 font-semibold">The Floor Coordinators need to finalize the check-in sheet first.</p>}
          {hasScores && <p className="text-xs text-slate-400">Judges have started scoring, so the couples are set.</p>}
          {notes.map((n) => <p key={n} className="text-xs text-violet-500 font-semibold">{n}</p>)}
          {(heat.unpairedBibs || []).length > 0 && (
            <p className="text-xs text-amber-500">Not paired: {heat.unpairedBibs!.map((b) => competitors.find((c) => c.bib === b)?.name || `#${b}`).join(", ")}</p>
          )}
          {couples.length > 0 && (
            <ol id="hilow-couples" className="space-y-1 text-sm">
              {couples.map((c, i) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-slate-400 w-6">{i + 1}.</span>
                  {getCoupleName(c.id, competitors)}
                  {repeats.has(c.id) && <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border text-violet-500 bg-violet-500/10 border-violet-500/20">Dancing again</span>}
                </li>
              ))}
            </ol>
          )}
          {repeats.size > 0 && <p className="text-xs text-slate-400">Couples dancing again are listed last, so you can put them in their own heats.</p>}
        </div>
      )}
    </div>
  );
}
