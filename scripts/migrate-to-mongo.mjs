// Copy live menu data (prices, names, images, added/deleted dishes & categories)
// from your current deployed site directly into MONGODB_URI (and MONGODB_URI_BACKUP if set).
//
// Usage: node scripts/migrate-to-mongo.mjs

import fs from "node:fs";
import dns from "node:dns";
import path from "node:path";
import { fileURLToPath } from "node:url";

try {
  dns.setServers(["8.8.8.8", "1.1.1.1"]);
} catch {}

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
const primaryUri = (process.env.MONGODB_URI || process.env.MONGO_URI || "").trim();
const backupUri = (process.env.MONGODB_URI_BACKUP || "").trim();
const sourceUrl = (process.env.SOURCE_URL || process.argv[2] || "").trim().replace(/\/+$/, "");

const targets = [];
if (primaryUri) targets.push({ label: "primary (MONGODB_URI)", uri: primaryUri });
if (backupUri && backupUri !== primaryUri) targets.push({ label: "backup (MONGODB_URI_BACKUP)", uri: backupUri });

if (targets.length === 0) {
  console.error("Missing MONGODB_URI in .env");
  process.exit(1);
}
if (!sourceUrl) {
  console.error("Missing SOURCE_URL in .env");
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
const base64Keys = keys.filter((k) => typeof images[k] === "string" && images[k].startsWith("data:image/"));
const base64Bytes = base64Keys.reduce((acc, k) => acc + Buffer.byteLength(images[k]), 0);

console.log(
  `Found ${keys.length} menu entries (${(bytes / 1024).toFixed(1)} KB total; ${base64Keys.length} base64 images = ${(base64Bytes / 1024).toFixed(1)} KB) from ${payload?.backend || "live API"}.`
);

if (keys.length === 0) {
  console.log("Nothing to copy (0 entries found).");
  process.exit(0);
}

const BATCH = 200;
for (const target of targets) {
  console.log(`\nWriting to ${target.label} (db "${dbName}")...`);
  const cfg = { uri: target.uri, uris: [target.uri], dbName };
  for (let i = 0; i < keys.length; i += BATCH) {
    const batch = Object.fromEntries(keys.slice(i, i + BATCH).map((k) => [k, images[k]]));
    await writeImagesToMongo(cfg, batch, false);
  }

  console.log(`Verifying ${target.label}...`);
  const saved = await readImagesFromMongo(cfg);
  const mismatched = keys.filter((k) => String(saved[k] ?? "") !== String(images[k] ?? ""));
  if (mismatched.length > 0) {
    console.error(`FAILED on ${target.label}: ${mismatched.length} entries did not match.`);
    process.exit(1);
  }
  console.log(`VERIFIED ${target.label}: ${keys.length} entries copied cleanly.`);
  const client = await globalThis.__paramountMongo?.clientPromise;
  await client?.close();
  globalThis.__paramountMongo = {};
}

console.log("\nALL_MIGRATIONS_COMPLETE");
process.exit(0);
