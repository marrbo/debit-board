// worker/dast-worker.ts
import { MongoClient } from "mongodb";
import { claimAndExecuteNextDastScan } from "../lib/dast/run-dast-job";

const MONGODB_URI =
  process.env.MONGODB_URI || "mongodb://localhost:27017/debit-board";

async function startWorker() {
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  const db = client.db();

  console.log("[DAST Worker] Online...");

  while (true) {
    try {
      const processed = await claimAndExecuteNextDastScan(db);
      if (processed) continue;
    } catch (err) {
      console.error("[DAST Worker] Erro no loop:", err);
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}

startWorker().catch(console.error);
