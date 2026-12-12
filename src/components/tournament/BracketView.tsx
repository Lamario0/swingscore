import React from "react";
import type { Bracket, BracketMatch, Competitor } from "../../types";
import { getBracketPlacements, getCoupleName, getRoundName } from "../../utils/tournament";

interface Props {
  bracket: Bracket;
  competitors: Pick<Competitor, "bib" | "name">[];
  isDarkMode: boolean;
  // Given, the Chief Judge can tap a side to send it through, or tap it again to undo.
  onPick?: (round: number | "third", match: number, winner: "red" | "blue" | null) => void;
  busyKey?: string | null;
}

// The bracket, round by round, each battle red against blue.
export default function BracketView({ bracket, competitors, isDarkMode, onPick, busyKey }: Props) {
  const [first, second, third] = getBracketPlacements(bracket);
  const roundCount = bracket.rounds.length;

  const side = (m: BracketMatch, color: "red" | "blue", round: number | "third", index: number) => {
    const coupleId = m[color];
    const won = m.winner === color;
    const lost = !!m.winner && !won;
    const canPick = !!onPick && !!m.red && !!m.blue;
    const key = `${round}:${index}`;
    const palette = color === "red"
      ? (won ? "bg-rose-600 border-rose-600 text-white" : "border-rose-500/40 text-rose-500 bg-rose-500/5")
      : (won ? "bg-blue-600 border-blue-600 text-white" : "border-blue-500/40 text-blue-500 bg-blue-500/5");
    return (
      <button
        type="button"
        id={`bracket-${round}-${index}-${color}`}
        disabled={!canPick || busyKey === key}
        onClick={() => onPick?.(round, index, won ? null : color)}
        className={`w-full min-h-[44px] px-3 py-2 rounded-lg border text-left text-xs font-semibold transition-all ${palette} ${lost ? "opacity-40 line-through" : ""} ${canPick ? "cursor-pointer hover:brightness-110" : "cursor-default"}`}
      >
        <span className="block text-[9px] font-mono uppercase tracking-wider opacity-80">{color === "red" ? "Red" : "Blue"}{won ? (round === "third" ? " · 3rd" : round === roundCount - 1 ? " · 1st" : " · advances") : ""}</span>
        {coupleId ? getCoupleName(coupleId, competitors) : <span className="italic opacity-60">{round === "third" ? "Semifinal loser" : "Winner of the battle before"}</span>}
      </button>
    );
  };

  const battle = (m: BracketMatch, round: number | "third", index: number) => (
    <div key={`${round}-${index}`} className={`rounded-xl border p-2 space-y-1.5 ${isDarkMode ? "border-slate-700 bg-slate-900/60" : "border-slate-200 bg-white"}`}>
      {side(m, "red", round, index)}
      <p className="text-center text-[9px] font-mono font-bold text-slate-400">VS</p>
      {side(m, "blue", round, index)}
    </div>
  );

  return (
    <div id="bracket-view" className="space-y-4">
      <div className="flex gap-4 overflow-x-auto pb-2">
        {bracket.rounds.map((round, r) => (
          <div key={r} className="min-w-[220px] flex-1 flex flex-col">
            <h4 className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-400 mb-2">{getRoundName(r, roundCount)}</h4>
            <div className="flex-1 flex flex-col justify-around gap-3">
              {round.battles.map((m, i) => battle(m, r, i))}
            </div>
          </div>
        ))}
      </div>
      {bracket.thirdPlace && (
        <div className="max-w-[260px]">
          <h4 className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-400 mb-2">3rd-place battle</h4>
          {battle(bracket.thirdPlace, "third", 0)}
        </div>
      )}
      <div className={`rounded-xl border p-3 text-xs space-y-1 ${isDarkMode ? "border-slate-700" : "border-slate-200"}`}>
        {[first, second, third].map((id, i) => (
          <p key={i}><span className="font-mono font-bold text-violet-500">{["1st", "2nd", "3rd"][i]}</span> {id ? getCoupleName(id, competitors) : <span className="text-slate-400 italic">not decided yet</span>}</p>
        ))}
      </div>
    </div>
  );
}
