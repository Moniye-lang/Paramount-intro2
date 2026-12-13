// MongoDB connection + storage helpers for menu overrides and admin accounts.
// Connection is cached on globalThis so warm serverless invocations reuse it.

import { MongoClient } from "mongodb";

const MENU_COLLECTION = "menu_overrides";
const ADMINS_COLLECTION = "admin_users";

export function getMongoConfig() {
  const uri = (process.env.MONGODB_URI || process.env.MONGO_URI || "").trim();
  if (!uri) return null;
  const dbName = (process.env.MONGODB_DB || "paramount").trim();
  return { uri, dbName };
}

async function getDb(config) {
  const cache = (globalThis.__paramountMongo ||= {});
  if (!cache.clientPromise || cache.uri !== config.uri) {
    const client = new MongoClient(config.uri, {
      maxPoolSize: 5,
      serverSelectionTimeoutMS: 8000,
    });
    cache.uri = config.uri;
    cache.clientPromise = client.connect().catch((err) => {
      cache.clientPromise = null;
      throw err;
    });
  }
  const client = await cache.clientPromise;
  return client.db(config.dbName);
}

function serializeValue(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

// ==========================================
// Menu Overrides (one document per key)
// ==========================================
export async function readImagesFromMongo(config) {
  const db = await getDb(config);
  const docs = await db.collection(MENU_COLLECTION).find({}).toArray();
  const map = {};
  for (const doc of docs) {
    map[doc._id] = doc.value;
  }
  return map;
}

export async function writeImagesToMongo(config, updates, replaceAll = false) {
  const db = await getDb(config);
  const col = db.collection(MENU_COLLECTION);
  const now = new Date();

  const ops = [];
  for (const [k, v] of Object.entries(updates || {})) {
    if (typeof k !== "string" || !k || k.length >= 160) continue;
    ops.push({
      updateOne: {
        filter: { _id: k },
        update: { $set: { value: serializeValue(v), updatedAt: now } },
        upsert: true,
      },
    });
  }

  if (replaceAll) {
    const keepKeys = ops.map((op) => op.updateOne.filter._id);
    await col.deleteMany({ _id: { $nin: keepKeys } });
  }
  if (ops.length > 0) {
    await col.bulkWrite(ops, { ordered: false });
  }
}

// ==========================================
// Admin Accounts (private, never exposed publicly)
// ==========================================
export async function readAdminsFromMongo(config) {
  const db = await getDb(config);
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
}

export async function saveAdminToMongo(config, username, record) {
  const db = await getDb(config);
  const normalized = username.toLowerCase();
  await db
    .collection(ADMINS_COLLECTION)
    .replaceOne({ _id: normalized }, { _id: normalized, ...record }, { upsert: true });
}

export async function deleteAdminFromMongo(config, username) {
  const db = await getDb(config);
  await db.collection(ADMINS_COLLECTION).deleteOne({ _id: username.toLowerCase() });
}
