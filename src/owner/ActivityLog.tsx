import React, { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { ActivityLogEntry } from "../types";
import { copyText } from "../utils/clipboard";
import { ownerRequest } from "./ownerApi";

// A gateway's activity log in the owner console: sign-ins, what each portal
// changed, refusals and errors (from the server and from devices' browsers),
// billing and practice-clock changes. Newest first; kept for 30 days.
const LEVEL_STYLES: Record<ActivityLogEntry["level"], string> = {
  info: "text-slate-400",
  warn: "text-amber-400",
  error: "text-rose-400"
};

const PORTAL_SHORT: Record<string, string> = {
  admin: "Admin", judge: "Judge", coordinator: "Coordinator", scoring: "Scoring", competitor: "Registration"
};

const formatTime = (at: number) =>
  new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });

const describeWho = (entry: ActivityLogEntry) => {
  const portals = (entry.roles || []).map((r) => PORTAL_SHORT[r] || r).join(" + ");
  return [entry.judgeName, portals || (entry.device ? "Connected device" : ""), entry.device && `device ${entry.device}`].filter(Boolean).join(" · ");
};

const asText = (entries: ActivityLogEntry[]) =>
  entries.map((e) => [
    new Date(e.at).toISOString(), e.level.toUpperCase(), e.kind, e.message,
    describeWho(e), e.route ? `${e.route}${e.status ? ` (${e.status})` : ""}` : "",
    e.details ? JSON.stringify(e.details) : ""
  ].filter(Boolean).join(" | ")).join("\n");

export default function ActivityLog({ communityId }: { communityId: string }) {
  const [entries, setEntries] = useState<ActivityLogEntry[]>([]);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = async (before?: number) => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: "100" });
      if (before) params.set("before", String(before));
      if (onlyProblems) params.set("level", "problems");
      const result = await ownerRequest<{ entries: ActivityLogEntry[]; hasMore: boolean }>(
        `/api/owner/gateways/${communityId}/log?${params}`, undefined, "GET"
      );
      setEntries((prev) => (before ? [...prev, ...result.entries] : result.entries));
      setHasMore(result.hasMore);
    } catch (err: any) {
      setError(err.message || "Couldn't load the log");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [communityId, onlyProblems]);

  return (
    <div id={`activity-log-${communityId}`} className="space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer select-none">
          <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} className="cursor-pointer" />
          Only problems
        </label>
        <span className="flex-1" />
        <button
          type="button"
          onClick={async () => {
            await copyText(asText(entries));
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          disabled={entries.length === 0}
          className="px-2.5 py-1 text-[11px] rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
        >
          {copied ? "Copied" : "Copy"}
        </button>
        <button
          type="button"
          onClick={() => load()}
          disabled={loading}
          aria-label="Refresh the log"
          className="p-1.5 rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {error && <p className="text-xs font-semibold text-rose-400">{error}</p>}

      <ol className="max-h-96 overflow-y-auto rounded-xl border border-slate-800 divide-y divide-slate-800">
        {entries.map((entry) => {
          const isOpen = openId === entry.id;
          const hasMoreInfo = !!(entry.details || entry.route);
          return (
            <li key={entry.id} className="px-3 py-2 text-xs">
              <button
                type="button"
                onClick={() => hasMoreInfo && setOpenId(isOpen ? null : entry.id)}
                className={`w-full text-left ${hasMoreInfo ? "cursor-pointer" : "cursor-default"}`}
              >
                <span className="flex items-baseline gap-2">
                  <span className="text-[10px] font-mono text-slate-500 whitespace-nowrap">{formatTime(entry.at)}</span>
                  <span className={`text-[10px] font-mono font-bold uppercase ${LEVEL_STYLES[entry.level]}`}>{entry.kind}</span>
                </span>
                <span className={`block mt-0.5 break-words ${entry.level === "info" ? "text-slate-200" : LEVEL_STYLES[entry.level]}`}>{entry.message}</span>
                {describeWho(entry) && <span className="block text-[10px] text-slate-500 mt-0.5">{describeWho(entry)}</span>}
              </button>
              {isOpen && (
                <pre className="mt-1.5 p-2 rounded-lg bg-slate-950 text-[10px] text-slate-400 whitespace-pre-wrap break-words">
                  {[entry.route && `${entry.route}${entry.status ? ` → ${entry.status}` : ""}`, entry.details && JSON.stringify(entry.details, null, 2)].filter(Boolean).join("\n")}
                </pre>
              )}
            </li>
          );
        })}
        {!loading && entries.length === 0 && !error && (
          <li className="px-3 py-4 text-xs text-slate-500 text-center">{onlyProblems ? "No problems logged." : "Nothing logged yet."}</li>
        )}
      </ol>

      {hasMore && (
        <button
          type="button"
          disabled={loading}
          onClick={() => load(entries[entries.length - 1]?.at)}
          className="w-full py-1.5 text-[11px] rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
        >
          Load older
        </button>
      )}
    </div>
  );
}
