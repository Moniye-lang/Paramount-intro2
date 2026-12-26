// One-time migration: resolves the complete live menu (menuData.js + menu_overrides)
// and populates clean `categories` and `dishes` collections in BOTH primary and backup MongoDB.
// Does NOT delete `menu_overrides` so the currently deployed site keeps running with zero downtime.

import fs from "node:fs";
import dns from "node:dns";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";
import { MENU_ITEMS, CATEGORIES } from "../src/data/menuData.js";
import { resolveMenuData, getCategoryGroup } from "../src/utils/menuOverrides.js";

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

const dbName = (process.env.MONGODB_DB || "paramount").trim();
const primaryUri = (process.env.MONGODB_URI || "").trim();
const backupUri = (process.env.MONGODB_URI_BACKUP || "").trim();
const uris = [...new Set([primaryUri, backupUri].filter(Boolean))];
if (uris.length === 0) {
  console.error("Missing MONGODB_URI in .env");
  process.exit(1);
}

// 1. Read live overrides from primary MongoDB
const pClient = new MongoClient(uris[0], { serverSelectionTimeoutMS: 10000 });
await pClient.connect();
const pDb = pClient.db(dbName);
const overrideDocs = await pDb.collection("menu_overrides").find({}).toArray();
await pClient.close();

const overrides = {};
for (const doc of overrideDocs) {
  overrides[doc._id] = doc.value;
}

const resolved = resolveMenuData(MENU_ITEMS, CATEGORIES, overrides);
const now = new Date();

// 2. Build clean `categories` docs (excluding virtual "all")
const categoryDocs = [];
let orderIdx = 0;
for (const cat of resolved.categories) {
  if (cat.id === "all") continue;
  categoryDocs.push({
    _id: cat.id,
    id: cat.id,
    name: cat.name,
    group: getCategoryGroup(cat, resolved.categories),
    note: cat.note || "",
    order: orderIdx++,
    deleted: false,
    updatedAt: now,
  });
}
for (const cat of resolved.deletedCategories) {
  if (cat.id === "all" || categoryDocs.some((c) => c._id === cat.id)) continue;
  categoryDocs.push({
    _id: cat.id,
    id: cat.id,
    name: cat.name,
    group: getCategoryGroup(cat, resolved.deletedCategories),
    note: cat.note || "",
    order: orderIdx++,
    deleted: true,
    updatedAt: now,
  });
}

// 3. Build clean `dishes` docs (active + deleted)
const dishDocs = [];
let dishOrder = 0;
const seenDishIds = new Set();

for (const { merged } of resolved.items) {
  if (seenDishIds.has(merged.id)) continue;
  seenDishIds.add(merged.id);
  dishDocs.push({
    _id: merged.id,
    id: merged.id,
    category: merged.category,
    name: merged.name,
    price: typeof merged.price === "number" ? merged.price : null,
    priceRange: merged.priceRange || "",
    description: merged.description || "",
    time: merged.time || "",
    image: merged.image || "",
    image2: merged.image2 || "",
    order: dishOrder++,
    deleted: false,
    updatedAt: now,
  });
}

for (const { merged } of resolved.deletedItems) {
  if (seenDishIds.has(merged.id)) continue;
  seenDishIds.add(merged.id);
  dishDocs.push({
    _id: merged.id,
    id: merged.id,
    category: merged.category,
    name: merged.name,
    price: typeof merged.price === "number" ? merged.price : null,
    priceRange: merged.priceRange || "",
    description: merged.description || "",
    time: merged.time || "",
    image: merged.image || "",
    image2: merged.image2 || "",
    order: dishOrder++,
    deleted: true,
    updatedAt: now,
  });
}

console.log(
  `Prepared ${categoryDocs.length} categories (${resolved.categories.length - 1} active, ${resolved.deletedCategories.length} deleted) and ${dishDocs.length} dishes (${resolved.items.length} active, ${resolved.deletedItems.length} deleted).`
);

// 4. Write & verify on BOTH primary and backup MongoDB
for (let i = 0; i < uris.length; i++) {
  const label = i === 0 ? "primary" : "backup";
  const client = new MongoClient(uris[i], { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  const db = client.db(dbName);

  const catCol = db.collection("categories");
  const dishCol = db.collection("dishes");

  if (categoryDocs.length > 0) {
    await catCol.bulkWrite(
      categoryDocs.map((doc) => ({
        replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
      })),
      { ordered: false }
    );
    await catCol.deleteMany({ _id: { $nin: categoryDocs.map((d) => d._id) } });
  }

  if (dishDocs.length > 0) {
    await dishCol.bulkWrite(
      dishDocs.map((doc) => ({
        replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
      })),
      { ordered: false }
    );
    await dishCol.deleteMany({ _id: { $nin: dishDocs.map((d) => d._id) } });
  }

  const savedCats = await catCol.countDocuments();
  const savedDishes = await dishCol.countDocuments();
  console.log(`VERIFIED ${label} MongoDB -> categories=${savedCats}, dishes=${savedDishes}`);
  await client.close();
}

console.log("FULL_MONGO_MIGRATION_COMPLETE");
process.exit(0);
