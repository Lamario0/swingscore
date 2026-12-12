import React from "react";
import { LEVELS } from "../../utils/tournament";

interface Props {
  high: string[];
  low: string[];
  disabled?: boolean;
  isDarkMode: boolean;
  onChange: (high: string[], low: string[]) => void;
}

// Contest Configuration for a Hi-Low: which registered levels count as High and
// which as Low. A level belongs to one group at most, so ticking it on one side
// takes it off the other.
export default function HiLowLevelPicker({ high, low, disabled, isDarkMode, onChange }: Props) {
  const toggle = (group: "high" | "low", level: string) => {
    const mine = group === "high" ? high : low;
    const other = group === "high" ? low : high;
    const nextMine = mine.includes(level) ? mine.filter((l) => l !== level) : [...mine, level];
    const nextOther = other.filter((l) => l !== level);
    const order = (list: string[]) => LEVELS.filter((l) => list.includes(l));
    if (group === "high") onChange(order(nextMine), order(nextOther));
    else onChange(order(nextOther), order(nextMine));
  };

  const column = (group: "high" | "low", title: string, chosen: string[]) => (
    <fieldset className="flex-1 min-w-0" disabled={disabled}>
      <legend className={`text-[10px] font-semibold font-mono uppercase tracking-wider mb-1.5 ${group === "high" ? "text-amber-500" : "text-sky-500"}`}>{title}</legend>
      <div className="space-y-1">
        {LEVELS.map((level) => (
          <label key={level} className={`flex items-center gap-2 text-xs min-h-[32px] px-2 rounded-lg ${disabled ? "opacity-50" : "cursor-pointer"} ${isDarkMode ? "hover:bg-slate-800" : "hover:bg-slate-100"}`}>
            <input
              type="checkbox"
              id={`hilow-${group}-${level}`}
              checked={chosen.includes(level)}
              onChange={() => toggle(group, level)}
              className="accent-violet-600"
            />
            {level}
          </label>
        ))}
      </div>
    </fieldset>
  );

  const missing = high.length === 0 || low.length === 0;
  return (
    <div id="hilow-levels" className={`rounded-xl border p-3 ${isDarkMode ? "border-slate-700 bg-slate-800/40" : "border-slate-200 bg-slate-50"}`}>
      <p className="text-[10px] font-semibold text-slate-400 font-mono uppercase tracking-wider mb-1">Hi-Low levels</p>
      <p className="text-[11px] text-slate-400 mb-2.5 leading-relaxed">Dancers are High or Low by the level they registered with. High leaders dance with Low followers, and Low leaders with High followers.</p>
      <div className="flex gap-3">
        {column("high", "High", high)}
        {column("low", "Low", low)}
      </div>
      {missing && <p className="text-[11px] text-amber-500 mt-2 font-semibold">Choose at least one High level and one Low level before creating the check-in sheet.</p>}
    </div>
  );
}
