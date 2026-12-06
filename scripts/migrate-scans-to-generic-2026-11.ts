// scripts/migrate-scans-to-generic-2026-11.ts
//
// Uso:
//   npx tsx --env-file=.env.development.local scripts/migrate-scans-to-generic-2026-11.ts --dry-run
//   npx tsx --env-file=.env.development.local scripts/migrate-scans-to-generic-2026-11.ts
//
// Objetivo: migrar a coleção `sastscans` para a nova coleção genérica
// `scans`, adicionando o campo discriminador `type: "sast"`.
// O `_id` original é mantido, garantindo que as referências em
// `observations` e `observationevents` continuem funcionando sem
// necessidade de updates em cascata.

import { connectToDatabase } from "../lib/mongodb";
import mongoose from "mongoose";

async function main() {
  const dryRun = process.argv.includes("--dry-run");

  await connectToDatabase();
  const db = mongoose.connection.db;
  if (!db) throw new Error("DB não disponível");

  console.log(`[migrate-scans] modo: ${dryRun ? "DRY-RUN" : "LIVE"}`);

  const oldColl = db.collection("sastscans");
  const newColl = db.collection("scans");

  // Verifica se a coleção antiga existe / tem dados
  const totalOld = await oldColl.countDocuments();
  if (totalOld === 0) {
    console.log(
      `[migrate-scans] Nenhum documento encontrado em 'sastscans'. Nada a fazer.`,
    );
    process.exit(0);
  }

  const oldScans = await oldColl.find({}).toArray();

  // Identifica quais documentos já foram migrados (idempotência)
  let pendingCount = 0;
  for (const doc of oldScans) {
    const exists = await newColl.findOne(
      { _id: doc._id },
      { projection: { _id: 1 } },
    );
    if (!exists) pendingCount++;
  }

  console.log(`[migrate-scans] scans antigos (sastscans): ${totalOld} docs`);
  console.log(`[migrate-scans] pendentes de migração: ${pendingCount} docs`);

  if (pendingCount === 0) {
    console.log(`\n[migrate-scans] Tudo já foi migrado. Nada a fazer.`);
    process.exit(0);
  }

  if (dryRun) {
    console.log(`\n[migrate-scans] [DRY] nada foi alterado`);
    process.exit(0);
  }

  // Backup automático da coleção antiga
  const backupName = `sastscans_backup_${new Date()
    .toISOString()
    .replace(/[:.]/g, "-")}`;
  await db.collection(backupName).insertMany(oldScans);
  console.log(
    `[migrate-scans] backup: ${backupName} (${oldScans.length} docs)`,
  );

  // Execução da migração
  let migrated = 0;
  const bulkOps: any[] = [];

  for (const doc of oldScans) {
    const exists = await newColl.findOne(
      { _id: doc._id },
      { projection: { _id: 1 } },
    );
    if (!exists) {
      // Remove a versão do Mongoose para não conflitar
      delete doc.__v;

      bulkOps.push({
        insertOne: {
          document: {
            ...doc,
            type: "sast", // 🔥 Discriminador adicionado
          },
        },
      });
      migrated++;
    }
  }

  if (bulkOps.length > 0) {
    await newColl.bulkWrite(bulkOps);
  }

  console.log(`[migrate-scans] migração concluída: ${migrated} docs inseridos`);

  // Verificação final
  const finalNewCount = await newColl.countDocuments({ type: "sast" });
  console.log(
    `[migrate-scans] total de scans do tipo 'sast' na nova coleção: ${finalNewCount}`,
  );

  process.exit(0);
}

main().catch((err) => {
  console.error("[migrate-scans] falha fatal:", err);
  process.exit(1);
});
