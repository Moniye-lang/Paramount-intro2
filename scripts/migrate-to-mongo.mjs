// Copy live menu data (prices, names, images, added/deleted dishes & categories)
// from your current deployed site directly into MongoDB — no Upstash keys needed.
//
// Usage:
//   1. Put MONGODB_URI=... and SOURCE_URL=https://your-site.vercel.app in .env
//   2. Run: node scripts/migrate-to-mongo.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

const { getMongoConfig, readImagesFromMongo, writeImagesToMongo } = await import("../api/_mongo.js");

const mongo = getMongoConfig();
const sourceUrl = (process.env.SOURCE_URL || process.argv[2] || "").trim().replace(/\/+$/, "");

if (!mongo) {
  console.error("Missing MONGODB_URI in .env");
  process.exit(1);
}
if (!sourceUrl) {
  console.error("Missing SOURCE_URL in .env (or pass your live site URL as an argument).");
  process.exit(1);
}

const endpoint = sourceUrl.endsWith("/api/images")
  ? `${sourceUrl}?fresh=1`
  : `${sourceUrl}/api/images?fresh=1`;

console.log(`Fetching current menu data from ${endpoint} ...`);
const res = await fetch(endpoint, { headers: { "Cache-Control": "no-cache" } });
if (!res.ok) {
  console.error(`Failed to fetch (${res.status}): ${await res.text().catch(() => "")}`);
  process.exit(1);
}

const payload = await res.json();
const images = payload?.images && typeof payload.images === "object" ? payload.images : {};
const keys = Object.keys(images);
const bytes = Buffer.byteLength(JSON.stringify(images));
console.log(`Found ${keys.length} menu entries (${(bytes / 1024).toFixed(1)} KB) from ${payload?.backend || "live API"}.`);

if (keys.length === 0) {
  console.log("Nothing to copy (0 entries found).");
  process.exit(0);
}

console.log(`Writing to MongoDB database "${mongo.dbName}"...`);
const BATCH = 200;
for (let i = 0; i < keys.length; i += BATCH) {
  const batch = Object.fromEntries(keys.slice(i, i + BATCH).map((k) => [k, images[k]]));
  await writeImagesToMongo(mongo, batch, false);
}

console.log("Verifying...");
const saved = await readImagesFromMongo(mongo);
const mismatched = keys.filter((k) => String(saved[k] ?? "") !== String(images[k] ?? ""));
if (mismatched.length > 0) {
  console.error(`FAILED: ${mismatched.length} entries did not match.`);
  process.exit(1);
}

console.log(`DONE: copied and verified ${keys.length} menu entries in MongoDB.`);
const client = await globalThis.__paramountMongo?.clientPromise;
await client?.close();
process.exit(0);
