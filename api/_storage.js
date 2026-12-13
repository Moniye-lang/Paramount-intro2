import {
  getMongoConfig,
  readImagesFromMongo,
  writeImagesToMongo,
  readAdminsFromMongo,
  saveAdminToMongo,
  deleteAdminFromMongo,
} from "./_mongo.js";

const IMAGES_REDIS_KEY = "paramount:menu_images";
const ADMINS_REDIS_KEY = "paramount:admin_users";
const DEFAULT_REPO = "Moniye-lang/Paramount-intro2";
const GITHUB_FILE_PATH = "public/menu-images.json";

export function getRedisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  if (url && token) {
    return { url: url.replace(/\/+$/, ""), token };
  }
  return null;
}

export function getGithubConfig() {
  const token = process.env.GITHUB_TOKEN || "";
  if (!token) return null;
  const repo = process.env.GITHUB_REPO || DEFAULT_REPO;
  const branch = process.env.GITHUB_BRANCH || "main";
  return { token, repo, branch };
}

export async function redisPipeline(config, commands) {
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
  return res.json();
}

function parseHgetallResult(rawList) {
  const map = {};
  if (Array.isArray(rawList)) {
    for (let i = 0; i < rawList.length; i += 2) {
      const k = rawList[i];
      const v = rawList[i + 1];
      if (k !== undefined && v !== undefined) {
        map[k] = v;
      }
    }
  } else if (rawList && typeof rawList === "object") {
    Object.assign(map, rawList);
  }
  return map;
}

// ==========================================
// Menu Overrides Storage
// ==========================================
export async function readImagesFromRedis(config) {
  const results = await redisPipeline(config, [["HGETALL", IMAGES_REDIS_KEY]]);
  return parseHgetallResult(results?.[0]?.result);
}

export async function writeImagesToRedis(config, updates, replaceAll = false) {
  const commands = [];
  if (replaceAll) {
    commands.push(["DEL", IMAGES_REDIS_KEY]);
  }
  const args = [];
  for (const [k, v] of Object.entries(updates)) {
    if (typeof k === "string" && k.length > 0 && k.length < 160) {
      const serialized =
        v === null || v === undefined
          ? ""
          : typeof v === "object"
          ? JSON.stringify(v)
          : String(v);
      args.push(k, serialized);
    }
  }
  if (args.length > 0) {
    commands.push(["HSET", IMAGES_REDIS_KEY, ...args]);
  }
  if (commands.length > 0) {
    await redisPipeline(config, commands);
  }
}

export async function fetchGithubFile(config) {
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

export async function writeImagesToGithub(config, updates, replaceAll = false) {
  const apiUrl = `https://api.github.com/repos/${config.repo}/contents/${GITHUB_FILE_PATH}`;

  for (let attempt = 0; attempt < 3; attempt++) {
    const { sha, images: current } = await fetchGithubFile(config);
    const nextImages = replaceAll ? { ...updates } : { ...current, ...updates };
    const encoded = Buffer.from(JSON.stringify(nextImages, null, 2) + "\n", "utf8").toString("base64");

    const payload = {
      message: "chore(menu): update live menu [skip ci]",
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
// Admin Credentials Storage (Private Redis Only)
// ==========================================
export async function readAdminsFromRedis(config) {
  const results = await redisPipeline(config, [["HGETALL", ADMINS_REDIS_KEY]]);
  const rawMap = parseHgetallResult(results?.[0]?.result);
  const admins = {};
  for (const [username, rawJson] of Object.entries(rawMap)) {
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed && parsed.passwordHash) {
        admins[username.toLowerCase()] = {
          username: parsed.username || username,
          passwordHash: parsed.passwordHash,
          role: parsed.role || "admin",
          createdAt: parsed.createdAt || null,
          createdBy: parsed.createdBy || null,
        };
      }
    } catch {}
  }
  return admins;
}

export async function saveAdminToRedis(config, username, record) {
  const normalized = username.toLowerCase();
  await redisPipeline(config, [
    ["HSET", ADMINS_REDIS_KEY, normalized, JSON.stringify(record)],
  ]);
}

export async function deleteAdminFromRedis(config, username) {
  const normalized = username.toLowerCase();
  await redisPipeline(config, [["HDEL", ADMINS_REDIS_KEY, normalized]]);
}

// ==========================================
// Unified stores (MongoDB preferred, then Redis, then GitHub)
// ==========================================
export function getMenuStore() {
  const mongo = getMongoConfig();
  if (mongo) {
    return {
      backend: "MongoDB",
      read: () => readImagesFromMongo(mongo),
      write: (updates, replaceAll) => writeImagesToMongo(mongo, updates, replaceAll),
    };
  }
  const redis = getRedisConfig();
  if (redis) {
    return {
      backend: "Vercel KV / Upstash Redis",
      read: () => readImagesFromRedis(redis),
      write: (updates, replaceAll) => writeImagesToRedis(redis, updates, replaceAll),
    };
  }
  const github = getGithubConfig();
  if (github) {
    return {
      backend: "GitHub Repo Live Sync",
      read: async () => (await fetchGithubFile(github)).images,
      write: (updates, replaceAll) => writeImagesToGithub(github, updates, replaceAll),
    };
  }
  return null;
}

export function getAdminStore() {
  const mongo = getMongoConfig();
  if (mongo) {
    return {
      backend: "MongoDB",
      read: () => readAdminsFromMongo(mongo),
      save: (username, record) => saveAdminToMongo(mongo, username, record),
      remove: (username) => deleteAdminFromMongo(mongo, username),
    };
  }
  const redis = getRedisConfig();
  if (redis) {
    return {
      backend: "Vercel KV / Upstash Redis",
      read: () => readAdminsFromRedis(redis),
      save: (username, record) => saveAdminToRedis(redis, username, record),
      remove: (username) => deleteAdminFromRedis(redis, username),
    };
  }
  return null;
}
