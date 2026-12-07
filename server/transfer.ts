import type { AppSettings, AppState, Competitor, Heat, ScoreRecord } from "../src/types";
import { blankSettings, HttpError } from "./state";

// A gateway's data as a file the owner can keep, or load into another gateway:
// its dancers (with their emails), contests, scores, results and settings. The
// gateway code, passcodes, links and activity log are never in it.
export const EXPORT_FORMAT = "swingscore-gateway-data";
const EXPORT_VERSION = 1;

export interface GatewayExport {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: number;
  gatewayName: string;
  state: AppState;
}

export const buildExport = (gatewayName: string, state: AppState): GatewayExport => ({
  format: EXPORT_FORMAT,
  version: EXPORT_VERSION,
  exportedAt: Date.now(),
  gatewayName,
  state: JSON.parse(JSON.stringify(state))
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown) => typeof value === "string" && value.trim() !== "";

const refuse = (message: string): never => {
  throw new HttpError(400, message);
};

// Checks a file before it replaces anything, so a wrong or damaged file is
// refused with the gateway's data untouched.
export function readExport(data: unknown): { gatewayName: string; exportedAt: number; state: AppState } {
  if (!isRecord(data) || data.format !== EXPORT_FORMAT) refuse("That file isn't a SwingScore gateway download");
  const file = data as Record<string, unknown>;
  if (typeof file.version !== "number" || file.version > EXPORT_VERSION) {
    refuse("That file comes from a newer SwingScore. Reload the owner app and try again.");
  }
  const state = file.state;
  if (!isRecord(state)) return refuse("That file has no gateway data in it");
  const { competitors, heats, scores, settings } = state;
  if (!Array.isArray(competitors) || !Array.isArray(heats) || !Array.isArray(scores) || !isRecord(settings)) {
    refuse("That file's gateway data is incomplete");
  }

  const bibs = new Set<string>();
  for (const competitor of competitors as unknown[]) {
    if (!isRecord(competitor) || !isText(competitor.bib)) refuse("A dancer in that file has no bib number");
    const bib = (competitor as Record<string, unknown>).bib as string;
    if (bibs.has(bib)) refuse(`Bib ${bib} is in that file twice`);
    bibs.add(bib);
  }
  const heatIds = new Set<string>();
  for (const heat of heats as unknown[]) {
    if (!isRecord(heat) || !isText(heat.id) || !Array.isArray(heat.competitorBibs)) refuse("A contest in that file is damaged");
    heatIds.add((heat as Record<string, unknown>).id as string);
  }
  for (const score of scores as unknown[]) {
    if (!isRecord(score) || !isText(score.heatId) || !isText(score.judgeId) || !isText(score.competitorBib)) {
      refuse("A score in that file is damaged");
    }
    if (!heatIds.has((score as Record<string, unknown>).heatId as string)) refuse("A score in that file belongs to a contest that isn't in it");
  }
  const completedResults = (settings as Record<string, unknown>).completedResults;
  if (completedResults !== undefined && !Array.isArray(completedResults)) refuse("That file's results are damaged");

  return {
    gatewayName: isText(file.gatewayName) ? String(file.gatewayName) : "another gateway",
    exportedAt: typeof file.exportedAt === "number" ? file.exportedAt : 0,
    state: {
      competitors: competitors as Competitor[],
      heats: heats as Heat[],
      scores: scores as ScoreRecord[],
      settings: { ...blankSettings(), ...(settings as Partial<AppSettings>) }
    }
  };
}

// The spreadsheet connection belongs to the gateway, not its data, so the
// gateway being filled keeps its own.
export const keepGatewaySettings = (state: AppState, current: AppState): AppState => ({
  ...state,
  settings: { ...state.settings, spreadsheetConnected: !!current.settings.spreadsheetConnected }
});

export const countState = (state: AppState) => ({
  dancers: state.competitors.length,
  contests: state.heats.length,
  scores: state.scores.length,
  results: state.settings.completedResults?.length || 0
});
