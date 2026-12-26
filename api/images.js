// Vercel Serverless API for direct MongoDB `categories` and `dishes` CRUD.
// - GET is public, ETag-validated, and Edge-CDN cached (15s) to minimize Vercel Fast Origin Transfer.
// - POST requires a Bearer JWT and mirrors every write to both MONGODB_URI and MONGODB_URI_BACKUP.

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
      res.setHeader(
        "Cache-Control",
        "public, max-age=5, s-maxage=15, stale-while-revalidate=60"
      );
    }

    if (!store) {
      return res
        .status(200)
        .json({ configured: false, backend: null, categories: [], dishes: [] });
    }

    try {
      const { categories, dishes } = await store.readMenu();
      const bodyObj = {
        configured: true,
        backend: store.backend,
        categories,
        dishes,
      };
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
      return res
        .status(500)
        .json({ configured: true, error: err.message, categories: [], dishes: [] });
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
      const ops = Array.isArray(body.ops) ? body.ops : [body];
      let warning = null;

      for (const op of ops) {
        if (!op || typeof op !== "object") continue;
        let info = null;

        switch (op.action) {
          case "upsert_dish":
            if (!op.dish || typeof op.dish !== "object") {
              return res.status(400).json({ error: "Missing dish object." });
            }
            info = await store.upsertDish(op.dish);
            break;

          case "patch_dish":
            if (!op.id || !op.fields || typeof op.fields !== "object") {
              return res.status(400).json({ error: "Missing dish id or fields." });
            }
            info = await store.patchDish(op.id, op.fields);
            break;

          case "upsert_category":
            if (!op.category || typeof op.category !== "object") {
              return res.status(400).json({ error: "Missing category object." });
            }
            info = await store.upsertCategory(op.category);
            break;

          case "patch_category":
            if (!op.id || !op.fields || typeof op.fields !== "object") {
              return res.status(400).json({ error: "Missing category id or fields." });
            }
            info = await store.patchCategory(op.id, op.fields);
            break;

          case "reorder_categories":
            if (!Array.isArray(op.orderedIds)) {
              return res.status(400).json({ error: "Missing orderedIds array." });
            }
            info = await store.reorderCategories(op.orderedIds);
            break;

          case "bulk_import":
            info = await store.bulkImport({
              categories: op.categories,
              dishes: op.dishes,
            });
            break;

          default:
            return res.status(400).json({ error: `Unsupported action: ${op.action || "none"}` });
        }

        if (info?.warning) warning = info.warning;
      }

      return res.status(200).json({
        ok: true,
        backend: store.backend,
        updatedAt: Date.now(),
        ...(warning ? { warning } : {}),
      });
    } catch (err) {
      return res
        .status(500)
        .json({ error: err.message || "Failed to save changes to database." });
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method Not Allowed" });
}
