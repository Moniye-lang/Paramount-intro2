// MongoDB connection + storage helpers for menu overrides and admin accounts.
// - Reads try primary MONGODB_URI first and fall back to MONGODB_URI_BACKUP on failure.
// - Writes mirror to BOTH primary and backup (when MONGODB_URI_BACKUP is set) so the backup stays in sync.

import { MongoClient } from "mongodb";

const MENU_COLLECTION = "menu_overrides";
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
  // Support legacy single-client injection used in tests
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

function serializeValue(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

// ==========================================
// Menu Overrides (one document per key)
// ==========================================
export async function readImagesFromMongo(config) {
  return runOnFirstHealthyDb(config, async (db) => {
    const docs = await db.collection(MENU_COLLECTION).find({}).toArray();
    const map = {};
    for (const doc of docs) {
      map[doc._id] = doc.value;
    }
    return map;
  });
}

export async function writeImagesToMongo(config, updates, replaceAll = false) {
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

  return runWriteOnAllDbs(config, async (db) => {
    const col = db.collection(MENU_COLLECTION);
    if (replaceAll) {
      const keepKeys = ops.map((op) => op.updateOne.filter._id);
      await col.deleteMany({ _id: { $nin: keepKeys } });
    }
    if (ops.length > 0) {
      await col.bulkWrite(ops, { ordered: false });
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
  await runWriteOnAllDbs(config, async (db) => {
    await db
      .collection(ADMINS_COLLECTION)
      .replaceOne({ _id: normalized }, { _id: normalized, ...record }, { upsert: true });
  });
}

export async function deleteAdminFromMongo(config, username) {
  const normalized = username.toLowerCase();
  await runWriteOnAllDbs(config, async (db) => {
    await db.collection(ADMINS_COLLECTION).deleteOne({ _id: normalized });
  });
}
