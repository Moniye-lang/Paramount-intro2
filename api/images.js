// Vercel Serverless API for instant live menu overrides across all devices.
// Uses Bearer JWT authentication on POST and serves public read-only overrides on GET.

import { verifyJwt, getBearerToken, parseJsonBody } from "./_jwt.js";
import {
  getRedisConfig,
  getGithubConfig,
  readImagesFromRedis,
  writeImagesToRedis,
  fetchGithubFile,
  writeImagesToGithub,
} from "./_storage.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");

  const redisConfig = getRedisConfig();
  const githubConfig = getGithubConfig();

  if (req.method === "GET") {
    try {
      if (redisConfig) {
        const images = await readImagesFromRedis(redisConfig);
        return res.status(200).json({ configured: true, backend: "Vercel KV / Upstash Redis", images });
      }
      if (githubConfig) {
        const { images } = await fetchGithubFile(githubConfig);
        return res.status(200).json({ configured: true, backend: "GitHub Repo Live Sync", images });
      }
      return res.status(200).json({ configured: false, backend: null, images: {} });
    } catch (err) {
      return res.status(500).json({
        configured: Boolean(redisConfig || githubConfig),
        error: err.message,
        images: {},
      });
    }
  }

  if (req.method === "POST") {
    if (!redisConfig && !githubConfig) {
      return res.status(503).json({
        configured: false,
        error: "Cloud storage is not configured on Vercel yet.",
      });
    }

    const session = verifyJwt(getBearerToken(req));
    if (!session) {
      return res.status(401).json({ error: "Session expired or unauthorized. Please sign in again." });
    }

    try {
      const body = await parseJsonBody(req);
      const isReplace = Boolean(body.images && typeof body.images === "object");
      const updates = isReplace ? body.images : body.updates;

      if (!updates || typeof updates !== "object") {
        return res.status(400).json({ error: "Missing updates or images object." });
      }

      if (redisConfig) {
        await writeImagesToRedis(redisConfig, updates, isReplace);
        return res.status(200).json({ ok: true, backend: "Vercel KV / Upstash Redis", updatedAt: Date.now() });
      }

      if (githubConfig) {
        await writeImagesToGithub(githubConfig, updates, isReplace);
        return res.status(200).json({ ok: true, backend: "GitHub Repo Live Sync", updatedAt: Date.now() });
      }
    } catch (err) {
      return res.status(500).json({ error: err.message || "Failed to save changes online." });
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method Not Allowed" });
}
