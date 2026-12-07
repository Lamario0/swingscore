import { Timestamp } from "firebase-admin/firestore";
import { adminDb } from "./firebaseAdmin";

// Each community keeps a server-only activity log (communities/{id}/log) so the
// platform owner can see what happened on a gateway without being there:
// sign-ins, what each portal changed, refusals and errors, billing and trial
// changes, and errors devices hit in the browser. Security Rules give devices
// no access to it. Entries expire after 30 days (Firestore TTL on expireAt).
export type LogLevel = "info" | "warn" | "error";

export interface LogEntry {
  level: LogLevel;
  // What kind of thing happened, e.g. "sign-in", "api", "client-error", "trial".
  kind: string;
  message: string;
  // Who: the portals the device was signed in to, the judge name, and a short
  // device id, so one device's actions can be followed.
  roles?: string[];
  judgeName?: string;
  device?: string;
  route?: string;
  status?: number;
  // Small, non-secret details only: never passcodes, passes or codes.
  details?: Record<string, unknown>;
}

const LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_TEXT = 2000;

export const logCollection = (communityId: string) =>
  adminDb.collection("communities").doc(communityId).collection("log");

const clip = (value: unknown) => (typeof value === "string" && value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value);

// Never throws: a log that can't be written must not break what it describes.
export async function logEvent(communityId: string | undefined, entry: LogEntry): Promise<void> {
  if (!communityId || !/^[\w-]+$/.test(communityId)) return;
  const now = Date.now();
  const data: Record<string, unknown> = { at: now, expireAt: Timestamp.fromMillis(now + LOG_RETENTION_MS) };
  for (const [key, value] of Object.entries(entry)) {
    if (value === undefined) continue;
    data[key] = key === "details" ? sanitizeDetails(value as Record<string, unknown>) : clip(value);
  }
  try {
    await logCollection(communityId).add(data);
  } catch (error) {
    console.error("Couldn't write to the activity log", error);
  }
}

// Field names that could carry a secret are dropped whatever they hold.
const SECRET_KEY = /pass|code|token|secret|key|email|password/i;

export function sanitizeDetails(details: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details || {})) {
    if (SECRET_KEY.test(key) || value === undefined) continue;
    if (typeof value === "string") safe[key] = clip(value);
    else if (typeof value === "number" || typeof value === "boolean" || value === null) safe[key] = value;
    else if (Array.isArray(value)) safe[key] = value.length > 20 ? `${value.length} items` : value.map((v) => (typeof v === "object" ? "…" : v));
    else safe[key] = "…";
  }
  return safe;
}

// The parts of a request body worth keeping: which fields were sent, and the
// values of a few plain identifiers that say what was acted on.
const PLAIN_FIELDS = ["heatId", "bib", "role", "name", "target", "heatType", "contestType", "division", "status", "checkedIn", "scratched", "currentHeatId", "queuedHeatId", "checkInFinalized", "queuedCheckInFinalized"];

export function describeBody(body: unknown): Record<string, unknown> | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const fields = Object.keys(body);
  if (fields.length === 0) return undefined;
  const values = Object.fromEntries(PLAIN_FIELDS.filter((f) => f in (body as object)).map((f) => [f, (body as Record<string, unknown>)[f]]));
  return { fields: fields.filter((f) => !SECRET_KEY.test(f)).join(", "), ...sanitizeDetails(values) };
}

export const shortDevice = (uid: string | undefined) => (uid ? uid.replace(/^device-/, "").slice(0, 8) : undefined);
