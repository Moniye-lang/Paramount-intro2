import React, { useState, useEffect, useMemo, useRef } from "react";
import { MENU_ITEMS, CATEGORIES } from "../data/menuData";
import { SearchIcon, CloseIcon } from "./Icons";
import {
  cleanImageUrl,
  applyOverridesToItem,
  buildMenuDataSource,
} from "../utils/menuOverrides";

const STORAGE_KEY = "paramount_menu_images";
const TOKEN_KEY = "paramount_admin_jwt";
const USER_KEY = "paramount_admin_user";

export default function AdminPage() {
  const [authToken, setAuthToken] = useState(() => {
    try {
      return localStorage.getItem(TOKEN_KEY) || "";
    } catch {
      return "";
    }
  });
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const saved = localStorage.getItem(USER_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const isAuthenticated = Boolean(authToken);

  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loginChecking, setLoginChecking] = useState(false);

  const [canManageUsers, setCanManageUsers] = useState(false);
  const [jwtSecretConfigured, setJwtSecretConfigured] = useState(true);
  const [adminsList, setAdminsList] = useState([]);
  const [accountModalOpen, setAccountModalOpen] = useState(false);

  // Create Admin & Password Change forms
  const [newAdminUser, setNewAdminUser] = useState("");
  const [newAdminPass, setNewAdminPass] = useState("");
  const [currentPassInput, setCurrentPassInput] = useState("");
  const [newPassInput, setNewPassInput] = useState("");
  const [accountBusy, setAccountBusy] = useState(false);

  // Unified overrides map:
  //   [id] -> image1 URL
  //   [`${id}_2`] -> image2 URL
  //   [`${id}__name`] -> custom dish name
  //   [`${id}__price`] -> numeric price or "" (null)
  //   [`${id}__priceRange`] -> optional price range text
  const [overrides, setOverrides] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const [imageStatus, setImageStatus] = useState({});
  const [expandedDual, setExpandedDual] = useState({});
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [filterMode, setFilterMode] = useState("all"); // "all" | "missing" | "has_image" | "dual"

  const [toast, setToast] = useState(null);
  const [previewModalImg, setPreviewModalImg] = useState(null);
  const [jsonModalOpen, setJsonModalOpen] = useState(false);
  const [jsonInput, setJsonInput] = useState("");
  const [setupModalOpen, setSetupModalOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  const [cloudStatus, setCloudStatus] = useState("checking"); // "checking" | "ready" | "unconfigured" | "saving" | "synced" | "error"
  const [cloudBackend, setCloudBackend] = useState("");

  const cloudConfiguredRef = useRef(null);
  const pendingUpdatesRef = useRef({});
  const syncTimerRef = useRef(null);
  const writeChainRef = useRef(Promise.resolve());
  const justPastedRef = useRef(false);
  const toastTimerRef = useRef(null);
  const toolsRef = useRef(null);

  const saveSession = (token, userObj) => {
    setAuthToken(token);
    setCurrentUser(userObj);
    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(USER_KEY, JSON.stringify(userObj));
    } catch {}
  };

  const clearSession = (message = "") => {
    setAuthToken("");
    setCurrentUser(null);
    setAdminsList([]);
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
      localStorage.removeItem("paramount_admin_authenticated");
      localStorage.removeItem("paramount_admin_pin");
    } catch {}
    if (message) setLoginError(message);
  };

  const showToast = (message, type = "success") => {
    setToast({ message, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3500);
  };

  // Close tools dropdown on outside click
  useEffect(() => {
    if (!toolsOpen) return;
    const onDown = (e) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target)) {
        setToolsOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [toolsOpen]);

  // Verify JWT session + load live cloud overrides on mount
  useEffect(() => {
    if (!authToken) return;
    let cancelled = false;

    const loadSessionAndCloud = async () => {
      try {
        const authRes = await fetch("/api/auth", {
          headers: { Authorization: `Bearer ${authToken}` },
          cache: "no-store",
        });
        if (cancelled) return;

        if (authRes.status === 401) {
          clearSession("Your session expired. Please sign in again.");
          return;
        }

        if (authRes.ok) {
          const authData = await authRes.json();
          if (cancelled) return;
          if (authData.user) {
            setCurrentUser(authData.user);
            try {
              localStorage.setItem(USER_KEY, JSON.stringify(authData.user));
            } catch {}
          }
          setCanManageUsers(Boolean(authData.canManageUsers));
          setJwtSecretConfigured(authData.jwtSecretConfigured !== false);
          if (Array.isArray(authData.admins)) {
            setAdminsList(authData.admins);
          }
        }
      } catch {}

      try {
        const res = await fetch("/api/images", { cache: "no-store" });
        if (!res.ok) {
          cloudConfiguredRef.current = false;
          if (!cancelled) setCloudStatus("unconfigured");
          return;
        }
        const data = await res.json();
        if (cancelled) return;

        if (data.configured) {
          cloudConfiguredRef.current = true;
          setCloudBackend(data.backend || "Cloud Sync");
          setCloudStatus("ready");
          if (data.images && Object.keys(data.images).length > 0) {
            setOverrides((prev) => {
              const merged = { ...prev, ...data.images };
              try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
              } catch {}
              return merged;
            });
          }
        } else {
          cloudConfiguredRef.current = false;
          setCloudStatus("unconfigured");
        }
      } catch {
        cloudConfiguredRef.current = false;
        if (!cancelled) setCloudStatus("unconfigured");
      }
    };

    loadSessionAndCloud();
    return () => {
      cancelled = true;
    };
  }, [authToken]);

  const pushUpdatesToCloud = (
    updates,
    { replaceAll = false, notifySuccess = false, forceAttempt = false } = {}
  ) => {
    writeChainRef.current = writeChainRef.current.then(async () => {
      if (cloudConfiguredRef.current === false && !forceAttempt) return;
      if (!authToken) return;
      setCloudStatus("saving");
      try {
        const res = await fetch("/api/images", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify(replaceAll ? { images: updates } : { updates }),
        });

        if (res.status === 401) {
          setCloudStatus("error");
          clearSession("Session expired. Please sign in again.");
          return;
        }

        const data = await res.json().catch(() => ({}));
        if (res.status === 503 || data.configured === false) {
          cloudConfiguredRef.current = false;
          setCloudStatus("unconfigured");
          if (notifySuccess) setSetupModalOpen(true);
          return;
        }
        if (!res.ok) {
          setCloudStatus("error");
          showToast(data.error || "Failed to save changes online.", "error");
          return;
        }

        cloudConfiguredRef.current = true;
        if (data.backend) setCloudBackend(data.backend);
        setCloudStatus("synced");
        window.dispatchEvent(new Event("paramount_images_updated"));
        if (notifySuccess) {
          showToast("All changes saved online.", "success");
        }
      } catch {
        setCloudStatus("error");
        showToast("Network error while saving online.", "error");
      }
    });
    return writeChainRef.current;
  };

  const scheduleCloudSync = (updatesObj, immediate = false) => {
    Object.assign(pendingUpdatesRef.current, updatesObj);
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);

    syncTimerRef.current = setTimeout(() => {
      const batch = { ...pendingUpdatesRef.current };
      pendingUpdatesRef.current = {};
      if (Object.keys(batch).length > 0) {
        pushUpdatesToCloud(batch);
      }
    }, immediate ? 60 : 450);
  };

  const applyLocalOverrides = (updatesObj, immediate = false) => {
    setOverrides((prev) => {
      const next = { ...prev, ...updatesObj };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        window.dispatchEvent(new Event("paramount_images_updated"));
      } catch {}
      return next;
    });
    scheduleCloudSync(updatesObj, immediate);
  };

  // JWT Sign In
  const handleLogin = async (e) => {
    e.preventDefault();
    const username = loginUsername.trim();
    const password = loginPassword;
    if (!username || !password) {
      setLoginError("Enter your username and password.");
      return;
    }

    setLoginChecking(true);
    setLoginError("");
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "login", username, password }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) {
        setLoginError(data.error || "Invalid username or password.");
        return;
      }

      saveSession(data.token, data.user);
      setCanManageUsers(Boolean(data.canManageUsers));
      setJwtSecretConfigured(data.jwtSecretConfigured !== false);
      if (Array.isArray(data.admins)) setAdminsList(data.admins);
      setLoginPassword("");
    } catch {
      setLoginError("Unable to reach authentication service.");
    } finally {
      setLoginChecking(false);
    }
  };

  const handleLogout = () => {
    clearSession("");
  };

  const handleCreateAdmin = async (e) => {
    e.preventDefault();
    const username = newAdminUser.trim();
    const password = newAdminPass;
    if (!username || password.length < 8) {
      showToast("Username and password (min 8 chars) are required.", "error");
      return;
    }

    setAccountBusy(true);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ action: "create_admin", username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setAccountModalOpen(false);
        clearSession("Session expired. Please sign in again.");
        return;
      }
      if (!res.ok) {
        showToast(data.error || "Could not create admin account.", "error");
        return;
      }
      if (Array.isArray(data.admins)) setAdminsList(data.admins);
      if (currentUser?.isDefaultCreds) {
        setCurrentUser((prev) => (prev ? { ...prev, isDefaultCreds: false } : prev));
      }
      setNewAdminUser("");
      setNewAdminPass("");
      showToast(`Created admin "${username}".`, "success");
    } catch {
      showToast("Network error while creating admin.", "error");
    } finally {
      setAccountBusy(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (newPassInput.length < 8) {
      showToast("New password must be at least 8 characters.", "error");
      return;
    }

    setAccountBusy(true);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          action: "change_password",
          currentPassword: currentPassInput,
          newPassword: newPassInput,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 && !currentPassInput) {
        setAccountModalOpen(false);
        clearSession("Session expired. Please sign in again.");
        return;
      }
      if (!res.ok) {
        showToast(data.error || "Could not update password.", "error");
        return;
      }
      if (data.token && data.user) {
        saveSession(data.token, data.user);
      }
      if (Array.isArray(data.admins)) setAdminsList(data.admins);
      setCurrentPassInput("");
      setNewPassInput("");
      showToast("Password updated.", "success");
    } catch {
      showToast("Network error while updating password.", "error");
    } finally {
      setAccountBusy(false);
    }
  };

  const handleDeleteAdmin = async (username) => {
    setAccountBusy(true);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ action: "delete_admin", username }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "Could not remove admin.", "error");
        return;
      }
      if (Array.isArray(data.admins)) setAdminsList(data.admins);
      showToast(`Removed "${username}".`, "info");
    } catch {
      showToast("Network error while removing admin.", "error");
    } finally {
      setAccountBusy(false);
    }
  };

  // Field update handlers
  const handleImageChange = (key, rawUrl, immediate = false) => {
    const url = cleanImageUrl(rawUrl);
    const shouldPushNow = immediate || justPastedRef.current;
    justPastedRef.current = false;

    applyLocalOverrides({ [key]: url }, shouldPushNow);
    setImageStatus((prev) => ({
      ...prev,
      [key]: url ? "idle" : "empty",
    }));
  };

  const handleNameChange = (itemId, value) => {
    applyLocalOverrides({ [`${itemId}__name`]: value }, false);
  };

  const handlePriceChange = (itemId, rawValue) => {
    if (rawValue === "") {
      applyLocalOverrides({ [`${itemId}__price`]: "" }, false);
      return;
    }
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    applyLocalOverrides({ [`${itemId}__price`]: String(parsed) }, false);
  };

  const handlePriceRangeChange = (itemId, value) => {
    applyLocalOverrides({ [`${itemId}__priceRange`]: value }, false);
  };

  const handleResetItem = (item) => {
    const resetUpdates = {
      [item.id]: item.image || "",
      [`${item.id}_2`]: item.image2 || "",
      [`${item.id}__name`]: item.name,
      [`${item.id}__price`]: item.price ?? "",
      [`${item.id}__priceRange`]: item.priceRange || "",
    };
    applyLocalOverrides(resetUpdates, true);
    showToast(`Reset "${item.name}" to default.`, "info");
  };

  // File upload compression -> base64
  const handleFileUpload = (key, file) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      showToast("Please choose an image file.", "error");
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const maxDim = 800;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d").drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        handleImageChange(key, dataUrl, true);
        showToast("Image uploaded.", "success");
      };
      img.onerror = () => showToast("Could not read image file.", "error");
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  };

  const handlePasteFromClipboard = async (key) => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        handleImageChange(key, text, true);
        showToast("Image URL pasted.", "success");
      }
    } catch {
      showToast("Clipboard access blocked. Paste directly into the URL field.", "error");
    }
  };

  const handleSaveAll = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
      window.dispatchEvent(new Event("paramount_images_updated"));
      if (cloudConfiguredRef.current !== false) {
        pushUpdatesToCloud(overrides, {
          replaceAll: true,
          notifySuccess: true,
          forceAttempt: true,
        });
      } else {
        showToast("Saved locally. Connect Live Sync to publish to other devices.", "info");
      }
    } catch {
      showToast("Failed to save changes.", "error");
    }
  };

  const handleDownloadCode = () => {
    const code = buildMenuDataSource(MENU_ITEMS, CATEGORIES, overrides);
    const blob = new Blob([code], { type: "text/javascript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "menuData.js";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setToolsOpen(false);
    showToast("Downloaded menuData.js.", "success");
  };

  const handleExportJSON = () => {
    const blob = new Blob([JSON.stringify(overrides, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "paramount_menu_backup.json";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setToolsOpen(false);
    showToast("Exported backup JSON.", "success");
  };

  const handleImportJSON = () => {
    try {
      const parsed = JSON.parse(jsonInput);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("Invalid format");
      }
      applyLocalOverrides(parsed, true);
      setJsonModalOpen(false);
      setJsonInput("");
      showToast("Imported backup.", "success");
    } catch {
      showToast("Invalid JSON object.", "error");
    }
  };

  // Merge all items cleanly for display and counting
  const mergedItems = useMemo(() => {
    return MENU_ITEMS.map((item) => {
      const merged = applyOverridesToItem(item, overrides);
      const isModified =
        merged.name !== item.name ||
        (merged.price ?? null) !== (item.price ?? null) ||
        (merged.priceRange || "") !== (item.priceRange || "") ||
        (merged.image || "") !== (item.image || "") ||
        (merged.image2 || "") !== (item.image2 || "");
      return { base: item, merged, isModified };
    });
  }, [overrides]);

  const counts = useMemo(() => {
    let withImage = 0;
    let dual = 0;
    mergedItems.forEach(({ merged }) => {
      const has1 = Boolean(merged.image?.trim());
      const has2 = Boolean(merged.image2?.trim());
      if (has1 || has2) withImage++;
      if (has1 && has2) dual++;
    });
    return {
      total: mergedItems.length,
      withImage,
      missing: mergedItems.length - withImage,
      dual,
    };
  }, [mergedItems]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return mergedItems.filter(({ base, merged }) => {
      if (selectedCategory !== "all" && base.category !== selectedCategory) {
        return false;
      }
      const has1 = Boolean(merged.image?.trim());
      const has2 = Boolean(merged.image2?.trim());
      const hasAny = has1 || has2;

      if (filterMode === "missing" && hasAny) return false;
      if (filterMode === "has_image" && !hasAny) return false;
      if (filterMode === "dual" && !(has1 && has2)) return false;

      if (q) {
        const match =
          merged.name.toLowerCase().includes(q) ||
          base.id.toLowerCase().includes(q) ||
          base.category.toLowerCase().includes(q) ||
          (merged.description || "").toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [mergedItems, selectedCategory, filterMode, searchQuery]);

  // Lock screen
  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-[#090B0F] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-[#111319] border border-white/10 rounded-2xl p-7 shadow-2xl">
          <div className="text-center mb-6">
            <img
              src="/logo.jpg"
              alt="Paramount Place"
              className="h-16 w-16 mx-auto object-cover rounded-xl border border-[#DFB76C]/30 mb-3"
            />
            <h1 className="text-lg font-bold tracking-wide text-white">
              Paramount Menu Admin
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              Sign in with your admin credentials
            </p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Username
              </label>
              <input
                type="text"
                autoComplete="username"
                value={loginUsername}
                onChange={(e) => setLoginUsername(e.target.value)}
                placeholder="Enter username"
                autoFocus
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#08090C] border border-white/15 focus:border-[#DFB76C] focus:outline-none text-white text-sm placeholder:text-slate-600 transition-colors"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Password
              </label>
              <input
                type="password"
                autoComplete="current-password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#08090C] border border-white/15 focus:border-[#DFB76C] focus:outline-none text-white text-sm placeholder:text-slate-600 transition-colors"
              />
              {loginError && (
                <p className="text-xs text-red-400 mt-2">{loginError}</p>
              )}
            </div>

            <button
              type="submit"
              disabled={loginChecking}
              className="w-full py-2.5 px-4 bg-[#DFB76C] hover:bg-[#E7C47E] disabled:opacity-60 text-black font-semibold text-xs uppercase tracking-wider rounded-xl transition-colors cursor-pointer"
            >
              {loginChecking ? "Signing in..." : "Sign in"}
            </button>

            <div className="text-center pt-1">
              <a
                href="/menu"
                className="text-xs text-slate-400 hover:text-[#DFB76C] transition-colors"
              >
                Back to menu
              </a>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const isCloudLive =
    cloudStatus === "ready" || cloudStatus === "synced" || cloudStatus === "saving";

  return (
    <div className="min-h-screen bg-[#090B0F] text-slate-100 flex flex-col">
      {/* Subtle Toast */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl shadow-xl border text-xs font-medium flex items-center gap-3 ${
            toast.type === "error"
              ? "bg-[#1F1215] border-red-500/40 text-red-200"
              : toast.type === "info"
              ? "bg-[#141A26] border-slate-600 text-slate-200"
              : "bg-[#0F1E17] border-emerald-500/40 text-emerald-200"
          }`}
        >
          <span>{toast.message}</span>
          <button
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white cursor-pointer"
            aria-label="Dismiss"
          >
            <CloseIcon className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Compact Sticky Header */}
      <header className="sticky top-0 z-40 bg-[#090B0F]/95 backdrop-blur-md border-b border-white/10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="/logo.jpg"
              alt="Paramount Place"
              className="h-9 w-9 object-cover rounded-lg border border-[#DFB76C]/30 shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <h1 className="font-bold text-white text-sm sm:text-base truncate">
                  Menu Admin
                </h1>
                {isCloudLive ? (
                  <span
                    title={cloudBackend}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[11px] font-medium"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    {cloudStatus === "saving" ? "Saving..." : "Live"}
                  </span>
                ) : cloudStatus === "unconfigured" ? (
                  <button
                    type="button"
                    onClick={() => setSetupModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 text-[11px] font-medium cursor-pointer transition-colors"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                    Local only
                  </button>
                ) : null}
              </div>
              <p className="text-[11px] text-slate-400 hidden sm:block truncate">
                Edit dish names, prices, and images
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSaveAll}
              className="px-3.5 py-2 bg-[#DFB76C] hover:bg-[#E7C47E] text-black font-semibold text-xs rounded-lg transition-colors cursor-pointer"
            >
              Save All
            </button>

            <button
              type="button"
              onClick={() => setAccountModalOpen(true)}
              className="px-3 py-2 bg-[#161922] hover:bg-[#1E222E] border border-white/10 text-slate-200 font-medium text-xs rounded-lg transition-colors cursor-pointer inline-flex items-center gap-2"
            >
              {currentUser?.isDefaultCreds && (
                <span
                  className="w-1.5 h-1.5 rounded-full bg-amber-400"
                  title="Setup custom admin credentials"
                />
              )}
              <span>Accounts</span>
            </button>

            <div className="relative" ref={toolsRef}>
              <button
                type="button"
                onClick={() => setToolsOpen((v) => !v)}
                className="px-3 py-2 bg-[#161922] hover:bg-[#1E222E] border border-white/10 text-slate-200 font-medium text-xs rounded-lg transition-colors cursor-pointer"
              >
                Backup
              </button>
              {toolsOpen && (
                <div className="absolute right-0 mt-2 w-48 bg-[#141720] border border-white/10 rounded-xl shadow-2xl py-1 z-50 text-xs">
                  <button
                    type="button"
                    onClick={handleExportJSON}
                    className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-white/5 cursor-pointer"
                  >
                    Export JSON backup
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setToolsOpen(false);
                      setJsonModalOpen(true);
                    }}
                    className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-white/5 cursor-pointer"
                  >
                    Import JSON backup
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadCode}
                    className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-white/5 cursor-pointer"
                  >
                    Download menuData.js
                  </button>
                  {cloudStatus === "unconfigured" && (
                    <button
                      type="button"
                      onClick={() => {
                        setToolsOpen(false);
                        setSetupModalOpen(true);
                      }}
                      className="w-full text-left px-3.5 py-2 text-[#DFB76C] hover:bg-white/5 border-t border-white/10 cursor-pointer"
                    >
                      Connect live cloud sync
                    </button>
                  )}
                </div>
              )}
            </div>

            <a
              href="/menu"
              target="_blank"
              rel="noreferrer"
              className="px-3 py-2 bg-[#161922] hover:bg-[#1E222E] border border-white/10 text-slate-200 font-medium text-xs rounded-lg transition-colors hidden sm:inline-flex items-center gap-1"
            >
              <span>View Menu</span>
              <span aria-hidden="true">&#8599;</span>
            </a>

            <button
              type="button"
              onClick={handleLogout}
              className="px-2.5 py-2 text-slate-400 hover:text-white text-xs font-medium rounded-lg hover:bg-white/5 transition-colors cursor-pointer"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      {/* Main Body */}
      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 flex-1 w-full space-y-5">
        {/* Search & Filter Toolbar */}
        <div className="bg-[#111319] border border-white/10 rounded-2xl p-4 space-y-3.5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="relative w-full md:w-80">
              <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
                <SearchIcon className="w-4 h-4" />
              </span>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by name, category, or ID..."
                className="w-full pl-9 pr-8 py-2 bg-[#08090C] border border-white/10 rounded-xl text-white text-xs sm:text-sm focus:border-[#DFB76C] focus:outline-none transition-colors placeholder:text-slate-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-400 hover:text-white cursor-pointer"
                  aria-label="Clear search"
                >
                  <CloseIcon className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center p-1 bg-[#08090C] border border-white/10 rounded-xl overflow-x-auto no-scrollbar">
              {[
                { key: "all", label: "All", count: counts.total },
                { key: "missing", label: "No Image", count: counts.missing },
                { key: "has_image", label: "With Image", count: counts.withImage },
                { key: "dual", label: "Dual", count: counts.dual },
              ].map((tab) => {
                const active = filterMode === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setFilterMode(tab.key)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? "bg-[#DFB76C] text-black font-semibold"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    {tab.label} <span className="opacity-70">({tab.count})</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Category Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
            {CATEGORIES.map((cat) => {
              const isSelected = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-colors border shrink-0 cursor-pointer ${
                    isSelected
                      ? "bg-[#DFB76C]/15 border-[#DFB76C]/60 text-[#DFB76C]"
                      : "bg-[#08090C] border-white/10 text-slate-400 hover:text-white hover:border-white/20"
                  }`}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>
        </div>

        {/* Result Count */}
        <div className="flex items-center justify-between text-xs text-slate-400 px-1">
          <span>
            {filteredItems.length} {filteredItems.length === 1 ? "item" : "items"}
            {selectedCategory !== "all" &&
              ` in ${CATEGORIES.find((c) => c.id === selectedCategory)?.name}`}
          </span>
          <a
            href="/menu"
            target="_blank"
            rel="noreferrer"
            className="sm:hidden text-[#DFB76C] hover:underline"
          >
            View Menu &#8599;
          </a>
        </div>

        {/* Item Cards Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredItems.map(({ base, merged, isModified }) => {
            const currentUrl1 = merged.image || "";
            const currentUrl2 = merged.image2 || "";
            const hasUrl1 = currentUrl1.trim().length > 0;
            const hasUrl2 = currentUrl2.trim().length > 0;
            const isDual = hasUrl1 && hasUrl2;
            const status1 = imageStatus[base.id];
            const status2 = imageStatus[`${base.id}_2`];
            const mentionsOr =
              /\bor\b|\/|\bwith\b/i.test(merged.name) ||
              /\bor\b/i.test(merged.description || "");
            const showDualField = expandedDual[base.id] || hasUrl2 || mentionsOr;

            return (
              <div
                key={base.id}
                className="bg-[#111319] border border-white/10 hover:border-white/20 rounded-2xl p-4 flex flex-col gap-4 transition-colors"
              >
                {/* Card Top Meta */}
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-slate-400 bg-[#08090C] border border-white/10 px-2 py-0.5 rounded">
                      {base.id}
                    </span>
                    <span className="uppercase tracking-wider font-medium text-[#DFB76C]/85">
                      {base.category}
                    </span>
                  </div>
                  {isModified && (
                    <button
                      type="button"
                      onClick={() => handleResetItem(base)}
                      className="text-slate-400 hover:text-white underline underline-offset-2 cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>

                {/* Preview + Name & Price Inputs */}
                <div className="flex items-start gap-3.5">
                  <div
                    className={`relative w-20 h-20 sm:w-24 sm:h-24 rounded-xl overflow-hidden shrink-0 border ${
                      hasUrl1 || hasUrl2
                        ? "border-[#DFB76C]/35"
                        : "border-white/10 bg-[#08090C]"
                    }`}
                  >
                    {isDual ? (
                      <div className="flex w-full h-full divide-x divide-[#DFB76C]/35">
                        <button
                          type="button"
                          onClick={() => setPreviewModalImg(currentUrl1)}
                          className="w-1/2 h-full overflow-hidden cursor-pointer"
                          title="Preview image 1"
                        >
                          <img
                            src={currentUrl1}
                            alt={`${merged.name} 1`}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setImageStatus((prev) => ({ ...prev, [base.id]: "error" }))
                            }
                            onLoad={() =>
                              setImageStatus((prev) => ({ ...prev, [base.id]: "loaded" }))
                            }
                            className="w-full h-full object-cover"
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewModalImg(currentUrl2)}
                          className="w-1/2 h-full overflow-hidden cursor-pointer"
                          title="Preview image 2"
                        >
                          <img
                            src={currentUrl2}
                            alt={`${merged.name} 2`}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setImageStatus((prev) => ({
                                ...prev,
                                [`${base.id}_2`]: "error",
                              }))
                            }
                            onLoad={() =>
                              setImageStatus((prev) => ({
                                ...prev,
                                [`${base.id}_2`]: "loaded",
                              }))
                            }
                            className="w-full h-full object-cover"
                          />
                        </button>
                      </div>
                    ) : hasUrl1 || hasUrl2 ? (
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewModalImg(hasUrl1 ? currentUrl1 : currentUrl2)
                        }
                        className="w-full h-full overflow-hidden cursor-pointer"
                        title="Preview image"
                      >
                        <img
                          src={hasUrl1 ? currentUrl1 : currentUrl2}
                          alt={merged.name}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setImageStatus((prev) => ({
                              ...prev,
                              [hasUrl1 ? base.id : `${base.id}_2`]: "error",
                            }))
                          }
                          onLoad={() =>
                            setImageStatus((prev) => ({
                              ...prev,
                              [hasUrl1 ? base.id : `${base.id}_2`]: "loaded",
                            }))
                          }
                          className="w-full h-full object-cover"
                        />
                      </button>
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-[10px] text-slate-600 text-center px-2">
                        No image
                      </div>
                    )}
                  </div>

                  {/* Name & Price Controls */}
                  <div className="flex-1 min-w-0 space-y-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-400 mb-1">
                        Name
                      </label>
                      <input
                        type="text"
                        value={merged.name}
                        onChange={(e) => handleNameChange(base.id, e.target.value)}
                        className="w-full px-3 py-1.5 bg-[#08090C] border border-white/10 rounded-lg text-white text-xs sm:text-sm font-medium focus:border-[#DFB76C] focus:outline-none transition-colors"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">
                          Price (₦)
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="100"
                          value={
                            merged.price === null || merged.price === undefined
                              ? ""
                              : merged.price
                          }
                          onChange={(e) => handlePriceChange(base.id, e.target.value)}
                          placeholder="Unset"
                          className="w-full px-3 py-1.5 bg-[#08090C] border border-white/10 rounded-lg text-[#DFB76C] text-xs font-mono font-semibold focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600 transition-colors"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">
                          Range text (optional)
                        </label>
                        <input
                          type="text"
                          value={merged.priceRange || ""}
                          onChange={(e) =>
                            handlePriceRangeChange(base.id, e.target.value)
                          }
                          placeholder="e.g. ₦9,000 – ₦12,000"
                          className="w-full px-3 py-1.5 bg-[#08090C] border border-white/10 rounded-lg text-slate-200 text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600 transition-colors"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Image Controls */}
                <div className="space-y-2.5 pt-3 border-t border-white/10">
                  <div>
                    <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                      <span>{showDualField ? "Image 1" : "Image URL"}</span>
                      {status1 === "error" && (
                        <span className="text-red-400">Could not load URL</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={currentUrl1}
                        onPaste={() => {
                          justPastedRef.current = true;
                        }}
                        onChange={(e) => handleImageChange(base.id, e.target.value)}
                        placeholder="https://..."
                        className="flex-1 min-w-0 px-3 py-1.5 bg-[#08090C] border border-white/10 rounded-lg text-slate-200 text-xs font-mono focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600 transition-colors"
                      />
                      <label className="px-2.5 py-1.5 bg-[#191C26] hover:bg-[#222634] border border-white/10 text-slate-200 rounded-lg text-[11px] font-medium cursor-pointer shrink-0 transition-colors">
                        Upload
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleFileUpload(base.id, file);
                            e.target.value = "";
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => handlePasteFromClipboard(base.id)}
                        className="px-2.5 py-1.5 bg-[#191C26] hover:bg-[#222634] border border-white/10 text-slate-200 rounded-lg text-[11px] font-medium cursor-pointer shrink-0 transition-colors"
                      >
                        Paste
                      </button>
                      {hasUrl1 && (
                        <button
                          type="button"
                          onClick={() => handleImageChange(base.id, "", true)}
                          title="Clear image"
                          className="p-1.5 text-slate-500 hover:text-red-400 rounded-lg hover:bg-red-500/10 transition-colors shrink-0 cursor-pointer"
                          aria-label="Clear image 1"
                        >
                          <CloseIcon className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {showDualField ? (
                    <div>
                      <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                        <span>Image 2 (split view)</span>
                        {status2 === "error" && (
                          <span className="text-red-400">Could not load URL</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={currentUrl2}
                          onPaste={() => {
                            justPastedRef.current = true;
                          }}
                          onChange={(e) =>
                            handleImageChange(`${base.id}_2`, e.target.value)
                          }
                          placeholder="Second option image URL..."
                          className="flex-1 min-w-0 px-3 py-1.5 bg-[#08090C] border border-white/10 rounded-lg text-slate-200 text-xs font-mono focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600 transition-colors"
                        />
                        <label className="px-2.5 py-1.5 bg-[#191C26] hover:bg-[#222634] border border-white/10 text-slate-200 rounded-lg text-[11px] font-medium cursor-pointer shrink-0 transition-colors">
                          Upload
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleFileUpload(`${base.id}_2`, file);
                              e.target.value = "";
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => handlePasteFromClipboard(`${base.id}_2`)}
                          className="px-2.5 py-1.5 bg-[#191C26] hover:bg-[#222634] border border-white/10 text-slate-200 rounded-lg text-[11px] font-medium cursor-pointer shrink-0 transition-colors"
                        >
                          Paste
                        </button>
                        {hasUrl2 && (
                          <button
                            type="button"
                            onClick={() => handleImageChange(`${base.id}_2`, "", true)}
                            title="Clear second image"
                            className="p-1.5 text-slate-500 hover:text-red-400 rounded-lg hover:bg-red-500/10 transition-colors shrink-0 cursor-pointer"
                            aria-label="Clear image 2"
                          >
                            <CloseIcon className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedDual((prev) => ({ ...prev, [base.id]: true }))
                      }
                      className="text-[11px] font-medium text-slate-400 hover:text-[#DFB76C] transition-colors cursor-pointer"
                    >
                      + Add second image
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Empty Search State */}
        {filteredItems.length === 0 && (
          <div className="text-center py-14 bg-[#111319] border border-white/10 rounded-2xl p-6">
            <p className="text-sm font-medium text-white">No matching menu items</p>
            <p className="text-xs text-slate-400 mt-1">
              Clear your search or switch filters to see all items.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setSelectedCategory("all");
                setFilterMode("all");
              }}
              className="mt-4 px-4 py-2 bg-[#DFB76C] text-black font-semibold text-xs rounded-lg hover:bg-[#E7C47E] cursor-pointer"
            >
              Reset Filters
            </button>
          </div>
        )}
      </main>

      {/* Preview Lightbox */}
      {previewModalImg && (
        <div
          onClick={() => setPreviewModalImg(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4 cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-2xl w-full bg-[#111319] border border-white/15 rounded-2xl p-3 shadow-2xl cursor-default"
          >
            <button
              type="button"
              onClick={() => setPreviewModalImg(null)}
              className="absolute top-4 right-4 z-10 w-8 h-8 rounded-full bg-black/80 text-white flex items-center justify-center hover:bg-black cursor-pointer"
              aria-label="Close preview"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
            <img
              src={previewModalImg}
              alt="Preview"
              referrerPolicy="no-referrer"
              className="w-full max-h-[80vh] object-contain rounded-xl bg-black"
            />
          </div>
        </div>
      )}

      {/* Import JSON Modal */}
      {jsonModalOpen && (
        <div
          onClick={() => setJsonModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-[#111319] border border-white/15 rounded-2xl p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-white">Import JSON Backup</h3>
              <button
                type="button"
                onClick={() => setJsonModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>
            <textarea
              rows={8}
              value={jsonInput}
              onChange={(e) => setJsonInput(e.target.value)}
              placeholder='{ "bf-1": "https://...", "bf-1__price": "8500" }'
              className="w-full px-3 py-2 bg-[#08090C] border border-white/15 rounded-xl text-white text-xs font-mono focus:border-[#DFB76C] focus:outline-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setJsonModalOpen(false)}
                className="px-4 py-2 text-slate-400 hover:text-white text-xs font-medium rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleImportJSON}
                className="px-4 py-2 bg-[#DFB76C] hover:bg-[#E7C47E] text-black text-xs font-semibold rounded-lg cursor-pointer"
              >
                Import
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Cloud Sync Setup Modal */}
      {setupModalOpen && (
        <div
          onClick={() => setSetupModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-[#111319] border border-white/15 rounded-2xl p-6 shadow-2xl space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-white">
                Connect Live Cloud Sync
              </h3>
              <button
                type="button"
                onClick={() => setSetupModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-300 leading-relaxed">
              Connect a storage store in Vercel once so edits to dish names, prices, and images publish to all devices immediately:
            </p>
            <div className="p-3.5 rounded-xl bg-[#08090C] border border-white/10 space-y-1.5">
              <p className="font-semibold text-[#DFB76C]">Option A: Vercel Upstash Redis</p>
              <ol className="list-decimal list-inside text-slate-300 space-y-1">
                <li>Open your project in Vercel Dashboard &rarr; Storage.</li>
                <li>Create and connect an Upstash Redis database, then redeploy once.</li>
              </ol>
            </div>
            <div className="p-3.5 rounded-xl bg-[#08090C] border border-white/10 space-y-1.5">
              <p className="font-semibold text-[#DFB76C]">Option B: GitHub Token</p>
              <ol className="list-decimal list-inside text-slate-300 space-y-1">
                <li>Create a GitHub token with Contents Read &amp; Write on Moniye-lang/Paramount-intro2.</li>
                <li>Add it as <code className="text-white">GITHUB_TOKEN</code> in Vercel Environment Variables and redeploy.</li>
              </ol>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setSetupModalOpen(false)}
                className="px-4 py-2 bg-[#DFB76C] hover:bg-[#E7C47E] text-black text-xs font-semibold rounded-lg cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Credentials & Accounts Modal */}
      {accountModalOpen && (
        <div
          onClick={() => setAccountModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-[#111319] border border-white/15 rounded-2xl p-6 shadow-2xl space-y-5 text-xs"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base text-white">
                  Admin Credentials
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Signed in as{" "}
                  <span className="text-slate-200 font-medium">
                    {currentUser?.username || "admin"}
                  </span>{" "}
                  (JWT session active)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAccountModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
                aria-label="Close accounts modal"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            {currentUser?.isDefaultCreds && (
              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 leading-relaxed">
                You are signed in with temporary default credentials. Create a custom admin account or update your password below to disable the default login.
              </div>
            )}

            {!jwtSecretConfigured && (
              <div className="p-3.5 rounded-xl bg-[#08090C] border border-white/10 text-slate-300 leading-relaxed">
                For production hardening, add a random{" "}
                <code className="text-white">JWT_SECRET</code> in Vercel Environment Variables and redeploy.
              </div>
            )}

            {canManageUsers ? (
              <>
                {/* Create New Admin */}
                <form
                  onSubmit={handleCreateAdmin}
                  className="p-4 rounded-xl bg-[#08090C] border border-white/10 space-y-3"
                >
                  <p className="font-semibold text-white">Create Admin Account</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={newAdminUser}
                      onChange={(e) => setNewAdminUser(e.target.value)}
                      placeholder="Username (min 3 chars)"
                      className="px-3 py-2 bg-[#111319] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                    />
                    <input
                      type="password"
                      value={newAdminPass}
                      onChange={(e) => setNewAdminPass(e.target.value)}
                      placeholder="Password (min 8 chars)"
                      className="px-3 py-2 bg-[#111319] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={accountBusy}
                      className="px-3.5 py-1.5 bg-[#DFB76C] hover:bg-[#E7C47E] disabled:opacity-60 text-black font-semibold rounded-lg cursor-pointer transition-colors"
                    >
                      Create Admin
                    </button>
                  </div>
                </form>

                {/* Change Current Password */}
                <form
                  onSubmit={handleChangePassword}
                  className="p-4 rounded-xl bg-[#08090C] border border-white/10 space-y-3"
                >
                  <p className="font-semibold text-white">
                    Change Password ({currentUser?.username || "admin"})
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="password"
                      value={currentPassInput}
                      onChange={(e) => setCurrentPassInput(e.target.value)}
                      placeholder="Current password"
                      className="px-3 py-2 bg-[#111319] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                    />
                    <input
                      type="password"
                      value={newPassInput}
                      onChange={(e) => setNewPassInput(e.target.value)}
                      placeholder="New password (min 8 chars)"
                      className="px-3 py-2 bg-[#111319] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={accountBusy}
                      className="px-3.5 py-1.5 bg-[#191C26] hover:bg-[#222634] disabled:opacity-60 border border-white/10 text-slate-200 font-medium rounded-lg cursor-pointer transition-colors"
                    >
                      Update Password
                    </button>
                  </div>
                </form>

                {/* Saved Admin Accounts */}
                <div className="p-4 rounded-xl bg-[#08090C] border border-white/10 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <p className="font-semibold text-white">Saved Admins</p>
                    <span className="text-[11px] text-slate-500">
                      {adminsList.length} total
                    </span>
                  </div>
                  {adminsList.length === 0 ? (
                    <p className="text-slate-400">
                      No custom admin accounts saved yet. Create one above to replace the bootstrap login.
                    </p>
                  ) : (
                    <div className="divide-y divide-white/5">
                      {adminsList.map((admin) => {
                        const isSelf =
                          admin.username.toLowerCase() ===
                          (currentUser?.username || "").toLowerCase();
                        return (
                          <div
                            key={admin.username}
                            className="py-2 flex items-center justify-between gap-3"
                          >
                            <div>
                              <span className="text-slate-200 font-medium">
                                {admin.username}
                              </span>
                              {isSelf && (
                                <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-slate-400">
                                  you
                                </span>
                              )}
                            </div>
                            {!isSelf && adminsList.length > 1 && (
                              <button
                                type="button"
                                disabled={accountBusy}
                                onClick={() => handleDeleteAdmin(admin.username)}
                                className="text-[11px] text-slate-400 hover:text-red-400 transition-colors cursor-pointer"
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="p-4 rounded-xl bg-[#08090C] border border-white/10 space-y-2 leading-relaxed text-slate-300">
                <p className="font-semibold text-[#DFB76C]">
                  Storage Required for In-App Admin Accounts
                </p>
                <p>
                  To create and manage multiple admin accounts directly in the browser, connect Upstash Redis in Vercel Storage (so password hashes stay private outside your git repository).
                </p>
                <p className="text-slate-400">
                  Alternatively, set <code className="text-white">ADMIN_USERNAME</code>,{" "}
                  <code className="text-white">ADMIN_PASSWORD</code>, and{" "}
                  <code className="text-white">JWT_SECRET</code> in Vercel Environment Variables.
                </p>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setAccountModalOpen(false)}
                className="px-4 py-2 bg-[#161922] hover:bg-[#1E222E] border border-white/10 text-slate-200 text-xs font-medium rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
