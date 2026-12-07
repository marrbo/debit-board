// scripts/swap-tenant-ids.ts
//
// Script idempotente para inverter os _id dos tenants:
//   6a810a476a63372c83d33557 <-> 6a810f1b6a63372c83d33558
// usando um _id temporário intermediário para evitar colisão de _id e índices únicos.
// Atualiza tanto referências ObjectId quanto string em `tenantId` e `tenant_id`
// em todas as collections do banco, sem alterar outros tenants.
//
// Uso:
//   npx tsx --env-file=.env.development.local scripts/swap-tenant-ids.ts --dry-run
//   npx tsx --env-file=.env.development.local scripts/swap-tenant-ids.ts

import mongoose from "mongoose";

const ID_A_HEX = "6a810a476a63372c83d33557";
const ID_B_HEX = "6a810f1b6a63372c83d33558";
const TEMP_HEX = "000000000000000000000001";
const MIGRATION_KEY = "swap-tenant-ids-6a810a47-6a810f1b";

type DbType = NonNullable<typeof mongoose.connection.db>;

async function replaceTenantRefs(
  db: DbType,
  collectionNames: string[],
  fromHex: string,
  toHex: string,
): Promise<number> {
  const fromOid = new mongoose.Types.ObjectId(fromHex);
  const toOid = new mongoose.Types.ObjectId(toHex);
  let totalModified = 0;

  for (const colName of collectionNames) {
    const col = db.collection(colName);
    const resObjId = await col.updateMany(
      { tenantId: fromOid },
      { $set: { tenantId: toOid } },
    );
    const resObjStr = await col.updateMany(
      { tenantId: fromHex },
      { $set: { tenantId: toHex } },
    );
    const resSnakeOid = await col.updateMany(
      { tenant_id: fromOid },
      { $set: { tenant_id: toOid } },
    );
    const resSnakeStr = await col.updateMany(
      { tenant_id: fromHex },
      { $set: { tenant_id: toHex } },
    );
    totalModified +=
      resObjId.modifiedCount +
      resObjStr.modifiedCount +
      resSnakeOid.modifiedCount +
      resSnakeStr.modifiedCount;
  }

  return totalModified;
}

async function moveTenantDoc(
  db: DbType,
  fromHex: string,
  toHex: string,
): Promise<void> {
  const tenantsCol = db.collection("tenants");
  const fromOid = new mongoose.Types.ObjectId(fromHex);
  const toOid = new mongoose.Types.ObjectId(toHex);

  const doc = await tenantsCol.findOne({ _id: fromOid });
  if (!doc) {
    throw new Error(`Tenant ${fromHex} não encontrado durante swap.`);
  }

  await tenantsCol.deleteOne({ _id: fromOid });
  await tenantsCol.insertOne({ ...doc, _id: toOid });
}

async function main() {
  const isDryRun = process.argv.includes("--dry-run");
  const isForce = process.argv.includes("--force");

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI não definida no ambiente.");
  }
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error("Conexão MongoDB sem referência de database.");
  }

  const migrationsCol = db.collection("migrations");
  const alreadyDone = await migrationsCol.findOne({ _id: MIGRATION_KEY as unknown as mongoose.Types.ObjectId });
  if (alreadyDone && !isForce) {
    console.log(
      `[swap-tenant-ids] Migração "${MIGRATION_KEY}" já executada em ${alreadyDone.executedAt}. Use --force para executar novamente.`,
    );
    await mongoose.disconnect();
    return;
  }

  const tenantsCol = db.collection("tenants");
  const oidA = new mongoose.Types.ObjectId(ID_A_HEX);
  const oidB = new mongoose.Types.ObjectId(ID_B_HEX);
  const oidTemp = new mongoose.Types.ObjectId(TEMP_HEX);

  const [tenantA, tenantB, tenantTemp] = await Promise.all([
    tenantsCol.findOne({ _id: oidA }),
    tenantsCol.findOne({ _id: oidB }),
    tenantsCol.findOne({ _id: oidTemp }),
  ]);

  if (!tenantA || !tenantB) {
    console.log(
      `[swap-tenant-ids] Tenants alvo não encontrados simultaneamente (A=${Boolean(tenantA)}, B=${Boolean(tenantB)}). Nenhuma alteração feita.`,
    );
    await mongoose.disconnect();
    return;
  }

  if (tenantTemp) {
    throw new Error(`ID temporário ${TEMP_HEX} já existe em tenants. Abortando.`);
  }

  const allCols = (await db.listCollections().toArray())
    .map((c) => c.name)
    .filter(
      (name) =>
        name !== "tenants" &&
        name !== "migrations" &&
        !name.startsWith("system."),
    );

  if (isDryRun) {
    console.log(`[swap-tenant-ids] --dry-run ativo.`);
    console.log(`  Tenant A: ${ID_A_HEX} (${tenantA.name})`);
    console.log(`  Tenant B: ${ID_B_HEX} (${tenantB.name})`);
    console.log(`  Collections a verificar (${allCols.length}): ${allCols.join(", ")}`);
    await mongoose.disconnect();
    return;
  }

  console.log(`[swap-tenant-ids] Iniciando swap: ${ID_A_HEX} (${tenantA.name}) <-> ${ID_B_HEX} (${tenantB.name})`);

  // Fase 1: A -> TEMP
  await moveTenantDoc(db, ID_A_HEX, TEMP_HEX);
  const refs1 = await replaceTenantRefs(db, allCols, ID_A_HEX, TEMP_HEX);
  console.log(`[swap-tenant-ids] Fase 1 (${ID_A_HEX} -> ${TEMP_HEX}): ${refs1} referências movidas.`);

  // Fase 2: B -> A
  await moveTenantDoc(db, ID_B_HEX, ID_A_HEX);
  const refs2 = await replaceTenantRefs(db, allCols, ID_B_HEX, ID_A_HEX);
  console.log(`[swap-tenant-ids] Fase 2 (${ID_B_HEX} -> ${ID_A_HEX}): ${refs2} referências movidas.`);

  // Fase 3: TEMP -> B
  await moveTenantDoc(db, TEMP_HEX, ID_B_HEX);
  const refs3 = await replaceTenantRefs(db, allCols, TEMP_HEX, ID_B_HEX);
  console.log(`[swap-tenant-ids] Fase 3 (${TEMP_HEX} -> ${ID_B_HEX}): ${refs3} referências movidas.`);

  await migrationsCol.updateOne(
    { _id: MIGRATION_KEY as unknown as mongoose.Types.ObjectId },
    {
      $set: {
        executedAt: new Date().toISOString(),
        tenantA: { idBefore: ID_A_HEX, idAfter: ID_B_HEX, name: tenantA.name },
        tenantB: { idBefore: ID_B_HEX, idAfter: ID_A_HEX, name: tenantB.name },
        refsMoved: refs1 + refs2 + refs3,
      },
    },
    { upsert: true },
  );

  console.log(`[swap-tenant-ids] Swap concluído com sucesso!`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error("[swap-tenant-ids] Erro:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
