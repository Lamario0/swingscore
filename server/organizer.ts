import type { Express, Request, Response } from "express";
import type { GatewayStatus } from "../src/types";
import { adminAuth, adminDb } from "./firebaseAdmin";
import {
  communityRef, createCommunity, deleteCommunity, formatGatewayCode, generateOwnerAdminPass, getGatewayBlock, isExpiredTrial,
  privateAuthRef, type CommunityRecord
} from "./gateway";
import { getPriceId, getSiteOrigin, getStripe, PLANS, type Plan } from "./billing";
import { HttpError, sendError } from "./state";

// Someone who signed up for a gateway on the start page. Their email owns
// the gateway: it can only ever hold one, and signing in again returns it.
interface Organizer {
  uid: string;
  email: string;
}

export interface OrganizerGateway {
  communityId: string;
  name: string;
  status: GatewayStatus;
  trialEndsAt?: number;
  graceEndsAt?: number;
  // Set when the gateway can't be used: trial_ended, payment_needed or gateway_locked.
  block: string | null;
  gatewayCode: string;
  adminPasscode: string;
}

const organizerRef = (email: string) => adminDb.collection("organizers").doc(email);

// Gateway devices sign in without an email, so only a person's sign-in gets here.
async function authenticateOrganizer(req: Request): Promise<Organizer> {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? await adminAuth.verifyIdToken(header.slice("Bearer ".length), true).catch(() => null)
    : null;
  if (!token) throw new HttpError(401, "Sign in to continue", "organizer_signed_out");
  if (!token.email || !token.email_verified) throw new HttpError(403, "Sign in with an email address to continue");
  return { uid: token.uid, email: token.email.toLowerCase() };
}

type OrganizerHandler = (req: Request, organizer: Organizer) => Promise<unknown>;

const organizerRoute = (handler: OrganizerHandler) => async (req: Request, res: Response) => {
  try {
    res.json(await handler(req, await authenticateOrganizer(req)));
  } catch (error) {
    sendError(res, error);
  }
};

async function readOrganizerGateway(communityId: string): Promise<OrganizerGateway | null> {
  const [communityDoc, authDoc] = await Promise.all([communityRef(communityId).get(), privateAuthRef(communityId).get()]);
  const community = communityDoc.data() as CommunityRecord | undefined;
  if (!community) return null;
  const auth = authDoc.data();
  return {
    communityId,
    name: community.name,
    status: community.status,
    trialEndsAt: community.trialEndsAt,
    graceEndsAt: community.graceEndsAt,
    block: getGatewayBlock(community)?.code || null,
    gatewayCode: formatGatewayCode(auth?.gatewayCode || ""),
    adminPasscode: auth?.readablePasscodes?.admin || ""
  };
}

// Practice gateways whose 48 hours are over are removed whenever someone
// new signs up. Paid gateways are never touched.
export async function deleteExpiredTrials() {
  const trials = await adminDb.collection("communities").where("status", "==", "trial").get();
  const expired = trials.docs.filter((doc) => isExpiredTrial(doc.data() as CommunityRecord));
  for (const doc of expired) await deleteCommunity(doc.id);
  return expired.length;
}

export function registerOrganizerRoutes(app: Express) {
  app.get("/api/organizer/me", organizerRoute(async (_req, organizer) => {
    const record = (await organizerRef(organizer.email).get()).data();
    const gateway = record?.communityId ? await readOrganizerGateway(record.communityId) : null;
    return { email: organizer.email, gateway, hasUsedTrial: !!record?.trialUsed };
  }));

  app.post("/api/organizer/communities", organizerRoute(async (req, organizer) => {
    const name = String(req.body.name || "").trim();
    if (!name) throw new HttpError(400, "Enter your community's name");
    if (name.length > 60) throw new HttpError(400, "Use 60 characters or fewer");

    const ref = organizerRef(organizer.email);
    const record = (await ref.get()).data();
    if (record?.communityId && (await communityRef(record.communityId).get()).exists) {
      throw new HttpError(409, "This email already has a gateway. Sign in again to see it.");
    }
    if (record?.trialUsed) throw new HttpError(403, "This email's practice gateway has ended. Subscribe to get your gateway.");

    await deleteExpiredTrials();
    const { communityId } = await createCommunity(name, { organizerEmail: organizer.email });
    await ref.set({ email: organizer.email, uid: organizer.uid, communityId, trialUsed: true, createdAt: Date.now() });
    return { gateway: await readOrganizerGateway(communityId) };
  }));

  // Stripe Checkout for $15 a month or $40 a year. Paying turns the practice
  // gateway into a real one, or makes a new one if the practice gateway is gone.
  app.post("/api/organizer/checkout", organizerRoute(async (req, organizer) => {
    const plan = req.body.plan as Plan;
    if (!PLANS.includes(plan)) throw new HttpError(400, "Choose monthly or yearly");
    const record = (await organizerRef(organizer.email).get()).data();
    const gateway = record?.communityId ? await readOrganizerGateway(record.communityId) : null;
    if (gateway && (gateway.status === "active" || gateway.status === "grace")) {
      throw new HttpError(409, "This gateway is already subscribed. Use Manage billing to change plans.");
    }
    const communityName = String(req.body.communityName || "").trim().slice(0, 60);
    if (!gateway && !communityName) throw new HttpError(400, "Enter your community's name");

    const origin = getSiteOrigin(req);
    const metadata: Record<string, string> = gateway
      ? { email: organizer.email, communityId: gateway.communityId }
      : { email: organizer.email, communityName };
    const session = await getStripe().checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: getPriceId(plan), quantity: 1 }],
      ...(record?.stripeCustomerId ? { customer: record.stripeCustomerId } : { customer_email: organizer.email }),
      client_reference_id: organizer.email,
      metadata,
      subscription_data: { metadata },
      allow_promotion_codes: true,
      success_url: `${origin}/start/?checkout=done`,
      cancel_url: `${origin}/start/`
    });
    return { url: session.url };
  }));

  // Stripe's own page for changing plan, updating the card, cancelling or invoices.
  app.post("/api/organizer/billing-portal", organizerRoute(async (req, organizer) => {
    const record = (await organizerRef(organizer.email).get()).data();
    if (!record?.stripeCustomerId) throw new HttpError(404, "This email doesn't have a subscription yet");
    const session = await getStripe().billingPortal.sessions.create({
      customer: record.stripeCustomerId,
      return_url: `${getSiteOrigin(req)}/start/`
    });
    return { url: session.url };
  }));

  // Signs a browser in as Admin of the organizer's gateway, once, within 2 minutes.
  app.post("/api/organizer/admin-link", organizerRoute(async (_req, organizer) => {
    const record = (await organizerRef(organizer.email).get()).data();
    const gateway = record?.communityId ? await readOrganizerGateway(record.communityId) : null;
    if (!gateway) throw new HttpError(404, "This email doesn't have a gateway yet");
    if (gateway.block) throw new HttpError(403, "This gateway can't be opened until it's subscribed", gateway.block);
    const ownerAdminPass = generateOwnerAdminPass();
    await privateAuthRef(gateway.communityId).update({ ownerAdminPass });
    return { path: `/owner-admin#community=${gateway.communityId}&pass=${ownerAdminPass.pass}` };
  }));
}
