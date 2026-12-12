// The API against the local emulators: gateway access, roles, and that data stored
// in Firestore behaves the way the portals expect.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import { initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth, signInWithCustomToken, type Auth } from "firebase/auth";
import { FieldValue } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "../server/firebaseAdmin";
import { createApp } from "../server/app";
import { communityRef, createCommunity } from "../server/gateway";
import ExcelJS from "exceljs";
import Stripe from "stripe";
import { lockLapsedGateways } from "../server/billing";
import { buildContestSheet } from "../server/results/buildContestSheet";
import { sheetsBackend, SheetsError, SheetsClient } from "../server/results/googleSheets";
import { readCommunityState, withCommunityState } from "../server/state";
import type { AppState } from "../src/types";

let server: Server;
let baseUrl = "";
let deviceCount = 0;

const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST!;

class Device {
  auth: Auth;
  constructor() {
    this.auth = getAuth(initializeApp({ apiKey: "test", projectId: "swingscore-ab034" }, `device-${deviceCount++}`));
    connectAuthEmulator(this.auth, `http://${authHost}`, { disableWarnings: true });
  }

  async call(path: string, body: object = {}, method = "POST") {
    const token = await this.auth.currentUser?.getIdToken();
    const res = await fetch(baseUrl + path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, data: await res.json() as any };
  }

  async ok(path: string, body: object = {}, method = "POST") {
    const result = await this.call(path, body, method);
    assert.equal(result.status, 200, `${path}: ${JSON.stringify(result.data)}`);
    if (result.data.token) await signInWithCustomToken(this.auth, result.data.token);
    return result.data;
  }

  connect = (code: string) => this.ok("/api/gateway/connect", { code });
  login = (role: string, passcode: string) => this.ok("/api/gateway/role-login", { role, passcode });
}

const readState = (communityId: string, scores: "all" = "all") =>
  withCommunityState(communityId, (state) => JSON.parse(JSON.stringify(state)) as AppState, { scores });

const dancer = (bib: string, name: string, role = "Lead") => ({
  bib, name, email: `${name}@example.com`, division: "Novice", role
});

before(async () => {
  await new Promise<void>((resolve) => {
    server = createApp().listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await adminDb.terminate();
});

test("a portal link connects a device without the gateway code", async () => {
  const community = await createCommunity("Western Michigan Westies");
  assert.match(community.slug, /^western-michigan-westies-[a-z0-9]{6}$/);

  const device = new Device();
  assert.equal((await device.call("/api/gateway/connect-link", { slug: "no-such-link" })).status, 404);
  await device.ok("/api/gateway/connect-link", { slug: community.slug });
  const { claims } = await device.auth.currentUser!.getIdTokenResult();
  assert.equal(claims.communityId, community.communityId);
  assert.equal(claims.linkSlug, community.slug);
  assert.deepEqual(claims.roles, []);

  // The link alone opens no staff portal.
  assert.equal((await device.call("/api/settings", { isPublished: true })).status, 403);
  assert.equal((await device.call("/api/gateway/role-login", { role: "judge", passcode: "wrong" })).status, 403);
  await device.login("judge", community.passcodes.judge);
});

test("an Admin keeps their roles when opening their own link", async () => {
  const community = await createCommunity("Own Link Test");
  const other = await createCommunity("Other Community");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);

  await admin.ok("/api/gateway/connect-link", { slug: community.slug });
  let { claims } = await admin.auth.currentUser!.getIdTokenResult(true);
  assert.deepEqual(claims.roles, ["admin"]);

  // Another community's link is a fresh start, with no roles carried across.
  await admin.ok("/api/gateway/connect-link", { slug: other.slug });
  ({ claims } = await admin.auth.currentUser!.getIdTokenResult(true));
  assert.equal(claims.communityId, other.communityId);
  assert.deepEqual(claims.roles, []);
});

test("only the Admin can read portal links and passcodes, and never the gateway code", async () => {
  const community = await createCommunity("Access Test");
  const judge = new Device();
  await judge.connect(community.gatewayCode);
  await judge.login("judge", community.passcodes.judge);
  assert.equal((await judge.call("/api/gateway/portal-access", {}, "GET")).status, 403);

  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  const access = await admin.ok("/api/gateway/portal-access", {}, "GET");
  assert.equal(access.slug, community.slug);
  assert.deepEqual(access.passcodes, community.passcodes);
  assert.ok(!JSON.stringify(access).includes(community.gatewayCode.replace("-", "")));

  await admin.ok("/api/gateway/passcode", { role: "judge", passcode: "newjudge1" });
  assert.equal((await admin.ok("/api/gateway/portal-access", {}, "GET")).passcodes.judge, "newjudge1");
});

test("an older gateway gets a link, and passcodes fill in as people sign in", async () => {
  const community = await createCommunity("Older Gateway");
  const authPath = `communities/${community.communityId}/private/auth`;
  await adminDb.doc(authPath).update({ slug: FieldValue.delete(), readablePasscodes: FieldValue.delete() });
  await adminDb.doc(`gatewaySlugs/${community.slug}`).delete();

  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  const access = await admin.ok("/api/gateway/portal-access", {}, "GET");
  assert.deepEqual(access.passcodes, { admin: community.passcodes.admin });

  const device = new Device();
  await device.ok("/api/gateway/connect-link", { slug: access.slug });
  await device.login("judge", community.passcodes.judge);
  assert.equal((await admin.ok("/api/gateway/portal-access", {}, "GET")).passcodes.judge, community.passcodes.judge);
});

test("a new gateway code replaces the portal links too", async () => {
  const community = await createCommunity("Rotate Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  await admin.ok("/api/gateway/rotate-code");

  const { slug } = await admin.ok("/api/gateway/portal-access", {}, "GET");
  assert.notEqual(slug, community.slug);
  const device = new Device();
  assert.equal((await device.call("/api/gateway/connect-link", { slug: community.slug })).status, 404);
  await device.ok("/api/gateway/connect-link", { slug });
});

const signedInAdmin = async (community: Awaited<ReturnType<typeof createCommunity>>) => {
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  return admin;
};

test("a QR code signs a new device straight into its portal and no other", async () => {
  const community = await createCommunity("QR Test");
  const admin = await signedInAdmin(community);
  const { pass, expiresAt } = await admin.ok("/api/gateway/portal-pass", { role: "judge" });
  assert.ok(expiresAt > Date.now());

  const device = new Device();
  await device.ok("/api/gateway/connect-pass", { slug: community.slug, role: "judge", pass });
  const { claims } = await device.auth.currentUser!.getIdTokenResult();
  assert.equal(claims.communityId, community.communityId);
  assert.equal(claims.linkSlug, community.slug);
  assert.deepEqual(claims.roles, ["judge"]);
  assert.equal((await device.call("/api/judge/claim", { name: "Judge A" })).status, 200);
  assert.equal((await device.call("/api/gateway/portal-access", {}, "GET")).status, 403);

  const stranger = new Device();
  const refused = (body: object) => stranger.call("/api/gateway/connect-pass", { slug: community.slug, pass, ...body });
  assert.equal((await refused({ role: "coordinator" })).status, 403);
  assert.equal((await refused({ role: "judge", pass: "WRONGPASS" })).status, 403);
  assert.equal((await refused({ role: "judge", slug: "no-such-link" })).status, 403);
  const other = await createCommunity("Other QR Test");
  assert.equal((await refused({ role: "judge", slug: other.slug })).status, 403);
  assert.equal(stranger.auth.currentUser, null);
});

test("a device keeps its other roles when it scans a QR code", async () => {
  const community = await createCommunity("QR Roles");
  const admin = await signedInAdmin(community);
  const { pass } = await admin.ok("/api/gateway/portal-pass", { role: "scoring" });
  await admin.ok("/api/gateway/connect-pass", { slug: community.slug, role: "scoring", pass });
  const { claims } = await admin.auth.currentUser!.getIdTokenResult(true);
  assert.deepEqual(claims.roles, ["admin", "scoring"]);
});

test("only the Admin makes QR codes, and the Admin portal has none", async () => {
  const community = await createCommunity("QR Admin");
  const judge = new Device();
  await judge.connect(community.gatewayCode);
  await judge.login("judge", community.passcodes.judge);
  assert.equal((await judge.call("/api/gateway/portal-pass", { role: "judge" })).status, 403);

  const admin = await signedInAdmin(community);
  assert.equal((await admin.call("/api/gateway/portal-pass", { role: "admin" })).status, 400);
  assert.equal((await admin.call("/api/gateway/portal-pass", { role: "results" })).status, 400);
  await adminDb.doc(`communities/${community.communityId}/private/auth`).update({
    "portalPasses.admin": { pass: "PLANTEDPASS", expiresAt: Date.now() + 60000 }
  });
  const device = new Device();
  const planted = { slug: community.slug, role: "admin", pass: "PLANTEDPASS" };
  assert.equal((await device.call("/api/gateway/connect-pass", planted)).status, 403);
});

test("reopening a QR code keeps it, and replacing it stops the old one", async () => {
  const community = await createCommunity("QR Replace");
  const admin = await signedInAdmin(community);
  const first = await admin.ok("/api/gateway/portal-pass", { role: "coordinator" });
  assert.deepEqual(await admin.ok("/api/gateway/portal-pass", { role: "coordinator" }), first);

  const second = await admin.ok("/api/gateway/portal-pass", { role: "coordinator", replace: true });
  assert.notEqual(second.pass, first.pass);
  const device = new Device();
  const connect = (pass: string) => device.call("/api/gateway/connect-pass", { slug: community.slug, role: "coordinator", pass });
  assert.equal((await connect(first.pass)).status, 403);
  assert.equal((await connect(second.pass)).status, 200);
});

test("an expired QR code stops working, and opening it again makes a new one", async () => {
  const community = await createCommunity("QR Expiry");
  const admin = await signedInAdmin(community);
  const { pass } = await admin.ok("/api/gateway/portal-pass", { role: "judge" });
  await adminDb.doc(`communities/${community.communityId}/private/auth`).update({ "portalPasses.judge.expiresAt": Date.now() - 1 });

  const device = new Device();
  const expired = await device.call("/api/gateway/connect-pass", { slug: community.slug, role: "judge", pass });
  assert.equal(expired.status, 403);
  assert.match(expired.data.error, /no longer active/);
  assert.notEqual((await admin.ok("/api/gateway/portal-pass", { role: "judge" })).pass, pass);
});

test("new codes stop the QR codes they replace", async () => {
  const community = await createCommunity("QR Revoke");
  const admin = await signedInAdmin(community);
  const judge = await admin.ok("/api/gateway/portal-pass", { role: "judge" });
  const scoring = await admin.ok("/api/gateway/portal-pass", { role: "scoring" });
  const device = new Device();
  const connect = (role: string, pass: string, slug = community.slug) => device.call("/api/gateway/connect-pass", { slug, role, pass });

  // A new passcode retires that portal's code, and only that one.
  await admin.ok("/api/gateway/passcode", { role: "judge", passcode: "newjudge1" });
  assert.equal((await connect("judge", judge.pass)).status, 403);
  assert.equal((await connect("scoring", scoring.pass)).status, 200);

  await admin.ok("/api/gateway/rotate-code");
  const { slug } = await admin.ok("/api/gateway/portal-access", {}, "GET");
  assert.equal((await connect("scoring", scoring.pass, slug)).status, 403);
  assert.notEqual((await admin.ok("/api/gateway/portal-pass", { role: "scoring" })).pass, scoring.pass);
});

const registrationDesk = async (community: Awaited<ReturnType<typeof createCommunity>>) => {
  const device = new Device();
  await device.connect(community.gatewayCode);
  await device.login("competitor", community.passcodes.competitor);
  return device;
};

test("Registration deletes a dancer and their private details", async () => {
  const community = await createCommunity("Delete Test");
  const desk = await registrationDesk(community);
  await desk.ok("/api/register", dancer("1", "Ann"));
  await desk.ok("/api/register", dancer("2", "Bea"));

  assert.equal((await desk.call("/api/competitor/delete", { bib: "9" })).status, 404);
  await desk.ok("/api/competitor/delete", { bib: "1" });
  const { competitors } = await readState(community.communityId);
  assert.deepEqual(competitors.map((c) => c.bib), ["2"]);
  const root = `communities/${community.communityId}`;
  assert.equal((await adminDb.doc(`${root}/competitors/1`).get()).exists, false);
  assert.equal((await adminDb.doc(`${root}/competitorPrivate/1`).get()).exists, false);

  const judge = new Device();
  await judge.connect(community.gatewayCode);
  await judge.login("judge", community.passcodes.judge);
  assert.equal((await judge.call("/api/competitor/delete", { bib: "2" })).status, 403);
});

test("a dancer who competed can't be deleted", async () => {
  const community = await createCommunity("Delete Record Test");
  const desk = await registrationDesk(community);
  await desk.ok("/api/register", dancer("1", "Ann"));
  await desk.ok("/api/register", dancer("2", "Bea", "Follow"));
  await desk.ok("/api/register", dancer("3", "Cal"));

  await withCommunityState(community.communityId, (state) => {
    state.heats.push({ id: "h1", name: "Novice Finals", division: "Novice", role: "Mixed", competitorBibs: ["1_2"], isCustom: true });
    state.scores.push({ id: "x", judgeId: "Judge A", heatId: "h1", competitorBib: "1_2", score: 90, isCallback: "Yes", timestamp: 1 });
    state.settings.completedResults = [{ id: "r1", heatId: "h9", name: "Old Finals", rankings: [{ bib: "3", name: "Cal", rank: 1 }] } as any];
  }, { scores: "all" });

  // Scores on a couple count for both dancers, and so does a recorded result.
  for (const bib of ["1", "2", "3"]) {
    const refused = await desk.call("/api/competitor/delete", { bib });
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /would change its results/);
  }
  assert.deepEqual((await readState(community.communityId)).competitors.map((c) => c.bib), ["1", "2", "3"]);
});

test("a dancer on the live or next contest's sheet is scratched, not deleted", async () => {
  const community = await createCommunity("Delete Sheet Test");
  const desk = await registrationDesk(community);
  await desk.ok("/api/register", dancer("1", "Ann"));
  await desk.ok("/api/register", dancer("2", "Bea"));
  await desk.ok("/api/register", dancer("3", "Cal"));
  await withCommunityState(community.communityId, (state) => {
    state.heats.push({ id: "live", name: "Live Prelim", division: "Novice", role: "Lead", competitorBibs: ["1"], isCustom: true });
    state.heats.push({ id: "next", name: "Next Prelim", division: "Novice", role: "Lead", competitorBibs: [], unpairedBibs: ["2"], isCustom: true });
    state.settings.currentHeatId = "live";
    state.settings.queuedHeatId = "next";
  });

  for (const bib of ["1", "2"]) {
    const refused = await desk.call("/api/competitor/delete", { bib });
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /Scratch them there instead/);
  }
  await desk.ok("/api/competitor/delete", { bib: "3" });
});

test("deleting a dancer clears them from contests they never competed in", async () => {
  const community = await createCommunity("Delete Sheet Cleanup");
  const desk = await registrationDesk(community);
  await desk.ok("/api/register", dancer("1", "Ann"));
  await desk.ok("/api/register", dancer("2", "Bea", "Follow"));
  await withCommunityState(community.communityId, (state) => {
    state.heats.push({
      id: "old",
      name: "Old Sheet",
      division: "Novice",
      role: "Mixed",
      competitorBibs: ["1_2"],
      couples: [{ id: "1_2", leadBib: "1", followBib: "2" }],
      unpairedBibs: ["1"],
      finalistBibs: ["1", "2"],
      isCustom: true
    });
  });

  await desk.ok("/api/competitor/delete", { bib: "1" });
  const heat = (await readState(community.communityId)).heats.find((h) => h.id === "old")!;
  assert.deepEqual(heat.competitorBibs, []);
  assert.deepEqual(heat.couples, []);
  assert.deepEqual(heat.unpairedBibs, []);
  assert.deepEqual(heat.finalistBibs, ["2"]);
});

// The platform owner's Google account carries the platformOwner claim.
const ownerDevice = async () => {
  const device = new Device();
  await signInWithCustomToken(device.auth, await adminAuth.createCustomToken(`owner-${deviceCount}`, { platformOwner: true }));
  return device;
};

// Requests that are meant to fail come from their own address, so they don't
// use up the shared limit on failed attempts.
const postFrom = async (address: string, path: string, body: object) => {
  const res = await fetch(baseUrl + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Fastly-Client-IP": address },
    body: JSON.stringify(body)
  });
  return { status: res.status, data: await res.json() as any };
};

test("only the platform owner can manage gateways", async () => {
  const community = await createCommunity("Owner Guard");
  assert.equal((await new Device().call("/api/owner/gateways", {}, "GET")).status, 401);
  const admin = await signedInAdmin(community);
  assert.equal((await admin.call("/api/owner/gateways", {}, "GET")).status, 403);
  assert.equal((await admin.call("/api/owner/gateways", { name: "Sneaky" })).status, 403);
  assert.equal((await admin.call(`/api/owner/gateways/${community.communityId}/rotate-code`)).status, 403);

  const owner = await ownerDevice();
  const { gateways } = await owner.ok("/api/owner/gateways", {}, "GET");
  const listed = gateways.find((g: any) => g.communityId === community.communityId);
  assert.equal(listed.gatewayCode, community.gatewayCode);
  assert.equal(listed.slug, community.slug);
  assert.deepEqual(listed.passcodes, community.passcodes);
  assert.equal(listed.status, "active");
});

test("a gateway the owner creates works straight away", async () => {
  const owner = await ownerDevice();
  assert.equal((await owner.call("/api/owner/gateways", { name: "  " })).status, 400);
  const { gateway } = await owner.ok("/api/owner/gateways", { name: "New Community" });
  assert.equal(gateway.name, "New Community");
  assert.equal(gateway.isMine, false);
  assert.ok(gateway.createdAt > 0);

  const device = new Device();
  await device.connect(gateway.gatewayCode);
  await device.login("admin", gateway.passcodes.admin);
});

test("a new code or passcode from the owner signs the community's devices out", async () => {
  const community = await createCommunity("Owner Rotate");
  const id = community.communityId;
  const admin = await signedInAdmin(community);
  const owner = await ownerDevice();
  assert.equal((await owner.call("/api/owner/gateways/no-such-gateway/rotate-code")).status, 404);

  const { gateway } = await owner.ok(`/api/owner/gateways/${id}/rotate-code`);
  assert.notEqual(gateway.gatewayCode, community.gatewayCode);
  assert.notEqual(gateway.slug, community.slug);
  assert.equal((await admin.call("/api/gateway/portal-access", {}, "GET")).status, 401);
  assert.equal((await postFrom("198.51.100.1", "/api/gateway/connect", { code: community.gatewayCode })).status, 404);

  const reset = await owner.ok(`/api/owner/gateways/${id}/passcode`, { role: "judge" });
  const newPasscode = reset.gateway.passcodes.judge;
  assert.match(newPasscode, /^[A-Z0-9]{6}$/);
  assert.notEqual(newPasscode, community.passcodes.judge);
  const device = new Device();
  await device.connect(gateway.gatewayCode);
  assert.equal((await device.call("/api/gateway/role-login", { role: "judge", passcode: community.passcodes.judge })).status, 403);
  await device.login("judge", newPasscode);
});

test("the owner locks, unlocks and renames a gateway", async () => {
  const community = await createCommunity("Owner Lock");
  const id = community.communityId;
  const owner = await ownerDevice();
  assert.equal((await owner.call(`/api/owner/gateways/${id}/status`, { status: "deleted" })).status, 400);

  await owner.ok(`/api/owner/gateways/${id}/status`, { status: "locked" });
  const locked = await new Device().call("/api/gateway/connect", { code: community.gatewayCode });
  assert.equal(locked.status, 403);
  assert.equal(locked.data.code, "gateway_locked");
  await owner.ok(`/api/owner/gateways/${id}/status`, { status: "active" });
  await new Device().connect(community.gatewayCode);

  const { gateway } = await owner.ok(`/api/owner/gateways/${id}/rename`, { name: "Owner Lock Renamed" });
  assert.equal(gateway.name, "Owner Lock Renamed");
  const actions = (await adminDb.collection("ownerLog").where("communityId", "==", id).get()).docs.map((d) => d.data().action);
  assert.deepEqual(actions.sort(), ["rename", "status:active", "status:locked"]);
});

test("the owner deletes a gateway only with its name typed back", async () => {
  const community = await createCommunity("Owner Delete");
  const id = community.communityId;
  const admin = await signedInAdmin(community);
  assert.equal((await admin.call(`/api/owner/gateways/${id}/delete`, { confirmName: "Owner Delete" })).status, 403);

  const owner = await ownerDevice();
  assert.equal((await owner.call(`/api/owner/gateways/${id}/delete`, {})).status, 400);
  assert.equal((await owner.call(`/api/owner/gateways/${id}/delete`, { confirmName: "owner delete" })).status, 400);
  assert.ok((await communityRef(id).get()).exists, "a wrong name deletes nothing");

  await owner.ok(`/api/owner/gateways/${id}/delete`, { confirmName: "Owner Delete" });
  assert.equal((await communityRef(id).get()).exists, false);
  assert.equal((await postFrom("198.51.100.2", "/api/gateway/connect", { code: community.gatewayCode })).status, 404);
  const { gateways } = await owner.ok("/api/owner/gateways", {}, "GET");
  assert.ok(!gateways.some((g: any) => g.communityId === id));
  assert.equal((await owner.call(`/api/owner/gateways/${id}/delete`, { confirmName: "Owner Delete" })).status, 404);
});

test("Open Admin portal works once, briefly, and only for the owner's own community", async () => {
  const community = await createCommunity("Owner Home");
  const id = community.communityId;
  const owner = await ownerDevice();
  assert.equal((await owner.call(`/api/owner/gateways/${id}/admin-link`)).status, 403);

  const { gateway } = await owner.ok(`/api/owner/gateways/${id}/mine`, { isMine: true });
  assert.equal(gateway.isMine, true);
  const linkParams = async () => new URLSearchParams((await owner.ok(`/api/owner/gateways/${id}/admin-link`)).path.split("#")[1]);
  const params = await linkParams();
  assert.equal(params.get("community"), id);

  const browser = new Device();
  await browser.ok("/api/gateway/owner-admin-pass", { communityId: id, pass: params.get("pass") });
  const { claims } = await browser.auth.currentUser!.getIdTokenResult();
  assert.equal(claims.communityId, id);
  assert.deepEqual(claims.roles, ["admin"]);
  assert.equal((await postFrom("198.51.100.2", "/api/gateway/owner-admin-pass", { communityId: id, pass: params.get("pass") })).status, 403);

  const expired = await linkParams();
  await adminDb.doc(`communities/${id}/private/auth`).update({ "ownerAdminPass.expiresAt": Date.now() - 1 });
  assert.equal((await postFrom("198.51.100.3", "/api/gateway/owner-admin-pass", { communityId: id, pass: expired.get("pass") })).status, 403);
  assert.equal((await postFrom("198.51.100.4", "/api/gateway/owner-admin-pass", { communityId: "../evil", pass: "x" })).status, 403);
});

// Someone signing up on the start page, signed in with a verified email.
const organizerDevice = async (email: string) => {
  const device = new Device();
  const user = await adminAuth.createUser({ email, emailVerified: true });
  await signInWithCustomToken(device.auth, await adminAuth.createCustomToken(user.uid));
  return device;
};

const expireTrial = (communityId: string) =>
  adminDb.doc(`communities/${communityId}`).update({ trialEndsAt: Date.now() - 1 });

test("signing up makes one 48-hour practice gateway per email", async () => {
  const organizer = await organizerDevice("signup.one@example.com");
  assert.equal((await organizer.ok("/api/organizer/me", {}, "GET")).gateway, null);
  assert.equal((await organizer.call("/api/organizer/communities", { name: " " })).status, 400);

  const { gateway } = await organizer.ok("/api/organizer/communities", { name: "Practice Westies" });
  assert.equal(gateway.status, "trial");
  // The 48 hours wait for the first sign-in.
  assert.equal(gateway.trialEndsAt, undefined);
  assert.match(gateway.gatewayCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal((await organizer.call("/api/organizer/communities", { name: "Second Try" })).status, 409);
  assert.equal((await organizer.ok("/api/organizer/me", {}, "GET")).gateway.gatewayCode, gateway.gatewayCode);

  const community = (await adminDb.doc(`communities/${gateway.communityId}`).get()).data()!;
  assert.equal(community.organizerEmail, "signup.one@example.com");
  const state = await readState(gateway.communityId);
  assert.equal(state.competitors.length, 20);
  assert.ok(state.competitors.every((c) => c.isSample));
  assert.equal(state.settings.chiefJudgeRole, "Both");

  // A gateway device has no email, so it can't sign up.
  const device = new Device();
  await device.connect(gateway.gatewayCode);
  assert.equal((await device.call("/api/organizer/communities", { name: "Sneaky" })).status, 403);
});

test("a practice gateway keeps its sample dancers and allows one of its own", async () => {
  const organizer = await organizerDevice("signup.two@example.com");
  const { gateway } = await organizer.ok("/api/organizer/communities", { name: "Practice Registration" });
  const admin = new Device();
  await admin.connect(gateway.gatewayCode);
  await admin.login("admin", gateway.adminPasscode);

  const sample = (await readState(gateway.communityId)).competitors[0];
  const refuse = async (path: string, body: object) => assert.equal((await admin.call(path, body)).status, 403, path);
  await refuse("/api/competitor/update", { oldBib: sample.bib, newBib: sample.bib, name: "Renamed", division: sample.division, role: sample.role });
  await refuse("/api/competitor/delete", { bib: sample.bib });
  await refuse("/api/register/samples", { division: "Novice" });
  await refuse("/api/gateway/settings", { name: "New Name" });

  await admin.ok("/api/register", dancer("100", "My Dancer"));
  await refuse("/api/register", dancer("101", "Second Dancer"));
  await admin.ok("/api/competitor/update", { oldBib: "100", newBib: "100", name: "My Dancer Renamed", division: "Novice", role: "Lead" });
  await admin.ok("/api/competitor/delete", { bib: "100" });
  await admin.ok("/api/register", dancer("102", "Replacement"));
});

test("a practice gateway closes after 48 hours, and the next sign-up removes it", async () => {
  const first = await organizerDevice("signup.three@example.com");
  const { gateway } = await first.ok("/api/organizer/communities", { name: "Expiring Practice" });
  const device = new Device();
  await device.connect(gateway.gatewayCode);
  const paid = await createCommunity("Paid But Locked");
  await adminDb.doc(`communities/${paid.communityId}`).update({ status: "locked" });

  await expireTrial(gateway.communityId);
  const refused = await device.call("/api/register", dancer("1", "Late"));
  assert.equal(refused.status, 403);
  assert.equal(refused.data.code, "trial_ended");
  assert.equal((await postFrom("198.51.100.20", "/api/gateway/connect", { code: gateway.gatewayCode })).data.code, "trial_ended");
  assert.equal((await first.call("/api/organizer/admin-link")).status, 403);

  const second = await organizerDevice("signup.four@example.com");
  await second.ok("/api/organizer/communities", { name: "Fresh Practice" });
  assert.equal((await adminDb.doc(`communities/${gateway.communityId}`).get()).exists, false);
  assert.equal((await adminDb.doc(`gatewayCodes/${gateway.gatewayCode.replace("-", "")}`).get()).exists, false);
  assert.equal((await adminDb.doc(`communities/${paid.communityId}`).get()).exists, true);

  // The email has had its practice gateway.
  assert.equal((await first.ok("/api/organizer/me", {}, "GET")).gateway, null);
  assert.equal((await first.call("/api/organizer/communities", { name: "Again" })).status, 403);
});

test("Open my gateway signs a browser in as its Admin", async () => {
  const organizer = await organizerDevice("signup.five@example.com");
  const { gateway } = await organizer.ok("/api/organizer/communities", { name: "Open Practice" });
  const { path } = await organizer.ok("/api/organizer/admin-link");
  const params = new URLSearchParams(path.split("#")[1]);
  const browser = new Device();
  await browser.ok("/api/gateway/owner-admin-pass", { communityId: params.get("community"), pass: params.get("pass") });
  const { claims } = await browser.auth.currentUser!.getIdTokenResult();
  assert.equal(claims.communityId, gateway.communityId);
  assert.deepEqual(claims.roles, ["admin"]);
  // Opening it is its first sign-in, so its 48 hours start.
  const { trialEndsAt } = (await organizer.ok("/api/organizer/me", {}, "GET")).gateway;
  assert.ok(Math.abs(trialEndsAt - (Date.now() + 48 * 3600 * 1000)) < 60000);
});

test("a practice gateway's 48 hours start at its first sign-in, once", async () => {
  const organizer = await organizerDevice("signup.clock@example.com");
  const { gateway } = await organizer.ok("/api/organizer/communities", { name: "Clock Practice" });
  const owner = await ownerDevice();
  assert.equal((await owner.call(`/api/owner/gateways/${gateway.communityId}/extend-trial`)).status, 400);

  await new Device().connect(gateway.gatewayCode);
  const started = (await adminDb.doc(`communities/${gateway.communityId}`).get()).data()!;
  assert.ok(Math.abs(started.trialEndsAt - (Date.now() + 48 * 3600 * 1000)) < 60000);
  assert.ok(started.trialStartedAt <= Date.now());

  // Later sign-ins leave the clock alone.
  await new Promise((resolve) => setTimeout(resolve, 20));
  await new Device().connect(gateway.gatewayCode);
  assert.equal((await adminDb.doc(`communities/${gateway.communityId}`).get()).data()!.trialEndsAt, started.trialEndsAt);

  const { entries } = await owner.ok(`/api/owner/gateways/${gateway.communityId}/log`, {}, "GET");
  assert.equal(entries.filter((e: any) => e.kind === "trial").length, 1);
  assert.equal(entries.filter((e: any) => e.kind === "sign-in").length, 2);

  // The owner can add time once it's running.
  await owner.ok(`/api/owner/gateways/${gateway.communityId}/extend-trial`);
  const extended = (await adminDb.doc(`communities/${gateway.communityId}`).get()).data()!;
  assert.ok(extended.trialEndsAt - started.trialEndsAt >= 48 * 3600 * 1000 - 1000);
});

// Stripe's events, signed the way Stripe signs them.
const WEBHOOK_SECRET = "whsec_swingscore_test";
const useTestStripe = () => {
  process.env.STRIPE_SECRET_KEY = "sk_test_swingscore";
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
};
let eventCount = 0;
const sendStripeEvent = async (type: string, object: object, signature?: string) => {
  const payload = JSON.stringify({ id: `evt_test_${Date.now()}_${eventCount++}`, object: "event", type, data: { object } });
  const res = await fetch(baseUrl + "/api/stripe/webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Stripe-Signature": signature ?? new Stripe("sk_test_swingscore").webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET })
    },
    body: payload
  });
  return { status: res.status, data: await res.json() as any, payload };
};
const statusOf = async (communityId: string) => (await adminDb.doc(`communities/${communityId}`).get()).data()!;

test("paying turns the practice gateway into a clean real one", async () => {
  useTestStripe();
  const organizer = await organizerDevice("billing.one@example.com");
  const { gateway } = await organizer.ok("/api/organizer/communities", { name: "Paying Practice" });
  const admin = new Device();
  await admin.connect(gateway.gatewayCode);
  await admin.login("admin", gateway.adminPasscode);
  await admin.ok("/api/register", dancer("100", "My Dancer"));

  assert.equal((await sendStripeEvent("checkout.session.completed", {}, "t=1,v1=bad")).status, 400);
  const session = { object: "checkout.session", customer: "cus_one", subscription: "sub_one", metadata: { email: "billing.one@example.com", communityId: gateway.communityId } };
  const paid = await sendStripeEvent("checkout.session.completed", session);
  assert.equal(paid.status, 200, JSON.stringify(paid.data));

  const community = await statusOf(gateway.communityId);
  assert.equal(community.status, "active");
  assert.equal(community.trialEndsAt, undefined);
  const state = await readState(gateway.communityId);
  assert.equal(state.competitors.length, 0);
  assert.equal(state.settings.chiefJudgeRole, "Both");
  assert.deepEqual(state.settings.judgeRoles!.slice(0, 2), ["Leaders", "Followers"]);
  const me = await organizer.ok("/api/organizer/me", {}, "GET");
  assert.equal(me.gateway.gatewayCode, gateway.gatewayCode);
  assert.equal(me.gateway.status, "active");

  // Registration is no longer limited, and the admin's session survived.
  await admin.ok("/api/register", dancer("1", "Real Dancer"));
  await admin.ok("/api/register", dancer("2", "Another Dancer"));
  assert.equal((await organizer.call("/api/organizer/checkout", { plan: "monthly" })).status, 409);
});

test("a failed payment starts a grace period, and the daily check locks it", async () => {
  useTestStripe();
  const organizer = await organizerDevice("billing.two@example.com");
  const { gateway } = await organizer.ok("/api/organizer/communities", { name: "Grace Practice" });
  await sendStripeEvent("checkout.session.completed", { customer: "cus_two", subscription: "sub_two", metadata: { email: "billing.two@example.com", communityId: gateway.communityId } });

  const failed = await sendStripeEvent("invoice.payment_failed", { object: "invoice", customer: "cus_two" });
  assert.equal(failed.status, 200);
  let community = await statusOf(gateway.communityId);
  assert.equal(community.status, "grace");
  assert.ok(Math.abs(community.graceEndsAt - (Date.now() + 14 * 24 * 3600 * 1000)) < 60000);

  // Stripe can send the same event twice; it only counts once.
  const again = await fetch(baseUrl + "/api/stripe/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": new Stripe("sk_test_swingscore").webhooks.generateTestHeaderString({ payload: failed.payload, secret: WEBHOOK_SECRET }) },
    body: failed.payload
  });
  assert.equal((await again.json() as any).duplicate, true);

  await sendStripeEvent("customer.subscription.updated", { object: "subscription", customer: "cus_two", status: "active" });
  assert.equal((await statusOf(gateway.communityId)).status, "active");

  await sendStripeEvent("customer.subscription.deleted", { object: "subscription", customer: "cus_two", status: "canceled" });
  assert.equal((await statusOf(gateway.communityId)).status, "grace");
  assert.equal(await lockLapsedGateways(), 0);
  await adminDb.doc(`communities/${gateway.communityId}`).update({ graceEndsAt: Date.now() - 1 });
  assert.equal((await postFrom("198.51.100.30", "/api/gateway/connect", { code: gateway.gatewayCode })).data.code, "payment_needed");
  assert.ok(await lockLapsedGateways() >= 1);
  assert.equal((await statusOf(gateway.communityId)).status, "locked");
});

test("someone whose practice gateway was removed gets a new one by paying", async () => {
  useTestStripe();
  const organizer = await organizerDevice("billing.three@example.com");
  const { gateway } = await organizer.ok("/api/organizer/communities", { name: "Removed Practice" });
  await expireTrial(gateway.communityId);
  await (await organizerDevice("billing.four@example.com")).ok("/api/organizer/communities", { name: "Someone New" });
  assert.equal((await organizer.ok("/api/organizer/me", {}, "GET")).gateway, null);

  // Checkout needs a name for the new gateway, and stops at Stripe's prices here.
  assert.equal((await organizer.call("/api/organizer/checkout", { plan: "yearly" })).status, 400);
  assert.equal((await organizer.call("/api/organizer/checkout", { plan: "yearly", communityName: "Second Chance" })).status, 503);

  await sendStripeEvent("checkout.session.completed", { customer: "cus_three", subscription: "sub_three", metadata: { email: "billing.three@example.com", communityName: "Second Chance" } });
  const me = await organizer.ok("/api/organizer/me", {}, "GET");
  assert.equal(me.gateway.name, "Second Chance");
  assert.equal(me.gateway.status, "active");
  assert.equal((await readState(me.gateway.communityId)).competitors.length, 0);
});

test("failed attempts are counted per device address behind Hosting", async () => {
  const connect = (address: string) => fetch(`${baseUrl}/api/gateway/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Fastly-Client-IP": address },
    body: JSON.stringify({ code: "NOPE-NOPE" })
  });
  for (let i = 0; i < 30; i++) assert.equal((await connect("203.0.113.1")).status, 404);
  assert.equal((await connect("203.0.113.1")).status, 429);
  assert.equal((await connect("203.0.113.2")).status, 404);
});

test("a wrong gateway code is refused and a right one connects", async () => {
  const community = await createCommunity("Connect Test");
  const device = new Device();
  const wrong = await device.call("/api/gateway/connect", { code: "NOPE-NOPE" });
  assert.equal(wrong.status, 404);
  await device.connect(community.gatewayCode.toLowerCase());
  const { claims } = await device.auth.currentUser!.getIdTokenResult();
  assert.equal(claims.communityId, community.communityId);
  assert.deepEqual(claims.roles, []);
});

test("requests need a session, and roles need the right passcode", async () => {
  const community = await createCommunity("Role Test");
  const anonymous = new Device();
  assert.equal((await anonymous.call("/api/register", dancer("1", "Ann"))).status, 401);

  const device = new Device();
  await device.connect(community.gatewayCode);
  assert.equal((await device.call("/api/heats/delete", { heatId: "x" })).status, 403);
  assert.equal((await device.call("/api/gateway/role-login", { role: "admin", passcode: "wrong" })).status, 403);
  assert.equal((await device.call("/api/gateway/role-login", { role: "admin", passcode: community.passcodes.judge })).status, 403);

  await device.login("admin", community.passcodes.admin);
  await device.login("judge", community.passcodes.judge);
  const { claims } = await device.auth.currentUser!.getIdTokenResult(true);
  assert.deepEqual(claims.roles, ["admin", "judge"]);
});

test("each portal can only reach its own routes and settings", async () => {
  const community = await createCommunity("Permissions Test");
  const coordinator = new Device();
  await coordinator.connect(community.gatewayCode);
  await coordinator.login("coordinator", community.passcodes.coordinator);
  const scoring = new Device();
  await scoring.connect(community.gatewayCode);
  await scoring.login("scoring", community.passcodes.scoring);
  const judge = new Device();
  await judge.connect(community.gatewayCode);
  await judge.login("judge", community.passcodes.judge);

  assert.equal((await scoring.call("/api/check-in", { bib: "1" })).status, 403);
  assert.equal((await judge.call("/api/settings", { isPublished: true })).status, 403);
  assert.equal((await coordinator.call("/api/settings", { isPublished: true })).status, 403);
  assert.equal((await scoring.call("/api/settings", { isPublished: true })).status, 403);
  assert.equal((await coordinator.call("/api/reset")).status, 403);

  await coordinator.ok("/api/settings", { queuedCheckInFinalized: true });
  await scoring.ok("/api/settings", { publishedHeatIds: ["heat-1"] });
});

test("two communities stay apart, even with the same bibs", async () => {
  const [a, b] = await Promise.all([createCommunity("Alpha"), createCommunity("Beta")]);
  const alpha = new Device();
  await alpha.connect(a.gatewayCode);
  const beta = new Device();
  await beta.connect(b.gatewayCode);

  await alpha.login("competitor", a.passcodes.competitor);
  await beta.login("competitor", b.passcodes.competitor);
  await alpha.ok("/api/register", dancer("1", "AlphaDancer"));
  await beta.ok("/api/register", dancer("1", "BetaDancer"));

  assert.deepEqual((await readState(a.communityId)).competitors.map((c) => c.name), ["AlphaDancer"]);
  assert.deepEqual((await readState(b.communityId)).competitors.map((c) => c.name), ["BetaDancer"]);

  // A request can't aim at another community: it's taken from the token alone.
  await alpha.login("admin", a.passcodes.admin);
  await alpha.ok("/api/clear-all", { communityId: b.communityId });
  assert.equal((await readState(a.communityId)).competitors.length, 0);
  assert.equal((await readState(b.communityId)).competitors.length, 1);
});

test("emails are stored apart from the roster", async () => {
  const community = await createCommunity("Email Test");
  const device = new Device();
  await device.connect(community.gatewayCode);
  await device.login("competitor", community.passcodes.competitor);
  await device.ok("/api/register", dancer("7", "Ann"));

  const root = adminDb.collection("communities").doc(community.communityId);
  assert.equal((await root.collection("competitors").doc("7").get()).data()!.email, undefined);
  assert.equal((await root.collection("competitorPrivate").doc("7").get()).data()!.email, "Ann@example.com");
  assert.equal((await readState(community.communityId)).competitors[0].email, "Ann@example.com");
});

test("only the Registration passcode can add or edit a registration", async () => {
  const community = await createCommunity("Registration Access Test");
  const device = new Device();
  await device.connect(community.gatewayCode);

  assert.equal((await device.call("/api/register", dancer("1", "Ann"))).status, 403);
  assert.equal((await device.call("/api/register/samples", { division: "Novice" })).status, 403);
  assert.equal((await device.call("/api/competitor/update", { oldBib: "1", newBib: "2", role: "Lead", division: "Novice" })).status, 403);

  await device.login("competitor", community.passcodes.competitor);
  await device.ok("/api/register", dancer("1", "Ann"));
  await device.ok("/api/competitor/update", { oldBib: "1", newBib: "1", name: "Anne", role: "Lead", division: "Novice" });
  assert.equal((await readState(community.communityId)).competitors[0].name, "Anne");

  assert.equal((await device.call("/api/check-in", { bib: "1" })).status, 403);
  assert.equal((await device.call("/api/heats/delete", { heatId: "x" })).status, 403);
  assert.equal((await device.call("/api/settings", { registrationEnabled: false })).status, 403);
});

test("sample dancers are 5 leaders and 5 followers on unused bibs", async () => {
  const community = await createCommunity("Sample Test");
  const device = new Device();
  await device.connect(community.gatewayCode);
  await device.login("competitor", community.passcodes.competitor);
  await device.ok("/api/register", dancer("100", "Ann"));

  await device.ok("/api/register/samples", { division: "Intermediate" });
  await device.ok("/api/register/samples", { division: "Intermediate" });

  const { competitors } = await readState(community.communityId);
  const samples = competitors.filter((c) => c.bib !== "100");
  assert.equal(samples.length, 20);
  assert.ok(samples.every((c) => /^\S+ \S+$/.test(c.name) && !c.name.startsWith("Sample ")), "samples get random first and last names");
  assert.ok(samples.every((c) => c.name !== "Ann"));
  assert.equal(samples.filter((c) => c.role === "Lead").length, 10);
  assert.equal(samples.filter((c) => c.role === "Follow").length, 10);
  assert.ok(samples.every((c) => c.division === "Intermediate"));
  assert.equal(new Set(competitors.map((c) => c.bib)).size, 21);
  assert.equal(new Set(samples.map((c) => c.name)).size, 20);
  assert.equal(samples[0].bib, "101");
});

test("sample dancers respect closed registration", async () => {
  const community = await createCommunity("Sample Closed Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  await admin.ok("/api/settings", { registrationEnabled: false });
  assert.equal((await admin.call("/api/register/samples", { division: "Novice" })).status, 403);
  assert.equal((await readState(community.communityId)).competitors.length, 0);
});

test("registration still enforces closed registration and duplicate bibs", async () => {
  const community = await createCommunity("Registration Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);

  await admin.ok("/api/register", dancer("1", "Ann"));
  assert.equal((await admin.call("/api/register", dancer("1", "Bea"))).status, 400);
  await admin.ok("/api/settings", { registrationEnabled: false });
  assert.equal((await admin.call("/api/register", dancer("2", "Cal"))).status, 403);
});

test("changing a bib carries through heats and scores", async () => {
  const community = await createCommunity("Rename Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  await admin.ok("/api/register", dancer("1", "Ann"));

  const { heat } = await admin.ok("/api/heats/create", {
    name: "Novice Prelim", division: "Novice", role: "Lead", competitorBibs: ["1"], heatType: "Prelim", contestType: "Jack & Jill"
  });
  await adminDb.doc(`communities/${community.communityId}/heats/${heat.id}/scores/Judge%20A__1`).set({
    id: "Judge%20A__1", judgeId: "Judge A", heatId: heat.id, competitorBib: "1", score: 90, isCallback: "Yes", timestamp: 1
  });

  await admin.ok("/api/competitor/update", { oldBib: "1", newBib: "101", role: "Lead", division: "Novice" });

  const state = await readState(community.communityId);
  assert.deepEqual(state.competitors.map((c) => c.bib), ["101"]);
  assert.deepEqual(state.heats[0].competitorBibs, ["101"]);
  assert.deepEqual(state.scores.map((s) => [s.id, s.competitorBib]), [["Judge%20A__101", "101"]]);
});

test("deleting a contest removes its scores", async () => {
  const community = await createCommunity("Delete Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  const { heat } = await admin.ok("/api/heats/create", {
    name: "Novice Prelim", division: "Novice", role: "Lead", competitorBibs: [], heatType: "Prelim", contestType: "Jack & Jill"
  });
  const scorePath = `communities/${community.communityId}/heats/${heat.id}/scores/a__1`;
  await adminDb.doc(scorePath).set({ id: "a__1", judgeId: "a", heatId: heat.id, competitorBib: "1", score: 1, isCallback: "No", timestamp: 1 });

  await admin.ok("/api/heats/delete", { heatId: heat.id });
  assert.equal((await adminDb.doc(scorePath).get()).exists, false);
  assert.equal((await readState(community.communityId)).heats.length, 0);
});

test("completed contests keep their order as separate records", async () => {
  const community = await createCommunity("Results Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);

  const result = (id: string) => ({ id, heatId: id, name: id, division: "Novice", heatType: "Prelim", timestamp: "10:00", judgingStyle: "raw", rankings: [] });
  await admin.ok("/api/settings", { completedResults: [result("z"), result("a")] });
  assert.deepEqual((await readState(community.communityId)).settings.completedResults!.map((r) => r.id), ["z", "a"]);

  await admin.ok("/api/settings", { completedResults: [result("a")] });
  assert.deepEqual((await readState(community.communityId)).settings.completedResults!.map((r) => r.id), ["a"]);
  const stored = await adminDb.collection(`communities/${community.communityId}/results`).get();
  assert.equal(stored.size, 1);
});

test("reset keeps dancers and clears contests; clear-all removes everything", async () => {
  const community = await createCommunity("Reset Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  await admin.ok("/api/register", dancer("1", "Ann"));
  await admin.ok("/api/heats/create", {
    name: "Novice Prelim", division: "Novice", role: "Lead", competitorBibs: ["1"], heatType: "Prelim", contestType: "Jack & Jill"
  });
  await admin.ok("/api/settings", { eventName: "Fall Practice" });

  await admin.ok("/api/reset");
  let state = await readState(community.communityId);
  assert.equal(state.competitors.length, 1);
  assert.equal(state.heats.length, 0);
  assert.equal(state.settings.eventName, "Fall Practice");

  await admin.ok("/api/clear-all");
  state = await readState(community.communityId);
  assert.equal(state.competitors.length, 0);
});

test("a judge name can only be claimed once, and simultaneous finalizes all land", async () => {
  const community = await createCommunity("Judge Test");
  const judges = await Promise.all(["A", "B", "C", "D"].map(async () => {
    const device = new Device();
    await device.connect(community.gatewayCode);
    await device.login("judge", community.passcodes.judge);
    return device;
  }));

  await judges[0].ok("/api/judge/claim", { name: "Judge A" });
  assert.equal((await judges[1].call("/api/judge/claim", { name: "Judge A" })).status, 409);
  await judges[0].ok("/api/judge/claim", { name: "Judge A" });
  const { claims } = await judges[0].auth.currentUser!.getIdTokenResult(true);
  assert.equal(claims.judgeName, "Judge A");

  await withCommunityState(community.communityId, (state) => {
    state.heats = [0, 1, 2, 3].map((i) => ({ id: `heat${i}`, name: "Empty", division: "Novice", role: "Lead", competitorBibs: [] }));
  });
  await Promise.all(judges.map((device, i) => device.ok("/api/judge/finalize", { key: `heat${i}:Judge A`, name: "Judge A" })));
  const { settings } = await readState(community.communityId);
  assert.deepEqual([...settings.finalizedSheets!].sort(), [0, 1, 2, 3].map((i) => `heat${i}:Judge A`));
  assert.deepEqual(settings.claimedJudges, []);
});

test("a sheet can't be finalized until all its scores are saved", async () => {
  const community = await createCommunity("Finalize Test");
  const judge = new Device();
  await judge.connect(community.gatewayCode);
  await judge.login("judge", community.passcodes.judge);
  await withCommunityState(community.communityId, (state) => {
    state.settings.judgeRoles = ["Finals", "None", "None", "None", "None"];
    state.competitors = [
      { ...dancer("1", "Lead One"), checkedIn: true, heatStatus: { finals: { checkedIn: true } } } as any,
      { ...dancer("2", "Follow One", "Follow"), checkedIn: true, heatStatus: { finals: { checkedIn: true } } } as any
    ];
    state.heats = [{
      id: "finals", name: "Novice Finals", division: "Novice", role: "Mixed", heatType: "Finals", isCustom: true,
      competitorBibs: ["1_2"], couples: [{ id: "1_2", leadBib: "1", followBib: "2" }]
    }];
  });

  const key = "finals:Judge A";
  const early = await judge.call("/api/judge/finalize", { key, name: "Judge A" });
  assert.equal(early.status, 409);
  assert.deepEqual((await readState(community.communityId)).settings.finalizedSheets, []);

  await adminDb.doc(`communities/${community.communityId}/heats/finals/scores/Judge%20A__1_2`).set({
    id: "Judge%20A__1_2", judgeId: "Judge A", heatId: "finals", competitorBib: "1_2", score: 1, isCallback: "92", timestamp: 1
  });
  await judge.ok("/api/judge/finalize", { key, name: "Judge A" });
  assert.deepEqual((await readState(community.communityId)).settings.finalizedSheets, [key]);
});

test("a finalized sheet reopens for its own judge or the Admin, and nobody else", async () => {
  const community = await createCommunity("Reopen Test");
  const [judgeA, judgeB, borrower, admin] = await Promise.all(["judge", "judge", "judge", "admin"].map(async (role) => {
    const device = new Device();
    await device.connect(community.gatewayCode);
    await device.login(role, (community.passcodes as any)[role]);
    return device;
  }));
  await withCommunityState(community.communityId, (state) => {
    state.heats = [{ id: "heat1", name: "Empty", division: "Novice", role: "Lead", competitorBibs: [] }];
  });
  const key = "heat1:Judge A";
  await judgeA.ok("/api/judge/claim", { name: "Judge A" });
  await judgeA.ok("/api/judge/finalize", { key, name: "Judge A" });

  // Another judge can't unlock Judge A's sheet.
  await judgeB.ok("/api/judge/claim", { name: "Judge B" });
  assert.equal((await judgeB.call("/api/judge/reopen", { key })).status, 403);

  // While another device holds the name, Judge A's device can't take it back.
  await borrower.ok("/api/judge/claim", { name: "Judge A" });
  assert.equal((await judgeA.call("/api/judge/reopen", { key })).status, 409);
  assert.deepEqual((await readState(community.communityId)).settings.finalizedSheets, [key]);
  await borrower.ok("/api/judge/release", { name: "Judge A" });

  await judgeA.ok("/api/judge/reopen", { key });
  let { settings } = await readState(community.communityId);
  assert.deepEqual(settings.finalizedSheets, []);
  assert.deepEqual([...settings.claimedJudges!].sort(), ["Judge A", "Judge B"]);

  // The Admin can unlock it too, without claiming the name.
  await judgeA.ok("/api/judge/finalize", { key, name: "Judge A" });
  await admin.ok("/api/judge/reopen", { key });
  ({ settings } = await readState(community.communityId));
  assert.deepEqual(settings.finalizedSheets, []);
  assert.deepEqual(settings.claimedJudges, ["Judge B"]);
});

test("a round made from finalists keeps its alternates and where it came from", async () => {
  const community = await createCommunity("Alternates Create Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);

  const { heat } = await admin.ok("/api/heats/create", {
    name: "Novice Finals", division: "Novice", role: "Mixed", target: "live",
    competitorBibs: ["1_11"], couples: [{ id: "1_11", leadBib: "1", followBib: "11" }],
    finalistBibs: ["1", "11"], alternateBibs: ["3", "13"], sourceHeatId: "prelim"
  });
  assert.deepEqual(heat.alternateBibs, ["3", "13"]);
  assert.equal(heat.sourceHeatId, "prelim");

  // Alternates only belong to a round with finalists.
  const { heat: plain } = await admin.ok("/api/heats/create", {
    name: "Novice Prelim", division: "Novice", role: "Lead", competitorBibs: ["1"], alternateBibs: ["3"]
  });
  assert.equal(plain.alternateBibs, undefined);
});

test("a Finals moving into the Live Contest puts every judge with a role on Finals", async () => {
  const community = await createCommunity("Finals Roles Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  const prelimRoles = { judgeRoles: ["Leaders", "Followers", "None", "Leaders", "None"], chiefJudgeRole: "Both" };
  const finalsRoles = { judgeRoles: ["Finals", "Finals", "None", "Finals", "None"], chiefJudgeRole: "Finals" };
  const pick = (s: any) => ({ judgeRoles: s.judgeRoles, chiefJudgeRole: s.chiefJudgeRole });

  // Set up from the prelim's results: the Live slot becomes a Finals waiting for its sheet.
  await admin.ok("/api/settings", { ...prelimRoles, heatType: "Prelim" });
  let { settings } = await admin.ok("/api/settings", { heatType: "Finals", pendingLineup: { name: "Novice Finals" } });
  assert.deepEqual(pick(settings), finalsRoles);

  // The Admin's own choices for that Finals stand, sheet and all.
  ({ settings } = await admin.ok("/api/settings", { judgeRoles: ["Finals", "None", "None", "Finals", "None"], chiefJudgeRole: "Both" }));
  const { heat } = await admin.ok("/api/heats/create", {
    name: "Novice Finals", division: "Novice", role: "Mixed", heatType: "Finals", target: "live",
    competitorBibs: ["1_11"], couples: [{ id: "1_11", leadBib: "1", followBib: "11" }], finalistBibs: ["1", "11"]
  });
  ({ settings } = await admin.ok("/api/settings", { currentHeatId: heat.id, pendingLineup: null }));
  assert.deepEqual(pick(settings), { judgeRoles: ["Finals", "None", "None", "Finals", "None"], chiefJudgeRole: "Both" });

  // A queued Finals promoted to Live after a prelim.
  const { heat: prelim } = await admin.ok("/api/heats/create", {
    name: "Intermediate Prelim", division: "Intermediate", role: "Mixed", heatType: "Prelim", target: "live", competitorBibs: ["5"]
  });
  await admin.ok("/api/settings", { currentHeatId: prelim.id, heatType: "Prelim", ...prelimRoles });
  const { heat: queued } = await admin.ok("/api/heats/create", {
    name: "Intermediate Finals", division: "Intermediate", role: "Mixed", heatType: "Finals", target: "next",
    competitorBibs: ["5_15"], couples: [{ id: "5_15", leadBib: "5", followBib: "15" }], finalistBibs: ["5", "15"]
  });
  await admin.ok("/api/settings", { queuedHeatId: queued.id, nextHeatType: "Finals", nextJudgeRoles: prelimRoles.judgeRoles });
  await admin.ok("/api/heats/delete", { heatId: prelim.id });
  const state = await readCommunityState(community.communityId, []);
  assert.equal(state.settings.currentHeatId, queued.id);
  assert.deepEqual(pick(state.settings), finalsRoles);
});

// Leaders 1, 2 and Alt 3; followers 11, 12 and Alt 13.
const finalsRoster = (status: Record<string, { checkedIn?: boolean; scratched?: boolean }>, heatId: string) =>
  [["1", "Lead"], ["2", "Lead"], ["3", "Lead"], ["11", "Follow"], ["12", "Follow"], ["13", "Follow"]].map(([bib, role]) => ({
    ...dancer(bib, `Dancer ${bib}`, role), heatStatus: { [heatId]: status[bib] || {} }
  })) as any[];

test("finalizing check-in puts the next checked-in alternate in for a missing finalist", async () => {
  const community = await createCommunity("Alternates Live Test");
  const coordinator = new Device();
  await coordinator.connect(community.gatewayCode);
  await coordinator.login("coordinator", community.passcodes.coordinator);
  const original = [{ id: "1_11", leadBib: "1", followBib: "11" }, { id: "2_12", leadBib: "2", followBib: "12" }];
  await withCommunityState(community.communityId, (state) => {
    // Leader 2 hasn't checked in; both alternates have.
    state.competitors = finalsRoster({ "1": { checkedIn: true }, "3": { checkedIn: true }, "11": { checkedIn: true }, "12": { checkedIn: true }, "13": { checkedIn: true } }, "finals");
    state.heats = [{
      id: "finals", name: "Novice Finals", division: "Novice", role: "Mixed", heatType: "Finals", contestType: "Jack & Jill", isCustom: true,
      competitorBibs: original.map((c) => c.id), couples: original,
      finalistBibs: ["1", "2", "11", "12"], alternateBibs: ["3", "13"], sourceHeatId: "prelim"
    }];
    Object.assign(state.settings, { currentHeatId: "finals", checkInFinalized: false });
  });

  await coordinator.ok("/api/settings", { checkInFinalized: true });
  let finals = (await readState(community.communityId)).heats.find((h) => h.id === "finals")!;
  assert.deepEqual(finals.couples, [{ id: "1_11", leadBib: "1", followBib: "11" }, { id: "3_12", leadBib: "3", followBib: "12" }]);
  assert.deepEqual(finals.competitorBibs, ["1_11", "3_12"]);
  assert.deepEqual(finals.lineupBeforePromotion?.couples, original);

  // Leader 2 turns up after all: reopening check-in and finalizing again
  // works from the original line-up, so the finalist gets their place back.
  await coordinator.ok("/api/settings", { checkInFinalized: false });
  await coordinator.ok("/api/check-in", { bib: "2", heatId: "finals", checkedIn: true });
  await coordinator.ok("/api/settings", { checkInFinalized: true });
  finals = (await readState(community.communityId)).heats.find((h) => h.id === "finals")!;
  assert.deepEqual(finals.couples, original);
  assert.deepEqual(finals.competitorBibs, ["1_11", "2_12"]);
});

test("a round made from finalists never re-syncs with everyone who's checked in", async () => {
  const community = await createCommunity("Finalists Keep Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  const couples = [{ id: "1_11", leadBib: "1", followBib: "11" }];
  await withCommunityState(community.communityId, (state) => {
    // Everyone's checked in, but only one couple made the Finals.
    state.competitors = finalsRoster(Object.fromEntries(["1", "2", "3", "11", "12", "13"].map((bib) => [bib, { checkedIn: true }])), "finals");
    state.heats = [{
      id: "finals", name: "Novice Finals", division: "Novice", role: "Mixed", heatType: "Finals", contestType: "Jack & Jill", isCustom: true,
      competitorBibs: ["1_11"], couples, finalistBibs: ["1", "11"]
    }];
  });

  await admin.ok("/api/heats/update", { heatId: "finals", isCustom: false });
  const finals = (await readState(community.communityId)).heats.find((h) => h.id === "finals")!;
  assert.deepEqual(finals.couples, couples);
  assert.deepEqual(finals.competitorBibs, ["1_11"]);
});

test("finalizing the Next Contest's check-in promotes alternates on a sheet without couples", async () => {
  const community = await createCommunity("Alternates Next Test");
  const coordinator = new Device();
  await coordinator.connect(community.gatewayCode);
  await coordinator.login("coordinator", community.passcodes.coordinator);
  await withCommunityState(community.communityId, (state) => {
    // Follower 12 is scratched; leader Alt 3 never checked in, so no leader moves.
    state.competitors = finalsRoster({ "1": { checkedIn: true }, "2": { checkedIn: true }, "11": { checkedIn: true }, "12": { checkedIn: true, scratched: true }, "13": { checkedIn: true } }, "semi");
    state.heats = [
      { id: "live", name: "Advanced Finals", division: "Advanced", role: "Mixed", heatType: "Finals", competitorBibs: [] },
      {
        id: "semi", name: "Novice Semi-Final", division: "Novice", role: "Mixed", heatType: "Semi-Final", contestType: "Jack & Jill", isCustom: true,
        competitorBibs: ["1", "2", "11", "12"], couples: [], finalistBibs: ["1", "2", "11", "12"], alternateBibs: ["3", "13"]
      }
    ];
    Object.assign(state.settings, { currentHeatId: "live", queuedHeatId: "semi", queuedCheckInFinalized: false });
  });

  await coordinator.ok("/api/settings", { queuedCheckInFinalized: true });
  const semi = (await readState(community.communityId)).heats.find((h) => h.id === "semi")!;
  assert.deepEqual(semi.competitorBibs, ["1", "2", "11", "13"]);
  assert.deepEqual(semi.lineupBeforePromotion?.competitorBibs, ["1", "2", "11", "12"]);
});

test("deleting the Live Contest promotes the Next Contest", async () => {
  const community = await createCommunity("Delete Live Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  const scorePath = `communities/${community.communityId}/heats/live/scores/a__1`;
  await withCommunityState(community.communityId, (state) => {
    state.heats = [
      { id: "live", name: "Live", division: "Novice", role: "Mixed", heatType: "Finals", competitorBibs: [] },
      { id: "next", name: "Next", division: "Advanced", role: "Mixed", heatType: "Finals", competitorBibs: [] }
    ];
    Object.assign(state.settings, {
      currentHeatId: "live",
      queuedHeatId: "next",
      checkInFinalized: true,
      queuedCheckInFinalized: true,
      contestConfigLocked: true,
      nextContestConfigLocked: true,
      finalizedSheets: ["live:Judge A"],
      nextDivision: "Advanced",
      nextHeatType: "Finals",
      nextJudgingStyle: "placement"
    });
  });
  await adminDb.doc(scorePath).set({ id: "a__1", judgeId: "a", heatId: "live", competitorBib: "1", score: 1, isCallback: "No", timestamp: 1 });

  await admin.ok("/api/heats/delete", { heatId: "live" });
  const { heats, settings } = await readState(community.communityId);
  assert.deepEqual(heats.map((h) => h.id), ["next"]);
  assert.equal((await adminDb.doc(scorePath).get()).exists, false);
  assert.equal(settings.currentHeatId, "next");
  assert.equal(settings.queuedHeatId, null);
  assert.equal(settings.checkInFinalized, true);
  assert.equal(settings.division, "Advanced");
  assert.equal(settings.judgingStyle, "placement");
  assert.equal(settings.contestConfigLocked, true);
  assert.equal(settings.nextContestConfigLocked, false);
  assert.deepEqual(settings.finalizedSheets, []);
});

test("deleting the only contest leaves the slots empty and never revives an old one", async () => {
  const community = await createCommunity("Delete Only Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  await withCommunityState(community.communityId, (state) => {
    state.heats = [
      { id: "done", name: "Done", division: "Novice", role: "Mixed", heatType: "Prelim", competitorBibs: [] },
      { id: "live", name: "Live", division: "Advanced", role: "Mixed", heatType: "Finals", competitorBibs: [] }
    ];
    Object.assign(state.settings, { currentHeatId: "live", division: "Advanced", heatType: "Finals", judgingStyle: "placement", contestConfigLocked: true, checkInFinalized: true });
  });

  await admin.ok("/api/heats/delete", { heatId: "live" });
  const { settings } = await readState(community.communityId);
  assert.equal(settings.currentHeatId, null);
  assert.equal(settings.division, "Novice");
  assert.equal(settings.judgingStyle, "raw");
  assert.equal(settings.contestConfigLocked, false);
  assert.equal(settings.checkInFinalized, false);
});

test("deleting the Next Contest leaves the Live Contest alone", async () => {
  const community = await createCommunity("Delete Next Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  await withCommunityState(community.communityId, (state) => {
    state.heats = [
      { id: "live", name: "Live", division: "Novice", role: "Mixed", competitorBibs: [] },
      { id: "next", name: "Next", division: "Novice", role: "Mixed", competitorBibs: [] }
    ];
    Object.assign(state.settings, { currentHeatId: "live", queuedHeatId: "next", nextDivision: "Advanced", nextContestConfigLocked: true, queuedCheckInFinalized: true });
  });

  await admin.ok("/api/heats/delete", { heatId: "next" });
  const { settings } = await readState(community.communityId);
  assert.equal(settings.currentHeatId, "live");
  assert.equal(settings.queuedHeatId, null);
  assert.equal(settings.queuedCheckInFinalized, false);
  assert.equal(settings.nextDivision, null);
  assert.equal(settings.nextContestConfigLocked, false);
});

test("deleting a completed contest removes its recorded results", async () => {
  const community = await createCommunity("Delete Done Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  await withCommunityState(community.communityId, (state) => {
    state.heats = [{ id: "done", name: "Done", division: "Novice", role: "Mixed", competitorBibs: [] }];
    state.settings.completedResults = [{ id: "done_1", heatId: "done", name: "Done", division: "Novice", heatType: "Prelim", timestamp: "1:00", judgingStyle: "raw", rankings: [] }];
    state.settings.publishedHeatIds = ["done"];
  });

  await admin.ok("/api/heats/delete", { heatId: "done" });
  const { settings } = await readState(community.communityId);
  assert.deepEqual(settings.completedResults, []);
  assert.deepEqual(settings.publishedHeatIds, []);
  assert.equal((await adminDb.collection(`communities/${community.communityId}/results`).get()).size, 0);
});

test("simultaneous registrations and check-ins are all kept", async () => {
  const community = await createCommunity("Concurrency Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);

  const bibs = Array.from({ length: 8 }, (_, i) => String(i + 1));
  await Promise.all(bibs.map((bib) => admin.ok("/api/register", dancer(bib, `Dancer${bib}`))));
  await Promise.all(bibs.map((bib) => admin.ok("/api/check-in", { bib, heatId: "heat-1", checkedIn: true })));

  const state = await readState(community.communityId);
  assert.equal(state.competitors.length, 8);
  assert.ok(state.competitors.every((c) => c.heatStatus?.["heat-1"]?.checkedIn));
});

test("changing a passcode signs out other devices and keeps the Admin in", async () => {
  const community = await createCommunity("Passcode Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  const other = new Device();
  await other.connect(community.gatewayCode);

  assert.equal((await admin.call("/api/gateway/passcode", { role: "judge", passcode: "abc" })).status, 400);
  await admin.ok("/api/gateway/passcode", { role: "judge", passcode: "new-judge-code" });

  const stale = await other.call("/api/register", dancer("1", "Ann"));
  assert.equal(stale.status, 401);
  assert.equal(stale.data.code, "session_expired");
  await admin.ok("/api/register", dancer("1", "Ann"));

  const judge = new Device();
  await judge.connect(community.gatewayCode);
  assert.equal((await judge.call("/api/gateway/role-login", { role: "judge", passcode: community.passcodes.judge })).status, 403);
  await judge.login("judge", "new-judge-code");
});

test("a new gateway code replaces the old one", async () => {
  const community = await createCommunity("Rotate Test");
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);

  const { gatewayCode } = await admin.ok("/api/gateway/rotate-code");
  assert.notEqual(gatewayCode, community.gatewayCode);
  assert.equal((await admin.ok("/api/gateway/settings", {}, "GET")).gatewayCode, gatewayCode);

  assert.equal((await new Device().call("/api/gateway/connect", { code: community.gatewayCode })).status, 404);
  await new Device().connect(gatewayCode);
});

test("a locked community refuses connections and requests", async () => {
  const community = await createCommunity("Locked Test");
  const device = new Device();
  await device.connect(community.gatewayCode);
  await adminDb.doc(`communities/${community.communityId}`).update({ status: "locked" });

  assert.equal((await device.call("/api/register", dancer("1", "Ann"))).status, 403);
  assert.equal((await new Device().call("/api/gateway/connect", { code: community.gatewayCode })).status, 403);
});

// Stands in for Google: a spreadsheet is a list of tabs, and a tab a list of rows.
class FakeSheets implements SheetsClient {
  sheets: Record<string, { title: string; tabs: { id: number; title: string; rows: any[][]; bold: number[] }[] }> = {};
  failures: SheetsError[] = [];
  private nextTabId = 100;

  private fail() {
    const failure = this.failures.shift();
    if (failure) throw failure;
  }
  private sheet(id: string) {
    const sheet = this.sheets[id];
    if (!sheet) throw new SheetsError(404, "not found");
    return sheet;
  }
  private tab(id: string, title: string) {
    return this.sheet(id).tabs.find((tab) => tab.title === title)!;
  }
  addSpreadsheet(id: string, title: string) {
    this.sheets[id] = { title, tabs: [{ id: 0, title: "Sheet1", rows: [], bold: [] }] };
  }
  rowsOf(id: string, title: string) {
    return this.tab(id, title).rows;
  }
  async getSpreadsheet(id: string) {
    this.fail();
    const sheet = this.sheet(id);
    return { title: sheet.title, tabs: sheet.tabs.map(({ id: tabId, title }) => ({ id: tabId, title })) };
  }
  async addTab(id: string, title: string) {
    const tabId = this.nextTabId++;
    this.sheet(id).tabs.push({ id: tabId, title, rows: [], bold: [] });
    return tabId;
  }
  async clearTab(id: string, title: string) {
    this.tab(id, title).rows = [];
  }
  async readColumn(id: string, title: string, column: number) {
    return this.tab(id, title).rows.map((row) => String(row[column] ?? ""));
  }
  async writeRows(id: string, title: string, startRow: number, rows: any[][]) {
    rows.forEach((row, index) => { this.tab(id, title).rows[startRow + index] = row; });
  }
  async appendRow(id: string, title: string, row: any[]) {
    this.tab(id, title).rows.push(row);
  }
  async boldRows(id: string, tabId: number, rows: number[]) {
    this.sheet(id).tabs.find((tab) => tab.id === tabId)!.bold = rows;
  }
}

const SHEET_URL = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`;

// Two couples through a finished Finals, plus a Leaders and Followers Prelim.
async function setUpResults(name: string) {
  const fake = new FakeSheets();
  fake.addSpreadsheet("sheet-one", "Westies Results");
  sheetsBackend.client = fake;

  const community = await createCommunity(name);
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);

  const status = { finals: { checkedIn: true }, prelim: { checkedIn: true } };
  const mark = (heatId: string, judgeId: string, competitorBib: string, score: number, isCallback = "No") =>
    ({ id: `${encodeURIComponent(judgeId)}__${competitorBib}`, judgeId, heatId, competitorBib, score, isCallback, timestamp: 1 });
  const completed = (heatId: string, contestName: string, heatType: string, judgingStyle: string) => ({
    id: `${heatId}_1`, heatId, name: contestName, division: "Novice", heatType, judgingStyle,
    timestamp: "7:00 PM", completedAt: "Nov 1, 2026, 7:00 PM", eventName: "Fall Classic", rankings: []
  });

  await withCommunityState(community.communityId, (state) => {
    state.competitors = [
      { ...dancer("1", "Lead One"), checkedIn: true, heatStatus: status } as any,
      { ...dancer("2", "Lead Two"), checkedIn: true, heatStatus: status } as any,
      { ...dancer("3", "Follow One", "Follow"), checkedIn: true, heatStatus: status } as any,
      { ...dancer("4", "Follow Two", "Follow"), checkedIn: true, heatStatus: status } as any
    ];
    state.heats = [
      { id: "finals", name: "Novice Finals", division: "Novice", role: "Mixed", heatType: "Finals", contestType: "Jack & Jill", isCustom: true,
        competitorBibs: ["1_3", "2_4"], couples: [{ id: "1_3", leadBib: "1", followBib: "3" }, { id: "2_4", leadBib: "2", followBib: "4" }] },
      { id: "prelim", name: "Novice Prelim", division: "Novice", role: "Mixed", heatType: "Prelim", contestType: "Jack & Jill", isCustom: true,
        competitorBibs: ["1", "2", "3", "4"] }
    ] as any;
    state.scores = [
      mark("finals", "Judge A", "1_3", 2), mark("finals", "Judge A", "2_4", 1),
      mark("finals", "Judge B", "1_3", 2), mark("finals", "Judge B", "2_4", 1),
      mark("prelim", "Judge A", "1", 90, "Yes"), mark("prelim", "Judge A", "2", 80), mark("prelim", "Judge A", "3", 88, "Yes"), mark("prelim", "Judge A", "4", 70)
    ] as any;
    Object.assign(state.settings, {
      judgeNames: ["Judge A", "Judge B"], judgeRoles: ["Finals", "Finals"], chiefJudgeRole: "None",
      callbackCountLeaders: 1, callbackCountFollowers: 1, alternateCountLeaders: 0, alternateCountFollowers: 0,
      completedResults: [completed("finals", "Novice Finals", "Finals", "placement"), completed("prelim", "Novice Prelim", "Prelim", "raw")]
    });
  });
  return { community, admin, fake, communityId: community.communityId };
}

const waitForSave = async (communityId: string, heatId: string, status = "saved") => {
  const ref = adminDb.doc(`communities/${communityId}/sheetJobs/${heatId}`);
  for (let i = 0; i < 200; i++) {
    const job = (await ref.get()).data();
    if (job?.status === status) return job;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Save of ${heatId} never reached ${status}`);
};

test("connecting a sheet tests it and sets up its Summary", async () => {
  const { admin, fake } = await setUpResults("Sheet Connect Test");
  assert.equal((await admin.call("/api/sheets/connect", { url: "not a link" })).status, 400);

  const missing = await admin.call("/api/sheets/connect", { url: SHEET_URL("no-such-sheet") });
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /can't be found/);

  fake.failures = [new SheetsError(403, "no access")];
  const unshared = await admin.call("/api/sheets/connect", { url: SHEET_URL("sheet-one") });
  assert.match(unshared.data.error, /swingscore-sheets@.*Editor/);

  const { title } = await admin.ok("/api/sheets/connect", { url: SHEET_URL("sheet-one") });
  assert.equal(title, "Westies Results");
  assert.equal(fake.rowsOf("sheet-one", "Summary")[0][0], "Date/Time");
  assert.equal((await admin.ok("/api/sheets", {}, "GET")).title, "Westies Results");
});

test("publishing saves a contest once, and Re-save replaces it", async () => {
  const { admin, fake, communityId } = await setUpResults("Sheet Publish Test");
  await admin.ok("/api/sheets/connect", { url: SHEET_URL("sheet-one") });

  await admin.ok("/api/settings", { publishedHeatIds: ["finals"] });
  const job = await waitForSave(communityId, "finals");
  assert.equal(job.spreadsheetId, "sheet-one");
  const rows = fake.rowsOf("sheet-one", "11/1 Novice Finals");
  assert.deepEqual(rows[0], ["Contest", "Novice Finals"]);
  assert.deepEqual(rows.find((row) => row[0] === "Event"), ["Event", "Fall Classic"]);
  assert.deepEqual(rows.find((row) => row[0] === "1st"), ["1st", "2_4", "Lead Two & Follow Two", "1st", "1st", "1-1", ""]);
  assert.deepEqual(fake.rowsOf("sheet-one", "Summary")[1].slice(0, 7), ["Nov 1, 2026, 7:00 PM", "Fall Classic", "Novice Finals", "Novice", "Jack & Jill", "Finals", "Published"]);

  await admin.ok("/api/sheets/resave", { heatId: "finals" });
  await waitForSave(communityId, "finals");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await waitForSave(communityId, "finals");
  assert.equal(fake.rowsOf("sheet-one", "Summary").length, 2);
  assert.equal(fake.sheets["sheet-one"].tabs.filter((tab) => tab.title.startsWith("11/1 Novice Finals")).length, 1);

  // Unpublishing leaves the contest in the sheet.
  await admin.ok("/api/settings", { publishedHeatIds: [] });
  assert.equal(fake.rowsOf("sheet-one", "Summary").length, 2);
  assert.equal((await admin.call("/api/sheets/resave", { heatId: "finals" })).status, 400);
});

test("a Prelim lists each side and its callbacks", async () => {
  const { admin, fake, communityId } = await setUpResults("Sheet Prelim Test");
  await admin.ok("/api/sheets/connect", { url: SHEET_URL("sheet-one") });
  await admin.ok("/api/settings", { publishedHeatIds: ["prelim"] });
  await waitForSave(communityId, "prelim");

  const rows = fake.rowsOf("sheet-one", "11/1 Novice Prelim");
  const leaders = rows.findIndex((row) => row[0] === "Leaders" && row.length === 1);
  const followers = rows.findIndex((row) => row[0] === "Followers" && row.length === 1);
  assert.deepEqual(rows.find((row) => row[0] === "Leaders" && row.length === 2), ["Leaders", "1 callback, 0 alternates"]);
  assert.ok(leaders > 0 && followers > leaders);
  assert.deepEqual(rows[leaders + 1], ["Result", "Bib", "Name", "Judge A", "Average", "Tie-Break"]);
  assert.deepEqual(rows[leaders + 2], ["Callback", "1", "Lead One", 90, 90, ""]);
  assert.deepEqual(rows[leaders + 3], ["Cut", "2", "Lead Two", 80, 80, ""]);
  assert.deepEqual(rows[followers + 2], ["Callback", "3", "Follow One", 88, 88, ""]);
});

test("a Routine's sheet has no bibs", async () => {
  const { communityId } = await setUpResults("Sheet Routine Test");
  const state = await readState(communityId);
  const heat = { ...state.heats.find((h) => h.id === "finals")!, contestType: "Routine" as const };
  const { rows } = buildContestSheet(state.settings.completedResults![0], heat, state);
  assert.ok(rows.every((row) => row[0] !== "Bib" && !row.includes("Bib")));
  assert.ok(rows.some((row) => row.includes("Lead Two & Follow Two")));
});

test("a later contest with the same name gets its own tab", async () => {
  const { admin, fake, communityId } = await setUpResults("Sheet Name Test");
  await admin.ok("/api/sheets/connect", { url: SHEET_URL("sheet-one") });
  await withCommunityState(communityId, (state) => {
    state.settings.completedResults = state.settings.completedResults!.map((c) => ({ ...c, name: "Novice Finals" }));
  });
  await admin.ok("/api/settings", { publishedHeatIds: ["finals"] });
  await waitForSave(communityId, "finals");
  await admin.ok("/api/settings", { publishedHeatIds: ["finals", "prelim"] });
  await waitForSave(communityId, "prelim");
  assert.deepEqual(fake.sheets["sheet-one"].tabs.map((tab) => tab.title), ["Sheet1", "Summary", "11/1 Novice Finals", "11/1 Novice Finals (2)"]);
  assert.equal(fake.rowsOf("sheet-one", "Summary").length, 3);
});

test("a failed save shows why, and Re-save recovers", async () => {
  const { admin, fake, communityId } = await setUpResults("Sheet Failure Test");
  await admin.ok("/api/sheets/connect", { url: SHEET_URL("sheet-one") });

  fake.failures = [new SheetsError(403, "no access")];
  await admin.ok("/api/settings", { publishedHeatIds: ["finals"] });
  const failed = await waitForSave(communityId, "finals", "failed");
  assert.match(failed.error, /Editor/);
  assert.equal((await readState(communityId)).settings.publishedHeatIds!.length, 1);

  await admin.ok("/api/sheets/resave", { heatId: "finals" });
  await waitForSave(communityId, "finals");
  assert.equal(fake.rowsOf("sheet-one", "Summary").length, 2);
});

test("a passing Google outage is retried", async () => {
  const { admin, fake, communityId } = await setUpResults("Sheet Retry Test");
  await admin.ok("/api/sheets/connect", { url: SHEET_URL("sheet-one") });
  fake.failures = [new SheetsError(503, "busy")];
  await admin.ok("/api/settings", { publishedHeatIds: ["finals"] });
  await waitForSave(communityId, "finals");
  assert.equal(fake.rowsOf("sheet-one", "Summary").length, 2);
});

test("publishing works with no spreadsheet connected", async () => {
  const { admin, communityId } = await setUpResults("Sheet None Test");
  await admin.ok("/api/settings", { publishedHeatIds: ["finals"] });
  assert.deepEqual((await readState(communityId)).settings.publishedHeatIds, ["finals"]);
  assert.equal((await adminDb.doc(`communities/${communityId}/sheetJobs/finals`).get()).exists, false);
  assert.equal((await admin.call("/api/sheets/resave", { heatId: "finals" })).status, 400);
});

test("changing the sheet sends saves to the new one, and Re-save copies the rest over", async () => {
  const { admin, fake, communityId } = await setUpResults("Sheet Change Test");
  fake.addSpreadsheet("sheet-two", "New Results");
  await admin.ok("/api/sheets/connect", { url: SHEET_URL("sheet-one") });
  await admin.ok("/api/settings", { publishedHeatIds: ["finals", "prelim"] });
  await waitForSave(communityId, "finals");
  await waitForSave(communityId, "prelim");

  await admin.ok("/api/sheets/connect", { url: SHEET_URL("sheet-two") });
  const { queued } = await admin.ok("/api/sheets/resave");
  assert.equal(queued, 2);
  for (let i = 0; i < 100 && (fake.sheets["sheet-two"].tabs.length < 4); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  await waitForSave(communityId, "finals");
  await waitForSave(communityId, "prelim");
  assert.equal(fake.rowsOf("sheet-two", "Summary").length, 3);
  assert.equal(fake.rowsOf("sheet-one", "Summary").length, 3);
});

test("the Excel download holds every published contest, for Scoring and Admin only", async () => {
  const { admin, community } = await setUpResults("Sheet Excel Test");
  await admin.ok("/api/settings", { publishedHeatIds: ["finals", "prelim"] });

  const download = async (device: Device) => fetch(`${baseUrl}/api/sheets/workbook`, {
    headers: { Authorization: `Bearer ${await device.auth.currentUser!.getIdToken()}` }
  });
  const judge = new Device();
  await judge.connect(community.gatewayCode);
  await judge.login("judge", community.passcodes.judge);
  assert.equal((await download(judge)).status, 403);

  const res = await download(admin);
  assert.equal(res.status, 200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await res.arrayBuffer() as any);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["Summary", "11-1 Novice Finals", "11-1 Novice Prelim"]);
  assert.equal(workbook.getWorksheet("Summary")!.getRow(2).getCell(3).value, "Novice Finals");
  assert.equal(workbook.getWorksheet("Summary")!.getRow(1).getCell(8).value, null);
  sheetsBackend.client = null;
});

test("the activity log keeps what each device did, and no secrets", async () => {
  const community = await createCommunity("Logged Community");
  const id = community.communityId;
  const admin = new Device();
  await admin.connect(community.gatewayCode);
  await admin.login("admin", community.passcodes.admin);
  await admin.ok("/api/register", dancer("41", "Logged"));
  const judge = new Device();
  await judge.connect(community.gatewayCode);
  assert.equal((await judge.call("/api/gateway/role-login", { role: "judge", passcode: "WRONG1" })).status, 403);
  assert.equal((await judge.call("/api/heats/create", { name: "Not allowed" })).status, 403);
  await judge.ok("/api/log/client", { message: "Cannot read properties of undefined", where: "window.onerror", page: "/g/x/judge", stack: "at JudgeView", passcode: "leak" });

  const outsider = new Device();
  await outsider.connect((await createCommunity("Other Logged")).gatewayCode);
  assert.equal((await outsider.call(`/api/owner/gateways/${id}/log`, {}, "GET")).status, 403);

  const owner = await ownerDevice();
  const { entries } = await owner.ok(`/api/owner/gateways/${id}/log`, {}, "GET");
  const messages = entries.map((e: any) => e.message);
  assert.ok(messages.includes("Connected with the gateway code"));
  assert.ok(messages.includes("Signed in to Admin with its passcode"));
  assert.ok(messages.includes("/api/register done"));
  assert.ok(messages.includes("That passcode isn't correct"));
  assert.ok(messages.includes("Cannot read properties of undefined"));
  assert.ok(entries.every((e: any, i: number) => i === 0 || entries[i - 1].at >= e.at), "newest first");
  assert.ok(entries.every((e: any) => e.expireAt === undefined));

  const registered = entries.find((e: any) => e.message === "/api/register done");
  assert.deepEqual(registered.roles, ["admin"]);
  assert.equal(registered.details.bib, "41");
  const clientError = entries.find((e: any) => e.kind === "client-error");
  assert.equal(clientError.level, "error");
  assert.equal(clientError.details.page, "/g/x/judge");

  const text = JSON.stringify(entries);
  for (const secret of [community.passcodes.admin, "WRONG1", "leak", community.gatewayCode, community.gatewayCode.replace("-", "")]) {
    assert.ok(!text.includes(secret), `the log holds ${secret}`);
  }

  const problems = (await owner.ok(`/api/owner/gateways/${id}/log?level=problems`, {}, "GET")).entries;
  assert.ok(problems.length >= 3);
  assert.ok(problems.every((e: any) => e.level !== "info"));

  const firstPage = await owner.ok(`/api/owner/gateways/${id}/log?limit=2`, {}, "GET");
  assert.equal(firstPage.entries.length, 2);
  assert.equal(firstPage.hasMore, true);
  const nextPage = await owner.ok(`/api/owner/gateways/${id}/log?limit=2&before=${firstPage.entries[1].at}`, {}, "GET");
  assert.ok(nextPage.entries.every((e: any) => e.at < firstPage.entries[1].at));
});

test("the owner moves a community's data to another gateway", async () => {
  const from = await createCommunity("Moving From");
  const fromAdmin = new Device();
  await fromAdmin.connect(from.gatewayCode);
  await fromAdmin.login("admin", from.passcodes.admin);
  await fromAdmin.ok("/api/register", dancer("7", "Mover"));
  await fromAdmin.ok("/api/register", dancer("8", "Shaker", "Follow"));
  const fromState = await readState(from.communityId);

  const to = await createCommunity("Moving To");
  const toAdmin = new Device();
  await toAdmin.connect(to.gatewayCode);
  await toAdmin.login("admin", to.passcodes.admin);
  await toAdmin.ok("/api/register", dancer("99", "Leftover"));
  await adminDb.doc(`communities/${to.communityId}/settings/main`).update({ spreadsheetConnected: true });

  // Only the owner can take a gateway's data out or put it in.
  assert.equal((await fromAdmin.call(`/api/owner/gateways/${from.communityId}/export`, {}, "GET")).status, 403);
  assert.equal((await toAdmin.call(`/api/owner/gateways/${to.communityId}/import`, { fromGatewayId: from.communityId, confirmName: "Moving To" })).status, 403);

  const owner = await ownerDevice();
  const file = await owner.ok(`/api/owner/gateways/${from.communityId}/export`, {}, "GET");
  assert.equal(file.format, "swingscore-gateway-data");
  assert.equal(file.gatewayName, "Moving From");
  assert.deepEqual(file.state.competitors.map((c: any) => [c.bib, c.email]), [["7", "Mover@example.com"], ["8", "Shaker@example.com"]]);
  const text = JSON.stringify(file);
  for (const secret of [from.gatewayCode, from.gatewayCode.replace("-", ""), from.passcodes.admin, from.slug]) {
    assert.ok(!text.includes(secret), `the download holds ${secret}`);
  }

  // Nothing changes without the name typed back, or with a wrong file.
  const importTo = (body: object) => owner.call(`/api/owner/gateways/${to.communityId}/import`, body);
  assert.equal((await importTo({ data: file, confirmName: "moving to" })).status, 400);
  assert.equal((await importTo({ data: { format: "something-else" }, confirmName: "Moving To" })).status, 400);
  const damaged = { ...file, state: { ...file.state, competitors: [...file.state.competitors, { bib: "7", name: "Twin" }] } };
  assert.match((await importTo({ data: damaged, confirmName: "Moving To" })).data.error, /Bib 7/);
  assert.equal((await importTo({ fromGatewayId: to.communityId, confirmName: "Moving To" })).status, 400);
  assert.deepEqual((await readState(to.communityId)).competitors.map((c) => c.bib), ["99"]);

  // A file bigger than any other request still goes in.
  const { counts } = await owner.ok(`/api/owner/gateways/${to.communityId}/import`, { data: { ...file, padding: "x".repeat(3_000_000) }, confirmName: "Moving To" });
  assert.deepEqual(counts, { dancers: 2, contests: fromState.heats.length, scores: fromState.scores.length, results: 0 });
  const moved = await readState(to.communityId);
  assert.deepEqual(moved.competitors, fromState.competitors);
  assert.deepEqual(moved.heats, fromState.heats);
  assert.equal(moved.settings.spreadsheetConnected, true);

  // The gateway keeps its own code and passcodes, so its devices stay signed in.
  await toAdmin.ok("/api/register", dancer("9", "Arrival"));
  assert.equal((await adminDb.doc(`gatewayCodes/${to.gatewayCode.replace("-", "")}`).get()).data()!.communityId, to.communityId);

  // Or straight from another gateway, which is left as it was.
  const copy = await createCommunity("Moving Copy");
  await owner.ok(`/api/owner/gateways/${copy.communityId}/import`, { fromGatewayId: from.communityId, confirmName: "Moving Copy" });
  assert.deepEqual((await readState(copy.communityId)).competitors, fromState.competitors);
  assert.deepEqual(await readState(from.communityId), fromState);

  const { entries } = await owner.ok(`/api/owner/gateways/${to.communityId}/log`, {}, "GET");
  assert.ok(entries.some((e: any) => e.kind === "owner" && /data replaced: loaded from a file of "Moving From"/.test(e.message)));
});

test("the owner moves a subscription to another gateway", async () => {
  const organizer = await organizerDevice("mover.plan@example.com");
  const { gateway: old } = await organizer.ok("/api/organizer/communities", { name: "Old Plan Gateway" });
  await adminDb.doc(`communities/${old.communityId}`).update({ status: "active", trialEndsAt: FieldValue.delete() });
  await adminDb.doc("organizers/mover.plan@example.com").set({ stripeCustomerId: "cus_mover" }, { merge: true });
  const practice = await (await organizerDevice("mover.practice@example.com")).ok("/api/organizer/communities", { name: "Just Practice" });
  const fresh = await createCommunity("Fresh Plan Gateway");
  const owner = await ownerDevice();
  const move = (body: object) => owner.call(`/api/owner/gateways/${fresh.communityId}/move-subscription`, body);

  assert.equal((await move({ fromGatewayId: old.communityId, confirmName: "fresh plan gateway" })).status, 400);
  assert.equal((await move({ fromGatewayId: practice.gateway.communityId, confirmName: "Fresh Plan Gateway" })).status, 400);
  assert.equal((await move({ fromGatewayId: fresh.communityId, confirmName: "Fresh Plan Gateway" })).status, 400);

  const { gateway, from } = (await move({ fromGatewayId: old.communityId, confirmName: "Fresh Plan Gateway" })).data;
  assert.equal(gateway.organizerEmail, "mover.plan@example.com");
  assert.equal(gateway.status, "active");
  assert.equal(from.organizerEmail, undefined);
  assert.equal(from.status, "locked");

  // "Open my gateway" and billing follow the subscription.
  assert.equal((await organizer.ok("/api/organizer/me", {}, "GET")).gateway.communityId, fresh.communityId);
  const record = (await adminDb.doc("organizers/mover.plan@example.com").get()).data()!;
  assert.equal(record.communityId, fresh.communityId);
  assert.equal(record.stripeCustomerId, "cus_mover");

  // A gateway that belongs to someone else can't take another subscription.
  const other = await createCommunity("Taken Gateway");
  await adminDb.doc(`communities/${other.communityId}`).update({ organizerEmail: "someone.else@example.com" });
  assert.equal((await owner.call(`/api/owner/gateways/${other.communityId}/move-subscription`, { fromGatewayId: fresh.communityId, confirmName: "Taken Gateway" })).status, 409);
});

const staff = async (community: Awaited<ReturnType<typeof createCommunity>>, role: string) => {
  const device = new Device();
  await device.connect(community.gatewayCode);
  await device.login(role, (community.passcodes as any)[role]);
  return device;
};

test("a Bracket Tournament: coordinators add, draw and finalize; the Chief Judge decides it", async () => {
  const community = await createCommunity("Bracket Test");
  const admin = await staff(community, "admin");
  const coordinator = await staff(community, "coordinator");
  const levels = ["Newcomer", "Pro", "Novice", "All-Star", "Intermediate", "Advance", "Open", "Novice"];
  for (let i = 1; i <= 8; i++) await admin.ok("/api/register", { ...dancer(String(i), `D${i}`), division: levels[i - 1] });
  await admin.ok("/api/settings", { chiefJudgeName: "Chief Judge", chiefJudgeRole: "Both" });

  const { heat } = await admin.ok("/api/heats/create", {
    name: "Bracket Tournament Tournament - Finals", division: "Bracket Tournament", role: "Mixed",
    competitorBibs: ["1"], heatType: "Finals", contestType: "Tournament"
  });
  assert.deepEqual(heat.competitorBibs, [], "the sheet starts empty");
  await admin.ok("/api/settings", { currentHeatId: heat.id });

  // Any level, any registered dancer; the role is chosen on the sheet.
  for (let i = 1; i <= 3; i++) await coordinator.ok("/api/tournament/entry", { heatId: heat.id, bib: String(i), role: i % 2 ? "Lead" : "Follow" });
  assert.equal((await coordinator.call("/api/tournament/draw", { heatId: heat.id })).status, 400);
  assert.equal((await coordinator.call("/api/settings", { checkInFinalized: true })).status, 400);
  await coordinator.ok("/api/tournament/entry", { heatId: heat.id, bib: "4", role: "Follow" });
  assert.match((await coordinator.call("/api/tournament/draw", { heatId: heat.id })).data.error, /2 couples/);
  for (let i = 5; i <= 8; i++) await coordinator.ok("/api/tournament/entry", { heatId: heat.id, bib: String(i), role: i % 2 ? "Lead" : "Follow" });
  assert.match((await coordinator.call("/api/settings", { checkInFinalized: true })).data.error, /Draw the couples/);

  const { heat: drawn } = await coordinator.ok("/api/tournament/draw", { heatId: heat.id });
  assert.equal(drawn.couples.length, 4);
  assert.deepEqual(drawn.bracket.rounds.map((r: any) => r.battles.length), [2, 1]);
  await coordinator.ok("/api/settings", { checkInFinalized: true });
  assert.equal((await coordinator.call("/api/tournament/entry", { heatId: heat.id, bib: "1", remove: true })).status, 409);

  // Only the Chief Judge (or the Admin) records results.
  const judge = await staff(community, "judge");
  await judge.ok("/api/judge/claim", { name: "Judge A" });
  assert.equal((await judge.call("/api/tournament/bracket", { heatId: heat.id, round: 0, match: 0, winner: "red" })).status, 403);
  const chief = await staff(community, "judge");
  await chief.ok("/api/judge/claim", { name: "Chief Judge" });
  await chief.ok("/api/tournament/bracket", { heatId: heat.id, round: 0, match: 0, winner: "red" });
  await chief.ok("/api/tournament/bracket", { heatId: heat.id, round: 0, match: 1, winner: "blue" });
  await chief.ok("/api/tournament/bracket", { heatId: heat.id, round: 1, match: 0, winner: "blue" });
  const { heat: done } = await chief.ok("/api/tournament/bracket", { heatId: heat.id, round: "third", match: 0, winner: "red" });
  const [semi1, semi2] = done.bracket.rounds[0].battles;
  assert.equal(done.bracket.rounds[1].battles[0].winner, "blue");
  assert.equal(done.bracket.rounds[1].battles[0].blue, semi2.blue);
  assert.equal(done.bracket.thirdPlace.red, semi1.blue);

  // A completed bracket is recorded as placements only.
  const sheet = buildContestSheet(
    { id: "r", heatId: heat.id, name: heat.name, division: heat.division, heatType: "Finals", timestamp: "", judgingStyle: "placement", placementsOnly: true,
      rankings: [{ rank: 1, bib: semi2.blue, name: "A & B" }, { rank: 2, bib: semi1.red, name: "C & D" }, { rank: 3, bib: semi1.blue, name: "E & F" }] },
    done, await readState(community.communityId)
  );
  assert.deepEqual(sheet.rows.slice(-4), [["Place", "Couple"], ["1st", "A & B"], ["2nd", "C & D"], ["3rd", "E & F"]]);
});

test("a Hi-Low: tiers from registered levels, the Admin draws once the sheet is finalized", async () => {
  const community = await createCommunity("Hi-Low Test");
  const admin = await staff(community, "admin");
  const coordinator = await staff(community, "coordinator");
  const roster = [["1", "Pro"], ["2", "Novice"], ["3", "All-Star"], ["4", "Newcomer"], ["5", "Novice"], ["6", "Intermediate"]];
  for (const [bib, division] of roster) await admin.ok("/api/register", { ...dancer(bib, `D${bib}`), division });
  await admin.ok("/api/settings", { hiLowHighLevels: ["All-Star", "Pro"], hiLowLowLevels: ["Newcomer", "Novice"] });

  const { heat } = await admin.ok("/api/heats/create", {
    name: "Hi-Low Tournament - Prelim", division: "Hi-Low", role: "Mixed", competitorBibs: [], heatType: "Prelim", contestType: "Tournament"
  });
  assert.deepEqual(heat.hiLowLevels, { high: ["All-Star", "Pro"], low: ["Newcomer", "Novice"] });
  await admin.ok("/api/settings", { currentHeatId: heat.id });

  // Intermediate is in neither group.
  assert.match((await coordinator.call("/api/tournament/entry", { heatId: heat.id, bib: "6", role: "Lead" })).data.error, /isn't a High or Low level/);
  await coordinator.ok("/api/tournament/entry", { heatId: heat.id, bib: "1", role: "Lead" });   // High
  await coordinator.ok("/api/tournament/entry", { heatId: heat.id, bib: "3", role: "Lead" });   // High
  await coordinator.ok("/api/tournament/entry", { heatId: heat.id, bib: "2", role: "Follow" }); // Low
  await coordinator.ok("/api/tournament/entry", { heatId: heat.id, bib: "4", role: "Lead" });   // Low leader, no High follower

  // Coordinators don't draw a Hi-Low, and the Admin waits for the finalized sheet.
  assert.equal((await coordinator.call("/api/tournament/draw", { heatId: heat.id })).status, 403);
  assert.equal((await admin.call("/api/tournament/draw", { heatId: heat.id })).status, 409);
  await coordinator.ok("/api/settings", { checkInFinalized: true });
  const { heat: drawn, notes } = await admin.ok("/api/tournament/draw", { heatId: heat.id });
  assert.equal(drawn.couples.length, 2);
  assert.ok(drawn.couples.every((c: any) => c.followBib === "2" && ["1", "3"].includes(c.leadBib)));
  assert.equal(drawn.repeatCoupleIds.length, 1);
  assert.deepEqual(drawn.unpairedBibs, ["4"]);
  assert.deepEqual(notes, [
    "1 Low follower will dance again, partnering the extra High leader.",
    "1 Low leader can't be paired: there are no High followers."
  ]);
  assert.deepEqual(drawn.competitorBibs, drawn.couples.map((c: any) => c.id));

  // Once a judge has scored, the couples stay as drawn.
  const coupleId = drawn.couples[0].id;
  await adminDb.doc(`communities/${community.communityId}/heats/${heat.id}/scores/Judge%20A__${coupleId}`).set({
    id: `Judge%20A__${coupleId}`, judgeId: "Judge A", heatId: heat.id, competitorBib: coupleId, score: 0, isCallback: "Yes", timestamp: 1
  });
  assert.equal((await admin.call("/api/tournament/draw", { heatId: heat.id })).status, 409);
});

test("every Tournament round is judged by the Finals panel", async () => {
  const community = await createCommunity("Tournament Judges Test");
  const admin = await staff(community, "admin");
  await admin.ok("/api/settings", { judgeNames: ["Judge A", "Judge B", "Judge C"], judgeRoles: ["Leaders", "Followers", "None"], chiefJudgeRole: "Both" });
  const { heat } = await admin.ok("/api/heats/create", {
    name: "Hi-Low - Prelim", division: "Hi-Low", role: "Mixed", competitorBibs: [], heatType: "Prelim", contestType: "Tournament"
  });
  const { settings } = await admin.ok("/api/settings", { currentHeatId: heat.id, contestType: "Tournament", division: "Hi-Low", heatType: "Prelim" });
  assert.deepEqual(settings.judgeRoles, ["Finals", "Finals", "None"]);
  assert.equal(settings.chiefJudgeRole, "Finals");
});

test("a Tournament sheet starts from registration; only checked-in dancers are drawn", async () => {
  const community = await createCommunity("Tournament Registration Test");
  const admin = await staff(community, "admin");
  const coordinator = await staff(community, "coordinator");
  await admin.ok("/api/settings", { hiLowHighLevels: ["Advanced"], hiLowLowLevels: ["Novice"] });
  await admin.ok("/api/register", { ...dancer("1", "Ann"), division: "Advanced", hiLow: true, hiLowRole: "Lead" });
  await admin.ok("/api/register", { ...dancer("2", "Bea"), division: "Novice", hiLow: true, hiLowRole: "Follow" });
  await admin.ok("/api/register", { ...dancer("3", "Cal"), division: "Intermediate", hiLow: true, hiLowRole: "Lead", bracket: true, bracketRole: "Follow" });
  await admin.ok("/api/register", { ...dancer("4", "Dee"), division: "Novice" });
  const dancers = `communities/${community.communityId}/competitors`;
  const cal = (await adminDb.doc(`${dancers}/3`).get()).data()!;
  assert.deepEqual([cal.hiLowRole, cal.bracket, cal.bracketRole], ["Lead", true, "Follow"]);

  // An Intermediate isn't High or Low until the Admin places them.
  const create = (entries: any[]) => admin.call("/api/heats/create", {
    name: "Hi-Low - Prelim", division: "Hi-Low", role: "Mixed", competitorBibs: [], heatType: "Prelim", contestType: "Tournament", tournamentEntries: entries
  });
  const base = [{ bib: "1", role: "Lead" }, { bib: "2", role: "Follow" }];
  assert.match((await create([...base, { bib: "3", role: "Lead" }])).data.error, /Place Cal as High or Low/);
  const { heat } = (await create([...base, { bib: "3", role: "Lead", tier: "Low", }])).data;
  assert.deepEqual(heat.tournamentEntries, [{ bib: "1", role: "Lead", tier: "High" }, { bib: "2", role: "Follow", tier: "Low" }, { bib: "3", role: "Lead", tier: "Low" }]);
  await admin.ok("/api/settings", { currentHeatId: heat.id });

  // Nobody is checked in yet, so there's nobody to finalize.
  assert.equal((await coordinator.call("/api/settings", { checkInFinalized: true })).status, 400);
  await coordinator.ok("/api/check-in", { bib: "1", heatId: heat.id, checkedIn: true });
  await coordinator.ok("/api/check-in", { bib: "2", heatId: heat.id, checkedIn: true });
  // A dancer the Floor Coordinator adds on the sheet is entered in the Hi-Low.
  await coordinator.ok("/api/tournament/entry", { heatId: heat.id, bib: "4", role: "Follow" });
  const dee = (await adminDb.doc(`${dancers}/4`).get()).data()!;
  assert.deepEqual([dee.hiLow, dee.hiLowRole], [true, "Follow"]);
  await coordinator.ok("/api/settings", { checkInFinalized: true });
  // Finalized: check-in is locked.
  assert.equal((await coordinator.call("/api/check-in", { bib: "3", heatId: heat.id, checkedIn: true })).status, 409);

  const { heat: drawn } = await admin.ok("/api/tournament/draw", { heatId: heat.id });
  // Cal wasn't checked in: Ann (High) leads both Low followers, once again.
  assert.equal(drawn.couples.length, 2);
  assert.ok(drawn.couples.every((c: any) => c.leadBib === "1"));
  assert.deepEqual(drawn.couples.map((c: any) => c.followBib).sort(), ["2", "4"]);
});
