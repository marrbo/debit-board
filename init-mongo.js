// scripts/init-mongo.js
db = db.getSiblingDB("debit-board");

// 1. Criar o Tenant Padrão (GLOBAL)
db.tenants.insertOne({
  _id: "tenant_global",
  name: "Global Organization",
  createdAt: new Date(),
});
