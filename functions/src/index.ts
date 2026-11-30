// The live API: the same app `npm run dev` serves, behind Firebase Hosting.
// `npm run build:functions` bundles this with server/ and src/utils into lib/.
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { onRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { createApp } from "../../server/app";
import { lockLapsedGateways } from "../../server/billing";
import { processSheetJob } from "../../server/results/sheetJobs";

// maxInstances caps what a traffic spike can cost.
export const api = onRequest(
  // Stripe's keys come from Secret Manager; the prices from functions/.env.
  { region: "us-central1", invoker: "public", memory: "512MiB", maxInstances: 10, secrets: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] },
  createApp()
);

// Locks gateways whose 14-day grace period after a failed or cancelled payment is over.
export const lockLapsedSubscriptions = onSchedule(
  { schedule: "every day 04:00", timeZone: "America/Detroit", region: "us-central1" },
  async () => {
    await lockLapsedGateways();
  }
);

// Saves a published contest to its community's spreadsheet, apart from the
// request that published it, so publishing never waits on Google.
export const saveContestToSheet = onDocumentWritten(
  { document: "communities/{communityId}/sheetJobs/{heatId}", region: "us-central1", maxInstances: 5 },
  async (event) => {
    if (event.data?.after.data()?.status === "queued") {
      await processSheetJob(event.params.communityId, event.params.heatId);
    }
  }
);
