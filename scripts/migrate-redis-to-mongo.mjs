// One-time copy of everything in Upstash Redis (menu edits + admin accounts) into MongoDB.
// Usage:  node scripts/migrate-redis-to-mongo.mjs          (copies)
//         node scripts/migrate-redis-to-mongo.mjs --dry    (only shows what would be copied)
// Reads credentials from paramount2/.env (never committed).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Minimal .env loader (no extra dependency)
for (const file of [".env", ".env.local"]) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

const dryRun = process.argv.includes("--dry");
const { getRedisConfig, readImagesFromRedis, readAdminsFromRedis } = await import("../api/_storage.js");
const { getMongoConfig, readImagesFromMongo, writeImagesToMongo, readAdminsFromMongo, saveAdminToMongo } =
  await import("../api/_mongo.js");

const redis = getRedisConfig();
const mongo = getMongoConfig();
const missing = [];
if (!redis) missing.push("KV_REST_API_URL + KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN)");
if (!mongo && !dryRun) missing.push("MONGODB_URI");
if (missing.length) {
  console.error("Missing in .env:\n  - " + missing.join("\n  - "));
  process.exit(1);
}

console.log("Reading from Upstash Redis...");
const images = await readImagesFromRedis(redis);
const admins = await readAdminsFromRedis(redis);
const imageKeys = Object.keys(images);
const bytes = Buffer.byteLength(JSON.stringify(images));
console.log(`  Menu entries: ${imageKeys.length} (${(bytes / 1024).toFixed(1)} KB)`);
console.log(`  Admin accounts: ${Object.keys(admins).length} (${Object.values(admins).map((a) => a.username).join(", ") || "none"})`);

if (dryRun) {
  console.log("\nDry run only. Nothing was written.");
  process.exit(0);
}

console.log(`\nWriting to MongoDB (database "${mongo.dbName}")...`);
// Write in batches so very large entries never hit size limits in one call
const BATCH = 200;
for (let i = 0; i < imageKeys.length; i += BATCH) {
  const batch = Object.fromEntries(imageKeys.slice(i, i + BATCH).map((k) => [k, images[k]]));
  await writeImagesToMongo(mongo, batch, false);
}
for (const record of Object.values(admins)) {
  await saveAdminToMongo(mongo, record.username, record);
}

console.log("Verifying...");
const mImages = await readImagesFromMongo(mongo);
const mAdmins = await readAdminsFromMongo(mongo);
const mismatched = imageKeys.filter((k) => String(mImages[k] ?? "") !== String(images[k] ?? ""));
const missingAdmins = Object.keys(admins).filter((u) => !mAdmins[u] || mAdmins[u].passwordHash !== admins[u].passwordHash);

if (mismatched.length || missingAdmins.length) {
  console.error(`FAILED: ${mismatched.length} menu entries and ${missingAdmins.length} admins did not match.`);
  if (mismatched.length) console.error("  e.g. " + mismatched.slice(0, 5).join(", "));
  process.exit(1);
}

console.log(`DONE: copied ${imageKeys.length} menu entries and ${Object.keys(admins).length} admin accounts. All verified.`);
const client = await globalThis.__paramountMongo?.clientPromise;
await client?.close();
process.exit(0);
