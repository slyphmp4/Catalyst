import { parentPort, workerData } from "node:worker_threads";
import { readAnalyticsFile } from "./analytics-file";
import { summarizeAnalytics } from "./analytics-summary";

// Only the trimmed result crosses the worker boundary. No idle worker between polls.
const { root, revision } = workerData;
void readAnalyticsFile(root, revision)
  .then(summarizeAnalytics)
  .then(snapshot => parentPort!.postMessage(snapshot))
  .catch(() => parentPort!.postMessage(null));
