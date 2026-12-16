// Vercel Serverless API for live menu overrides across all devices.
// GET is public, ETag-validated, and Edge-CDN cached to minimize Vercel Fast Origin Transfer.
// POST requires a Bearer JWT.

import crypto from "node:crypto";
import { verifyJwt, getBearerToken, parseJsonBody } from "./_jwt.js";
import { getMenuStore } from "./_storage.js";

export default async function handler(req, res) {
  const store = getMenuStore();

  if (req.method === "GET") {
    const wantsFresh =
      String(req.query?.fresh || "") === "1" || /[?&]fresh=1\b/.test(req.url || "");

    if (wantsFresh) {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    } else {
      // Short CDN cache (15s) + ETag (304) so edits show up on all devices quickly
      // while still preventing repeated origin hits.
      res.setHeader(
        "Cache-Control",
        "public, max-age=5, s-maxage=15, stale-while-revalidate=60"
      );
    }

    if (!store) {
      return res.status(200).json({ configured: false, backend: null, images: {} });
    }
    try {
      const images = await store.read();
      const bodyObj = { configured: true, backend: store.backend, images };
      const bodyStr = JSON.stringify(bodyObj);

      if (!wantsFresh) {
        const etag = `"${crypto.createHash("sha1").update(bodyStr).digest("hex")}"`;
        res.setHeader("ETag", etag);
        if (req.headers?.["if-none-match"] === etag) {
          res.status(304);
          return typeof res.end === "function" ? res.end() : res.json(null);
        }
      }

      return res.status(200).json(bodyObj);
    } catch (err) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(500).json({ configured: true, error: err.message, images: {} });
    }
  }

  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");

  if (req.method === "POST") {
    if (!store) {
      return res.status(503).json({
        configured: false,
        error: "No database is configured. Add MONGODB_URI in Vercel Environment Variables.",
      });
    }

    const session = verifyJwt(getBearerToken(req));
    if (!session) {
      return res
        .status(401)
        .json({ error: "Session expired or unauthorized. Please sign in again." });
    }

    try {
      const body = await parseJsonBody(req);
      const isReplace = Boolean(body.images && typeof body.images === "object");
      const updates = isReplace ? body.images : body.updates;

      if (!updates || typeof updates !== "object") {
        return res.status(400).json({ error: "Missing updates or images object." });
      }

      await store.write(updates, isReplace);
      return res
        .status(200)
        .json({ ok: true, backend: store.backend, updatedAt: Date.now() });
      const writeInfo = await store.write(updates, isReplace);
      return res.status(200).json({
        ok: true,
        backend: store.backend,
        updatedAt: Date.now(),
        ...(writeInfo?.warning ? { warning: writeInfo.warning } : {}),
      });
    } catch (err) {
      return res
        .status(500)
        .json({ error: err.message || "Failed to save changes online." });
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method Not Allowed" });
}
