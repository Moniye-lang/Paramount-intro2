import {
  signJwt,
  verifyJwt,
  getBearerToken,
  hashPassword,
  verifyPassword,
  safeEqualString,
  parseJsonBody,
  isJwtSecretConfigured,
} from "./_jwt.js";
import {
  getRedisConfig,
  readAdminsFromRedis,
  saveAdminToRedis,
  deleteAdminFromRedis,
} from "./_storage.js";

const USERNAME_REGEX = /^[a-zA-Z0-9._@-]{3,40}$/;

function sanitizeAdmins(adminsMap) {
  return Object.values(adminsMap).map(({ username, role, createdAt, createdBy }) => ({
    username,
    role,
    createdAt,
    createdBy,
  }));
}

function getEnvAdmin() {
  const username = (process.env.ADMIN_USERNAME || "").trim();
  const password = process.env.ADMIN_PASSWORD || "";
  const passwordHash = process.env.ADMIN_PASSWORD_HASH || "";
  if (username && (password || passwordHash)) {
    return { username, password, passwordHash };
  }
  return null;
}

function verifyEnvCredentials(username, password, envAdmin) {
  if (!envAdmin) return false;
  if (username.toLowerCase() !== envAdmin.username.toLowerCase()) return false;
  if (envAdmin.passwordHash) {
    return verifyPassword(password, envAdmin.passwordHash);
  }
  return safeEqualString(password, envAdmin.password);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");

  const redisConfig = getRedisConfig();

  if (req.method === "GET") {
    const payload = verifyJwt(getBearerToken(req));
    if (!payload) {
      return res.status(401).json({ authenticated: false, error: "Invalid or expired session." });
    }

    try {
      const storedAdmins = redisConfig ? await readAdminsFromRedis(redisConfig) : {};
      return res.status(200).json({
        authenticated: true,
        user: {
          username: payload.username || payload.sub,
          role: payload.role || "admin",
          isDefaultCreds: Boolean(payload.isDefaultCreds) && Object.keys(storedAdmins).length === 0,
        },
        canManageUsers: Boolean(redisConfig),
        admins: sanitizeAdmins(storedAdmins),
        jwtSecretConfigured: isJwtSecretConfigured(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Failed to load admin session." });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  let body;
  try {
    body = await parseJsonBody(req);
  } catch {
    return res.status(400).json({ error: "Invalid JSON body." });
  }

  const action = body.action || "login";

  // ==========================================
  // Public Login -> Returns Signed JWT
  // ==========================================
  if (action === "login") {
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    if (!username || !password) {
      return res.status(400).json({ error: "Username and password are required." });
    }

    try {
      const storedAdmins = redisConfig ? await readAdminsFromRedis(redisConfig) : {};
      const envAdmin = getEnvAdmin();
      const normalized = username.toLowerCase();

      let matchedUser = null;
      let isDefaultCreds = false;

      if (storedAdmins[normalized] && verifyPassword(password, storedAdmins[normalized].passwordHash)) {
        matchedUser = {
          username: storedAdmins[normalized].username,
          role: storedAdmins[normalized].role || "admin",
        };
      } else if (verifyEnvCredentials(username, password, envAdmin)) {
        matchedUser = {
          username: envAdmin.username,
          role: "admin",
        };
      } else if (
        Object.keys(storedAdmins).length === 0 &&
        !envAdmin &&
        normalized === "admin" &&
        safeEqualString(password, process.env.ADMIN_PIN || "paramount")
      ) {
        matchedUser = { username: "admin", role: "admin" };
        isDefaultCreds = true;
      }

      if (!matchedUser) {
        return res.status(401).json({ error: "Invalid username or password." });
      }

      const { token, expiresAt } = signJwt({
        sub: matchedUser.username,
        username: matchedUser.username,
        role: matchedUser.role,
        isDefaultCreds,
      });

      return res.status(200).json({
        token,
        expiresAt,
        user: { ...matchedUser, isDefaultCreds },
        canManageUsers: Boolean(redisConfig),
        admins: sanitizeAdmins(storedAdmins),
        jwtSecretConfigured: isJwtSecretConfigured(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Authentication failed." });
    }
  }

  // ==========================================
  // Authenticated Admin Account Actions
  // ==========================================
  const session = verifyJwt(getBearerToken(req));
  if (!session) {
    return res.status(401).json({ error: "Session expired. Please sign in again." });
  }

  if (!redisConfig) {
    return res.status(503).json({
      error: "Connect Upstash Redis in Vercel Storage to create and manage admin accounts in-app, or set ADMIN_USERNAME and ADMIN_PASSWORD in Vercel Environment Variables.",
    });
  }

  try {
    const storedAdmins = await readAdminsFromRedis(redisConfig);

    if (action === "create_admin") {
      const username = String(body.username || "").trim();
      const password = String(body.password || "");

      if (!USERNAME_REGEX.test(username)) {
        return res.status(400).json({
          error: "Username must be 3-40 characters (letters, numbers, ., _, -, @).",
        });
      }
      if (password.length < 8) {
        return res.status(400).json({ error: "Password must be at least 8 characters." });
      }
      if (storedAdmins[username.toLowerCase()]) {
        return res.status(409).json({ error: `Admin "${username}" already exists.` });
      }

      const record = {
        username,
        passwordHash: hashPassword(password),
        role: "admin",
        createdAt: new Date().toISOString(),
        createdBy: session.username || session.sub,
      };
      await saveAdminToRedis(redisConfig, username, record);
      storedAdmins[username.toLowerCase()] = record;

      return res.status(200).json({
        ok: true,
        admins: sanitizeAdmins(storedAdmins),
        bootstrapDisabled: true,
      });
    }

    if (action === "change_password") {
      const currentPassword = String(body.currentPassword || "");
      const newPassword = String(body.newPassword || "");
      const currentUsername = String(session.username || session.sub || "").trim();
      const normalized = currentUsername.toLowerCase();

      if (newPassword.length < 8) {
        return res.status(400).json({ error: "New password must be at least 8 characters." });
      }

      const stored = storedAdmins[normalized];
      const envAdmin = getEnvAdmin();
      let currentValid = false;

      if (stored) {
        currentValid = verifyPassword(currentPassword, stored.passwordHash);
      } else if (verifyEnvCredentials(currentUsername, currentPassword, envAdmin)) {
        currentValid = true;
      } else if (
        Object.keys(storedAdmins).length === 0 &&
        !envAdmin &&
        normalized === "admin" &&
        safeEqualString(currentPassword, process.env.ADMIN_PIN || "paramount")
      ) {
        currentValid = true;
      }

      if (!currentValid) {
        return res.status(401).json({ error: "Current password is incorrect." });
      }

      const record = {
        username: stored?.username || currentUsername,
        passwordHash: hashPassword(newPassword),
        role: "admin",
        createdAt: stored?.createdAt || new Date().toISOString(),
        createdBy: stored?.createdBy || currentUsername,
      };
      await saveAdminToRedis(redisConfig, currentUsername, record);
      storedAdmins[normalized] = record;

      const { token, expiresAt } = signJwt({
        sub: record.username,
        username: record.username,
        role: record.role,
        isDefaultCreds: false,
      });

      return res.status(200).json({
        ok: true,
        token,
        expiresAt,
        user: { username: record.username, role: record.role, isDefaultCreds: false },
        admins: sanitizeAdmins(storedAdmins),
      });
    }

    if (action === "delete_admin") {
      const targetUsername = String(body.username || "").trim();
      const targetNorm = targetUsername.toLowerCase();
      const currentNorm = String(session.username || session.sub || "").toLowerCase();

      if (!targetUsername || !storedAdmins[targetNorm]) {
        return res.status(404).json({ error: "Admin account not found." });
      }
      if (targetNorm === currentNorm) {
        return res.status(400).json({ error: "You cannot delete your own active account." });
      }
      if (Object.keys(storedAdmins).length <= 1) {
        return res.status(400).json({ error: "Cannot delete the last remaining admin account." });
      }

      await deleteAdminFromRedis(redisConfig, targetUsername);
      delete storedAdmins[targetNorm];

      return res.status(200).json({
        ok: true,
        admins: sanitizeAdmins(storedAdmins),
      });
    }

    return res.status(400).json({ error: "Unsupported auth action." });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Admin operation failed." });
  }
}
