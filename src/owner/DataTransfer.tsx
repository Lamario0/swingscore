import React, { useState } from "react";
import { CreditCard, Download, Upload } from "lucide-react";
import type { OwnerGateway } from "../types";
import { platform } from "./native";
import { ownerRequest } from "./ownerApi";

// Moving a community to a new gateway: download a gateway's data as a file, or
// replace a gateway's data with another gateway's or with a downloaded file.
// The gateway's code, passcodes, links and spreadsheet are never part of it.
interface Props {
  gateway: OwnerGateway;
  others: OwnerGateway[];
  onChange: (gateway: OwnerGateway) => void;
}

interface Counts { dancers: number; contests: number; scores: number; results: number }

interface LoadedFile {
  fileName: string;
  data: unknown;
  gatewayName: string;
  exportedAt: number;
  counts: Counts;
}

const FILE_SOURCE = "file";
const buttonClass = "inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200";

const describeCounts = ({ dancers, contests, scores }: Counts) =>
  `${dancers} dancer${dancers === 1 ? "" : "s"}, ${contests} contest${contests === 1 ? "" : "s"}, ${scores} score${scores === 1 ? "" : "s"}`;

const fileNameFor = (name: string) =>
  `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "gateway"}-swingscore-${new Date().toISOString().slice(0, 10)}.json`;

// What a downloaded file holds, read on this device before anything is sent.
function readFile(fileName: string, text: string): LoadedFile {
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That file isn't a SwingScore gateway download");
  }
  if (data?.format !== "swingscore-gateway-data" || !data.state) throw new Error("That file isn't a SwingScore gateway download");
  const { competitors = [], heats = [], scores = [], settings = {} } = data.state;
  return {
    fileName,
    data,
    gatewayName: String(data.gatewayName || "another gateway"),
    exportedAt: Number(data.exportedAt) || 0,
    counts: { dancers: competitors.length, contests: heats.length, scores: scores.length, results: settings.completedResults?.length || 0 }
  };
}

export default function DataTransfer({ gateway, others, onChange }: Props) {
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ text: string; isError: boolean } | null>(null);
  const [isReplacing, setIsReplacing] = useState(false);
  const [source, setSource] = useState("");
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [typedName, setTypedName] = useState("");
  const [isMovingPlan, setIsMovingPlan] = useState(false);
  const [planSource, setPlanSource] = useState("");
  const [planTypedName, setPlanTypedName] = useState("");
  const base = `/api/owner/gateways/${gateway.communityId}`;
  const id = gateway.communityId;
  const sourceGateway = others.find((other) => other.communityId === source);
  // Gateways with a subscription that could follow its community here.
  const subscribed = others.filter((other) => other.organizerEmail && other.status !== "trial");
  const planGateway = subscribed.find((other) => other.communityId === planSource);
  const isPlanReady = !!planGateway && planTypedName.trim() === gateway.name;
  const isReady = (source === FILE_SOURCE ? !!file : !!sourceGateway) && typedName.trim() === gateway.name;

  const download = async () => {
    setBusy("Downloading");
    setNote(null);
    try {
      const data = await ownerRequest(`${base}/export`, undefined, "GET");
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = fileNameFor(gateway.name);
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      const { competitors, heats, scores } = data.state;
      setNote({ text: `Downloaded ${describeCounts({ dancers: competitors.length, contests: heats.length, scores: scores.length, results: 0 })}. The file holds dancers' emails, so keep it private.`, isError: false });
    } catch (err: any) {
      setNote({ text: err.message, isError: true });
    } finally {
      setBusy("");
    }
  };

  const chooseFile = async (chosen: File | undefined) => {
    setFile(null);
    setNote(null);
    if (!chosen) return;
    try {
      setFile(readFile(chosen.name, await chosen.text()));
    } catch (err: any) {
      setNote({ text: err.message, isError: true });
    }
  };

  const closeReplace = () => {
    setIsReplacing(false);
    setSource("");
    setFile(null);
    setTypedName("");
  };

  const replace = async () => {
    if (!isReady) return;
    setBusy("Replacing");
    setNote(null);
    try {
      const body = source === FILE_SOURCE ? { data: file!.data } : { fromGatewayId: source };
      const result = await ownerRequest<{ gateway: OwnerGateway; counts: Counts }>(`${base}/import`, { ...body, confirmName: typedName.trim() });
      onChange(result.gateway);
      closeReplace();
      setNote({ text: `Data replaced: ${gateway.name} now has ${describeCounts(result.counts)}.`, isError: false });
    } catch (err: any) {
      setNote({ text: err.message, isError: true });
    } finally {
      setBusy("");
    }
  };

  const closeMovePlan = () => {
    setIsMovingPlan(false);
    setPlanSource("");
    setPlanTypedName("");
  };

  const movePlan = async () => {
    if (!isPlanReady) return;
    setBusy("Moving");
    setNote(null);
    try {
      const result = await ownerRequest<{ gateway: OwnerGateway; from: OwnerGateway }>(`${base}/move-subscription`, {
        fromGatewayId: planSource, confirmName: planTypedName.trim()
      });
      onChange(result.from);
      onChange(result.gateway);
      closeMovePlan();
      setNote({ text: `${result.gateway.organizerEmail}'s subscription is on ${gateway.name} now, and ${result.from.name} is locked.`, isError: false });
    } catch (err: any) {
      setNote({ text: err.message, isError: true });
    } finally {
      setBusy("");
    }
  };

  return (
    <div id={`data-transfer-${id}`} className="space-y-2">
      <p className="text-xs text-slate-400">
        Move a community to another gateway: its dancers, contests, scores, results and settings. Gateway codes, passcodes, links and spreadsheets stay with each gateway.
      </p>
      <div className="flex flex-wrap gap-2">
        {platform === "android" ? (
          <p className="text-[11px] text-slate-500">Downloading works in the desktop app or a browser.</p>
        ) : (
          <button type="button" id={`download-data-${id}`} onClick={download} disabled={!!busy} className={buttonClass}>
            <Download className="w-3.5 h-3.5" />
            {busy === "Downloading" ? "Downloading…" : "Download data"}
          </button>
        )}
        {!isMovingPlan && (
          <button type="button" id={`move-plan-${id}`} onClick={() => { setIsMovingPlan(true); setNote(null); }} disabled={!!busy} className={buttonClass}>
            <CreditCard className="w-3.5 h-3.5" />
            Move subscription here…
          </button>
        )}
        {!isReplacing && (
          <button type="button" id={`replace-data-${id}`} onClick={() => { setIsReplacing(true); setNote(null); }} disabled={!!busy} className={buttonClass}>
            <Upload className="w-3.5 h-3.5" />
            Replace data…
          </button>
        )}
      </div>

      {isReplacing && (
        <div className="p-3 rounded-xl border border-rose-500/30 bg-rose-500/5 space-y-2.5">
          <label className="block text-xs text-slate-300">
            Bring the data from
            <select
              id={`replace-source-${id}`}
              value={source}
              onChange={(e) => { setSource(e.target.value); setFile(null); setNote(null); }}
              className="mt-1 w-full px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-100"
            >
              <option value="">Choose…</option>
              <option value={FILE_SOURCE}>A downloaded file</option>
              {others.length > 0 && (
                <optgroup label="Another gateway">
                  {others.map((other) => (
                    <option key={other.communityId} value={other.communityId}>{other.name}</option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>

          {source === FILE_SOURCE && (
            <div className="space-y-1">
              <input
                type="file"
                id={`replace-file-${id}`}
                accept="application/json,.json"
                onChange={(e) => chooseFile(e.target.files?.[0])}
                className="block w-full text-xs text-slate-300 file:mr-2 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:bg-slate-800 file:text-slate-200"
              />
              {file && (
                <p className="text-[11px] text-slate-400">
                  {file.gatewayName}{file.exportedAt ? `, downloaded ${new Date(file.exportedAt).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}: {describeCounts(file.counts)}
                </p>
              )}
            </div>
          )}

          <p className="text-xs text-rose-300">
            Everything {gateway.name} has now (dancers, contests, scores and results) is replaced
            {sourceGateway ? ` with a copy of ${sourceGateway.name}'s` : file ? " with the file's" : ""}. This can't be undone, so download its data first if any of it matters.
            {sourceGateway ? ` ${sourceGateway.name} itself isn't changed.` : ""}
          </p>

          <label className="block text-xs text-slate-300">
            Type <span className="font-semibold text-slate-100">{gateway.name}</span> to confirm
            <input
              type="text"
              id={`replace-confirm-${id}`}
              value={typedName}
              onChange={(e) => setTypedName(e.target.value)}
              autoComplete="off"
              className="mt-1 w-full px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-100"
            />
          </label>

          <div className="flex gap-2">
            <button
              type="button"
              id={`replace-confirm-button-${id}`}
              onClick={replace}
              disabled={!isReady || !!busy}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed bg-rose-600 hover:bg-rose-500 border-rose-500 text-white"
            >
              {busy === "Replacing" ? "Replacing…" : "Replace data"}
            </button>
            <button type="button" onClick={closeReplace} disabled={!!busy} className={buttonClass}>Cancel</button>
          </div>
        </div>
      )}

      {isMovingPlan && (
        <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-2.5">
          {subscribed.length === 0 ? (
            <p className="text-xs text-slate-300">No other gateway has a subscription to move.</p>
          ) : (
            <>
              <label className="block text-xs text-slate-300">
                The subscription is on
                <select
                  id={`move-plan-source-${id}`}
                  value={planSource}
                  onChange={(e) => { setPlanSource(e.target.value); setNote(null); }}
                  className="mt-1 w-full px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-100"
                >
                  <option value="">Choose…</option>
                  {subscribed.map((other) => (
                    <option key={other.communityId} value={other.communityId}>{other.name} ({other.organizerEmail})</option>
                  ))}
                </select>
              </label>
              <p className="text-xs text-amber-200">
                {planGateway
                  ? `${planGateway.organizerEmail}'s sign-in, billing and "Open my gateway" move to ${gateway.name}, which takes on the subscription's status. ${planGateway.name} is locked; you can unlock or delete it afterwards. Nothing changes in Stripe.`
                  : "The subscriber's sign-in, billing and \"Open my gateway\" move here. Nothing changes in Stripe."}
                {" "}Move the data first with Replace data if it should come too.
              </p>
              <label className="block text-xs text-slate-300">
                Type <span className="font-semibold text-slate-100">{gateway.name}</span> to confirm
                <input
                  type="text"
                  id={`move-plan-confirm-${id}`}
                  value={planTypedName}
                  onChange={(e) => setPlanTypedName(e.target.value)}
                  autoComplete="off"
                  className="mt-1 w-full px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-100"
                />
              </label>
            </>
          )}
          <div className="flex gap-2">
            {subscribed.length > 0 && (
              <button
                type="button"
                id={`move-plan-button-${id}`}
                onClick={movePlan}
                disabled={!isPlanReady || !!busy}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed bg-amber-600 hover:bg-amber-500 border-amber-500 text-white"
              >
                {busy === "Moving" ? "Moving…" : "Move subscription"}
              </button>
            )}
            <button type="button" onClick={closeMovePlan} disabled={!!busy} className={buttonClass}>Cancel</button>
          </div>
        </div>
      )}

      {note && <p className={`text-xs font-semibold ${note.isError ? "text-rose-400" : "text-emerald-400"}`}>{note.text}</p>}
    </div>
  );
}
