import type { Express, Request, Response } from "express";
import type { GatewayStatus, OwnerGateway, StaffRole } from "../src/types";
import { FieldValue } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "./firebaseAdmin";
import {
  communityRef, createCommunity, deleteCommunity, ensureGatewaySlug, formatGatewayCode, generateOwnerAdminPass, generatePasscode, privateAuthRef,
  rotateGatewayCode, setRolePasscode, STAFF_ROLES, TRIAL_LENGTH_MS, type CommunityRecord
} from "./gateway";
import { HttpError, readCommunityState, replaceCommunityState, sendError } from "./state";
import { buildExport, countState, keepGatewaySettings, readExport } from "./transfer";
import { logCollection, logEvent } from "./activityLog";

interface Owner {
  uid: string;
  email: string;
}

// The platform owner signs in with their Google account, which
// scripts/grant-owner.ts marks with the platformOwner claim. Only the server
// can set that claim, and gateway devices never carry it.
async function authenticateOwner(req: Request): Promise<Owner> {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? await adminAuth.verifyIdToken(header.slice("Bearer ".length), true).catch(() => null)
    : null;
  if (!token) throw new HttpError(401, "Sign in to continue", "owner_signed_out");
  if (token.platformOwner !== true) throw new HttpError(403, "This account isn't the SwingScore owner", "not_owner");
  return { uid: token.uid, email: token.email || "" };
}

type OwnerHandler = (req: Request, owner: Owner) => Promise<unknown>;

const ownerRoute = (handler: OwnerHandler) => async (req: Request, res: Response) => {
  try {
    res.json(await handler(req, await authenticateOwner(req)));
  } catch (error) {
    sendError(res, error);
  }
};

// Every change the owner makes is kept in a server-only log.
// Each also goes in that community's activity log, so its history reads whole.
const logOwnerAction = async (owner: Owner, action: string, communityId: string) => {
  await adminDb.collection("ownerLog").add({ action, communityId, by: owner.email, at: Date.now() });
  if (action !== "delete") await logEvent(communityId, { level: "info", kind: "owner", message: `Owner: ${action}` });
};

async function readCommunity(communityId: string): Promise<CommunityRecord> {
  if (!/^[\w-]+$/.test(communityId)) throw new HttpError(404, "That gateway doesn't exist");
  const community = (await communityRef(communityId).get()).data() as CommunityRecord | undefined;
  if (!community) throw new HttpError(404, "That gateway doesn't exist");
  return community;
}

async function toOwnerGateway(communityId: string, community: CommunityRecord, auth: FirebaseFirestore.DocumentData | undefined): Promise<OwnerGateway> {
  return {
    communityId,
    name: community.name,
    status: community.status,
    isMine: !!community.isOwnerCommunity,
    createdAt: community.createdAt,
    organizerEmail: community.organizerEmail,
    trialEndsAt: community.trialEndsAt,
    trialStartedAt: community.trialStartedAt,
    gatewayCode: formatGatewayCode(auth?.gatewayCode || ""),
    // Gateways made before portal links get their link the first time it's needed.
    slug: auth?.slug || await ensureGatewaySlug(communityId),
    passcodes: auth?.readablePasscodes || {}
  };
}

async function readGateway(communityId: string): Promise<OwnerGateway> {
  const community = await readCommunity(communityId);
  return toOwnerGateway(communityId, community, (await privateAuthRef(communityId).get()).data());
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const STATUSES: GatewayStatus[] = ["active", "locked"];

export function registerOwnerRoutes(app: Express) {
  app.get("/api/owner/gateways", ownerRoute(async () => {
    const communities = await adminDb.collection("communities").get();
    if (communities.empty) return { gateways: [] };
    const auths = await adminDb.getAll(...communities.docs.map((doc) => privateAuthRef(doc.id)));
    const gateways = await Promise.all(communities.docs.map((doc, i) =>
      toOwnerGateway(doc.id, doc.data() as CommunityRecord, auths[i].data())
    ));
    gateways.sort((a, b) => Number(b.isMine) - Number(a.isMine) || a.name.localeCompare(b.name));
    return { gateways };
  }));

  app.post("/api/owner/gateways", ownerRoute(async (req, owner) => {
    const name = String(req.body.name || "").trim();
    if (!name) throw new HttpError(400, "Enter a community name");
    if (name.length > 60) throw new HttpError(400, "Use 60 characters or fewer");
    const { communityId } = await createCommunity(name);
    await logOwnerAction(owner, "create", communityId);
    return { gateway: await readGateway(communityId) };
  }));

  app.post("/api/owner/gateways/:id/rotate-code", ownerRoute(async (req, owner) => {
    await readCommunity(req.params.id);
    await rotateGatewayCode(req.params.id);
    await logOwnerAction(owner, "rotate-code", req.params.id);
    return { gateway: await readGateway(req.params.id) };
  }));

  app.post("/api/owner/gateways/:id/passcode", ownerRoute(async (req, owner) => {
    const role = req.body.role as StaffRole;
    if (!STAFF_ROLES.includes(role)) throw new HttpError(400, "Unknown portal");
    await readCommunity(req.params.id);
    await setRolePasscode(req.params.id, role, generatePasscode());
    await logOwnerAction(owner, `passcode:${role}`, req.params.id);
    return { gateway: await readGateway(req.params.id) };
  }));

  app.post("/api/owner/gateways/:id/status", ownerRoute(async (req, owner) => {
    const status = req.body.status as GatewayStatus;
    if (!STATUSES.includes(status)) throw new HttpError(400, "Choose active or locked");
    await readCommunity(req.params.id);
    await communityRef(req.params.id).update({ status });
    await logOwnerAction(owner, `status:${status}`, req.params.id);
    return { gateway: await readGateway(req.params.id) };
  }));

  app.post("/api/owner/gateways/:id/rename", ownerRoute(async (req, owner) => {
    const name = String(req.body.name || "").trim();
    if (!name) throw new HttpError(400, "Enter a community name");
    if (name.length > 60) throw new HttpError(400, "Use 60 characters or fewer");
    await readCommunity(req.params.id);
    await communityRef(req.params.id).update({ name });
    await logOwnerAction(owner, "rename", req.params.id);
    return { gateway: await readGateway(req.params.id) };
  }));

  app.post("/api/owner/gateways/:id/mine", ownerRoute(async (req, owner) => {
    await readCommunity(req.params.id);
    await communityRef(req.params.id).update({ isOwnerCommunity: req.body.isMine === true });
    await logOwnerAction(owner, req.body.isMine === true ? "mark-mine" : "unmark-mine", req.params.id);
    return { gateway: await readGateway(req.params.id) };
  }));

  // A practice gateway gets another 48 hours, counted from now if it had run out.
  app.post("/api/owner/gateways/:id/extend-trial", ownerRoute(async (req, owner) => {
    const community = await readCommunity(req.params.id);
    if (community.status !== "trial") throw new HttpError(400, "Only a practice gateway has a trial to extend");
    if (!community.trialEndsAt) throw new HttpError(400, "Its 48 hours haven't started: they start at its first sign-in");
    await communityRef(req.params.id).update({ trialEndsAt: Math.max(Date.now(), community.trialEndsAt || 0) + TRIAL_LENGTH_MS });
    await logOwnerAction(owner, "extend-trial", req.params.id);
    return { gateway: await readGateway(req.params.id) };
  }));

  // Removes a gateway for good: its dancers, contests, scores, code, links and
  // passcodes. The owner console asks for the name typed back first, and the
  // server checks it too, so a stray request can't delete the wrong one.
  app.post("/api/owner/gateways/:id/delete", ownerRoute(async (req, owner) => {
    const community = await readCommunity(req.params.id);
    if (String(req.body.confirmName || "").trim() !== community.name) {
      throw new HttpError(400, "Type the gateway's name exactly to delete it");
    }
    await deleteCommunity(req.params.id);
    await logOwnerAction(owner, "delete", req.params.id);
    return { deleted: req.params.id };
  }));

  // A gateway's data as a file to keep, or to load into another gateway.
  app.get("/api/owner/gateways/:id/export", ownerRoute(async (req, owner) => {
    const community = await readCommunity(req.params.id);
    const state = await readCommunityState(req.params.id, "all");
    await logOwnerAction(owner, "download data", req.params.id);
    return buildExport(community.name, state);
  }));

  // Replaces a gateway's data with another gateway's, or with a downloaded file:
  // a community moving to a new gateway keeps its dancers, contests and results.
  // The gateway keeps its own code, passcodes, links, spreadsheet and status.
  // Like deleting, it needs the gateway's name typed back.
  app.post("/api/owner/gateways/:id/import", ownerRoute(async (req, owner) => {
    const community = await readCommunity(req.params.id);
    if (String(req.body.confirmName || "").trim() !== community.name) {
      throw new HttpError(400, "Type this gateway's name exactly to replace its data");
    }
    let state;
    let from: string;
    if (req.body.fromGatewayId) {
      const fromId = String(req.body.fromGatewayId);
      if (fromId === req.params.id) throw new HttpError(400, "Choose a different gateway to copy from");
      const source = await readCommunity(fromId);
      state = await readCommunityState(fromId, "all");
      from = `copied from the gateway "${source.name}"`;
    } else if (req.body.data) {
      const file = readExport(req.body.data);
      state = file.state;
      const when = file.exportedAt ? ` on ${new Date(file.exportedAt).toISOString().slice(0, 10)}` : "";
      from = `loaded from a file of "${file.gatewayName}" downloaded${when}`;
    } else {
      throw new HttpError(400, "Choose a gateway or a file to bring the data from");
    }
    const current = await readCommunityState(req.params.id, []);
    await replaceCommunityState(req.params.id, keepGatewaySettings(state, current));
    const counts = countState(state);
    await logOwnerAction(owner, `data replaced: ${from} (${plural(counts.dancers, "dancer")}, ${plural(counts.contests, "contest")}, ${plural(counts.scores, "score")})`, req.params.id);
    return { gateway: await readGateway(req.params.id), counts };
  }));

  // A subscriber moving to a new gateway: their sign-up email, Stripe billing and
  // "Open my gateway" follow, along with the subscription's status. The old
  // gateway is locked, so it doesn't stay open without a subscription; the owner
  // can still unlock or delete it.
  app.post("/api/owner/gateways/:id/move-subscription", ownerRoute(async (req, owner) => {
    const toId = req.params.id;
    const fromId = String(req.body.fromGatewayId || "");
    const target = await readCommunity(toId);
    if (String(req.body.confirmName || "").trim() !== target.name) {
      throw new HttpError(400, "Type this gateway's name exactly to move the subscription to it");
    }
    if (!fromId || fromId === toId) throw new HttpError(400, "Choose the gateway the subscription is on now");
    const source = await readCommunity(fromId);
    const email = source.organizerEmail;
    if (!email) throw new HttpError(400, "That gateway doesn't belong to a subscriber");
    if (source.status === "trial") throw new HttpError(400, "That's a practice gateway, so it has no subscription to move");
    if (target.organizerEmail && target.organizerEmail !== email) {
      throw new HttpError(409, `This gateway already belongs to ${target.organizerEmail}`);
    }

    await adminDb.runTransaction(async (tx) => {
      const organizer = adminDb.collection("organizers").doc(email);
      const [fromDoc, toDoc] = await Promise.all([tx.get(communityRef(fromId)), tx.get(communityRef(toId))]);
      const from = fromDoc.data() as CommunityRecord | undefined;
      if (!from || from.organizerEmail !== email || !toDoc.exists) throw new HttpError(409, "The gateways changed meanwhile. Reload and try again.");
      tx.update(communityRef(toId), {
        organizerEmail: email,
        status: from.status,
        graceEndsAt: from.graceEndsAt ?? FieldValue.delete(),
        trialEndsAt: FieldValue.delete(),
        trialStartedAt: FieldValue.delete()
      });
      tx.update(communityRef(fromId), { organizerEmail: FieldValue.delete(), status: "locked", graceEndsAt: FieldValue.delete() });
      tx.set(organizer, { communityId: toId }, { merge: true });
    });

    await logOwnerAction(owner, `subscription moved here from "${source.name}"`, toId);
    await logOwnerAction(owner, `subscription moved to "${target.name}"; this gateway locked`, fromId);
    return { gateway: await readGateway(toId), from: await readGateway(fromId) };
  }));

  // The community's activity log, newest first, a page at a time.
  app.get("/api/owner/gateways/:id/log", ownerRoute(async (req) => {
    await readCommunity(req.params.id);
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 300);
    const before = Number(req.query.before) || 0;
    let query = logCollection(req.params.id).orderBy("at", "desc");
    if (before) query = query.where("at", "<", before);
    if (req.query.level === "problems") query = query.where("level", "in", ["warn", "error"]);
    const snapshot = await query.limit(limit).get();
    const entries = snapshot.docs.map((doc) => {
      const { expireAt, ...entry } = doc.data();
      return { id: doc.id, ...entry };
    });
    return { entries, hasMore: snapshot.size === limit };
  }));

  // Only the owner's own community opens this way; customers' gateways stay theirs.
  app.post("/api/owner/gateways/:id/admin-link", ownerRoute(async (req, owner) => {
    const community = await readCommunity(req.params.id);
    if (!community.isOwnerCommunity) throw new HttpError(403, "Only your own community opens as Admin from here");
    const ownerAdminPass = generateOwnerAdminPass();
    await privateAuthRef(req.params.id).update({ ownerAdminPass });
    await logOwnerAction(owner, "open-admin", req.params.id);
    return { path: `/owner-admin#community=${req.params.id}&pass=${ownerAdminPass.pass}` };
  }));
}
