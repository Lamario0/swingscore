import { auth } from "../firebase";

// Sends problems seen on this device to the gateway's activity log, so the
// platform owner can see them without being there. Only signed-in devices can
// report, and only the page's path goes (never its hash, which can hold a pass).
const MAX_REPORTS_PER_PAGE = 8;
let reportsSent = 0;
let connectionLost: { since: number; failures: number; lastPath: string } | null = null;

export async function reportClientProblem(message: string, details: { where: string; level?: "warn" | "error"; stack?: string; [key: string]: unknown }) {
  if (reportsSent >= MAX_REPORTS_PER_PAGE) return;
  const user = auth.currentUser;
  if (!user) return;
  reportsSent += 1;
  try {
    const token = await user.getIdToken();
    await fetch("/api/log/client", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: message.slice(0, 500), page: location.pathname, ...details })
    });
  } catch {
    // Reporting is best effort: a device that can't reach the server can't report.
  }
}

// A request that couldn't reach the server is reported once the device is back.
export function noteConnectionLost(path: string) {
  connectionLost = connectionLost
    ? { ...connectionLost, failures: connectionLost.failures + 1, lastPath: path }
    : { since: Date.now(), failures: 1, lastPath: path };
}

export function noteConnectionBack() {
  if (!connectionLost) return;
  const { since, failures, lastPath } = connectionLost;
  connectionLost = null;
  const seconds = Math.round((Date.now() - since) / 1000);
  reportClientProblem(`Couldn't reach the server: ${failures} request${failures === 1 ? "" : "s"} failed over ${seconds}s`, { where: "connection", level: "warn", lastPath });
}

let isInstalled = false;

export function installClientLog() {
  if (isInstalled) return;
  isInstalled = true;
  window.addEventListener("error", (event) => {
    reportClientProblem(event.message || "Script error", {
      where: "window.onerror",
      stack: event.error?.stack ? String(event.error.stack).slice(0, 1500) : undefined,
      source: event.filename ? `${event.filename.split("?")[0]}:${event.lineno}:${event.colno}` : undefined
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    reportClientProblem(reason?.message || String(reason || "Unhandled rejection"), {
      where: "unhandledrejection",
      stack: reason?.stack ? String(reason.stack).slice(0, 1500) : undefined
    });
  });
}
