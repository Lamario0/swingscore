import assert from "node:assert/strict";
import { test } from "node:test";
import type { TournamentEntry } from "../src/types";
import {
  buildBracket, drawBracket, drawHiLow, getBracketPlacements, getBracketRosterProblem, getHiLowRosterProblem,
  getHiLowTier, getRoundName, isBracketComplete, setBracketWinner
} from "../src/utils/tournament";

const entries = (spec: string): TournamentEntry[] =>
  // "HL3 LF2" = 3 High leaders, 2 Low followers...
  spec.split(" ").flatMap((part, p) => {
    const tier = part[0] === "H" ? "High" : "Low";
    const role = part[1] === "L" ? "Lead" : "Follow";
    return Array.from({ length: Number(part.slice(2)) }, (_, i) => ({ bib: `${part.slice(0, 2)}${p}${i}`, role, tier }) as TournamentEntry);
  });

const sides = (n: number): TournamentEntry[] => [
  ...Array.from({ length: n }, (_, i) => ({ bib: `L${i}`, role: "Lead" as const })),
  ...Array.from({ length: n }, (_, i) => ({ bib: `F${i}`, role: "Follow" as const }))
];

test("a bracket needs equal leaders and followers, in 4, 8, 16... couples", () => {
  assert.match(getBracketRosterProblem(sides(4).slice(1))!, /3 leaders and 4 followers/);
  assert.match(getBracketRosterProblem(sides(3))!, /3 couples can't fill a bracket/);
  assert.match(getBracketRosterProblem(sides(2))!, /2 couples/);
  assert.match(getBracketRosterProblem(sides(6))!, /6 couples/);
  for (const n of [4, 8, 16, 32]) assert.equal(getBracketRosterProblem(sides(n)), null);
});

test("drawing a bracket pairs every leader with one follower, red against blue", () => {
  const { couples, bracket } = drawBracket(sides(8));
  assert.equal(couples.length, 8);
  assert.equal(new Set(couples.map((c) => c.leadBib)).size, 8);
  assert.equal(new Set(couples.map((c) => c.followBib)).size, 8);
  assert.ok(couples.every((c) => c.leadBib.startsWith("L") && c.followBib.startsWith("F")));
  assert.deepEqual(bracket.rounds.map((r) => r.battles.length), [4, 2, 1]);
  assert.ok(bracket.rounds[0].battles.every((m) => m.red && m.blue));
  assert.deepEqual(bracket.rounds.map((_, i) => getRoundName(i, 3)), ["Quarterfinals", "Semifinals", "Final"]);
});

test("winners move through the bracket, semifinal losers battle for 3rd", () => {
  let b = buildBracket(["a", "b", "c", "d", "e", "f", "g", "h"]);
  assert.throws(() => setBracketWinner(b, 1, 0, "red"), /aren't known yet/);
  b = setBracketWinner(b, 0, 0, "red");   // a
  b = setBracketWinner(b, 0, 1, "blue");  // d
  b = setBracketWinner(b, 0, 2, "red");   // e
  b = setBracketWinner(b, 0, 3, "red");   // g
  assert.deepEqual(b.rounds[1].battles, [{ red: "a", blue: "d" }, { red: "e", blue: "g" }]);
  b = setBracketWinner(b, 1, 0, "blue");  // d beats a
  b = setBracketWinner(b, 1, 1, "red");   // e beats g
  assert.deepEqual([b.thirdPlace!.red, b.thirdPlace!.blue], ["a", "g"]);
  b = setBracketWinner(b, 2, 0, "red");
  assert.equal(isBracketComplete(b), false);
  b = setBracketWinner(b, "third", 0, "blue");
  assert.deepEqual(getBracketPlacements(b), ["d", "e", "g"]);
  assert.equal(isBracketComplete(b), true);

  // Changing an early result clears everything that depended on it.
  b = setBracketWinner(b, 0, 1, "red");   // c instead of d
  assert.deepEqual(b.rounds[1].battles[0], { red: "a", blue: "c" });
  assert.equal(b.rounds[2].battles[0].red, null);
  assert.equal(b.thirdPlace!.red, null);
  assert.deepEqual(getBracketPlacements(b), [null, null, null]);
});

test("a 4-couple bracket is semifinals, a final and a 3rd-place battle", () => {
  let b = buildBracket(["a", "b", "c", "d"]);
  assert.deepEqual(b.rounds.map((r) => r.battles.length), [2, 1]);
  b = setBracketWinner(setBracketWinner(b, 0, 0, "blue"), 0, 1, "blue");
  b = setBracketWinner(setBracketWinner(b, 1, 0, "blue"), "third", 0, "red");
  assert.deepEqual(getBracketPlacements(b), ["d", "b", "a"]);
});

test("Hi-Low tiers come from the levels the admin chose", () => {
  const levels = { high: ["All-Star", "Pro"], low: ["Newcomer", "Novice"] };
  assert.equal(getHiLowTier(levels, "Pro"), "High");
  assert.equal(getHiLowTier(levels, "Novice"), "Low");
  assert.equal(getHiLowTier(levels, "Intermediate"), null);
});

test("Hi-Low never pairs two dancers of the same tier", () => {
  for (let run = 0; run < 50; run++) {
    const roster = entries("HL3 LF3 LL2 HF2");
    const tierOf = new Map(roster.map((e) => [e.bib, e.tier]));
    const { couples, repeatCoupleIds, notes } = drawHiLow(roster);
    assert.equal(couples.length, 5);
    assert.deepEqual(repeatCoupleIds, []);
    assert.deepEqual(notes, []);
    assert.ok(couples.every((c) => tierOf.get(c.leadBib) !== tierOf.get(c.followBib)));
  }
});

test("Hi-Low leftovers dance with someone dancing again, listed last", () => {
  const roster = entries("HL5 LF2 LL1 HF1");
  const { couples, repeatCoupleIds, notes, unpairedBibs } = drawHiLow(roster);
  const tierOf = new Map(roster.map((e) => [e.bib, e.tier]));
  // 2 High leader/Low follower couples, 1 Low leader/High follower, then 3 extra High leaders.
  assert.equal(couples.length, 6);
  assert.equal(repeatCoupleIds.length, 3);
  assert.deepEqual(couples.slice(3).map((c) => c.id), repeatCoupleIds);
  assert.ok(couples.every((c) => tierOf.get(c.leadBib) !== tierOf.get(c.followBib)));
  assert.equal(new Set(couples.map((c) => c.leadBib)).size, 6, "every leader dances once");
  assert.equal(new Set(couples.map((c) => c.id)).size, 6);
  assert.deepEqual(notes, ["3 Low followers will dance again, partnering the extra High leaders."]);
  assert.deepEqual(unpairedBibs, []);
  // Both Low followers dance again before either dances a third time.
  const dances = (bib: string) => couples.filter((c) => c.followBib === bib).length;
  const lowFollows = roster.filter((e) => e.role === "Follow" && e.tier === "Low").map((e) => e.bib);
  assert.deepEqual(lowFollows.map(dances).sort(), [2, 3]);
});

test("Hi-Low leaves out dancers with no one of the other tier to dance with", () => {
  const { couples, unpairedBibs, notes } = drawHiLow(entries("HL2 LF2 LL3"));
  assert.equal(couples.length, 2);
  assert.equal(unpairedBibs.length, 3);
  assert.deepEqual(notes, ["3 Low leaders can't be paired: there are no High followers."]);
  assert.equal(getHiLowRosterProblem(entries("HL2 HF2")), "Add at least one High leader with a Low follower, or a Low leader with a High follower.");
  assert.equal(getHiLowRosterProblem(entries("LL1 HF1")), null);
});
