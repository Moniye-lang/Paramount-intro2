// MongoDB connection + storage helpers for categories, dishes, and admin accounts.
// - Reads try primary MONGODB_URI first and fall back to MONGODB_URI_BACKUP on failure.
// - Writes mirror to BOTH primary and backup (when MONGODB_URI_BACKUP is set) simultaneously.

import { MongoClient } from "mongodb";

const CATEGORIES_COLLECTION = "categories";
const DISHES_COLLECTION = "dishes";
const ADMINS_COLLECTION = "admin_users";

export function getMongoConfig() {
  const primary = (process.env.MONGODB_URI || process.env.MONGO_URI || "").trim();
  const backup = (process.env.MONGODB_URI_BACKUP || "").trim();
  const uris = [...new Set([primary, backup].filter(Boolean))];
  if (uris.length === 0) return null;
  const dbName = (process.env.MONGODB_DB || "paramount").trim();
  return { uri: uris[0], backupUri: uris[1] || "", uris, dbName };
}

async function connectUri(uri) {
  const legacy = globalThis.__paramountMongo;
  if (legacy?.clientPromise && legacy.uri === uri) {
    return legacy.clientPromise;
  }

  const cache = (globalThis.__paramountMongoClients ||= new Map());
  if (cache.has(uri)) {
    return cache.get(uri);
  }
  const client = new MongoClient(uri, {
    maxPoolSize: 5,
    serverSelectionTimeoutMS: 8000,
  });
  const promise = client.connect().catch((err) => {
    if (cache.get(uri) === promise) cache.delete(uri);
    throw err;
  });
  cache.set(uri, promise);
  return promise;
}

async function runOnFirstHealthyDb(config, fn) {
  const uris = config.uris?.length ? config.uris : [config.uri];
  let lastErr;
  for (const uri of uris) {
    try {
      const client = await connectUri(uri);
      return await fn(client.db(config.dbName));
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function runWriteOnAllDbs(config, fn) {
  const uris = config.uris?.length ? config.uris : [config.uri];
  const results = await Promise.allSettled(
    uris.map(async (uri) => {
      const client = await connectUri(uri);
      return fn(client.db(config.dbName));
    })
  );
  const succeeded = results.filter((r) => r.status === "fulfilled").length;
  if (succeeded === 0) {
    throw results[0]?.reason || new Error("Failed to write to MongoDB.");
  }
  const failed = results.length - succeeded;
  return {
    mirrored: results.length > 1 && failed === 0,
    warning:
      failed > 0
        ? results[0]?.status === "rejected"
          ? "Primary database failed; saved to backup MongoDB."
          : "Backup database failed; saved to primary MongoDB."
        : null,
  };
}

function sanitizePrice(raw) {
  if (raw === "" || raw === null || raw === undefined) return null;
  if (typeof raw === "boolean") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function normalizeDishDoc(doc) {
  return {
    id: String(doc.id || doc._id),
    category: String(doc.category || "uncategorized"),
    name: String(doc.name || ""),
    price: typeof doc.price === "number" && Number.isFinite(doc.price) ? doc.price : null,
    priceRange: String(doc.priceRange || ""),
    description: String(doc.description || ""),
    time: String(doc.time || ""),
    image: String(doc.image || ""),
    image2: String(doc.image2 || ""),
    order: typeof doc.order === "number" ? doc.order : 0,
    deleted: Boolean(doc.deleted),
  };
}

function normalizeCategoryDoc(doc) {
  return {
    id: String(doc.id || doc._id),
    name: String(doc.name || ""),
    group: doc.group === "drinks" ? "drinks" : "dishes",
    note: String(doc.note || ""),
    order: typeof doc.order === "number" ? doc.order : 0,
    deleted: Boolean(doc.deleted),
  };
}

// ==========================================
// Menu Collections (`categories` + `dishes`)
// ==========================================
export async function readMenuFromMongo(config) {
  return runOnFirstHealthyDb(config, async (db) => {
    const [catDocs, dishDocs] = await Promise.all([
      db.collection(CATEGORIES_COLLECTION).find({}).sort({ order: 1, _id: 1 }).toArray(),
      db.collection(DISHES_COLLECTION).find({}).sort({ order: 1, _id: 1 }).toArray(),
    ]);
    return {
      categories: catDocs.map(normalizeCategoryDoc),
      dishes: dishDocs.map(normalizeDishDoc),
    };
  });
}

export async function upsertDishInMongo(config, dish) {
  const id = String(dish?.id || "").trim();
  if (!id || id.length >= 160) throw new Error("Invalid dish ID.");
  const now = new Date();
  const parsedPrice = sanitizePrice(dish.price);
  const doc = {
    _id: id,
    id,
    category: String(dish.category || "uncategorized").trim() || "uncategorized",
    name: String(dish.name || "").trim() || "Untitled Dish",
    price: parsedPrice === undefined ? null : parsedPrice,
    priceRange: String(dish.priceRange || "").trim(),
    description: String(dish.description || "").trim(),
    time: String(dish.time || "").trim(),
    image: String(dish.image || ""),
    image2: String(dish.image2 || ""),
    order: typeof dish.order === "number" && Number.isFinite(dish.order) ? dish.order : Date.now(),
    deleted: Boolean(dish.deleted),
    updatedAt: now,
  };
  return runWriteOnAllDbs(config, async (db) => {
    await db
      .collection(DISHES_COLLECTION)
      .replaceOne({ _id: id }, doc, { upsert: true });
  });
}

export async function patchDishInMongo(config, id, fields) {
  const cleanId = String(id || "").trim();
  if (!cleanId || cleanId.length >= 160) throw new Error("Invalid dish ID.");

  const $set = { updatedAt: new Date() };
  if (fields.name !== undefined) $set.name = String(fields.name);
  if (fields.category !== undefined) {
    const c = String(fields.category || "").trim();
    if (c) $set.category = c;
  }
  if (fields.price !== undefined) {
    const p = sanitizePrice(fields.price);
    if (p !== undefined) $set.price = p;
  }
  if (fields.priceRange !== undefined) $set.priceRange = String(fields.priceRange || "").trim();
  if (fields.description !== undefined) $set.description = String(fields.description || "");
  if (fields.time !== undefined) $set.time = String(fields.time || "").trim();
  if (fields.image !== undefined) $set.image = String(fields.image || "");
  if (fields.image2 !== undefined) $set.image2 = String(fields.image2 || "");
  if (fields.deleted !== undefined) $set.deleted = Boolean(fields.deleted);
  if (typeof fields.order === "number" && Number.isFinite(fields.order)) $set.order = fields.order;

  return runWriteOnAllDbs(config, async (db) => {
    await db
      .collection(DISHES_COLLECTION)
      .updateOne({ _id: cleanId }, { $set }, { upsert: false });
  });
}

export async function upsertCategoryInMongo(config, cat) {
  const id = String(cat?.id || "").trim();
  if (!id || id === "all" || id.length >= 160) throw new Error("Invalid category ID.");
  const now = new Date();
  const doc = {
    _id: id,
    id,
    name: String(cat.name || "").trim() || id,
    group: cat.group === "drinks" ? "drinks" : "dishes",
    note: String(cat.note || "").trim(),
    order: typeof cat.order === "number" && Number.isFinite(cat.order) ? cat.order : Date.now(),
    deleted: Boolean(cat.deleted),
    updatedAt: now,
  };
  return runWriteOnAllDbs(config, async (db) => {
    await db
      .collection(CATEGORIES_COLLECTION)
      .replaceOne({ _id: id }, doc, { upsert: true });
  });
}

export async function patchCategoryInMongo(config, id, fields) {
  const cleanId = String(id || "").trim();
  if (!cleanId || cleanId === "all" || cleanId.length >= 160) throw new Error("Invalid category ID.");

  const $set = { updatedAt: new Date() };
  if (fields.name !== undefined && String(fields.name).trim()) {
    $set.name = String(fields.name).trim();
  }
  if (fields.group === "dishes" || fields.group === "drinks") {
    $set.group = fields.group;
  }
  if (fields.note !== undefined) $set.note = String(fields.note || "").trim();
  if (fields.deleted !== undefined) $set.deleted = Boolean(fields.deleted);
  if (typeof fields.order === "number" && Number.isFinite(fields.order)) $set.order = fields.order;

  return runWriteOnAllDbs(config, async (db) => {
    await db
      .collection(CATEGORIES_COLLECTION)
      .updateOne({ _id: cleanId }, { $set }, { upsert: false });
  });
}

export async function reorderCategoriesInMongo(config, orderedIds) {
  if (!Array.isArray(orderedIds)) throw new Error("orderedIds must be an array.");
  const now = new Date();
  const ops = orderedIds
    .map((raw, idx) => {
      const id = String(raw || "").trim();
      if (!id || id === "all" || id.length >= 160) return null;
      return {
        updateOne: {
          filter: { _id: id },
          update: { $set: { order: idx, updatedAt: now } },
        },
      };
    })
    .filter(Boolean);

  if (ops.length === 0) return { mirrored: true, warning: null };
  return runWriteOnAllDbs(config, async (db) => {
    await db.collection(CATEGORIES_COLLECTION).bulkWrite(ops, { ordered: false });
  });
}

export async function bulkImportMenuToMongo(config, { categories = [], dishes = [] }) {
  const now = new Date();
  const catOps = (Array.isArray(categories) ? categories : [])
    .filter((c) => c && c.id && c.id !== "all")
    .map((c, idx) => {
      const id = String(c.id).trim();
      const doc = {
        _id: id,
        id,
        name: String(c.name || id).trim(),
        group: c.group === "drinks" ? "drinks" : "dishes",
        note: String(c.note || "").trim(),
        order: typeof c.order === "number" ? c.order : idx,
        deleted: Boolean(c.deleted),
        updatedAt: now,
      };
      return { replaceOne: { filter: { _id: id }, replacement: doc, upsert: true } };
    });

  const dishOps = (Array.isArray(dishes) ? dishes : [])
    .filter((d) => d && d.id)
    .map((d, idx) => {
      const id = String(d.id).trim();
      const parsedPrice = sanitizePrice(d.price);
      const doc = {
        _id: id,
        id,
        category: String(d.category || "uncategorized").trim() || "uncategorized",
        name: String(d.name || "Untitled Dish").trim(),
        price: parsedPrice === undefined ? null : parsedPrice,
        priceRange: String(d.priceRange || "").trim(),
        description: String(d.description || "").trim(),
        time: String(d.time || "").trim(),
        image: String(d.image || ""),
        image2: String(d.image2 || ""),
        order: typeof d.order === "number" ? d.order : idx,
        deleted: Boolean(d.deleted),
        updatedAt: now,
      };
      return { replaceOne: { filter: { _id: id }, replacement: doc, upsert: true } };
    });

  return runWriteOnAllDbs(config, async (db) => {
    if (catOps.length > 0) {
      await db.collection(CATEGORIES_COLLECTION).bulkWrite(catOps, { ordered: false });
    }
    if (dishOps.length > 0) {
      await db.collection(DISHES_COLLECTION).bulkWrite(dishOps, { ordered: false });
    }
  });
}

// ==========================================
// Admin Accounts (private, never exposed publicly)
// ==========================================
export async function readAdminsFromMongo(config) {
  return runOnFirstHealthyDb(config, async (db) => {
    const docs = await db.collection(ADMINS_COLLECTION).find({}).toArray();
    const admins = {};
    for (const doc of docs) {
      if (!doc.passwordHash) continue;
      admins[doc._id] = {
        username: doc.username || doc._id,
        passwordHash: doc.passwordHash,
        role: doc.role || "admin",
        createdAt: doc.createdAt || null,
        createdBy: doc.createdBy || null,
      };
    }
    return admins;
  });
}

export async function saveAdminToMongo(config, username, record) {
  const normalized = username.toLowerCase();
  return runWriteOnAllDbs(config, async (db) => {
    await db
      .collection(ADMINS_COLLECTION)
      .replaceOne({ _id: normalized }, { _id: normalized, ...record }, { upsert: true });
  });
}

export async function deleteAdminFromMongo(config, username) {
  const normalized = username.toLowerCase();
  return runWriteOnAllDbs(config, async (db) => {
    await db.collection(ADMINS_COLLECTION).deleteOne({ _id: normalized });
  });
}
