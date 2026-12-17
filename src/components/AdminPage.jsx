import React, { useState, useEffect, useMemo, useRef } from "react";
import { MENU_ITEMS, CATEGORIES } from "../data/menuData";
import { SearchIcon, CloseIcon } from "./Icons";
import {
  cleanImageUrl,
  parseJsonArray,
  getCategoryGroup,
  slugifyCategoryId,
  createDishId,
  resolveMenuData,
  buildMenuDataSource,
} from "../utils/menuOverrides";

const STORAGE_KEY = "paramount_menu_images";
const PENDING_KEY = "paramount_pending_updates";
const NOTIFY_KEY = "paramount_admin_notify";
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
  const [mainGroup, setMainGroup] = useState("all"); // "all" | "dishes" | "drinks"
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [filterMode, setFilterMode] = useState("all"); // "all" | "missing" | "has_image" | "dual"

  const [toast, setToast] = useState(null);
  const [previewModalImg, setPreviewModalImg] = useState(null);
  const [jsonModalOpen, setJsonModalOpen] = useState(false);
  const [jsonInput, setJsonInput] = useState("");
  const [setupModalOpen, setSetupModalOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  // Dish & Category management modals/states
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
  const [cloudBackend, setCloudBackend] = useState("");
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
  const [unsavedCount, setUnsavedCount] = useState(() => {
    try {
      const pending = JSON.parse(localStorage.getItem(PENDING_KEY) || "{}");
      return Object.keys(pending).length;
    } catch {
      return 0;
    }
  });

  const cloudConfiguredRef = useRef(null);
  const dirtyKeysRef = useRef(new Set());
  const pendingUpdatesRef = useRef({});
  const failedQueueRef = useRef((() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PENDING_KEY) || "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    } catch {
      return {};
    }
  })());
  const syncTimerRef = useRef(null);
  const retryTimerRef = useRef(null);
  const retryAttemptRef = useRef(0);
  const writeChainRef = useRef(Promise.resolve());
  const pushUpdatesRef = useRef(null);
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
      localStorage.removeItem("paramount_admin_authenticated");
      localStorage.removeItem("paramount_admin_pin");
    } catch {
      // Ignore storage errors
    }
    if (message) setLoginError(message);
  };

  const showToast = (message, type = "success") => {
    setToast({ message, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3500);
  };

  const sendBrowserNotification = (title, body, tag = "paramount-admin") => {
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
  };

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
            } catch {
              // Ignore storage errors
            }
          }
          setCanManageUsers(Boolean(authData.canManageUsers));
          setJwtSecretConfigured(authData.jwtSecretConfigured !== false);
          if (Array.isArray(authData.admins)) {
            setAdminsList(authData.admins);
          }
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

        if (data.configured) {
          cloudConfiguredRef.current = true;
          setCloudBackend(data.backend || "Cloud Sync");
          setCloudStatus("ready");
          const cloudImages =
            data.images && typeof data.images === "object" ? data.images : {};
          // Cloud DB is the source of truth: replace stale localStorage, keeping ONLY
          // edits made in this active session or queued in failedQueueRef.
          setOverrides((prev) => {
            const next = { ...cloudImages };
            for (const k of dirtyKeysRef.current) {
              if (Object.prototype.hasOwnProperty.call(prev, k)) {
                next[k] = prev[k];
              }
            }
            for (const [k, v] of Object.entries(failedQueueRef.current || {})) {
              next[k] = v;
            }
            try {
              localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
            } catch {
              // Ignore storage quota errors
            }
            return next;
          });
        } else {
          cloudConfiguredRef.current = false;
          setCloudStatus("unconfigured");
        }
      } catch {
        if (!cancelled) setCloudStatus("error");
      }
    };

    loadSessionAndCloud();
    return () => {
      cancelled = true;
    };
  }, [authToken]);

  const persistFailedQueue = (queueObj) => {
    failedQueueRef.current = queueObj;
    const count = Object.keys(queueObj).length;
    setUnsavedCount(count);
    try {
      if (count > 0) {
        localStorage.setItem(PENDING_KEY, JSON.stringify(queueObj));
      } else {
        localStorage.removeItem(PENDING_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  };

  const pushUpdatesToCloud = (
    updates,
    { replaceAll = false, notifySuccess = false, forceAttempt = false } = {}
  ) => {
    writeChainRef.current = writeChainRef.current.then(async () => {
      if (cloudConfiguredRef.current === false && !forceAttempt) return;
      if (!authToken) return;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }

      // Include any previously failed edits so nothing is ever lost
      const combinedUpdates = replaceAll
        ? { ...(updates || {}) }
        : { ...failedQueueRef.current, ...(updates || {}) };

      setCloudStatus("saving");
      setSaveError("");

      const handleFailure = (message) => {
        setCloudStatus("error");
        setSaveError(message);
        if (!replaceAll) {
          persistFailedQueue({ ...failedQueueRef.current, ...combinedUpdates });
        } else {
          persistFailedQueue({ ...failedQueueRef.current, ...updates });
        }
        showToast(message, "error");
        sendBrowserNotification(
          "Paramount Admin — Save Failed",
          message,
          "paramount-save-error"
        );

        // Automatic retry backoff (3s, 8s, 15s)
        const delays = [3000, 8000, 15000];
        if (retryAttemptRef.current < delays.length) {
          const delay = delays[retryAttemptRef.current++];
          retryTimerRef.current = setTimeout(() => {
            if (Object.keys(failedQueueRef.current).length > 0) {
              pushUpdatesToCloud(failedQueueRef.current, { forceAttempt: true });
            }
          }, delay);
        }
      };

      try {
        const entries = Object.entries(combinedUpdates);
        const MAX_CHUNK_BYTES = 1_500_000;
        const chunks = [];
        const sentEntries = [];
        const skippedKeys = [];
        let currentChunk = {};
        let currentBytes = 2;

        for (const [k, v] of entries) {
          const entryJson = JSON.stringify({ [k]: v });
          if (entryJson.length > 3_500_000) {
            skippedKeys.push(k);
            showToast(`Skipped "${k}": image data is too large. Use an image URL instead.`, "error");
            continue;
          }
          if (currentBytes + entryJson.length > MAX_CHUNK_BYTES && Object.keys(currentChunk).length > 0) {
            chunks.push(currentChunk);
            currentChunk = {};
            currentBytes = 2;
          }
          currentChunk[k] = v;
          sentEntries.push([k, v]);
          currentBytes += entryJson.length;
        }
        if (Object.keys(currentChunk).length > 0) {
          chunks.push(currentChunk);
        }

        if (chunks.length === 0) {
          if (skippedKeys.length > 0) {
            setCloudStatus("error");
            setSaveError(`Skipped ${skippedKeys.length} oversized image(s) (>3.5MB). Replace with an image URL.`);
          } else {
            setCloudStatus("synced");
          }
          return;
        }

        let lastData = {};
        for (let i = 0; i < chunks.length; i++) {
          const useReplace = replaceAll && i === 0 && chunks.length === 1;
          const res = await fetch("/api/images", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify(useReplace ? { images: chunks[i] } : { updates: chunks[i] }),
          });

          if (res.status === 401) {
            persistFailedQueue({ ...failedQueueRef.current, ...combinedUpdates });
            setCloudStatus("error");
            clearSession("Session expired. Please sign in again.");
            return;
          }

          const data = await res.json().catch(() => ({}));
          if (res.status === 503 || data.configured === false) {
            persistFailedQueue({ ...failedQueueRef.current, ...combinedUpdates });
            cloudConfiguredRef.current = false;
            setCloudStatus("unconfigured");
            if (notifySuccess) setSetupModalOpen(true);
            return;
          }
          if (!res.ok) {
            handleFailure(data.error || `Failed to save changes online (${res.status}).`);
            return;
          }
          lastData = data;
        }

        cloudConfiguredRef.current = true;
        retryAttemptRef.current = 0;

        // Only clear keys that were actually sent and still match the saved value,
        // preserving any newer edits made while the request was in flight (or oversized skipped keys).
        const remaining = { ...failedQueueRef.current };
        for (const [k, v] of sentEntries) {
          if (remaining[k] === v) {
            delete remaining[k];
          }
        }
        persistFailedQueue(remaining);
        for (const [k] of sentEntries) {
          if (!Object.prototype.hasOwnProperty.call(remaining, k)) {
            dirtyKeysRef.current.delete(k);
          }
        }

        if (lastData.backend) setCloudBackend(lastData.backend);
        if (skippedKeys.length > 0) {
          setCloudStatus("error");
          setSaveError(`Saved other changes, but skipped ${skippedKeys.length} oversized image(s).`);
        } else {
          setSaveError("");
          setCloudStatus(Object.keys(remaining).length > 0 ? "saving" : "synced");
        }
        setLastSavedAt(
          new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        );
        window.dispatchEvent(new Event("paramount_images_updated"));
        if (lastData.warning) {
          showToast(lastData.warning, "error");
          sendBrowserNotification(
            "Paramount Admin — Database Warning",
            lastData.warning,
            "paramount-db-warning"
          );
        } else if (skippedKeys.length === 0) {
          const msg = notifySuccess
            ? "All changes saved to database."
            : "Saved to database.";
          showToast(msg, "success");
          sendBrowserNotification("Paramount Admin — Saved", msg, "paramount-save-ok");
        }
      } catch {
        handleFailure("Network error while saving. Auto-retrying...");
      }
    });
    return writeChainRef.current;
  };

  pushUpdatesRef.current = pushUpdatesToCloud;

  // Auto-retry any queued unsaved edits when browser comes back online + warn on tab close
  useEffect(() => {
    const handleOnline = () => {
      if (authToken && Object.keys(failedQueueRef.current).length > 0) {
        retryAttemptRef.current = 0;
        pushUpdatesRef.current?.(failedQueueRef.current, {
          forceAttempt: true,
          notifySuccess: true,
        });
      }
    };
    const handleBeforeUnload = (e) => {
      if (
        cloudStatus === "saving" ||
        Object.keys(failedQueueRef.current).length > 0 ||
        Object.keys(pendingUpdatesRef.current).length > 0
      ) {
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

  const handleRetrySave = () => {
    retryAttemptRef.current = 0;
    const queued = failedQueueRef.current;
    if (Object.keys(queued).length > 0) {
      pushUpdatesToCloud(queued, { forceAttempt: true, notifySuccess: true });
    } else {
      handleSaveAll();
    }
  };

  const scheduleCloudSync = (updatesObj, immediate = false) => {
    Object.assign(pendingUpdatesRef.current, updatesObj);
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    if (cloudConfiguredRef.current !== false) {
      setCloudStatus("saving");
    }

    syncTimerRef.current = setTimeout(() => {
      const batch = { ...pendingUpdatesRef.current };
      pendingUpdatesRef.current = {};
      if (Object.keys(batch).length > 0) {
        pushUpdatesToCloud(batch);
      }
    }, immediate ? 60 : 450);
  };

  const applyLocalOverrides = (updatesObj, immediate = false) => {
    for (const k of Object.keys(updatesObj || {})) {
      dirtyKeysRef.current.add(k);
    }
    // Persist edit to durable pending queue immediately so reloads or tab closes
    // inside the debounce window never lose changes.
    persistFailedQueue({ ...failedQueueRef.current, ...updatesObj });
    setOverrides((prev) => {
      const next = { ...prev, ...updatesObj };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
    if (cloudConfiguredRef.current === false) {
      try {
        window.dispatchEvent(new Event("paramount_images_updated"));
      } catch {
        // Ignore event dispatch errors
      }
    }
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

  const handleDescriptionChange = (itemId, value) => {
    applyLocalOverrides({ [`${itemId}__description`]: value }, false);
  };

  const handleCategoryChange = (itemId, value) => {
    applyLocalOverrides({ [`${itemId}__category`]: value }, true);
  };

  const handleResetItem = (item) => {
    const resetUpdates = {
      [item.id]: item.image || "",
      [`${item.id}_2`]: item.image2 || "",
      [`${item.id}__name`]: item.name,
      [`${item.id}__description`]: item.description || "",
      [`${item.id}__category`]: item.category,
      [`${item.id}__price`]: item.price ?? "",
      [`${item.id}__priceRange`]: item.priceRange || "",
    };
    applyLocalOverrides(resetUpdates, true);
    showToast(`Reset "${item.name}" to default.`, "info");
  };

  // Resolve active categories, active dishes, and deleted items
  const {
    categories: activeCategories,
    items: resolvedItems,
    deletedItems,
    deletedCategories,
    customItemIds,
    customCategoryIds,
  } = useMemo(() => resolveMenuData(MENU_ITEMS, CATEGORIES, overrides), [overrides]);

  useEffect(() => {
    if (
      selectedCategory !== "all" &&
      !activeCategories.some((c) => c.id === selectedCategory)
    ) {
      setSelectedCategory("all");
    }
  }, [selectedCategory, activeCategories]);

  useEffect(() => {
    if (filterMode === "removed" && deletedItems.length === 0) {
      setFilterMode("all");
    }
  }, [filterMode, deletedItems.length]);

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

    const existingIds = new Set([
      ...MENU_ITEMS.map((m) => m.id),
      ...resolvedItems.map(({ base }) => base.id),
      ...deletedItems.map(({ base }) => base.id),
    ]);
    const id = createDishId(category, existingIds);

    const parsedPrice =
      newDishPrice.trim() === "" ? null : Number(newDishPrice.trim());
    const price =
      parsedPrice !== null && Number.isFinite(parsedPrice) && parsedPrice >= 0
        ? parsedPrice
        : null;

    const newItem = {
      id,
      category,
      name,
      image: cleanImageUrl(newDishImage),
      image2: "",
      price,
      ...(newDishPriceRange.trim()
        ? { priceRange: newDishPriceRange.trim() }
        : {}),
      ...(newDishTime.trim() ? { time: newDishTime.trim() } : {}),
      description: newDishDesc.trim(),
    };

    // Atomic per-dish key so concurrent edits across devices never overwrite other dishes
    applyLocalOverrides(
      {
        [`__item__${id}`]: JSON.stringify(newItem),
        [`__del_item__${id}`]: "",
      },
      true
    );
    setAddDishModalOpen(false);
    if (selectedCategory !== "all" && selectedCategory !== category) {
      setSelectedCategory(category);
    }
    if (filterMode === "removed") setFilterMode("all");
    showToast(`Added "${name}".`, "success");
  };

  const handleDeleteDish = (dish) => {
    // Atomic delete flag (works for both built-in and custom dishes; never overwrites other items)
    applyLocalOverrides({ [`__del_item__${dish.id}`]: "1" }, true);
    setConfirmDeleteDishId(null);
    showToast(`Removed "${dish.name}".`, "info");
  };

  const handleRestoreDish = (dishId) => {
    applyLocalOverrides({ [`__del_item__${dishId}`]: "" }, true);
    showToast("Dish restored.", "success");
  };

  const handleAddCategory = (e) => {
    e.preventDefault();
    const name = newCatName.trim();
    if (!name) {
      showToast("Category name is required.", "error");
      return;
    }

    const allKnownIds = new Set([
      ...CATEGORIES.map((c) => c.id),
      ...activeCategories.map((c) => c.id),
      ...deletedCategories.map((c) => c.id),
    ]);
    const id = slugifyCategoryId(name, allKnownIds);
    const note = newCatNote.trim();
    const newCat = {
      id,
      name,
      group: newCatGroup,
      ...(note ? { note } : {}),
    };

    // Atomic per-category key so concurrent edits never wipe out other custom categories
    applyLocalOverrides(
      {
        [`__cat__${id}`]: JSON.stringify(newCat),
        [`__del_cat__${id}`]: "",
      },
      true
    );
    setNewCatName("");
    setNewCatNote("");
    showToast(`Added category "${name}".`, "success");
  };

  const handleDeleteCategory = (cat) => {
    if (!cat || cat.id === "all") return;
    applyLocalOverrides({ [`__del_cat__${cat.id}`]: "1" }, true);
    setConfirmDeleteCatId(null);
    showToast(`Removed category "${cat.name}".`, "info");
  };

  const handleRestoreCategory = (catId) => {
    applyLocalOverrides({ [`__del_cat__${catId}`]: "" }, true);
    showToast("Category restored.", "success");
  };

  const handleMoveCategory = (catId, direction) => {
    const orderedIds = activeCategories
      .filter((c) => c.id !== "all")
      .map((c) => c.id);
    const idx = orderedIds.indexOf(catId);
    const targetIdx = idx + direction;
    if (idx === -1 || targetIdx < 0 || targetIdx >= orderedIds.length) return;
    const next = [...orderedIds];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    applyLocalOverrides({ __category_order: JSON.stringify(next) }, true);
  };

  const handleDropCategory = (sourceId, targetId) => {
    setDraggedCatId(null);
    setDragOverCatId(null);
    if (!sourceId || !targetId || sourceId === targetId) return;
    const orderedIds = activeCategories
      .filter((c) => c.id !== "all")
      .map((c) => c.id);
    const fromIdx = orderedIds.indexOf(sourceId);
    const toIdx = orderedIds.indexOf(targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...orderedIds];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    applyLocalOverrides({ __category_order: JSON.stringify(next) }, true);
  };

  const handleToggleCategoryGroup = (cat) => {
    const currentGroup = getCategoryGroup(cat, activeCategories);
    const nextGroup = currentGroup === "drinks" ? "dishes" : "drinks";
    applyLocalOverrides({ [`__cat_group__${cat.id}`]: nextGroup }, true);
    showToast(`Moved "${cat.name}" to ${nextGroup === "drinks" ? "Drinks" : "Dishes"}.`, "info");
  };

  const handleResetCategoryOrder = () => {
    applyLocalOverrides({ __category_order: "" }, true);
    showToast("Reset tab & section order to default.", "info");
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
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }

    let localSaved = true;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
    } catch {
      localSaved = false;
    }

    try {
      window.dispatchEvent(new Event("paramount_images_updated"));
    } catch {
      // Ignore event dispatch errors
    }

    if (cloudConfiguredRef.current !== false) {
      // Only push keys actually edited in this session or queued from failed saves,
      // so stale localStorage on one device never overwrites newer images from another device.
      const toPush = {
        ...failedQueueRef.current,
        ...pendingUpdatesRef.current,
      };
      pendingUpdatesRef.current = {};
      for (const k of dirtyKeysRef.current) {
        if (Object.prototype.hasOwnProperty.call(overrides, k)) {
          toPush[k] = overrides[k];
        }
      }

      if (Object.keys(toPush).length === 0) {
        showToast("All changes are already saved in database.", "success");
        return;
      }

      pushUpdatesToCloud(toPush, {
        replaceAll: false,
        notifySuccess: true,
        forceAttempt: true,
      });
    } else if (localSaved) {
      showToast("Saved locally. Connect Live Sync to publish to other devices.", "info");
    } else {
      showToast("Browser storage is full. Use image URLs or connect Live Sync.", "error");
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
    return resolvedItems.map(({ base, merged }) => {
      const isCustom = customItemIds.has(base.id);
      const isModified =
        !isCustom &&
        (merged.name !== base.name ||
          (merged.description || "") !== (base.description || "") ||
          merged.category !== base.category ||
          (merged.price ?? null) !== (base.price ?? null) ||
          (merged.priceRange || "") !== (base.priceRange || "") ||
          (merged.image || "") !== (base.image || "") ||
          (merged.image2 || "") !== (base.image2 || ""));
      const group = getCategoryGroup(merged.category, activeCategories);
      return { base, merged, isModified, isCustom, group };
    });
  }, [resolvedItems, customItemIds, activeCategories]);

  const counts = useMemo(() => {
    let withImage = 0;
    let dual = 0;
    let dishes = 0;
    let drinks = 0;
    mergedItems.forEach(({ merged, group }) => {
      const has1 = Boolean(merged.image?.trim());
      const has2 = Boolean(merged.image2?.trim());
      if (has1 || has2) withImage++;
      if (has1 && has2) dual++;
      if (group === "drinks") drinks++;
      else dishes++;
    });
    return {
      total: mergedItems.length,
      withImage,
      missing: mergedItems.length - withImage,
      dual,
      dishes,
      drinks,
      removed: deletedItems.length,
    };
  }, [mergedItems, deletedItems.length]);

  const visibleSubCategories = useMemo(() => {
    if (mainGroup === "all") return activeCategories;
    return activeCategories.filter(
      (c) => c.id === "all" || getCategoryGroup(c, activeCategories) === mainGroup
    );
  }, [activeCategories, mainGroup]);

  useEffect(() => {
    if (
      selectedCategory !== "all" &&
      !visibleSubCategories.some((c) => c.id === selectedCategory)
    ) {
      setSelectedCategory("all");
    }
  }, [selectedCategory, visibleSubCategories]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const source = filterMode === "removed" ? deletedItems : mergedItems;
    return source.filter(({ base, merged, group }) => {
      const itemGroup = group || getCategoryGroup(merged.category, activeCategories);
      if (mainGroup !== "all" && itemGroup !== mainGroup) {
        return false;
      }
      if (selectedCategory !== "all" && merged.category !== selectedCategory) {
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
          merged.category.toLowerCase().includes(q) ||
          (merged.description || "").toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [mergedItems, deletedItems, mainGroup, selectedCategory, filterMode, searchQuery, activeCategories]);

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
          className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl shadow-xl border text-xs font-medium flex items-center gap-3 ${toast.type === "error"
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
                    title={cloudBackend || "Saving changes"}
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
                    {cloudStatus === "synced" && lastSavedAt
                      ? `Saved ${lastSavedAt}`
                      : "Live"}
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
                    onClick={handleDownloadCode}
                    className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-white/5 cursor-pointer"
                  >
                    Download menuData.js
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
                      className={`text-[10px] font-semibold ${notifyEnabled ? "text-emerald-400" : "text-slate-500"
                        }`}
                    >
                      {notifyEnabled ? "ON" : "OFF"}
                    </span>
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

      {/* Fail-safe Unsaved Changes Banner */}
      {(cloudStatus === "error" || (unsavedCount > 0 && cloudStatus !== "saving")) && (
        <div className="bg-[#231417] border-b border-red-500/35">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="text-red-200">
              <span className="font-semibold text-red-100">
                {unsavedCount > 0
                  ? `${unsavedCount} unsaved ${unsavedCount === 1 ? "change" : "changes"} queued locally.`
                  : "Could not save changes to database."}
              </span>{" "}
              {saveError && <span className="text-red-300/90">{saveError}</span>}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleRetrySave}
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
                  const active = filterMode === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setFilterMode(tab.key)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${active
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

          {/* Main Group Switcher (Dishes / Drinks) */}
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
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors border cursor-pointer ${active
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
              const isSelected = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-colors border shrink-0 cursor-pointer ${isSelected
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
              ` in ${activeCategories.find((c) => c.id === selectedCategory)?.name || selectedCategory}`}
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
          {filteredItems.map(({ base, merged, isModified, isCustom }) => {
            if (filterMode === "removed") {
              return (
                <div
                  key={base.id}
                  className="bg-[#111319] border border-white/10 rounded-2xl p-4 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[11px] mb-1">
                      <span className="font-mono text-slate-400 bg-[#08090C] border border-white/10 px-2 py-0.5 rounded">
                        {base.id}
                      </span>
                      <span className="uppercase tracking-wider text-slate-400">
                        {merged.category}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-slate-200 truncate">
                      {merged.name}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRestoreDish(base.id)}
                    className="px-3 py-1.5 bg-[#DFB76C] hover:bg-[#E7C47E] text-black font-semibold text-xs rounded-lg shrink-0 cursor-pointer transition-colors"
                  >
                    Restore
                  </button>
                </div>
              );
            }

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
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-slate-400 bg-[#08090C] border border-white/10 px-2 py-0.5 rounded shrink-0">
                      {base.id}
                    </span>
                    <select
                      value={merged.category}
                      onChange={(e) => handleCategoryChange(base.id, e.target.value)}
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
                    {isCustom && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[10px] font-medium shrink-0">
                        Added
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    {isModified && (
                      <button
                        type="button"
                        onClick={() => handleResetItem(base)}
                        className="text-slate-400 hover:text-white underline underline-offset-2 cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                    {confirmDeleteDishId === base.id ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDeleteDish(merged)}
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
                        onClick={() => setConfirmDeleteDishId(base.id)}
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
                    className={`relative w-20 h-20 sm:w-24 sm:h-24 rounded-xl overflow-hidden shrink-0 border ${hasUrl1 || hasUrl2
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

                    <div>
                      <label className="block text-[11px] font-medium text-slate-400 mb-1">
                        Description (optional)
                      </label>
                      <input
                        type="text"
                        value={merged.description || ""}
                        onChange={(e) =>
                          handleDescriptionChange(base.id, e.target.value)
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
              Connect your MongoDB database in Vercel once so edits to dish names, prices, and images publish to all devices immediately:
            </p>
            <div className="p-3.5 rounded-xl bg-[#08090C] border border-white/10 space-y-1.5">
              <p className="font-semibold text-[#DFB76C]">Connect MongoDB</p>
              <ol className="list-decimal list-inside text-slate-300 space-y-1">
                <li>In Vercel &rarr; Settings &rarr; Environment Variables, add <code className="text-white">MONGODB_URI</code> with your connection string (and optionally <code className="text-white">MONGODB_DB</code>, default <code className="text-white">paramount</code>).</li>
                <li>In MongoDB Atlas &rarr; Network Access, allow <code className="text-white">0.0.0.0/0</code>, then redeploy.</li>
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
                  To create and manage multiple admin accounts directly in the browser, add <code className="text-white">MONGODB_URI</code> in Vercel Environment Variables and redeploy.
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
              <h3 className="font-bold text-base text-white">
                Manage Categories
              </h3>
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

            {/* Active Categories */}
            <div className="p-4 rounded-xl bg-[#08090C] border border-white/10 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-white">Active Categories &amp; Order</p>
                  <p className="text-[11px] text-slate-500">
                    Drag or use arrows to reorder tabs &amp; menu sections
                  </p>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  {parseJsonArray(overrides.__category_order).length > 0 && (
                    <button
                      type="button"
                      onClick={handleResetCategoryOrder}
                      className="text-[11px] text-[#DFB76C] hover:underline cursor-pointer"
                    >
                      Reset Order
                    </button>
                  )}
                  <span className="text-[11px] text-slate-500">
                    {Math.max(0, activeCategories.length - 1)} total
                  </span>
                </div>
              </div>
              <div className="divide-y divide-white/5 max-h-72 overflow-y-auto pr-1">
                {activeCategories
                  .filter((c) => c.id !== "all")
                  .map((cat, idx, arr) => {
                    const itemCount = mergedItems.filter(
                      ({ merged }) => merged.category === cat.id
                    ).length;
                    const isCustom = customCategoryIds.has(cat.id);
                    const isConfirming = confirmDeleteCatId === cat.id;
                    const catGroup = getCategoryGroup(cat, activeCategories);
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
                                  catGroup === "drinks"
                                    ? "bg-sky-500/10 border-sky-500/30 text-sky-300 hover:bg-sky-500/20"
                                    : "bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20"
                                }`}
                              >
                                {catGroup === "drinks" ? "Drinks" : "Dishes"}
                              </button>
                              {isCustom && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[10px]">
                                  Added
                                </span>
                              )}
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

            {/* Removed Built-in Categories */}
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
