// Vercel Serverless API for instant live menu image syncing across all devices.
// Automatically uses whichever cloud store is configured in Vercel Environment Variables:
//   1. Vercel KV / Upstash Redis: KV_REST_API_URL + KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN)
//   2. GitHub Repository Storage: GITHUB_TOKEN (saves to public/menu-images.json in repo with [skip ci])

const REDIS_KEY = "paramount:menu_images";
const DEFAULT_REPO = "Moniye-lang/Paramount-intro2";
const GITHUB_FILE_PATH = "public/menu-images.json";

function getRedisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  if (url && token) {
    return { url: url.replace(/\/+$/, ""), token };
  }
  return null;
}

function getGithubConfig() {
  const token = process.env.GITHUB_TOKEN || "";
  if (!token) return null;
  const repo = process.env.GITHUB_REPO || DEFAULT_REPO;
  const branch = process.env.GITHUB_BRANCH || "main";
  return { token, repo, branch };
}

function isPinValid(pin) {
  const customPin = (process.env.ADMIN_PIN || "").trim();
  const provided = String(pin || "").trim();
  if (!provided) return false;
  if (customPin) {
    return provided.toLowerCase() === customPin.toLowerCase();
  }
  return provided.toLowerCase() === "paramount" || provided === "1234";
}

async function parseJsonBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    return req.body ? JSON.parse(req.body) : {};
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

// ==========================================
// Upstash / Vercel KV Storage Helpers
// ==========================================
async function redisPipeline(config, commands) {
  const res = await fetch(`${config.url}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(commands),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Redis error (${res.status}): ${errText}`);
  }
  const data = await res.json();
  return data;
}

async function readFromRedis(config) {
  const results = await redisPipeline(config, [["HGETALL", REDIS_KEY]]);
  const rawList = results?.[0]?.result;
  const images = {};
  if (Array.isArray(rawList)) {
    for (let i = 0; i < rawList.length; i += 2) {
      const k = rawList[i];
      const v = rawList[i + 1];
      if (k !== undefined && v !== undefined) {
        images[k] = v;
      }
    }
  } else if (rawList && typeof rawList === "object") {
    Object.assign(images, rawList);
  }
  return images;
}

async function writeToRedis(config, updates, replaceAll = false) {
  const commands = [];
  if (replaceAll) {
    commands.push(["DEL", REDIS_KEY]);
  }
  const args = [];
  for (const [k, v] of Object.entries(updates)) {
    if (typeof k === "string" && k.length > 0 && k.length < 160) {
      const serialized = v === null || v === undefined ? "" : String(v);
      args.push(k, serialized);
    }
  }
  if (args.length > 0) {
    commands.push(["HSET", REDIS_KEY, ...args]);
  }
  if (commands.length > 0) {
    await redisPipeline(config, commands);
  }
}

// ==========================================
// GitHub Repo Storage Helpers
// ==========================================
async function fetchGithubFile(config) {
  const apiUrl = `https://api.github.com/repos/${config.repo}/contents/${GITHUB_FILE_PATH}?ref=${encodeURIComponent(
    config.branch
  )}&t=${Date.now()}`;

  const res = await fetch(apiUrl, {
    headers: {
      Authorization: `Bearer ${config.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Cache-Control": "no-cache",
    },
  });

  if (res.status === 404) {
    return { sha: null, images: {} };
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`GitHub read failed (${res.status}): ${errText}`);
  }

  const data = await res.json();
  let images = {};
  if (data.content) {
    const decoded = Buffer.from(data.content, "base64").toString("utf8");
    const parsed = JSON.parse(decoded || "{}");
    if (parsed && typeof parsed === "object") {
      images = parsed;
    }
  }
  return { sha: data.sha || null, images };
}

async function writeToGithub(config, updates, replaceAll = false) {
  const apiUrl = `https://api.github.com/repos/${config.repo}/contents/${GITHUB_FILE_PATH}`;

  // Retry loop handles concurrent pastes without losing updates on SHA conflict
  for (let attempt = 0; attempt < 3; attempt++) {
    const { sha, images: current } = await fetchGithubFile(config);
    const nextImages = replaceAll ? { ...updates } : { ...current, ...updates };
    const encoded = Buffer.from(JSON.stringify(nextImages, null, 2) + "\n", "utf8").toString("base64");

    const payload = {
      message: "chore(menu): update live menu images [skip ci]",
      content: encoded,
      branch: config.branch,
    };
    if (sha) payload.sha = sha;

    const putRes = await fetch(apiUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${config.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (putRes.ok) {
      return nextImages;
    }
    if (putRes.status === 409 || putRes.status === 422) {
      continue;
    }
    const errText = await putRes.text().catch(() => "");
    throw new Error(`GitHub write failed (${putRes.status}): ${errText}`);
  }

  throw new Error("GitHub write conflicted after retries. Please try again.");
}

// ==========================================
// Main Handler
// ==========================================
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");

  const redisConfig = getRedisConfig();
  const githubConfig = getGithubConfig();

  if (req.method === "GET") {
    try {
      if (redisConfig) {
        const images = await readFromRedis(redisConfig);
        return res.status(200).json({ configured: true, backend: "Vercel KV / Upstash Redis", images });
      }
      if (githubConfig) {
        const { images } = await fetchGithubFile(githubConfig);
        return res.status(200).json({ configured: true, backend: "GitHub Repo Live Sync", images });
      }
      return res.status(200).json({ configured: false, backend: null, images: {} });
    } catch (err) {
      return res.status(500).json({ configured: Boolean(redisConfig || githubConfig), error: err.message, images: {} });
    }
  }

  if (req.method === "POST") {
    if (!redisConfig && !githubConfig) {
      return res.status(503).json({
        configured: false,
        error: "Cloud storage is not configured on Vercel yet.",
      });
    }

    const pin = req.headers["x-admin-pin"];
    if (!isPinValid(pin)) {
      return res.status(401).json({ error: "Invalid admin PIN." });
    }

    try {
      const body = await parseJsonBody(req);
      if (body.verifyOnly) {
        return res.status(200).json({ ok: true, configured: true });
      }
      const isReplace = Boolean(body.images && typeof body.images === "object");
      const updates = isReplace ? body.images : body.updates;

      if (!updates || typeof updates !== "object") {
        return res.status(400).json({ error: "Missing updates or images object." });
      }

      if (redisConfig) {
        await writeToRedis(redisConfig, updates, isReplace);
        return res.status(200).json({ ok: true, backend: "Vercel KV / Upstash Redis", updatedAt: Date.now() });
      }

      if (githubConfig) {
        await writeToGithub(githubConfig, updates, isReplace);
        return res.status(200).json({ ok: true, backend: "GitHub Repo Live Sync", updatedAt: Date.now() });
      }
    } catch (err) {
      return res.status(500).json({ error: err.message || "Failed to save images online." });
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method Not Allowed" });
}
