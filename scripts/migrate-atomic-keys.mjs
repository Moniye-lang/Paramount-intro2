// Unpack legacy __custom_items / __custom_categories / __deleted_items arrays in MongoDB
// into atomic __item__* / __cat__* / __del_item__* documents (so concurrent devices never overwrite each other)
// and fix orphaned "others" items to "other-drinks".

import fs from "node:fs";
import dns from "node:dns";
import path from "node:path";
import { fileURLToPath } from "node:url";

try { dns.setServers(["8.8.8.8", "1.1.1.1"]); } catch {}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
for (const file of [".env", ".env.local"]) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

const { readImagesFromMongo, writeImagesToMongo } = await import("../api/_mongo.js");
const dbName = (process.env.MONGODB_DB || "paramount").trim();
const uris = [...new Set([process.env.MONGODB_URI, process.env.MONGODB_URI_BACKUP].filter(Boolean))];
const cfg = { uri: uris[0], uris, dbName };

const docs = await readImagesFromMongo(cfg);
const updates = {};

const customItems = JSON.parse(docs.__custom_items || "[]");
const fixedCustomItems = [];
for (const item of customItems) {
  if (!item?.id) continue;
  const fixed = {
    ...item,
    category: item.category === "others" ? "other-drinks" : item.category,
  };
  fixedCustomItems.push(fixed);
  updates[`__item__${item.id}`] = JSON.stringify(fixed);
}

const customCats = JSON.parse(docs.__custom_categories || "[]");
for (const cat of customCats) {
  if (!cat?.id || cat.id === "all") continue;
  updates[`__cat__${cat.id}`] = JSON.stringify(cat);
}

const deletedItems = JSON.parse(docs.__deleted_items || "[]");
for (const id of deletedItems) {
  if (id) updates[`__del_item__${id}`] = "1";
}

const deletedCats = JSON.parse(docs.__deleted_categories || "[]");
for (const id of deletedCats) {
  if (id && id !== "all") updates[`__del_cat__${id}`] = "1";
}

// Keep legacy __custom_items updated with orphan fix for zero-downtime compatibility
updates.__custom_items = JSON.stringify(fixedCustomItems);

const info = await writeImagesToMongo(cfg, updates, false);
console.log(
  `Migrated ${customItems.length} custom items, ${customCats.length} custom categories, ${deletedItems.length} deleted items to atomic docs. Mirrored: ${info?.mirrored}`
);
for (const p of (globalThis.__paramountMongoClients || new Map()).values()) {
  const c = await p.catch(() => null);
  await c?.close().catch(() => {});
}
process.exit(0);
