import type { Bracket, BracketMatch, Competitor, Heat, TournamentEntry } from "../types";

// Tournament contests: a Bracket Tournament (couples drawn at random battle
// red against blue, decided live by the judges' majority) and Hi-Low (High
// dancers drawn with Low dancers, then judged like any couples contest).
// Shared by the server, which draws and stores everything, and the screens.

export const TOURNAMENT_DIVISIONS = ["Bracket Tournament", "Hi-Low"];
export const LEVELS = ["Newcomer", "Novice", "Intermediate", "Advance", "All-Star", "Pro", "Open"];

type Couple = { id: string; leadBib: string; followBib: string };
type HeatKind = Pick<Heat, "contestType" | "division">;

export const isTournament = (contestType?: string | null) => contestType === "Tournament";
export const isBracketHeat = (heat?: HeatKind | null) => !!heat && isTournament(heat.contestType) && heat.division === "Bracket Tournament";
export const isHiLowHeat = (heat?: HeatKind | null) => !!heat && isTournament(heat.contestType) && heat.division === "Hi-Low";

// "Novice Jack & Jill - Prelim"; a Tournament's division already names it:
// "Bracket Tournament", "Hi-Low - Prelim".
export function getContestName(contestType: string, division: string, heatType: string): string {
  if (contestType === "Tournament") return division === "Bracket Tournament" ? division : `${division} - ${heatType}`;
  return `${division} ${contestType} - ${heatType}`;
}

export const coupleIdOf = (leadBib: string, followBib: string) => `${leadBib}_${followBib}`;

// A dancer's tier in a Hi-Low, from the level they registered with (their
// Jack & Jill division), or null when that level is in neither group.
export function getHiLowTier(levels: { high: string[]; low: string[] } | undefined, level: string): "High" | "Low" | null {
  if (levels?.high.includes(level)) return "High";
  if (levels?.low.includes(level)) return "Low";
  return null;
}

export function shuffle<T>(items: T[], random: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const isPowerOfTwo = (n: number) => n > 0 && (n & (n - 1)) === 0;

// Why a Bracket Tournament's check-in sheet can't be drawn or finalized yet,
// or null when it can: as many leaders as followers, and 4, 8, 16... couples.
export function getBracketRosterProblem(entries: TournamentEntry[]): string | null {
  const leads = entries.filter((e) => e.role === "Lead").length;
  const follows = entries.length - leads;
  if (leads !== follows) {
    return `There are ${plural(leads, "leader")} and ${plural(follows, "follower")}. A bracket needs the same number of each.`;
  }
  if (leads < 4 || !isPowerOfTwo(leads)) {
    return `${plural(leads, "couple")} can't fill a bracket. It needs 4, 8, 16, 32... couples.`;
  }
  return null;
}

// Pairs every leader with a follower at random, and seeds the couples into a
// bracket in the order drawn.
export function drawBracket(entries: TournamentEntry[], random: () => number = Math.random): { couples: Couple[]; bracket: Bracket } {
  const leads = shuffle(entries.filter((e) => e.role === "Lead").map((e) => e.bib), random);
  const follows = shuffle(entries.filter((e) => e.role === "Follow").map((e) => e.bib), random);
  const couples = leads.map((leadBib, i) => ({ id: coupleIdOf(leadBib, follows[i]), leadBib, followBib: follows[i] }));
  return { couples, bracket: buildBracket(couples.map((c) => c.id)) };
}

export function buildBracket(coupleIds: string[]): Bracket {
  const first: BracketMatch[] = [];
  for (let i = 0; i < coupleIds.length; i += 2) first.push({ red: coupleIds[i], blue: coupleIds[i + 1] ?? null });
  const rounds: BracketMatch[][] = [first];
  while (rounds[rounds.length - 1].length > 1) {
    rounds.push(Array.from({ length: rounds[rounds.length - 1].length / 2 }, () => ({ red: null, blue: null })));
  }
  return normalizeBracket(rounds, rounds.length > 1 ? { red: null, blue: null } : null);
}

const winnerOf = (m: BracketMatch | undefined | null) => (m?.winner ? m[m.winner] : null);
const loserOf = (m: BracketMatch | undefined | null) => (m?.winner ? m[m.winner === "red" ? "blue" : "red"] : null);

// Carries each decided battle's winner into the next round (and the semifinal
// losers into the 3rd-place battle), dropping any result whose couples changed
// because an earlier result was changed.
const toGrid = (bracket: Bracket) => bracket.rounds.map((round) => round.battles.map((m) => ({ ...m })));
export const getBattles = (bracket: Bracket, round: number): BracketMatch[] => bracket.rounds[round]?.battles || [];

function normalizeBracket(rounds: BracketMatch[][], third: BracketMatch | null): Bracket {
  const settle = (m: BracketMatch, red: string | null, blue: string | null) => {
    if (m.red !== red || m.blue !== blue) delete m.winner;
    m.red = red;
    m.blue = blue;
    if (m.winner && !m[m.winner]) delete m.winner;
  };
  for (let r = 1; r < rounds.length; r++) {
    rounds[r].forEach((m, i) => settle(m, winnerOf(rounds[r - 1][2 * i]), winnerOf(rounds[r - 1][2 * i + 1])));
  }
  const thirdPlace = third ? { ...third } : null;
  if (thirdPlace && rounds.length > 1) {
    const semis = rounds[rounds.length - 2];
    settle(thirdPlace, loserOf(semis[0]), loserOf(semis[1]));
  }
  return { rounds: rounds.map((battles) => ({ battles })), thirdPlace };
}

// Records (or with null, clears) the winner of one battle. `round` is the
// round's index, or "third" for the 3rd-place battle.
export function setBracketWinner(bracket: Bracket, round: number | "third", match: number, winner: "red" | "blue" | null): Bracket {
  const rounds = toGrid(bracket);
  const thirdPlace = bracket.thirdPlace ? { ...bracket.thirdPlace } : null;
  const target = round === "third" ? thirdPlace : rounds[round]?.[match];
  if (!target) throw new Error("That battle isn't in the bracket");
  if (winner && (!target.red || !target.blue)) throw new Error("Both couples of this battle aren't known yet");
  if (winner) target.winner = winner;
  else delete target.winner;
  return normalizeBracket(rounds, thirdPlace);
}

// 1st, 2nd and 3rd place couple ids, each null until decided.
export function getBracketPlacements(bracket: Bracket): [string | null, string | null, string | null] {
  const final = getBattles(bracket, bracket.rounds.length - 1)[0];
  return [winnerOf(final), loserOf(final), winnerOf(bracket.thirdPlace)];
}

export function isBracketComplete(bracket: Bracket): boolean {
  return getBracketPlacements(bracket).every(Boolean);
}

// The name of a round, counted back from the final.
export function getRoundName(roundIndex: number, roundCount: number): string {
  const fromEnd = roundCount - 1 - roundIndex;
  if (fromEnd === 0) return "Final";
  if (fromEnd === 1) return "Semifinals";
  if (fromEnd === 2) return "Quarterfinals";
  return `Round of ${2 ** (fromEnd + 1)}`;
}

export interface HiLowDraw {
  couples: Couple[];
  // Couples in which one partner is dancing a second time.
  repeatCoupleIds: string[];
  // What the admin needs to know: who is dancing twice, or who couldn't be paired.
  notes: string[];
  unpairedBibs: string[];
}

// Pairs High leaders with Low followers and Low leaders with High followers,
// never two dancers of the same tier. When one group is bigger, its leftover
// dancers are each paired with someone from the smaller group dancing a
// second time; those couples come last so they can make their own heats.
export function drawHiLow(entries: TournamentEntry[], random: () => number = Math.random): HiLowDraw {
  const pick = (role: "Lead" | "Follow", tier: "High" | "Low") =>
    shuffle(entries.filter((e) => e.role === role && e.tier === tier).map((e) => e.bib), random);
  const firstDances: Couple[] = [];
  const repeats: Couple[] = [];
  const notes: string[] = [];
  const unpairedBibs: string[] = [];

  const pairGroup = (leads: string[], follows: string[], leadTier: string, followTier: string) => {
    const pairs = Math.min(leads.length, follows.length);
    for (let i = 0; i < pairs; i++) firstDances.push({ id: coupleIdOf(leads[i], follows[i]), leadBib: leads[i], followBib: follows[i] });
    const extraLeads = leads.slice(pairs);
    const extraFollows = follows.slice(pairs);
    if (pairs === 0) {
      unpairedBibs.push(...extraLeads, ...extraFollows);
      if (extraLeads.length) notes.push(`${plural(extraLeads.length, `${leadTier} leader`)} can't be paired: there are no ${followTier} followers.`);
      if (extraFollows.length) notes.push(`${plural(extraFollows.length, `${followTier} follower`)} can't be paired: there are no ${leadTier} leaders.`);
      return;
    }
    // Spread the second dances over the smaller group, drawn again at random.
    const helpers = (pool: string[], count: number) => {
      const out: string[] = [];
      while (out.length < count) out.push(...shuffle(pool, random));
      return out.slice(0, count);
    };
    if (extraLeads.length) {
      const again = helpers(follows, extraLeads.length);
      extraLeads.forEach((lead, i) => repeats.push({ id: coupleIdOf(lead, again[i]), leadBib: lead, followBib: again[i] }));
      notes.push(`${plural(extraLeads.length, `${followTier} follower`)} will dance again, partnering the extra ${leadTier} leader${extraLeads.length === 1 ? "" : "s"}.`);
    }
    if (extraFollows.length) {
      const again = helpers(leads, extraFollows.length);
      extraFollows.forEach((follow, i) => repeats.push({ id: coupleIdOf(again[i], follow), leadBib: again[i], followBib: follow }));
      notes.push(`${plural(extraFollows.length, `${leadTier} leader`)} will dance again, partnering the extra ${followTier} follower${extraFollows.length === 1 ? "" : "s"}.`);
    }
  };

  pairGroup(pick("Lead", "High"), pick("Follow", "Low"), "High", "Low");
  pairGroup(pick("Lead", "Low"), pick("Follow", "High"), "Low", "High");
  return {
    couples: [...shuffle(firstDances, random), ...repeats],
    repeatCoupleIds: repeats.map((c) => c.id),
    notes,
    unpairedBibs
  };
}

// Why a Hi-Low check-in sheet can't be finalized yet, or null when it can.
export function getHiLowRosterProblem(entries: TournamentEntry[]): string | null {
  const count = (role: string, tier: string) => entries.filter((e) => e.role === role && e.tier === tier).length;
  const canPair = (count("Lead", "High") > 0 && count("Follow", "Low") > 0) || (count("Lead", "Low") > 0 && count("Follow", "High") > 0);
  return canPair ? null : "Add at least one High leader with a Low follower, or a Low leader with a High follower.";
}

// "Name & Name" for a couple id, from the roster.
export function getCoupleName(coupleId: string | null | undefined, competitors: Pick<Competitor, "bib" | "name">[]): string {
  if (!coupleId) return "";
  const [leadBib, followBib] = coupleId.split("_");
  const name = (bib: string) => competitors.find((c) => c.bib === bib)?.name || `#${bib}`;
  return `${name(leadBib)} & ${name(followBib)}`;
}
