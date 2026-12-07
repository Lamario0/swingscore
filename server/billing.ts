import type { Request, Response } from "express";
import Stripe from "stripe";
import { adminDb } from "./firebaseAdmin";
import { communityRef, createCommunity, type CommunityRecord } from "./gateway";
import { blankSettings, HttpError, sendError, withCommunityState } from "./state";
import { logEvent } from "./activityLog";

// Subscriptions through Stripe. The secret key and webhook secret come from
// Firebase Secret Manager live (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET), and
// the two prices from the functions' environment (STRIPE_PRICE_MONTHLY, STRIPE_PRICE_YEARLY).
export const PLANS = ["monthly", "yearly"] as const;
export type Plan = (typeof PLANS)[number];

// A failed payment or a cancellation leaves the gateway open this long.
export const GRACE_LENGTH_MS = 14 * 24 * 60 * 60 * 1000;

let stripeClient: Stripe | null = null;

export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new HttpError(503, "Subscriptions aren't open yet. Please try again soon.");
  stripeClient ||= new Stripe(key);
  return stripeClient;
}

export function getPriceId(plan: Plan): string {
  const price = plan === "monthly" ? process.env.STRIPE_PRICE_MONTHLY : process.env.STRIPE_PRICE_YEARLY;
  if (!price) throw new HttpError(503, "Subscriptions aren't open yet. Please try again soon.");
  return price;
}

// Where Stripe sends people back to: the site the request came from.
export function getSiteOrigin(req: Request): string {
  if (process.env.SWINGSCORE_SITE) return process.env.SWINGSCORE_SITE;
  const host = req.get("x-forwarded-host") || req.get("host");
  const protocol = req.get("x-forwarded-proto") || req.protocol;
  return `${protocol}://${host}`;
}

// A practice gateway becoming a real one starts clean: dancers, contests,
// scores and results go, while the judges, the spreadsheet connection, the
// gateway code, links and passcodes stay.
export async function clearPracticeData(communityId: string) {
  await withCommunityState(communityId, (state) => {
    const { judgeNames, judgeRoles, chiefJudgeName, chiefJudgeRole, spreadsheetConnected } = state.settings;
    state.competitors = [];
    state.heats = [];
    state.scores = [];
    state.settings = { ...blankSettings(), judgeNames, judgeRoles, chiefJudgeName, chiefJudgeRole, spreadsheetConnected };
  }, { scores: "all" });
}

const organizersRef = () => adminDb.collection("organizers");

async function findOrganizerByCustomer(customerId: string) {
  const found = await organizersRef().where("stripeCustomerId", "==", customerId).limit(1).get();
  return found.docs[0] || null;
}

async function setStatus(communityId: string, change: Partial<CommunityRecord> & Record<string, unknown>) {
  if (!(await communityRef(communityId).get()).exists) return;
  await communityRef(communityId).update(change);
}

async function activate(communityId: string) {
  const { FieldValue } = await import("firebase-admin/firestore");
  const community = (await communityRef(communityId).get()).data() as CommunityRecord | undefined;
  if (!community) return;
  if (community.status === "trial") await clearPracticeData(communityId);
  await communityRef(communityId).update({ status: "active", trialEndsAt: FieldValue.delete(), graceEndsAt: FieldValue.delete() });
  if (community.status !== "active") {
    await logEvent(communityId, { level: "info", kind: "billing", message: `Subscription active (was ${community.status})${community.status === "trial" ? "; practice data cleared" : ""}` });
  }
}

async function startGrace(communityId: string) {
  const community = (await communityRef(communityId).get()).data() as CommunityRecord | undefined;
  if (!community || community.status === "grace" || community.status === "locked") return;
  await setStatus(communityId, { status: "grace", graceEndsAt: Date.now() + GRACE_LENGTH_MS });
  await logEvent(communityId, { level: "warn", kind: "billing", message: `Payment problem: grace period started (ends ${new Date(Date.now() + GRACE_LENGTH_MS).toISOString()})` });
}

async function handleCheckoutCompleted(session: Stripe.Checkout.Session) {
  const email = session.metadata?.email;
  if (!email) return;
  const ref = organizersRef().doc(email);
  const record = (await ref.get()).data();
  let communityId: string | undefined = record?.communityId;
  if (!communityId || !(await communityRef(communityId).get()).exists) {
    // Their practice gateway was removed, so paying makes a new one.
    ({ communityId } = await createCommunity(session.metadata?.communityName || "My Community", { organizerEmail: email, isPaid: true }));
  }
  await ref.set({
    email,
    communityId,
    trialUsed: true,
    stripeCustomerId: typeof session.customer === "string" ? session.customer : session.customer?.id,
    stripeSubscriptionId: typeof session.subscription === "string" ? session.subscription : session.subscription?.id
  }, { merge: true });
  await activate(communityId!);
}

async function handleSubscriptionChange(subscription: Stripe.Subscription) {
  const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
  const organizer = await findOrganizerByCustomer(customerId);
  const communityId = organizer?.data().communityId;
  if (!communityId) return;
  await logEvent(communityId, { level: "info", kind: "billing", message: `Stripe: subscription is ${subscription.status}` });
  if (subscription.status === "active" || subscription.status === "trialing") await activate(communityId);
  else await startGrace(communityId);
}

async function handlePaymentFailed(invoice: Stripe.Invoice) {
  const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
  if (!customerId) return;
  const organizer = await findOrganizerByCustomer(customerId);
  if (organizer?.data().communityId) await startGrace(organizer.data().communityId);
}

// Stripe tells us about payments here. Each event is handled once, however
// many times Stripe sends it.
export async function handleStripeWebhook(req: Request, res: Response) {
  try {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) throw new HttpError(503, "Subscriptions aren't set up");
    const payload: Buffer | string = (req as any).rawBody || req.body;
    let event: Stripe.Event;
    try {
      event = getStripe().webhooks.constructEvent(payload, String(req.get("stripe-signature") || ""), secret);
    } catch {
      throw new HttpError(400, "Invalid signature");
    }

    const seen = adminDb.collection("stripeEvents").doc(event.id);
    try {
      await seen.create({ type: event.type, at: Date.now() });
    } catch {
      res.json({ received: true, duplicate: true });
      return;
    }

    if (event.type === "checkout.session.completed") await handleCheckoutCompleted(event.data.object);
    else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
      await handleSubscriptionChange(event.type === "customer.subscription.deleted" ? { ...event.data.object, status: "canceled" } : event.data.object);
    } else if (event.type === "invoice.payment_failed") await handlePaymentFailed(event.data.object);
    res.json({ received: true });
  } catch (error) {
    sendError(res, error);
  }
}

// Gateways whose grace period ran out are locked. Run daily.
export async function lockLapsedGateways(now = Date.now()) {
  const lapsed = await adminDb.collection("communities").where("status", "==", "grace").get();
  const expired = lapsed.docs.filter((doc) => ((doc.data() as CommunityRecord).graceEndsAt || 0) <= now);
  await Promise.all(expired.map(async (doc) => {
    await doc.ref.update({ status: "locked" });
    await logEvent(doc.id, { level: "warn", kind: "billing", message: "Grace period over: gateway locked" });
  }));
  return expired.length;
}
