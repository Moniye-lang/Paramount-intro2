import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { SearchIcon, CloseIcon } from "./Icons";
import {
  cleanImageUrl,
  slugifyCategoryId,
  createDishId,
} from "../utils/menuOverrides";

const PENDING_OPS_KEY = "paramount_pending_ops_v2";
const NOTIFY_KEY = "paramount_admin_notify";
const TOKEN_KEY = "paramount_admin_jwt";
const USER_KEY = "paramount_admin_user";

function loadPendingOpsMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_OPS_KEY) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function applyOpToState(prevCats, prevDishes, op) {
  let cats = prevCats;
  let dishes = prevDishes;
  if (!op || typeof op !== "object") return { cats, dishes };

  if (op.action === "upsert_dish" && op.dish?.id) {
    const exists = dishes.some((d) => d.id === op.dish.id);
    dishes = exists
      ? dishes.map((d) => (d.id === op.dish.id ? { ...d, ...op.dish } : d))
      : [...dishes, op.dish];
  } else if (op.action === "patch_dish" && op.id && op.fields) {
    dishes = dishes.map((d) => (d.id === op.id ? { ...d, ...op.fields } : d));
  } else if (op.action === "upsert_category" && op.category?.id) {
    const exists = cats.some((c) => c.id === op.category.id);
    cats = exists
      ? cats.map((c) => (c.id === op.category.id ? { ...c, ...op.category } : c))
      : [...cats, op.category];
  } else if (op.action === "patch_category" && op.id && op.fields) {
    cats = cats.map((c) => (c.id === op.id ? { ...c, ...op.fields } : c));
  } else if (op.action === "reorder_categories" && Array.isArray(op.orderedIds)) {
    const orderMap = new Map(op.orderedIds.map((id, idx) => [id, idx]));
    cats = cats.map((c) =>
      orderMap.has(c.id) ? { ...c, order: orderMap.get(c.id) } : c
    );
  }
  return { cats, dishes };
}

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

  const [newAdminUser, setNewAdminUser] = useState("");
  const [newAdminPass, setNewAdminPass] = useState("");
  const [currentPassInput, setCurrentPassInput] = useState("");
  const [newPassInput, setNewPassInput] = useState("");
  const [accountBusy, setAccountBusy] = useState(false);

  // Direct MongoDB collections state
  const [dbCategories, setDbCategories] = useState([]);
  const [dbDishes, setDbDishes] = useState([]);
  const [initialLoading, setInitialLoading] = useState(false);

  const [imageStatus, setImageStatus] = useState({});
  const [expandedDual, setExpandedDual] = useState({});
  const [searchQuery, setSearchQuery] = useState("");
  const [mainGroup, setMainGroup] = useState("all"); // "all" | "dishes" | "drinks"
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [filterMode, setFilterMode] = useState("all"); // "all" | "missing" | "has_image" | "dual" | "removed"

  const [toast, setToast] = useState(null);
  const [previewModalImg, setPreviewModalImg] = useState(null);
  const [jsonModalOpen, setJsonModalOpen] = useState(false);
  const [jsonInput, setJsonInput] = useState("");
  const [setupModalOpen, setSetupModalOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  // Dish & Category modals
  const [addDishModalOpen, setAddDishModalOpen] = useState(false);
  const [newDishName, setNewDishName] = useState("");
  const [newDishCategory, setNewDishCategory] = useState("");
  const [newDishPrice, setNewDishPrice] = useState("");
  const [newDishPriceRange, setNewDishPriceRange] = useState("");
  const [newDishDesc, setNewDishDesc] = useState("");
  const [newDishTime, setNewDishTime] = useState("");
  const [newDishImage, setNewDishImage] = useState("");
  const [confirmDeleteDishId, setConfirmDeleteDishId] = useState(null);

  const [categoriesModalOpen, setCategoriesModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [newCatNote, setNewCatNote] = useState("");
  const [newCatGroup, setNewCatGroup] = useState("dishes");
  const [confirmDeleteCatId, setConfirmDeleteCatId] = useState(null);
  const [draggedCatId, setDraggedCatId] = useState(null);
  const [dragOverCatId, setDragOverCatId] = useState(null);

  const [cloudStatus, setCloudStatus] = useState("checking"); // "checking" | "ready" | "unconfigured" | "saving" | "synced" | "error"
  const [cloudBackend, setCloudBackend] = useState("MongoDB");
  const [lastSavedAt, setLastSavedAt] = useState("");
  const [saveError, setSaveError] = useState("");
  const [notifyEnabled, setNotifyEnabled] = useState(() => {
    try {
      return (
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "granted" &&
        localStorage.getItem(NOTIFY_KEY) !== "off"
      );
    } catch {
      return false;
    }
  });
  const [unsavedCount, setUnsavedCount] = useState(
    () => Object.keys(loadPendingOpsMap()).length
  );

  // Durable pending ops map keyed by opKey (e.g. "dish:bf-1", "cat:soup", "reorder")
  const pendingOpsRef = useRef(loadPendingOpsMap());
  const syncTimerRef = useRef(null);
  const retryTimerRef = useRef(null);
  const retryAttemptRef = useRef(0);
  const writeChainRef = useRef(Promise.resolve());
  const flushRef = useRef(null);
  const justPastedRef = useRef(false);
  const toastTimerRef = useRef(null);
  const toolsRef = useRef(null);

  const saveSession = (token, userObj) => {
    setAuthToken(token);
    setCurrentUser(userObj);
    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(USER_KEY, JSON.stringify(userObj));
    } catch {
      // Ignore storage quota errors
    }
  };

  const clearSession = (message = "") => {
    setAuthToken("");
    setCurrentUser(null);
    setAdminsList([]);
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    } catch {
      // Ignore storage errors
    }
    if (message) setLoginError(message);
  };

  const showToast = useCallback((message, type = "success") => {
    setToast({ message, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3500);
  }, []);

  const sendBrowserNotification = useCallback(
    (title, body, tag = "paramount-admin") => {
      try {
        if (
          !notifyEnabled ||
          typeof window === "undefined" ||
          !("Notification" in window) ||
          Notification.permission !== "granted"
        ) {
          return;
        }
        new Notification(title, { body, icon: "/logo.jpg", tag });
      } catch {
        // Ignore notification errors
      }
    },
    [notifyEnabled]
  );

  const persistPendingOps = useCallback((nextMap) => {
    pendingOpsRef.current = nextMap;
    const count = Object.keys(nextMap).length;
    setUnsavedCount(count);
    try {
      if (count > 0) {
        localStorage.setItem(PENDING_OPS_KEY, JSON.stringify(nextMap));
      } else {
        localStorage.removeItem(PENDING_OPS_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const handleToggleNotifications = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      showToast("Browser notifications are not supported on this device.", "error");
      return;
    }
    if (notifyEnabled) {
      setNotifyEnabled(false);
      try {
        localStorage.setItem(NOTIFY_KEY, "off");
      } catch {
        // Ignore storage errors
      }
      showToast("Browser alerts muted.", "info");
      return;
    }
    if (Notification.permission === "denied") {
      showToast("Notifications are blocked in your browser site settings.", "error");
      return;
    }
    const perm =
      Notification.permission === "granted"
        ? "granted"
        : await Notification.requestPermission();
    if (perm === "granted") {
      setNotifyEnabled(true);
      try {
        localStorage.setItem(NOTIFY_KEY, "on");
      } catch {
        // Ignore storage errors
      }
      showToast("Browser save alerts enabled.", "success");
      try {
        new Notification("Paramount Admin", {
          body: "Save & database alerts are now enabled.",
          icon: "/logo.jpg",
          tag: "paramount-admin-enabled",
        });
      } catch {
        // Ignore notification errors
      }
    } else {
      showToast("Notification permission was not granted.", "info");
    }
  };

  // Close Backup dropdown on outside click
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

  // Verify JWT session + load complete menu directly from MongoDB on mount
  useEffect(() => {
    if (!authToken) return;
    let cancelled = false;
    setInitialLoading(true);

    const loadSessionAndMenu = async () => {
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
            } catch {
              // Ignore storage errors
            }
          }
          setCanManageUsers(Boolean(authData.canManageUsers));
          setJwtSecretConfigured(authData.jwtSecretConfigured !== false);
          if (Array.isArray(authData.admins)) setAdminsList(authData.admins);
        }
      } catch {
        // Ignore transient auth check error
      }

      try {
        const res = await fetch("/api/images?fresh=1", { cache: "no-store" });
        if (!res.ok) {
          if (!cancelled) setCloudStatus("error");
          return;
        }
        const data = await res.json();
        if (cancelled) return;

        if (data.configured && Array.isArray(data.categories) && Array.isArray(data.dishes)) {
          setCloudBackend(data.backend || "MongoDB");
          setCloudStatus("ready");

          // Start from authoritative MongoDB state, then overlay any unsaved pending ops
          let cats = data.categories;
          let dishes = data.dishes;
          for (const op of Object.values(pendingOpsRef.current || {})) {
            const next = applyOpToState(cats, dishes, op);
            cats = next.cats;
            dishes = next.dishes;
          }
          setDbCategories(cats);
          setDbDishes(dishes);
        } else {
          setCloudStatus("unconfigured");
        }
      } catch {
        if (!cancelled) setCloudStatus("error");
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    };

    loadSessionAndMenu();
    return () => {
      cancelled = true;
    };
  }, [authToken]);

  // Flush queued operations to MongoDB (mirrored to both primary and backup)
  const flushPendingOps = useCallback(
    ({ notifySuccess = false } = {}) => {
      writeChainRef.current = writeChainRef.current.then(async () => {
        if (!authToken) return;
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }

        const snapshot = { ...pendingOpsRef.current };
        const entries = Object.entries(snapshot);
        if (entries.length === 0) {
          if (notifySuccess) showToast("All changes are already saved in MongoDB.", "success");
          return;
        }

        setCloudStatus("saving");
        setSaveError("");

        const handleFailure = (message) => {
          setCloudStatus("error");
          setSaveError(message);
          showToast(message, "error");
          sendBrowserNotification("Paramount Admin — Save Failed", message, "paramount-save-error");

          const delays = [3000, 8000, 15000];
          if (retryAttemptRef.current < delays.length) {
            const delay = delays[retryAttemptRef.current++];
            retryTimerRef.current = setTimeout(() => {
              if (Object.keys(pendingOpsRef.current).length > 0) {
                flushRef.current?.();
              }
            }, delay);
          }
        };

        try {
          const MAX_CHUNK_BYTES = 1_500_000;
          const chunks = [];
          const sentEntries = [];
          const skippedKeys = [];
          let currentChunk = [];
          let currentBytes = 20;

          for (const [opKey, op] of entries) {
            const opJson = JSON.stringify(op);
            if (opJson.length > 3_500_000) {
              skippedKeys.push(opKey);
              showToast("Skipped an oversized image (>3.5MB). Use an image URL instead.", "error");
              continue;
            }
            if (currentBytes + opJson.length > MAX_CHUNK_BYTES && currentChunk.length > 0) {
              chunks.push(currentChunk);
              currentChunk = [];
              currentBytes = 20;
            }
            currentChunk.push(op);
            sentEntries.push([opKey, opJson]);
            currentBytes += opJson.length;
          }
          if (currentChunk.length > 0) chunks.push(currentChunk);

          if (chunks.length === 0) {
            if (skippedKeys.length > 0) {
              setCloudStatus("error");
              setSaveError(`Skipped ${skippedKeys.length} oversized image(s) (>3.5MB).`);
            } else {
              setCloudStatus("synced");
            }
            return;
          }

          let lastData = {};
          for (const opsChunk of chunks) {
            const res = await fetch("/api/images", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${authToken}`,
              },
              body: JSON.stringify({ ops: opsChunk }),
            });

            if (res.status === 401) {
              setCloudStatus("error");
              clearSession("Session expired. Please sign in again.");
              return;
            }

            const data = await res.json().catch(() => ({}));
            if (res.status === 503 || data.configured === false) {
              setCloudStatus("unconfigured");
              if (notifySuccess) setSetupModalOpen(true);
              return;
            }
            if (!res.ok) {
              handleFailure(data.error || `Failed to save to database (${res.status}).`);
              return;
            }
            lastData = data;
          }

          retryAttemptRef.current = 0;

          // Clear ONLY ops whose exact serialized payload was saved (preserving newer in-flight edits)
          const remaining = { ...pendingOpsRef.current };
          for (const [opKey, sentJson] of sentEntries) {
            if (opKey in remaining && JSON.stringify(remaining[opKey]) === sentJson) {
              delete remaining[opKey];
            }
          }
          persistPendingOps(remaining);

          if (lastData.backend) setCloudBackend(lastData.backend);
          if (skippedKeys.length > 0) {
            setCloudStatus("error");
            setSaveError(`Saved other edits, but skipped ${skippedKeys.length} oversized image(s).`);
          } else {
            setSaveError("");
            setCloudStatus(Object.keys(remaining).length > 0 ? "saving" : "synced");
          }
          setLastSavedAt(
            new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          );
          try {
            window.dispatchEvent(new Event("paramount_images_updated"));
          } catch {
            // Ignore dispatch error
          }

          if (lastData.warning) {
            showToast(lastData.warning, "error");
            sendBrowserNotification(
              "Paramount Admin — Database Warning",
              lastData.warning,
              "paramount-db-warning"
            );
          } else if (skippedKeys.length === 0) {
            const msg = notifySuccess
              ? "All changes saved to MongoDB & backup."
              : "Saved to MongoDB & backup.";
            showToast(msg, "success");
            sendBrowserNotification("Paramount Admin — Saved", msg, "paramount-save-ok");
          }
        } catch {
          handleFailure("Network error while saving. Auto-retrying...");
        }
      });
      return writeChainRef.current;
    },
    [authToken, persistPendingOps, sendBrowserNotification, showToast]
  );

  flushRef.current = flushPendingOps;

  // Auto-retry when back online + warn on tab close if unsaved ops exist
  useEffect(() => {
    const handleOnline = () => {
      if (authToken && Object.keys(pendingOpsRef.current).length > 0) {
        retryAttemptRef.current = 0;
        flushRef.current?.({ notifySuccess: true });
      }
    };
    const handleBeforeUnload = (e) => {
      if (cloudStatus === "saving" || Object.keys(pendingOpsRef.current).length > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [authToken, cloudStatus]);

  // Queue an atomic MongoDB operation, update UI immediately, and schedule sync
  const queueOp = (opKey, op, immediate = false) => {
    const nextPending = { ...pendingOpsRef.current };
    const existing = nextPending[opKey];

    // Coalesce multiple field patches on the same dish/category cleanly
    if (
      existing &&
      existing.action === op.action &&
      (op.action === "patch_dish" || op.action === "patch_category") &&
      existing.id === op.id
    ) {
      nextPending[opKey] = {
        ...existing,
        fields: { ...existing.fields, ...op.fields },
      };
    } else if (
      existing &&
      existing.action === "upsert_dish" &&
      op.action === "patch_dish" &&
      existing.dish?.id === op.id
    ) {
      nextPending[opKey] = {
        action: "upsert_dish",
        dish: { ...existing.dish, ...op.fields },
      };
    } else if (
      existing &&
      existing.action === "upsert_category" &&
      op.action === "patch_category" &&
      existing.category?.id === op.id
    ) {
      nextPending[opKey] = {
        action: "upsert_category",
        category: { ...existing.category, ...op.fields },
      };
    } else {
      nextPending[opKey] = op;
    }

    persistPendingOps(nextPending);
    setCloudStatus("saving");

    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(
      () => {
        flushRef.current?.();
      },
      immediate ? 60 : 450
    );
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

  const handleLogout = () => clearSession("");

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
      if (data.token && data.user) saveSession(data.token, data.user);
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

  // Dish field update handlers (direct atomic MongoDB patch)
  const patchDishField = (dishId, fields, immediate = false) => {
    setDbDishes((prev) =>
      prev.map((d) => (d.id === dishId ? { ...d, ...fields } : d))
    );
    queueOp(`dish:${dishId}`, { action: "patch_dish", id: dishId, fields }, immediate);
  };

  const handleImageChange = (dishId, slot, rawUrl, immediate = false) => {
    const url = cleanImageUrl(rawUrl);
    const shouldPushNow = immediate || justPastedRef.current;
    justPastedRef.current = false;
    const fieldName = slot === 2 ? "image2" : "image";
    const statusKey = slot === 2 ? `${dishId}_2` : dishId;

    patchDishField(dishId, { [fieldName]: url }, shouldPushNow);
    setImageStatus((prev) => ({
      ...prev,
      [statusKey]: url ? "idle" : "empty",
    }));
  };

  const handlePriceChange = (dishId, rawValue) => {
    if (rawValue === "") {
      patchDishField(dishId, { price: null }, false);
      return;
    }
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    patchDishField(dishId, { price: parsed }, false);
  };

  // Derived sorted active & deleted categories and dishes
  const { activeCategories, deletedCategories } = useMemo(() => {
    const sorted = [...dbCategories].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const active = sorted.filter((c) => c && c.id && c.id !== "all" && !c.deleted);
    const deleted = sorted.filter((c) => c && c.id && c.id !== "all" && c.deleted);
    return {
      activeCategories: [{ id: "all", name: "Full Menu" }, ...active],
      deletedCategories: deleted,
    };
  }, [dbCategories]);

  const activeCategoryMap = useMemo(() => {
    const m = new Map();
    for (const c of activeCategories) m.set(c.id, c);
    return m;
  }, [activeCategories]);

  const { activeDishes, deletedDishes } = useMemo(() => {
    const sorted = [...dbDishes].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const active = [];
    const deleted = [];
    for (const d of sorted) {
      if (!d || !d.id) continue;
      if (d.deleted) {
        deleted.push(d);
      } else if (activeCategoryMap.has(d.category)) {
        active.push(d);
      }
    }
    return { activeDishes: active, deletedDishes: deleted };
  }, [dbDishes, activeCategoryMap]);

  const getGroupForCategoryId = useCallback(
    (catId) => {
      const cat = activeCategoryMap.get(catId) || dbCategories.find((c) => c.id === catId);
      return cat?.group === "drinks" ? "drinks" : "dishes";
    },
    [activeCategoryMap, dbCategories]
  );

  // Dish CRUD
  const openAddDishModal = () => {
    const defaultCat =
      selectedCategory !== "all"
        ? selectedCategory
        : activeCategories.find((c) => c.id !== "all")?.id || "starters";
    setNewDishName("");
    setNewDishCategory(defaultCat);
    setNewDishPrice("");
    setNewDishPriceRange("");
    setNewDishDesc("");
    setNewDishTime("");
    setNewDishImage("");
    setAddDishModalOpen(true);
  };

  const handleAddDish = (e) => {
    e.preventDefault();
    const name = newDishName.trim();
    if (!name) {
      showToast("Dish name is required.", "error");
      return;
    }
    const category =
      newDishCategory ||
      activeCategories.find((c) => c.id !== "all")?.id ||
      "starters";

    const existingIds = new Set(dbDishes.map((d) => d.id));
    const id = createDishId(category, existingIds);
    const parsedPrice = newDishPrice.trim() === "" ? null : Number(newDishPrice.trim());
    const price =
      parsedPrice !== null && Number.isFinite(parsedPrice) && parsedPrice >= 0
        ? parsedPrice
        : null;

    const maxOrder = dbDishes.reduce((m, d) => Math.max(m, d.order ?? 0), 0);
    const newDish = {
      id,
      category,
      name,
      image: cleanImageUrl(newDishImage),
      image2: "",
      price,
      priceRange: newDishPriceRange.trim(),
      time: newDishTime.trim(),
      description: newDishDesc.trim(),
      order: maxOrder + 1,
      deleted: false,
    };

    setDbDishes((prev) => [...prev, newDish]);
    queueOp(`dish:${id}`, { action: "upsert_dish", dish: newDish }, true);
    setAddDishModalOpen(false);
    if (selectedCategory !== "all" && selectedCategory !== category) {
      setSelectedCategory(category);
    }
    if (filterMode === "removed") setFilterMode("all");
    showToast(`Added "${name}".`, "success");
  };

  const handleDeleteDish = (dish) => {
    patchDishField(dish.id, { deleted: true }, true);
    setConfirmDeleteDishId(null);
    showToast(`Removed "${dish.name}".`, "info");
  };

  const handleRestoreDish = (dishId) => {
    patchDishField(dishId, { deleted: false }, true);
    showToast("Dish restored.", "success");
  };

  // Category CRUD & Reordering
  const handleAddCategory = (e) => {
    e.preventDefault();
    const name = newCatName.trim();
    if (!name) {
      showToast("Category name is required.", "error");
      return;
    }

    const allKnownIds = new Set(dbCategories.map((c) => c.id));
    const id = slugifyCategoryId(name, allKnownIds);
    const nonAll = activeCategories.filter((c) => c.id !== "all");

    // Slot new Dishes categories after the last Dishes category; Drinks at the end
    const newOrderIds = nonAll.map((c) => c.id);
    if (newCatGroup === "dishes") {
      let lastFoodIdx = -1;
      for (let i = nonAll.length - 1; i >= 0; i--) {
        if (nonAll[i].group !== "drinks") {
          lastFoodIdx = i;
          break;
        }
      }
      if (lastFoodIdx !== -1) {
        newOrderIds.splice(lastFoodIdx + 1, 0, id);
      } else {
        newOrderIds.push(id);
      }
    } else {
      newOrderIds.push(id);
    }

    const newCat = {
      id,
      name,
      group: newCatGroup,
      note: newCatNote.trim(),
      order: newOrderIds.indexOf(id),
      deleted: false,
    };

    const orderMap = new Map(newOrderIds.map((cid, idx) => [cid, idx]));
    setDbCategories((prev) => [
      ...prev.map((c) => (orderMap.has(c.id) ? { ...c, order: orderMap.get(c.id) } : c)),
      newCat,
    ]);
    queueOp(`cat:${id}`, { action: "upsert_category", category: newCat }, true);
    queueOp("reorder_categories", { action: "reorder_categories", orderedIds: newOrderIds }, true);
    setNewCatName("");
    setNewCatNote("");
    showToast(`Added category "${name}".`, "success");
  };

  const handleDeleteCategory = (cat) => {
    if (!cat || cat.id === "all") return;
    setDbCategories((prev) =>
      prev.map((c) => (c.id === cat.id ? { ...c, deleted: true } : c))
    );
    queueOp(
      `cat:${cat.id}`,
      { action: "patch_category", id: cat.id, fields: { deleted: true } },
      true
    );
    setConfirmDeleteCatId(null);
    showToast(`Removed category "${cat.name}".`, "info");
  };

  const handleRestoreCategory = (catId) => {
    setDbCategories((prev) =>
      prev.map((c) => (c.id === catId ? { ...c, deleted: false } : c))
    );
    queueOp(
      `cat:${catId}`,
      { action: "patch_category", id: catId, fields: { deleted: false } },
      true
    );
    showToast("Category restored.", "success");
  };

  const applyCategoryOrder = (nextIds) => {
    const orderMap = new Map(nextIds.map((id, idx) => [id, idx]));
    setDbCategories((prev) =>
      prev.map((c) => (orderMap.has(c.id) ? { ...c, order: orderMap.get(c.id) } : c))
    );
    queueOp("reorder_categories", { action: "reorder_categories", orderedIds: nextIds }, true);
  };

  const handleMoveCategory = (catId, direction) => {
    const orderedIds = activeCategories.filter((c) => c.id !== "all").map((c) => c.id);
    const idx = orderedIds.indexOf(catId);
    const targetIdx = idx + direction;
    if (idx === -1 || targetIdx < 0 || targetIdx >= orderedIds.length) return;
    const next = [...orderedIds];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    applyCategoryOrder(next);
  };

  const handleDropCategory = (sourceId, targetId) => {
    setDraggedCatId(null);
    setDragOverCatId(null);
    if (!sourceId || !targetId || sourceId === targetId) return;
    const orderedIds = activeCategories.filter((c) => c.id !== "all").map((c) => c.id);
    const fromIdx = orderedIds.indexOf(sourceId);
    const toIdx = orderedIds.indexOf(targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...orderedIds];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    applyCategoryOrder(next);
  };

  const handleToggleCategoryGroup = (cat) => {
    const nextGroup = cat.group === "drinks" ? "dishes" : "drinks";
    setDbCategories((prev) =>
      prev.map((c) => (c.id === cat.id ? { ...c, group: nextGroup } : c))
    );
    queueOp(
      `cat:${cat.id}`,
      { action: "patch_category", id: cat.id, fields: { group: nextGroup } },
      true
    );
    showToast(`Moved "${cat.name}" to ${nextGroup === "drinks" ? "Drinks" : "Dishes"}.`, "info");
  };

  // File upload compression -> small JPEG
  const handleFileUpload = (dishId, slot, file) => {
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
        const maxDim = 360;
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
        const dataUrl = canvas.toDataURL("image/jpeg", 0.6);
        handleImageChange(dishId, slot, dataUrl, true);
        showToast("Image uploaded.", "success");
      };
      img.onerror = () => showToast("Could not read image file.", "error");
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  };

  const handlePasteFromClipboard = async (dishId, slot) => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        handleImageChange(dishId, slot, text, true);
        showToast("Image URL pasted.", "success");
      }
    } catch {
      showToast("Clipboard access blocked. Paste directly into the URL field.", "error");
    }
  };

  const handleSaveAll = () => {
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    retryAttemptRef.current = 0;
    flushPendingOps({ notifySuccess: true });
  };

  const handleExportJSON = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      categories: dbCategories,
      dishes: dbDishes,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "paramount_mongodb_backup.json";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setToolsOpen(false);
    showToast("Exported MongoDB JSON backup.", "success");
  };

  const handleImportJSON = () => {
    try {
      const parsed = JSON.parse(jsonInput);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        (!Array.isArray(parsed.categories) && !Array.isArray(parsed.dishes))
      ) {
        throw new Error("Expected { categories: [...], dishes: [...] }");
      }
      const nextCats = Array.isArray(parsed.categories) ? parsed.categories : dbCategories;
      const nextDishes = Array.isArray(parsed.dishes) ? parsed.dishes : dbDishes;
      setDbCategories(nextCats);
      setDbDishes(nextDishes);
      queueOp(
        "bulk_import",
        {
          action: "bulk_import",
          categories: Array.isArray(parsed.categories) ? parsed.categories : [],
          dishes: Array.isArray(parsed.dishes) ? parsed.dishes : [],
        },
        true
      );
      setJsonModalOpen(false);
      setJsonInput("");
      showToast("Importing backup to MongoDB & backup...", "info");
    } catch {
      showToast("Invalid backup JSON. Expected { categories, dishes }.", "error");
    }
  };

  const counts = useMemo(() => {
    let withImage = 0;
    let dual = 0;
    let dishes = 0;
    let drinks = 0;
    for (const d of activeDishes) {
      const has1 = Boolean(d.image?.trim());
      const has2 = Boolean(d.image2?.trim());
      if (has1 || has2) withImage++;
      if (has1 && has2) dual++;
      if (getGroupForCategoryId(d.category) === "drinks") drinks++;
      else dishes++;
    }
    return {
      total: activeDishes.length,
      withImage,
      missing: activeDishes.length - withImage,
      dual,
      dishes,
      drinks,
      removed: deletedDishes.length,
    };
  }, [activeDishes, deletedDishes.length, getGroupForCategoryId]);

  const visibleSubCategories = useMemo(() => {
    if (mainGroup === "all") return activeCategories;
    return activeCategories.filter(
      (c) => c.id === "all" || (c.group === "drinks" ? "drinks" : "dishes") === mainGroup
    );
  }, [activeCategories, mainGroup]);

  const effectiveSelectedCategory =
    selectedCategory === "all" || visibleSubCategories.some((c) => c.id === selectedCategory)
      ? selectedCategory
      : "all";

  const effectiveFilterMode =
    filterMode === "removed" && deletedDishes.length === 0 ? "all" : filterMode;

  const filteredDishes = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const source = effectiveFilterMode === "removed" ? deletedDishes : activeDishes;
    return source.filter((dish) => {
      const itemGroup = getGroupForCategoryId(dish.category);
      if (mainGroup !== "all" && itemGroup !== mainGroup) return false;
      if (effectiveSelectedCategory !== "all" && dish.category !== effectiveSelectedCategory) {
        return false;
      }
      const has1 = Boolean(dish.image?.trim());
      const has2 = Boolean(dish.image2?.trim());
      const hasAny = has1 || has2;

      if (effectiveFilterMode === "missing" && hasAny) return false;
      if (effectiveFilterMode === "has_image" && !hasAny) return false;
      if (effectiveFilterMode === "dual" && !(has1 && has2)) return false;

      if (q) {
        const match =
          dish.name.toLowerCase().includes(q) ||
          dish.id.toLowerCase().includes(q) ||
          dish.category.toLowerCase().includes(q) ||
          (dish.description || "").toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [
    activeDishes,
    deletedDishes,
    mainGroup,
    effectiveSelectedCategory,
    effectiveFilterMode,
    searchQuery,
    getGroupForCategoryId,
  ]);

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
              {loginError && <p className="text-xs text-red-400 mt-2">{loginError}</p>}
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
                {cloudStatus === "saving" ? (
                  <span
                    title={cloudBackend}
                    className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#DFB76C]/15 border border-[#DFB76C]/40 text-[#DFB76C] text-[11px] font-medium"
                  >
                    <span className="w-2.5 h-2.5 rounded-full border-2 border-[#DFB76C] border-t-transparent animate-spin" />
                    Saving...
                  </span>
                ) : cloudStatus === "error" ? (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-red-500/10 border border-red-500/30 text-red-300 text-[11px] font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
                    Save failed
                  </span>
                ) : isCloudLive ? (
                  <span
                    title={cloudBackend}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[11px] font-medium"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    {cloudStatus === "synced" && lastSavedAt ? `Saved ${lastSavedAt}` : "MongoDB Live"}
                  </span>
                ) : cloudStatus === "unconfigured" ? (
                  <button
                    type="button"
                    onClick={() => setSetupModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 text-[11px] font-medium cursor-pointer transition-colors"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                    Not connected
                  </button>
                ) : null}
              </div>
              <p className="text-[11px] text-slate-400 hidden sm:block truncate">
                Direct MongoDB + Backup Sync
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={cloudStatus === "saving"}
              onClick={handleSaveAll}
              className="px-3.5 py-2 bg-[#DFB76C] hover:bg-[#E7C47E] disabled:opacity-70 text-black font-semibold text-xs rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1.5"
            >
              {cloudStatus === "saving" && (
                <span className="w-3 h-3 rounded-full border-2 border-black border-t-transparent animate-spin" />
              )}
              <span>{cloudStatus === "saving" ? "Saving..." : "Save All"}</span>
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
                    onClick={() => {
                      setToolsOpen(false);
                      handleToggleNotifications();
                    }}
                    className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-white/5 border-t border-white/10 flex items-center justify-between cursor-pointer"
                  >
                    <span>Desktop alerts</span>
                    <span
                      className={`text-[10px] font-semibold ${
                        notifyEnabled ? "text-emerald-400" : "text-slate-500"
                      }`}
                    >
                      {notifyEnabled ? "ON" : "OFF"}
                    </span>
                  </button>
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

      {/* Fail-safe Unsaved Changes Banner */}
      {(cloudStatus === "error" || (unsavedCount > 0 && cloudStatus !== "saving")) && (
        <div className="bg-[#231417] border-b border-red-500/35">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="text-red-200">
              <span className="font-semibold text-red-100">
                {unsavedCount > 0
                  ? `${unsavedCount} unsaved ${unsavedCount === 1 ? "change" : "changes"} queued locally.`
                  : "Could not save changes to MongoDB."}
              </span>{" "}
              {saveError && <span className="text-red-300/90">{saveError}</span>}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleSaveAll}
                className="px-3 py-1 bg-[#DFB76C] hover:bg-[#E7C47E] text-black font-semibold rounded-lg cursor-pointer transition-colors"
              >
                Retry Save
              </button>
              <button
                type="button"
                onClick={handleExportJSON}
                className="px-3 py-1 bg-white/10 hover:bg-white/15 text-slate-100 font-medium rounded-lg cursor-pointer transition-colors"
              >
                Download Backup
              </button>
            </div>
          </div>
        </div>
      )}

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

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center p-1 bg-[#08090C] border border-white/10 rounded-xl overflow-x-auto no-scrollbar">
                {[
                  { key: "all", label: "All", count: counts.total },
                  { key: "missing", label: "No Image", count: counts.missing },
                  { key: "has_image", label: "With Image", count: counts.withImage },
                  { key: "dual", label: "Dual", count: counts.dual },
                  ...(counts.removed > 0
                    ? [{ key: "removed", label: "Removed", count: counts.removed }]
                    : []),
                ].map((tab) => {
                  const active = effectiveFilterMode === tab.key;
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

              <button
                type="button"
                onClick={openAddDishModal}
                className="px-3.5 py-2 bg-[#DFB76C] hover:bg-[#E7C47E] text-black font-semibold text-xs rounded-xl transition-colors whitespace-nowrap cursor-pointer"
              >
                + Add Dish
              </button>

              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteCatId(null);
                  setCategoriesModalOpen(true);
                }}
                className="px-3 py-2 bg-[#161922] hover:bg-[#1E222E] border border-white/10 text-slate-200 font-medium text-xs rounded-xl transition-colors whitespace-nowrap cursor-pointer"
              >
                Categories ({Math.max(0, activeCategories.length - 1)})
              </button>
            </div>
          </div>

          {/* Main Group Switcher */}
          <div className="flex items-center gap-2 pt-0.5">
            {[
              { key: "all", label: "All", count: counts.total },
              { key: "dishes", label: "Dishes", count: counts.dishes },
              { key: "drinks", label: "Drinks", count: counts.drinks },
            ].map((grp) => {
              const active = mainGroup === grp.key;
              return (
                <button
                  key={grp.key}
                  type="button"
                  onClick={() => setMainGroup(grp.key)}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors border cursor-pointer ${
                    active
                      ? "bg-[#DFB76C] border-[#DFB76C] text-black"
                      : "bg-[#08090C] border-white/10 text-slate-300 hover:text-white hover:border-white/20"
                  }`}
                >
                  {grp.label} <span className="opacity-75">({grp.count})</span>
                </button>
              );
            })}
          </div>

          {/* Category Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
            {visibleSubCategories.map((cat) => {
              const isSelected = effectiveSelectedCategory === cat.id;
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
            {filteredDishes.length} {filteredDishes.length === 1 ? "item" : "items"}
            {effectiveSelectedCategory !== "all" &&
              ` in ${activeCategoryMap.get(effectiveSelectedCategory)?.name || effectiveSelectedCategory}`}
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

        {/* Loading State */}
        {initialLoading && dbDishes.length === 0 ? (
          <div className="text-center py-16 bg-[#111319] border border-white/10 rounded-2xl p-6 space-y-3">
            <div className="w-7 h-7 mx-auto rounded-full border-2 border-[#DFB76C] border-t-transparent animate-spin" />
            <p className="text-xs text-slate-400">Loading menu from MongoDB...</p>
          </div>
        ) : (
          /* Item Cards Grid */
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {filteredDishes.map((dish) => {
              if (effectiveFilterMode === "removed") {
                return (
                  <div
                    key={dish.id}
                    className="bg-[#111319] border border-white/10 rounded-2xl p-4 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-[11px] mb-1">
                        <span className="font-mono text-slate-400 bg-[#08090C] border border-white/10 px-2 py-0.5 rounded">
                          {dish.id}
                        </span>
                        <span className="uppercase tracking-wider text-slate-400">
                          {dish.category}
                        </span>
                      </div>
                      <p className="text-sm font-medium text-slate-200 truncate">
                        {dish.name}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRestoreDish(dish.id)}
                      className="px-3 py-1.5 bg-[#DFB76C] hover:bg-[#E7C47E] text-black font-semibold text-xs rounded-lg shrink-0 cursor-pointer transition-colors"
                    >
                      Restore
                    </button>
                  </div>
                );
              }

              const currentUrl1 = dish.image || "";
              const currentUrl2 = dish.image2 || "";
              const hasUrl1 = currentUrl1.trim().length > 0;
              const hasUrl2 = currentUrl2.trim().length > 0;
              const isDual = hasUrl1 && hasUrl2;
              const status1 = imageStatus[dish.id];
              const status2 = imageStatus[`${dish.id}_2`];
              const mentionsOr =
                /\bor\b|\/|\bwith\b/i.test(dish.name) ||
                /\bor\b/i.test(dish.description || "");
              const showDualField = expandedDual[dish.id] || hasUrl2 || mentionsOr;

              return (
                <div
                  key={dish.id}
                  className="bg-[#111319] border border-white/10 hover:border-white/20 rounded-2xl p-4 flex flex-col gap-4 transition-colors"
                >
                  {/* Card Top Meta */}
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-slate-400 bg-[#08090C] border border-white/10 px-2 py-0.5 rounded shrink-0">
                        {dish.id}
                      </span>
                      <select
                        value={dish.category}
                        onChange={(e) =>
                          patchDishField(dish.id, { category: e.target.value }, true)
                        }
                        className="bg-[#08090C] border border-white/10 rounded px-2 py-0.5 text-[11px] font-medium text-[#DFB76C] focus:border-[#DFB76C] focus:outline-none cursor-pointer truncate max-w-[160px]"
                        aria-label="Category"
                      >
                        {activeCategories
                          .filter((c) => c.id !== "all")
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      {confirmDeleteDishId === dish.id ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleDeleteDish(dish)}
                            className="px-2 py-0.5 rounded bg-red-500/20 border border-red-500/40 text-red-300 hover:bg-red-500/30 font-medium cursor-pointer"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteDishId(null)}
                            className="text-slate-400 hover:text-white cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteDishId(dish.id)}
                          className="text-slate-400 hover:text-red-400 transition-colors cursor-pointer"
                        >
                          Delete
                        </button>
                      )}
                    </div>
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
                              alt={`${dish.name} 1`}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setImageStatus((prev) => ({ ...prev, [dish.id]: "error" }))
                              }
                              onLoad={() =>
                                setImageStatus((prev) => ({ ...prev, [dish.id]: "loaded" }))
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
                              alt={`${dish.name} 2`}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setImageStatus((prev) => ({
                                  ...prev,
                                  [`${dish.id}_2`]: "error",
                                }))
                              }
                              onLoad={() =>
                                setImageStatus((prev) => ({
                                  ...prev,
                                  [`${dish.id}_2`]: "loaded",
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
                            alt={dish.name}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setImageStatus((prev) => ({
                                ...prev,
                                [hasUrl1 ? dish.id : `${dish.id}_2`]: "error",
                              }))
                            }
                            onLoad={() =>
                              setImageStatus((prev) => ({
                                ...prev,
                                [hasUrl1 ? dish.id : `${dish.id}_2`]: "loaded",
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

                    <div className="flex-1 min-w-0 space-y-2.5">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">
                          Name
                        </label>
                        <input
                          type="text"
                          value={dish.name}
                          onChange={(e) =>
                            patchDishField(dish.id, { name: e.target.value }, false)
                          }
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
                              dish.price === null || dish.price === undefined
                                ? ""
                                : dish.price
                            }
                            onChange={(e) => handlePriceChange(dish.id, e.target.value)}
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
                            value={dish.priceRange || ""}
                            onChange={(e) =>
                              patchDishField(
                                dish.id,
                                { priceRange: e.target.value },
                                false
                              )
                            }
                            placeholder="e.g. ₦9,000 – ₦12,000"
                            className="w-full px-3 py-1.5 bg-[#08090C] border border-white/10 rounded-lg text-slate-200 text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600 transition-colors"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">
                          Description (optional)
                        </label>
                        <input
                          type="text"
                          value={dish.description || ""}
                          onChange={(e) =>
                            patchDishField(
                              dish.id,
                              { description: e.target.value },
                              false
                            )
                          }
                          placeholder="Short dish description..."
                          className="w-full px-3 py-1.5 bg-[#08090C] border border-white/10 rounded-lg text-slate-300 text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600 transition-colors"
                        />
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
                          onChange={(e) => handleImageChange(dish.id, 1, e.target.value)}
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
                              if (file) handleFileUpload(dish.id, 1, file);
                              e.target.value = "";
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => handlePasteFromClipboard(dish.id, 1)}
                          className="px-2.5 py-1.5 bg-[#191C26] hover:bg-[#222634] border border-white/10 text-slate-200 rounded-lg text-[11px] font-medium cursor-pointer shrink-0 transition-colors"
                        >
                          Paste
                        </button>
                        {hasUrl1 && (
                          <button
                            type="button"
                            onClick={() => handleImageChange(dish.id, 1, "", true)}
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
                          <span>Image 2 (optional)</span>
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
                            onChange={(e) => handleImageChange(dish.id, 2, e.target.value)}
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
                                if (file) handleFileUpload(dish.id, 2, file);
                                e.target.value = "";
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => handlePasteFromClipboard(dish.id, 2)}
                            className="px-2.5 py-1.5 bg-[#191C26] hover:bg-[#222634] border border-white/10 text-slate-200 rounded-lg text-[11px] font-medium cursor-pointer shrink-0 transition-colors"
                          >
                            Paste
                          </button>
                          {hasUrl2 && (
                            <button
                              type="button"
                              onClick={() => handleImageChange(dish.id, 2, "", true)}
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
                          setExpandedDual((prev) => ({ ...prev, [dish.id]: true }))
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
        )}

        {/* Empty Search State */}
        {!initialLoading && filteredDishes.length === 0 && (
          <div className="text-center py-14 bg-[#111319] border border-white/10 rounded-2xl p-6">
            <p className="text-sm font-medium text-white">No matching menu items</p>
            <p className="text-xs text-slate-400 mt-1">
              Clear your search or switch filters to see all items.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setMainGroup("all");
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
              placeholder='{ "categories": [...], "dishes": [...] }'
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

      {/* Setup Modal */}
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
              <h3 className="font-bold text-base text-white">Connect MongoDB</h3>
              <button
                type="button"
                onClick={() => setSetupModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-300 leading-relaxed">
              Add <code className="text-white">MONGODB_URI</code> and{" "}
              <code className="text-white">MONGODB_URI_BACKUP</code> in Vercel Environment Variables and redeploy.
            </p>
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
                <h3 className="font-bold text-base text-white">Admin Credentials</h3>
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
                  MongoDB Required for In-App Admin Accounts
                </p>
                <p>
                  Add <code className="text-white">MONGODB_URI</code> in Vercel Environment Variables and redeploy.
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

      {/* Add Dish Modal */}
      {addDishModalOpen && (
        <div
          onClick={() => setAddDishModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleAddDish}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-[#111319] border border-white/15 rounded-2xl p-6 shadow-2xl space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-white">Add New Dish</h3>
              <button
                type="button"
                onClick={() => setAddDishModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
                aria-label="Close add dish modal"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1">
                  Dish Name *
                </label>
                <input
                  type="text"
                  value={newDishName}
                  onChange={(e) => setNewDishName(e.target.value)}
                  placeholder="e.g. Grilled Jumbo Prawns"
                  autoFocus
                  className="w-full px-3 py-2 bg-[#08090C] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Category
                  </label>
                  <select
                    value={newDishCategory}
                    onChange={(e) => setNewDishCategory(e.target.value)}
                    className="w-full px-3 py-2 bg-[#08090C] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none cursor-pointer"
                  >
                    {activeCategories
                      .filter((c) => c.id !== "all")
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Time Note (optional)
                  </label>
                  <input
                    type="text"
                    value={newDishTime}
                    onChange={(e) => setNewDishTime(e.target.value)}
                    placeholder="e.g. 4:00 PM – Late"
                    className="w-full px-3 py-2 bg-[#08090C] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Price (₦)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="100"
                    value={newDishPrice}
                    onChange={(e) => setNewDishPrice(e.target.value)}
                    placeholder="e.g. 12500"
                    className="w-full px-3 py-2 bg-[#08090C] border border-white/10 rounded-lg text-[#DFB76C] font-mono text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Range Text (optional)
                  </label>
                  <input
                    type="text"
                    value={newDishPriceRange}
                    onChange={(e) => setNewDishPriceRange(e.target.value)}
                    placeholder="e.g. ₦9,000 – ₦14,000"
                    className="w-full px-3 py-2 bg-[#08090C] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1">
                  Description (optional)
                </label>
                <textarea
                  rows={2}
                  value={newDishDesc}
                  onChange={(e) => setNewDishDesc(e.target.value)}
                  placeholder="Short description shown on the menu card..."
                  className="w-full px-3 py-2 bg-[#08090C] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1">
                  Image URL (optional)
                </label>
                <input
                  type="text"
                  value={newDishImage}
                  onChange={(e) => setNewDishImage(e.target.value)}
                  placeholder="https://..."
                  className="w-full px-3 py-2 bg-[#08090C] border border-white/10 rounded-lg text-slate-200 font-mono text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAddDishModalOpen(false)}
                className="px-4 py-2 text-slate-400 hover:text-white text-xs font-medium rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 bg-[#DFB76C] hover:bg-[#E7C47E] text-black text-xs font-semibold rounded-lg cursor-pointer"
              >
                Add Dish
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manage Categories Modal */}
      {categoriesModalOpen && (
        <div
          onClick={() => setCategoriesModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-[#111319] border border-white/15 rounded-2xl p-6 shadow-2xl space-y-5 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-white">Manage Categories</h3>
              <button
                type="button"
                onClick={() => setCategoriesModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
                aria-label="Close categories modal"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            {/* Add New Category */}
            <form
              onSubmit={handleAddCategory}
              className="p-4 rounded-xl bg-[#08090C] border border-white/10 space-y-3"
            >
              <p className="font-semibold text-white">Add Category</p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder="Category name *"
                  className="px-3 py-2 bg-[#111319] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                />
                <select
                  value={newCatGroup}
                  onChange={(e) => setNewCatGroup(e.target.value)}
                  className="px-3 py-2 bg-[#111319] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none cursor-pointer"
                  aria-label="Category Group"
                >
                  <option value="dishes">Dishes</option>
                  <option value="drinks">Drinks</option>
                </select>
                <input
                  type="text"
                  value={newCatNote}
                  onChange={(e) => setNewCatNote(e.target.value)}
                  placeholder="Hours / note (optional)"
                  className="px-3 py-2 bg-[#111319] border border-white/10 rounded-lg text-white text-xs focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-3.5 py-1.5 bg-[#DFB76C] hover:bg-[#E7C47E] text-black font-semibold rounded-lg cursor-pointer transition-colors"
                >
                  Add Category
                </button>
              </div>
            </form>

            {/* Active Categories & Order */}
            <div className="p-4 rounded-xl bg-[#08090C] border border-white/10 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-white">Active Categories &amp; Order</p>
                  <p className="text-[11px] text-slate-500">
                    Drag or use arrows to reorder tabs &amp; menu sections
                  </p>
                </div>
                <span className="text-[11px] text-slate-500 shrink-0">
                  {Math.max(0, activeCategories.length - 1)} total
                </span>
              </div>
              <div className="divide-y divide-white/5 max-h-72 overflow-y-auto pr-1">
                {activeCategories
                  .filter((c) => c.id !== "all")
                  .map((cat, idx, arr) => {
                    const itemCount = activeDishes.filter((d) => d.category === cat.id).length;
                    const isConfirming = confirmDeleteCatId === cat.id;
                    const isDragOver = dragOverCatId === cat.id && draggedCatId !== cat.id;

                    return (
                      <div
                        key={cat.id}
                        draggable
                        onDragStart={(e) => {
                          if (e.target.closest("button")) {
                            e.preventDefault();
                            return;
                          }
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", cat.id);
                          setDraggedCatId(cat.id);
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          if (dragOverCatId !== cat.id) setDragOverCatId(cat.id);
                        }}
                        onDragLeave={(e) => {
                          if (
                            !e.currentTarget.contains(e.relatedTarget) &&
                            dragOverCatId === cat.id
                          ) {
                            setDragOverCatId(null);
                          }
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const sourceId =
                            draggedCatId || e.dataTransfer.getData("text/plain");
                          handleDropCategory(sourceId, cat.id);
                        }}
                        onDragEnd={() => {
                          setDraggedCatId(null);
                          setDragOverCatId(null);
                        }}
                        className={`py-2.5 flex items-center justify-between gap-2 transition-colors ${
                          isDragOver
                            ? "border-t-2 border-t-[#DFB76C] bg-[#DFB76C]/5"
                            : ""
                        } ${draggedCatId === cat.id ? "opacity-45" : ""}`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="flex flex-col gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => handleMoveCategory(cat.id, -1)}
                              title="Move up"
                              aria-label={`Move ${cat.name} up`}
                              className="w-5 h-4 flex items-center justify-center rounded bg-[#141720] hover:bg-[#1E222E] disabled:opacity-25 text-slate-300 text-[10px] leading-none cursor-pointer disabled:cursor-default"
                            >
                              &#9650;
                            </button>
                            <button
                              type="button"
                              disabled={idx === arr.length - 1}
                              onClick={() => handleMoveCategory(cat.id, 1)}
                              title="Move down"
                              aria-label={`Move ${cat.name} down`}
                              className="w-5 h-4 flex items-center justify-center rounded bg-[#141720] hover:bg-[#1E222E] disabled:opacity-25 text-slate-300 text-[10px] leading-none cursor-pointer disabled:cursor-default"
                            >
                              &#9660;
                            </button>
                          </div>

                          <div className="min-w-0 cursor-grab active:cursor-grabbing">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-slate-200 font-medium truncate">
                                {cat.name}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleToggleCategoryGroup(cat)}
                                title="Click to switch between Dishes and Drinks"
                                className={`px-1.5 py-0.5 rounded text-[10px] font-medium border cursor-pointer transition-colors ${
                                  cat.group === "drinks"
                                    ? "bg-sky-500/10 border-sky-500/30 text-sky-300 hover:bg-sky-500/20"
                                    : "bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20"
                                }`}
                              >
                                {cat.group === "drinks" ? "Drinks" : "Dishes"}
                              </button>
                            </div>
                            <p className="text-[11px] text-slate-500">
                              {itemCount} {itemCount === 1 ? "dish" : "dishes"}
                              {cat.note ? ` · ${cat.note}` : ""}
                            </p>
                          </div>
                        </div>

                        {isConfirming ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleDeleteCategory(cat)}
                              className="px-2.5 py-1 rounded bg-red-500/20 border border-red-500/40 text-red-300 hover:bg-red-500/30 text-[11px] font-medium cursor-pointer"
                            >
                              {itemCount > 0
                                ? `Hide ${itemCount} ${itemCount === 1 ? "dish" : "dishes"}`
                                : "Confirm"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteCatId(null)}
                              className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteCatId(cat.id)}
                            className="text-[11px] text-slate-400 hover:text-red-400 transition-colors shrink-0 cursor-pointer"
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>

            {/* Removed Categories */}
            {deletedCategories.length > 0 && (
              <div className="p-4 rounded-xl bg-[#08090C] border border-white/10 space-y-2.5">
                <p className="font-semibold text-white">Removed Categories</p>
                <div className="divide-y divide-white/5">
                  {deletedCategories.map((cat) => (
                    <div
                      key={cat.id}
                      className="py-2 flex items-center justify-between gap-3"
                    >
                      <span className="text-slate-400">{cat.name}</span>
                      <button
                        type="button"
                        onClick={() => handleRestoreCategory(cat.id)}
                        className="text-[11px] text-[#DFB76C] hover:underline cursor-pointer"
                      >
                        Restore
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setCategoriesModalOpen(false)}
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
