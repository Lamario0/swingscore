import type { Competitor, Heat } from "../types";
import { getEntrantSides, isActiveInHeat } from "./partners";

type Side = "Lead" | "Follow";
type Couple = { id: string; leadBib: string; followBib: string };

export interface AlternatePromotion {
  side: Side;
  // The finalist who is out ("" for an empty slot in an uneven Finals).
  replacesBib: string;
  alternateBib: string;
}

// The line-up the contest was created with, before any alternate stepped in.
export function getOriginalLineup(heat: Heat): { competitorBibs: string[]; couples: Couple[] } {
  return heat.lineupBeforePromotion || { competitorBibs: heat.competitorBibs, couples: heat.couples || [] };
}

// Which alternate takes which finalist's place. A finalist is out when they're
// scratched or not checked in; on each side the checked-in alternates step in
// in order (Alt 1 first), filling the line-up's places in order. Shared by the
// Floor Coordinator's sheet, which shows it as check-in goes, and the server,
// which applies it when check-in is finalized.
export function getAlternatePromotions(heat: Heat, competitors: Competitor[]): AlternatePromotion[] {
  const alternates = heat.alternateBibs || [];
  if (!heat.finalistBibs || alternates.length === 0) return [];

  const byBib = new Map(competitors.map((c) => [c.bib, c]));
  const isPresent = (bib: string) => {
    const dancer = byBib.get(bib);
    return !!dancer && isActiveInHeat(dancer, heat.id);
  };
  const entrantSides = getEntrantSides(competitors, heat.contestType || "Jack & Jill", heat.division);
  const sideOf = (bib: string): Side => entrantSides.get(bib) || byBib.get(bib)?.role || "Lead";

  // Each place in the line-up, in order, with the side it's danced on.
  const lineup = getOriginalLineup(heat);
  const places: { side: Side; bib: string }[] = lineup.couples.length > 0
    ? lineup.couples.flatMap((c) => [{ side: "Lead" as const, bib: c.leadBib }, { side: "Follow" as const, bib: c.followBib }])
    : lineup.competitorBibs.map((bib) => ({ side: sideOf(bib), bib }));

  return (["Lead", "Follow"] as const).flatMap((side) => {
    const missing = places.filter((p) => p.side === side && !isPresent(p.bib));
    const ready = alternates.filter((bib) => sideOf(bib) === side && isPresent(bib));
    return missing.slice(0, ready.length).map((place, i) => ({ side, replacesBib: place.bib, alternateBib: ready[i] }));
  });
}

// The line-up with the promoted alternates in their places. Couples keep
// their order; a couple whose finalist is out dances with the alternate.
export function applyAlternatePromotions(heat: Heat, promotions: AlternatePromotion[]): { competitorBibs: string[]; couples: Couple[] } {
  const lineup = getOriginalLineup(heat);
  const replacement = (side: Side, bib: string) =>
    promotions.find((p) => p.side === side && p.replacesBib === bib)?.alternateBib ?? bib;

  if (lineup.couples.length > 0) {
    // An empty slot ("") can be filled more than once, so fill them in turn.
    const unusedEmpty = { Lead: promotions.filter((p) => p.side === "Lead" && !p.replacesBib), Follow: promotions.filter((p) => p.side === "Follow" && !p.replacesBib) };
    const fill = (side: Side, bib: string) => bib ? replacement(side, bib) : (unusedEmpty[side].shift()?.alternateBib ?? "");
    const couples = lineup.couples.map((c) => {
      const leadBib = fill("Lead", c.leadBib);
      const followBib = fill("Follow", c.followBib);
      return { id: `${leadBib}_${followBib}`, leadBib, followBib };
    });
    return { competitorBibs: couples.map((c) => c.id), couples };
  }
  const sideless = lineup.competitorBibs.map((bib) => {
    const promotion = promotions.find((p) => p.replacesBib === bib);
    return promotion ? promotion.alternateBib : bib;
  });
  return { competitorBibs: sideless, couples: lineup.couples };
}
