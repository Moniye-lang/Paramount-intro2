// Extract embedded data:image/* base64 strings from MongoDB into public/uploads/
// and update both primary and backup MongoDB to store lightweight "/uploads/..." paths.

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
const primaryUri = (process.env.MONGODB_URI || "").trim();
const backupUri = (process.env.MONGODB_URI_BACKUP || "").trim();

const uploadsDir = path.join(root, "public", "uploads");
fs.mkdirSync(uploadsDir, { recursive: true });

const primaryCfg = { uri: primaryUri, uris: [primaryUri], dbName };
const allDocs = await readImagesFromMongo(primaryCfg);
const updates = {};
let extracted = 0;

function extractDataUrl(key, dataUrl) {
  const m = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!m) return null;
  let ext = m[1].toLowerCase();
  if (ext === "jpeg") ext = "jpg";
  if (ext === "svg+xml") ext = "svg";
  const safeName = key.replace(/[^a-zA-Z0-9_-]/g, "_");
  const filename = `${safeName}.${ext}`;
  const buf = Buffer.from(m[2], "base64");
  fs.writeFileSync(path.join(uploadsDir, filename), buf);
  extracted++;
  return `/uploads/${filename}`;
}

for (const [k, v] of Object.entries(allDocs)) {
  if (typeof v === "string" && v.startsWith("data:image/")) {
    const urlPath = extractDataUrl(k, v);
    if (urlPath) updates[k] = urlPath;
  } else if (k === "__custom_items" && typeof v === "string" && v.includes("data:image/")) {
    try {
      const arr = JSON.parse(v);
      let changed = false;
      for (const item of arr) {
        if (typeof item.image === "string" && item.image.startsWith("data:image/")) {
          const p1 = extractDataUrl(`${item.id}_img1`, item.image);
          if (p1) { item.image = p1; changed = true; }
        }
        if (typeof item.image2 === "string" && item.image2.startsWith("data:image/")) {
          const p2 = extractDataUrl(`${item.id}_img2`, item.image2);
          if (p2) { item.image2 = p2; changed = true; }
        }
      }
      if (changed) updates[k] = JSON.stringify(arr);
    } catch {}
  }
}

console.log(`Extracted ${extracted} base64 images to public/uploads/`);

if (Object.keys(updates).length > 0) {
  const targets = [{ label: "primary", uri: primaryUri }];
  if (backupUri && backupUri !== primaryUri) targets.push({ label: "backup", uri: backupUri });

  for (const t of targets) {
    const cfg = { uri: t.uri, uris: [t.uri], dbName };
    await writeImagesToMongo(cfg, updates, false);
    const after = await readImagesFromMongo(cfg);
    const totalKb = (Buffer.byteLength(JSON.stringify(after)) / 1024).toFixed(1);
    console.log(`Updated ${t.label} MongoDB -> total payload now ${totalKb} KB (${Object.keys(after).length} keys)`);
    for (const p of (globalThis.__paramountMongoClients || new Map()).values()) {
      const c = await p.catch(() => null);
      await c?.close().catch(() => {});
    }
    globalThis.__paramountMongoClients = new Map();
  }
}

process.exit(0);
