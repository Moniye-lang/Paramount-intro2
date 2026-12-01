import React, { useState, useEffect, useMemo, useRef } from "react";
import { MENU_ITEMS, CATEGORIES } from "../data/menuData";

const STORAGE_KEY = "paramount_menu_images";
const PIN_KEY = "paramount_admin_authenticated";
const PIN_VALUE_KEY = "paramount_admin_pin";
const DEFAULT_PIN = "paramount";

export default function AdminPage() {
  // Authentication state
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    try {
      return localStorage.getItem(PIN_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState("");

  // Helper to extract clean direct image URLs (e.g. from Google Images redirect)
  const cleanUrl = (raw) => {
    if (!raw) return "";
    let trimmed = raw.trim();
    if (trimmed.includes("google.com/imgres") || trimmed.includes("google.com/url")) {
      try {
        const urlObj = new URL(trimmed);
        const directImg = urlObj.searchParams.get("imgurl");
        if (directImg) return decodeURIComponent(directImg);
      } catch {}
    }
    return trimmed;
  };

  // Image mappings: { [itemId]: url1, [`${itemId}_2`]: url2 }
  const [images, setImages] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      const parsed = saved ? JSON.parse(saved) : {};
      // Merge with default items in menuData
      const initial = {};
      MENU_ITEMS.forEach((item) => {
        // Image 1
        let img1 = item.image || "";
        if (parsed[item.id] !== undefined) {
          if (typeof parsed[item.id] === "object" && parsed[item.id] !== null) {
            img1 = parsed[item.id].image || "";
          } else if (typeof parsed[item.id] === "string") {
            img1 = parsed[item.id];
          }
        }
        initial[item.id] = img1;

        // Image 2 (for "or" options)
        let img2 = item.image2 || "";
        if (parsed[`${item.id}_2`] !== undefined) {
          img2 = parsed[`${item.id}_2`];
        } else if (typeof parsed[item.id] === "object" && parsed[item.id]?.image2) {
          img2 = parsed[item.id].image2;
        }
        initial[`${item.id}_2`] = img2;
      });
      return initial;
    } catch {
      const initial = {};
      MENU_ITEMS.forEach((item) => {
        initial[item.id] = item.image || "";
        initial[`${item.id}_2`] = item.image2 || "";
      });
      return initial;
    }
  });

  // Image load test tracking: { [itemId]: "loaded" | "error" | "testing" }
  const [imageStatus, setImageStatus] = useState({});

  // Which items have 2nd image field expanded
  const [expandedDual, setExpandedDual] = useState({});

  // UI Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [filterMode, setFilterMode] = useState("all"); // "all" | "missing" | "has_image" | "dual"

  // Toast / feedback message
  const [toast, setToast] = useState(null);

  // Modal states
  const [previewModalImg, setPreviewModalImg] = useState(null);
  const [jsonModalOpen, setJsonModalOpen] = useState(false);
  const [jsonInput, setJsonInput] = useState("");
  const [isSavingDirect, setIsSavingDirect] = useState(false);
  const [setupModalOpen, setSetupModalOpen] = useState(false);

  // Live online cloud sync states
  const [cloudStatus, setCloudStatus] = useState("checking"); // "checking" | "ready" | "unconfigured" | "saving" | "synced" | "error"
  const [cloudBackend, setCloudBackend] = useState("");
  const [pinChecking, setPinChecking] = useState(false);
  const cloudConfiguredRef = useRef(null);
  const pendingUpdatesRef = useRef({});
  const syncTimerRef = useRef(null);
  const writeChainRef = useRef(Promise.resolve());
  const justPastedRef = useRef(false);

  const getActivePin = () => {
    try {
      return localStorage.getItem(PIN_VALUE_KEY) || DEFAULT_PIN;
    } catch {
      return DEFAULT_PIN;
    }
  };

  // Load live online images when portal opens
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;

    const loadCloudStatus = async () => {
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
          setCloudBackend(data.backend || "Live Cloud Sync");
          setCloudStatus("ready");
          if (data.images && Object.keys(data.images).length > 0) {
            setImages((prev) => {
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

    loadCloudStatus();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  // Show Toast
  const showToast = (message, type = "success") => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  // Push batched image updates to /api/images sequentially (never drops rapid pastes)
  const pushUpdatesToCloud = (updates, { replaceAll = false, notifySuccess = false, forceAttempt = false } = {}) => {
    writeChainRef.current = writeChainRef.current.then(async () => {
      if (cloudConfiguredRef.current === false && !forceAttempt) return;
      setCloudStatus("saving");
      try {
        const res = await fetch("/api/images", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-admin-pin": getActivePin(),
          },
          body: JSON.stringify(replaceAll ? { images: updates } : { updates }),
        });

        if (res.status === 401) {
          setCloudStatus("error");
          try {
            localStorage.removeItem(PIN_KEY);
            localStorage.removeItem(PIN_VALUE_KEY);
          } catch {}
          setIsAuthenticated(false);
          setPinError("Admin PIN did not match server PIN. Please re-enter PIN.");
          return;
        }

        const data = await res.json().catch(() => ({}));
        if (res.status === 503 || data.configured === false) {
          cloudConfiguredRef.current = false;
          setCloudStatus("unconfigured");
          if (notifySuccess) {
            setSetupModalOpen(true);
          }
          return;
        }
        if (!res.ok) {
          setCloudStatus("error");
          showToast(data.error || "Failed to sync image online.", "error");
          return;
        }

        cloudConfiguredRef.current = true;
        if (data.backend) setCloudBackend(data.backend);
        setCloudStatus("synced");
        window.dispatchEvent(new Event("paramount_images_updated"));
        if (notifySuccess) {
          showToast("Synced online! Visible to all customers immediately.", "success");
        }
      } catch {
        setCloudStatus("error");
        showToast("Network error while syncing online.", "error");
      }
    });
    return writeChainRef.current;
  };

  const scheduleCloudSync = (key, url, immediate = false) => {
    pendingUpdatesRef.current[key] = url;
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
    }
    syncTimerRef.current = setTimeout(() => {
      const batch = { ...pendingUpdatesRef.current };
      pendingUpdatesRef.current = {};
      if (Object.keys(batch).length > 0) {
        pushUpdatesToCloud(batch);
      }
    }, immediate ? 60 : 450);
  };

  // Handle PIN Unlock (verifies against server PIN when cloud sync is active, otherwise default PIN)
  const handleUnlock = async (e) => {
    e.preventDefault();
    const trimmed = pinInput.trim();
    if (!trimmed) {
      setPinError("Please enter the Admin PIN (default: paramount).");
      return;
    }

    setPinChecking(true);
    try {
      const res = await fetch("/api/images", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-pin": trimmed,
        },
        body: JSON.stringify({ verifyOnly: true }),
      });

      if (res.status === 401) {
        setPinError("Invalid PIN. (Default: paramount)");
        return;
      }

      if (res.status === 503 || res.status === 404) {
        if (trimmed.toLowerCase() !== DEFAULT_PIN.toLowerCase() && trimmed !== "1234") {
          setPinError("Invalid PIN. (Default: paramount)");
          return;
        }
      }

      setIsAuthenticated(true);
      try {
        localStorage.setItem(PIN_KEY, "true");
        localStorage.setItem(PIN_VALUE_KEY, trimmed);
      } catch {}
      setPinError("");
    } catch {
      if (trimmed.toLowerCase() === DEFAULT_PIN.toLowerCase() || trimmed === "1234") {
        setIsAuthenticated(true);
        try {
          localStorage.setItem(PIN_KEY, "true");
          localStorage.setItem(PIN_VALUE_KEY, trimmed);
        } catch {}
        setPinError("");
      } else {
        setPinError("Invalid PIN. (Default: paramount)");
      }
    } finally {
      setPinChecking(false);
    }
  };

  const handleLogout = () => {
    try {
      localStorage.removeItem(PIN_KEY);
      localStorage.removeItem(PIN_VALUE_KEY);
    } catch {}
    setIsAuthenticated(false);
  };

  // Update single item image URL & auto-save to browser + live online API
  const handleImageChange = (key, rawUrl, immediate = false) => {
    const url = cleanUrl(rawUrl);
    const shouldPushNow = immediate || justPastedRef.current;
    justPastedRef.current = false;

    setImages((prev) => {
      const updated = {
        ...prev,
        [key]: url,
      };
      // Auto-save immediately to localStorage
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
        window.dispatchEvent(new Event("paramount_images_updated"));
      } catch {}
      return updated;
    });

    // Queue immediate or debounced live online sync
    scheduleCloudSync(key, url, shouldPushNow);

    // Reset test status for this item
    setImageStatus((prev) => ({
      ...prev,
      [key]: url ? "testing" : "empty",
    }));
  };

  // Handle direct file upload from phone or computer
  const handleFileUpload = (key, file, label = "image") => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      showToast("Please select a valid image file (JPG, PNG, WebP, etc.).", "error");
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        // Optimize and compress image using HTML5 canvas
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
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.85);

        handleImageChange(key, dataUrl, true);
        showToast(
          cloudConfiguredRef.current
            ? `Uploaded ${label} and publishing online!`
            : `Uploaded ${label} and saved to browser!`,
          "success"
        );
      };
      img.onerror = () => {
        showToast("Failed to process image file.", "error");
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  };

  // Paste from clipboard helper
  const handlePasteFromClipboard = async (key) => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        handleImageChange(key, text, true);
        showToast(
          cloudConfiguredRef.current
            ? `Pasted & synced online immediately!`
            : `Pasted & saved to browser!`,
          "success"
        );
      }
    } catch (err) {
      showToast("Clipboard access denied. Please paste manually into the input box.", "error");
    }
  };

  // Test single image load
  const testImageUrl = (key, rawUrl) => {
    const url = cleanUrl(rawUrl);
    if (!url) {
      setImageStatus((prev) => ({ ...prev, [key]: "empty" }));
      return;
    }
    setImageStatus((prev) => ({ ...prev, [key]: "testing" }));
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.src = url;
    img.onload = () => {
      setImageStatus((prev) => ({ ...prev, [key]: "loaded" }));
    };
    img.onerror = () => {
      setImageStatus((prev) => ({ ...prev, [key]: "error" }));
    };
  };

  // Save to LocalStorage + force full online sync
  const handleSaveToBrowser = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(images));
      window.dispatchEvent(new Event("paramount_images_updated"));
      if (cloudConfiguredRef.current !== false) {
        pushUpdatesToCloud(images, { replaceAll: true, notifySuccess: true, forceAttempt: true });
      } else {
        showToast("Saved to browser! Connect Live Online Sync so customers see updates automatically.", "info");
      }
    } catch (err) {
      showToast("Failed to save to browser storage.", "error");
    }
  };

  // Direct Codebase Save (Vite Dev Server API)
  const handleSaveToCodebase = async () => {
    setIsSavingDirect(true);
    handleSaveToBrowser();
    try {
      const res = await fetch("/api/save-menu", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ images }),
      });
      if (res.ok) {
        const data = await res.json();
        showToast(`Saved ${data.count || "all"} images directly to src/data/menuData.js!`, "success");
      } else {
        showToast("Direct codebase save is available in local 'npm run dev'. Use 'Download JS' below to update your git repo.", "info");
      }
    } catch (err) {
      showToast("Direct codebase save is available in local 'npm run dev'. Use 'Download JS' below to update your git repo.", "info");
    } finally {
      setIsSavingDirect(false);
    }
  };

  // Generate full menuData.js file content
  const generateMenuDataCode = () => {
    const updatedItems = MENU_ITEMS.map((item) => {
      const img1 = images[item.id] !== undefined ? images[item.id] : item.image || "";
      const img2 = images[`${item.id}_2`] !== undefined ? images[`${item.id}_2`] : item.image2 || "";
      return {
        ...item,
        image: img1,
        image2: img2,
      };
    });

    return `// Paramount Place Official Dining & Lounge Menu\n// Generated via Paramount Menu Admin\n\nexport const CATEGORIES = ${JSON.stringify(
      CATEGORIES,
      null,
      2
    )};\n\nexport const MENU_ITEMS = ${JSON.stringify(updatedItems, null, 2)};\n`;
  };

  // Copy updated code to clipboard
  const handleCopyCode = async () => {
    try {
      const code = generateMenuDataCode();
      await navigator.clipboard.writeText(code);
      showToast("Copied updated menuData.js code to clipboard!", "success");
    } catch (err) {
      showToast("Failed to copy code to clipboard.", "error");
    }
  };

  // Download menuData.js
  const handleDownloadCode = () => {
    const code = generateMenuDataCode();
    const blob = new Blob([code], { type: "text/javascript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "menuData.js";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast("Downloaded menuData.js! Replace src/data/menuData.js with this file and git push.", "success");
  };

  // Export JSON Mappings
  const handleExportJSON = () => {
    const blob = new Blob([JSON.stringify(images, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "paramount_images_backup.json";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast("Downloaded images backup JSON!", "success");
  };

  // Import JSON Mappings
  const handleImportJSON = () => {
    try {
      const parsed = JSON.parse(jsonInput);
      if (typeof parsed !== "object" || parsed === null) {
        throw new Error("Invalid JSON format");
      }
      setImages((prev) => {
        const updated = { ...prev, ...parsed };
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
          window.dispatchEvent(new Event("paramount_images_updated"));
        } catch {}
        return updated;
      });
      pushUpdatesToCloud(parsed, { notifySuccess: true });
      setJsonModalOpen(false);
      setJsonInput("");
      showToast("Imported images successfully and saved to menu!", "success");
    } catch (err) {
      showToast("Invalid JSON. Please provide a valid JSON object of { id: url }", "error");
    }
  };

  // Compute Statistics
  const stats = useMemo(() => {
    const total = MENU_ITEMS.length;
    let withImage = 0;
    let withDualImages = 0;
    MENU_ITEMS.forEach((item) => {
      const url1 = images[item.id];
      const url2 = images[`${item.id}_2`];
      const has1 = url1 && url1.trim().length > 0;
      const has2 = url2 && url2.trim().length > 0;
      if (has1 || has2) withImage++;
      if (has1 && has2) withDualImages++;
    });
    const missing = total - withImage;
    const percentage = total > 0 ? Math.round((withImage / total) * 100) : 0;
    return { total, withImage, withDualImages, missing, percentage };
  }, [images]);

  // Filtered Items for Display
  const filteredItems = useMemo(() => {
    return MENU_ITEMS.filter((item) => {
      // Category filter
      if (selectedCategory !== "all" && item.category !== selectedCategory) {
        return false;
      }

      const img1 = images[item.id] || "";
      const img2 = images[`${item.id}_2`] || "";
      const has1 = img1.trim().length > 0;
      const has2 = img2.trim().length > 0;
      const hasAny = has1 || has2;
      const hasDual = has1 && has2;

      // Filter modes
      if (filterMode === "missing" && hasAny) return false;
      if (filterMode === "has_image" && !hasAny) return false;
      if (filterMode === "dual" && !hasDual) return false;

      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchName = item.name.toLowerCase().includes(q);
        const matchId = item.id.toLowerCase().includes(q);
        const matchCategory = item.category.toLowerCase().includes(q);
        const matchDesc = item.description?.toLowerCase().includes(q);
        const matchUrl1 = img1.toLowerCase().includes(q);
        const matchUrl2 = img2.toLowerCase().includes(q);
        if (!matchName && !matchId && !matchCategory && !matchDesc && !matchUrl1 && !matchUrl2) {
          return false;
        }
      }

      return true;
    });
  }, [images, selectedCategory, filterMode, searchQuery]);

  // If not authenticated, render PIN lock screen
  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-[#08090C] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-[#12141A] border border-[#DFB76C]/30 rounded-3xl p-8 shadow-2xl shadow-black relative overflow-hidden">
          <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-transparent via-[#DFB76C] to-transparent" />
          
          <div className="text-center mb-6">
            <img
              src="/logo.jpg"
              alt="Paramount Place"
              className="h-20 w-auto mx-auto object-contain rounded-2xl border border-[#DFB76C]/40 mb-4 shadow-lg shadow-black"
            />
            <h1 className="font-serif text-2xl font-black tracking-wider text-[#DFB76C] uppercase">
              Paramount Place
            </h1>
            <p className="text-xs uppercase tracking-widest text-slate-400 mt-1 font-semibold">
              Menu Media & Image Admin
            </p>
          </div>

          <form onSubmit={handleUnlock} className="space-y-4">
            <div>
              <label className="block text-xs uppercase tracking-wider font-bold text-slate-300 mb-1.5">
                Admin Passcode / PIN
              </label>
              <input
                type="password"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="Enter PIN (default: paramount)"
                autoFocus
                className="w-full px-4 py-3 rounded-xl bg-[#08090C] border border-[#DFB76C]/30 focus:border-[#DFB76C] focus:outline-none text-white text-center font-mono tracking-widest text-lg placeholder:text-slate-600 transition-colors"
              />
              {pinError && (
                <p className="text-xs text-red-400 font-medium mt-1.5 text-center">
                  {pinError}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={pinChecking}
              className="w-full py-3.5 px-4 bg-gradient-to-r from-[#DFB76C] to-[#C5A059] hover:brightness-110 active:scale-95 disabled:opacity-60 text-black font-extrabold uppercase tracking-wider text-xs rounded-xl transition-all shadow-lg shadow-[#DFB76C]/20 cursor-pointer"
            >
              {pinChecking ? "Verifying PIN..." : "Enter Admin Portal"}
            </button>

            <div className="text-center pt-2">
              <a
                href="/menu"
                className="text-xs text-slate-400 hover:text-[#DFB76C] transition-colors underline"
              >
                &larr; Back to Public Menu
              </a>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#08090C] text-slate-100 flex flex-col font-sans selection:bg-[#DFB76C]/30 selection:text-[#DFB76C]">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-5 py-3.5 rounded-xl shadow-2xl flex items-center gap-3 border text-xs sm:text-sm font-semibold transition-all transform animate-bounce ${
            toast.type === "success"
              ? "bg-[#0E2A1A] border-emerald-500/50 text-emerald-300"
              : toast.type === "error"
              ? "bg-[#2D0D12] border-red-500/50 text-red-300"
              : "bg-[#1B2234] border-blue-500/50 text-blue-300"
          }`}
        >
          <span>{toast.message}</span>
          <button
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white"
          >
            &times;
          </button>
        </div>
      )}

      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-40 bg-[#0C0E14]/95 backdrop-blur-md border-b border-[#DFB76C]/25 shadow-lg shadow-black/40">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/logo.jpg"
              alt="Paramount Place"
              className="h-10 sm:h-12 w-auto object-contain rounded-xl border border-[#DFB76C]/40 shadow-md"
            />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-serif font-black tracking-wider text-[#DFB76C] text-sm sm:text-base uppercase">
                  Paramount Place
                </h1>
                <span className="px-2 py-0.5 rounded-full bg-[#DFB76C]/15 border border-[#DFB76C]/40 text-[#DFB76C] text-[10px] font-bold uppercase tracking-wider">
                  Dual Image Admin
                </span>
                {cloudStatus === "saving" && (
                  <span className="px-2 py-0.5 rounded-full bg-blue-500/20 border border-blue-400/50 text-blue-300 text-[10px] font-bold">
                    ⏳ Syncing online...
                  </span>
                )}
                {(cloudStatus === "ready" || cloudStatus === "synced") && (
                  <span
                    title={`Connected to ${cloudBackend}`}
                    className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold"
                  >
                    🌐 Live Online
                  </span>
                )}
                {cloudStatus === "unconfigured" && (
                  <button
                    type="button"
                    onClick={() => setSetupModalOpen(true)}
                    className="px-2 py-0.5 rounded-full bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/50 text-amber-300 text-[10px] font-bold cursor-pointer transition-colors"
                  >
                    ⚠️ Setup Live Sync
                  </button>
                )}
              </div>
              <p className="text-[11px] text-slate-400 hidden sm:block">
                {cloudStatus === "ready" || cloudStatus === "synced" || cloudStatus === "saving"
                  ? "Every pasted URL or uploaded photo goes live online for all devices automatically!"
                  : "Upload 1 image or 2 split images for \"or\" dishes • Auto-saves instantly"}
              </p>
            </div>
          </div>

          {/* Action Header Buttons */}
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={handleSaveToBrowser}
              title="Saves to browser storage so live menu updates immediately"
              className="px-3 sm:px-4 py-2 bg-gradient-to-r from-[#DFB76C] to-[#C5A059] text-black font-extrabold text-xs uppercase tracking-wider rounded-xl hover:brightness-110 active:scale-95 transition-all shadow-md shadow-[#DFB76C]/20 flex items-center gap-1.5 cursor-pointer"
            >
              <span>💾</span>
              <span>Save All</span>
            </button>

            <button
              onClick={handleSaveToCodebase}
              disabled={isSavingDirect}
              title="Automatically updates src/data/menuData.js when running npm run dev"
              className="px-3 py-2 bg-[#1A1E29] hover:bg-[#252B3A] border border-[#DFB76C]/30 text-white font-bold text-xs uppercase tracking-wider rounded-xl transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <span>💻</span>
              <span className="hidden md:inline">Save to</span> Project
            </button>

            <button
              onClick={handleCopyCode}
              title="Copy the updated menuData.js code to clipboard"
              className="px-3 py-2 bg-[#1A1E29] hover:bg-[#252B3A] border border-[#DFB76C]/30 text-white font-bold text-xs uppercase tracking-wider rounded-xl transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <span>📋</span>
              <span className="hidden md:inline">Copy</span> Code
            </button>

            <button
              onClick={handleDownloadCode}
              title="Download updated menuData.js file"
              className="px-3 py-2 bg-[#1A1E29] hover:bg-[#252B3A] border border-[#DFB76C]/30 text-white font-bold text-xs uppercase tracking-wider rounded-xl transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <span>📥</span>
              <span className="hidden md:inline">Download</span> JS
            </button>

            <a
              href="/menu"
              target="_blank"
              rel="noreferrer"
              className="px-3 py-2 bg-[#0C1220] hover:bg-[#131C30] border border-blue-500/30 text-blue-300 font-bold text-xs uppercase tracking-wider rounded-xl transition-all flex items-center gap-1.5"
            >
              <span>👁️</span>
              <span className="hidden sm:inline">Live</span> Menu &nearr;
            </a>

            <button
              onClick={handleLogout}
              className="p-2 text-slate-400 hover:text-red-400 rounded-lg hover:bg-red-500/10 transition-colors"
              title="Lock Admin"
            >
              🔒
            </button>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 flex-1 w-full space-y-6">
        {/* Progress & Statistics Banner */}
        <div className="bg-[#12141A] border border-[#DFB76C]/25 rounded-2xl p-4 sm:p-6 shadow-xl relative overflow-hidden">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div>
              <h2 className="font-serif font-black text-lg sm:text-xl text-white tracking-wide flex items-center gap-2">
                <span>Menu Media & Image Manager</span>
                <span className="text-xs font-sans font-bold px-2 py-0.5 rounded-full bg-[#DFB76C]/20 border border-[#DFB76C]/50 text-[#DFB76C]">
                  Split Images Supported
                </span>
              </h2>
              <p className="text-xs sm:text-sm text-slate-300 mt-0.5">
                Upload photos directly (📁 Upload) or paste URLs. For dishes with "or" / multiple options, add a 2nd image and they automatically share the space!
              </p>
            </div>

            {/* Quick Stat Badges */}
            <div className="flex items-center gap-2 sm:gap-4 flex-wrap">
              <div className="px-3 py-2 rounded-xl bg-[#08090C] border border-[#DFB76C]/20 text-center">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Items</span>
                <span className="text-lg font-black text-white">{stats.total}</span>
              </div>
              <div className="px-3 py-2 rounded-xl bg-[#0E2417] border border-emerald-500/30 text-center">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-emerald-400">With Images</span>
                <span className="text-lg font-black text-emerald-300">{stats.withImage}</span>
              </div>
              <div className="px-3 py-2 rounded-xl bg-[#1C1A2E] border border-purple-500/30 text-center">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-purple-300">Dual / Split</span>
                <span className="text-lg font-black text-purple-200">{stats.withDualImages}</span>
              </div>
              <div className="px-3 py-2 rounded-xl bg-[#291417] border border-amber-500/30 text-center">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-amber-400">Missing</span>
                <span className="text-lg font-black text-amber-300">{stats.missing}</span>
              </div>
              <div className="px-3 py-2 rounded-xl bg-[#1A172A] border border-[#DFB76C]/30 text-center">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-[#DFB76C]">Progress</span>
                <span className="text-lg font-black text-[#DFB76C]">{stats.percentage}%</span>
              </div>
            </div>
          </div>

          {/* Visual Progress Bar */}
          <div className="mt-4 w-full h-2.5 bg-[#08090C] rounded-full overflow-hidden border border-[#DFB76C]/20">
            <div
              className="h-full bg-gradient-to-r from-[#DFB76C] via-[#F5D77F] to-[#DFB76C] transition-all duration-500"
              style={{ width: `${stats.percentage}%` }}
            />
          </div>

          {/* Public Publishing Info Callout */}
          <div className="mt-4 p-3 rounded-xl bg-[#08090C] border border-[#DFB76C]/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs">
            {cloudStatus === "ready" || cloudStatus === "synced" || cloudStatus === "saving" ? (
              <>
                <div className="flex items-center gap-2">
                  <span className="text-emerald-400 text-sm">🌐</span>
                  <span className="text-slate-300">
                    <strong className="text-emerald-300">Live Online Sync Active ({cloudBackend}):</strong>{" "}
                    {cloudStatus === "saving"
                      ? "Publishing your change online right now..."
                      : "Any image URL you paste or upload goes live on all phones and devices immediately!"}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11px] text-emerald-400 font-bold shrink-0">
                  <span>{cloudStatus === "saving" ? "⏳ Syncing..." : "✓ Online"}</span>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <span className="text-amber-400 text-sm">⚠️</span>
                  <span className="text-slate-300">
                    <strong className="text-amber-300">Browser-only mode:</strong> Images save on this device right away, but need a quick 1-time cloud connection so pastes go live on other phones automatically.
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11px] text-slate-400 shrink-0">
                  <button
                    onClick={() => setSetupModalOpen(true)}
                    className="px-2.5 py-1 bg-[#DFB76C]/20 hover:bg-[#DFB76C]/30 border border-[#DFB76C] text-[#DFB76C] rounded-lg font-bold transition-colors cursor-pointer"
                  >
                    Connect Live Sync
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Secondary Utilities Line */}
          <div className="mt-4 pt-3 border-t border-[#DFB76C]/15 flex items-center justify-between text-xs text-slate-400 flex-wrap gap-2">
            <div className="flex items-center gap-3">
              <span>💡 <strong className="text-slate-300">Tip:</strong> For dishes with "or" options (e.g. Asaro or Plantain), click <strong>+ Add 2nd Image</strong> to split the space side-by-side!</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleExportJSON}
                className="hover:text-[#DFB76C] transition-colors underline cursor-pointer"
              >
                Export JSON Backup
              </button>
              <span>&bull;</span>
              <button
                onClick={() => setJsonModalOpen(true)}
                className="hover:text-[#DFB76C] transition-colors underline cursor-pointer"
              >
                Import JSON Backup
              </button>
            </div>
          </div>
        </div>

        {/* Filter & Search Toolbar */}
        <div className="bg-[#12141A] border border-[#DFB76C]/20 rounded-2xl p-4 shadow-lg space-y-4">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
            {/* Search Input */}
            <div className="relative w-full sm:w-80">
              <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
                🔍
              </span>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search dish, drink, or ID..."
                className="w-full pl-9 pr-8 py-2.5 bg-[#08090C] border border-[#DFB76C]/25 rounded-xl text-white text-xs sm:text-sm focus:border-[#DFB76C] focus:outline-none transition-colors placeholder:text-slate-500"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-white"
                >
                  &times;
                </button>
              )}
            </div>

            {/* Filter Mode Tabs */}
            <div className="flex items-center p-1 bg-[#08090C] border border-[#DFB76C]/20 rounded-xl w-full sm:w-auto overflow-x-auto">
              <button
                onClick={() => setFilterMode("all")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                  filterMode === "all"
                    ? "bg-[#DFB76C] text-black shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                All ({stats.total})
              </button>
              <button
                onClick={() => setFilterMode("missing")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                  filterMode === "missing"
                    ? "bg-amber-500 text-black shadow-sm"
                    : "text-slate-400 hover:text-amber-400"
                }`}
              >
                Needs Image ({stats.missing})
              </button>
              <button
                onClick={() => setFilterMode("has_image")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                  filterMode === "has_image"
                    ? "bg-emerald-500 text-black shadow-sm"
                    : "text-slate-400 hover:text-emerald-400"
                }`}
              >
                Has Image ({stats.withImage})
              </button>
              <button
                onClick={() => setFilterMode("dual")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                  filterMode === "dual"
                    ? "bg-purple-500 text-black shadow-sm"
                    : "text-slate-400 hover:text-purple-300"
                }`}
              >
                Split / Dual ({stats.withDualImages})
              </button>
            </div>
          </div>

          {/* Category Quick Filter Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 pt-1 scrollbar-thin scrollbar-thumb-[#DFB76C]/20">
            {CATEGORIES.map((cat) => {
              const isSelected = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-all border shrink-0 cursor-pointer ${
                    isSelected
                      ? "bg-[#DFB76C]/20 border-[#DFB76C] text-[#DFB76C]"
                      : "bg-[#0C0E14] border-slate-800 text-slate-400 hover:text-white hover:border-slate-700"
                  }`}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>
        </div>

        {/* Results Count Header */}
        <div className="flex items-center justify-between text-xs text-slate-400 px-1">
          <span>
            Showing <strong className="text-white">{filteredItems.length}</strong> items
            {selectedCategory !== "all" && ` in ${CATEGORIES.find((c) => c.id === selectedCategory)?.name}`}
          </span>
          {filteredItems.length > 0 && (
            <span className="text-[11px] text-emerald-400 flex items-center gap-1">
              <span>●</span> Auto-saved to browser
            </span>
          )}
        </div>

        {/* Item Cards List */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredItems.map((item) => {
            const currentUrl1 = images[item.id] || "";
            const currentUrl2 = images[`${item.id}_2`] || "";
            const hasUrl1 = currentUrl1.trim().length > 0;
            const hasUrl2 = currentUrl2.trim().length > 0;
            const isDual = hasUrl1 && hasUrl2;
            const status1 = imageStatus[item.id];
            const status2 = imageStatus[`${item.id}_2`];

            // Detect if item name or description mentions "or" or "/"
            const mentionsOr = /\bor\b|\/|\bwith\b/i.test(item.name) || /\bor\b/i.test(item.description || "");
            const showDualField = expandedDual[item.id] || hasUrl2 || mentionsOr;

            return (
              <div
                key={item.id}
                className="bg-[#12141A] border border-[#DFB76C]/20 hover:border-[#DFB76C]/50 rounded-2xl p-4 transition-all duration-200 shadow-lg shadow-black/40 flex flex-col justify-between gap-3 group"
              >
                {/* Item Details Top */}
                <div className="flex items-start gap-3.5">
                  {/* Thumbnail Preview (Split 50/50 if dual, single if 1) */}
                  <div
                    className={`relative w-24 h-24 sm:w-28 sm:h-28 rounded-xl overflow-hidden shrink-0 border transition-all ${
                      hasUrl1 || hasUrl2
                        ? "border-[#DFB76C]/40"
                        : "border-slate-800 bg-[#0C0E14]"
                    }`}
                  >
                    {isDual ? (
                      /* Live Split Preview */
                      <div className="flex w-full h-full divide-x divide-[#DFB76C]/40 relative">
                        <div
                          onClick={() => setPreviewModalImg(currentUrl1)}
                          className="relative w-1/2 h-full overflow-hidden cursor-pointer group/thumb1"
                          title="Click to zoom Image 1"
                        >
                          <img
                            src={currentUrl1}
                            alt={`${item.name} 1`}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover group-hover/thumb1:scale-110 transition-transform duration-200"
                          />
                          <div className="absolute inset-0 bg-black/30 opacity-0 group-hover/thumb1:opacity-100 flex items-center justify-center transition-opacity text-[10px] text-white">
                            🔍 1
                          </div>
                        </div>

                        <div
                          onClick={() => setPreviewModalImg(currentUrl2)}
                          className="relative w-1/2 h-full overflow-hidden cursor-pointer group/thumb2"
                          title="Click to zoom Image 2"
                        >
                          <img
                            src={currentUrl2}
                            alt={`${item.name} 2`}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover group-hover/thumb2:scale-110 transition-transform duration-200"
                          />
                          <div className="absolute inset-0 bg-black/30 opacity-0 group-hover/thumb2:opacity-100 flex items-center justify-center transition-opacity text-[10px] text-white">
                            🔍 2
                          </div>
                        </div>

                        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 px-1.5 py-0.5 rounded-full bg-black/90 border border-[#DFB76C]/70 text-[8px] font-black uppercase text-[#DFB76C] pointer-events-none shadow">
                          OR
                        </div>
                      </div>
                    ) : hasUrl1 || hasUrl2 ? (
                      /* Live Single Preview */
                      <div
                        onClick={() => setPreviewModalImg(hasUrl1 ? currentUrl1 : currentUrl2)}
                        className="relative w-full h-full overflow-hidden cursor-pointer group/thumb"
                        title="Click to zoom image"
                      >
                        <img
                          src={hasUrl1 ? currentUrl1 : currentUrl2}
                          alt={item.name}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover/thumb:scale-105 transition-transform duration-200"
                        />
                        <div className="absolute inset-0 bg-black/30 opacity-0 group-hover/thumb:opacity-100 flex items-center justify-center transition-opacity text-xs font-bold text-white">
                          🔍 Click to zoom
                        </div>
                      </div>
                    ) : (
                      /* Monogram fallback */
                      <div className="w-full h-full bg-gradient-to-br from-[#0c0e14] to-[#121c33] flex flex-col items-center justify-center p-1.5 text-center">
                        <span className="font-serif text-[10px] text-[#DFB76C] font-bold">
                          PP
                        </span>
                        <span className="text-[8px] text-slate-500 uppercase tracking-tighter mt-0.5">
                          No Image
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Text Information */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#08090C] border border-slate-800 text-slate-400">
                        {item.id}
                      </span>
                      <span className="text-[10px] uppercase tracking-wider font-bold text-[#DFB76C]/90">
                        {item.category}
                      </span>
                      {mentionsOr && (
                        <span className="text-[9px] px-2 py-0.5 rounded-full bg-purple-500/20 border border-purple-500/40 text-purple-300 font-bold uppercase tracking-wider">
                          "OR" Dish
                        </span>
                      )}
                      {item.price && (
                        <span className="text-xs font-extrabold text-[#DFB76C] ml-auto">
                          ₦{item.price.toLocaleString()}
                        </span>
                      )}
                    </div>

                    <h3
                      className="font-serif font-extrabold text-white text-sm sm:text-base leading-snug mt-1 break-words whitespace-normal"
                      style={{ WebkitLineClamp: "unset", display: "block" }}
                    >
                      {item.name}
                    </h3>

                    {item.description && (
                      <p
                        className="text-[11px] text-slate-400 mt-0.5 leading-relaxed break-words whitespace-normal"
                        style={{ WebkitLineClamp: "unset", display: "block" }}
                      >
                        {item.description}
                      </p>
                    )}
                  </div>
                </div>

                {/* Image 1 Controls */}
                <div className="space-y-2 pt-2 border-t border-[#DFB76C]/10">
                  <div>
                    <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1">
                      <span>{showDualField ? "Image 1 (Primary / Option A)" : "Dish Image"}</span>
                      {status1 === "loaded" && (
                        <span className="text-emerald-400 text-[10px]">✓ Loaded</span>
                      )}
                      {status1 === "error" && (
                        <span className="text-red-400 text-[10px]">⚠️ Failed to load</span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap">
                      <input
                        type="text"
                        value={currentUrl1}
                        onPaste={() => {
                          justPastedRef.current = true;
                        }}
                        onChange={(e) => handleImageChange(item.id, e.target.value)}
                        placeholder="Paste image URL (https://... or /menu/...)"
                        className="flex-1 min-w-[170px] px-3 py-1.5 bg-[#08090C] border border-[#DFB76C]/25 rounded-xl text-white text-xs font-mono focus:border-[#DFB76C] focus:outline-none placeholder:text-slate-600 transition-colors"
                      />

                      {/* Direct File Upload Button */}
                      <label
                        title="Upload image 1 from device"
                        className="px-2.5 py-1.5 bg-[#DFB76C]/15 hover:bg-[#DFB76C]/30 border border-[#DFB76C]/40 text-[#DFB76C] rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0 flex items-center gap-1"
                      >
                        <span>📁</span>
                        <span className="text-[11px]">Upload</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleFileUpload(item.id, file, "image 1");
                            e.target.value = "";
                          }}
                        />
                      </label>

                      {/* Paste Button */}
                      <button
                        type="button"
                        onClick={() => handlePasteFromClipboard(item.id)}
                        title="Paste from clipboard"
                        className="px-2 py-1.5 bg-[#1A1E29] hover:bg-[#252B3A] border border-[#DFB76C]/30 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0"
                      >
                        Paste
                      </button>

                      {/* Test Button */}
                      {hasUrl1 && (
                        <button
                          type="button"
                          onClick={() => testImageUrl(item.id, currentUrl1)}
                          title="Test if image loads"
                          className="px-2 py-1.5 bg-[#0C1220] hover:bg-[#131C30] border border-blue-500/30 text-blue-300 rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0"
                        >
                          Test
                        </button>
                      )}

                      {/* Clear Button */}
                      {hasUrl1 && (
                        <button
                          type="button"
                          onClick={() => handleImageChange(item.id, "", true)}
                          title="Clear image"
                          className="p-1.5 text-slate-500 hover:text-red-400 rounded-xl hover:bg-red-500/10 transition-colors shrink-0"
                        >
                          &times;
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Image 2 Controls (for 'or' options) */}
                  {showDualField ? (
                    <div className="pt-1.5 border-t border-slate-800">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-purple-300 mb-1">
                        <span>Image 2 (Split / Option B for "or" dish)</span>
                        {status2 === "loaded" && (
                          <span className="text-emerald-400 text-[10px]">✓ Loaded</span>
                        )}
                        {status2 === "error" && (
                          <span className="text-red-400 text-[10px]">⚠️ Failed to load</span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap">
                        <input
                          type="text"
                          value={currentUrl2}
                          onPaste={() => {
                            justPastedRef.current = true;
                          }}
                          onChange={(e) => handleImageChange(`${item.id}_2`, e.target.value)}
                          placeholder="Paste 2nd option image URL (shares space 50/50)"
                          className="flex-1 min-w-[170px] px-3 py-1.5 bg-[#08090C] border border-purple-500/30 rounded-xl text-white text-xs font-mono focus:border-purple-400 focus:outline-none placeholder:text-slate-600 transition-colors"
                        />

                        {/* Direct File Upload Button 2 */}
                        <label
                          title="Upload image 2 from device"
                          className="px-2.5 py-1.5 bg-purple-500/20 hover:bg-purple-500/30 border border-purple-500/40 text-purple-300 rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0 flex items-center gap-1"
                        >
                          <span>📁</span>
                          <span className="text-[11px]">Upload</span>
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleFileUpload(`${item.id}_2`, file, "image 2");
                              e.target.value = "";
                            }}
                          />
                        </label>

                        {/* Paste Button 2 */}
                        <button
                          type="button"
                          onClick={() => handlePasteFromClipboard(`${item.id}_2`)}
                          title="Paste from clipboard"
                          className="px-2 py-1.5 bg-[#1A1E29] hover:bg-[#252B3A] border border-purple-500/30 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0"
                        >
                          Paste
                        </button>

                        {/* Test Button 2 */}
                        {hasUrl2 && (
                          <button
                            type="button"
                            onClick={() => testImageUrl(`${item.id}_2`, currentUrl2)}
                            title="Test if image 2 loads"
                            className="px-2 py-1.5 bg-[#0C1220] hover:bg-[#131C30] border border-blue-500/30 text-blue-300 rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0"
                          >
                            Test
                          </button>
                        )}

                        {/* Clear Button 2 */}
                        {hasUrl2 && (
                          <button
                            type="button"
                            onClick={() => handleImageChange(`${item.id}_2`, "", true)}
                            title="Clear image 2"
                            className="p-1.5 text-slate-500 hover:text-red-400 rounded-xl hover:bg-red-500/10 transition-colors shrink-0"
                          >
                            &times;
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    /* Button to expand dual image inputs */
                    <button
                      type="button"
                      onClick={() => setExpandedDual((prev) => ({ ...prev, [item.id]: true }))}
                      className="text-[11px] font-semibold text-[#DFB76C]/80 hover:text-[#DFB76C] flex items-center gap-1 pt-0.5 cursor-pointer"
                    >
                      <span>+</span>
                      <span>Add 2nd Image (Split space for "or" options)</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Empty state */}
        {filteredItems.length === 0 && (
          <div className="text-center py-16 bg-[#12141A] border border-[#DFB76C]/20 rounded-2xl p-8">
            <span className="text-4xl">🔍</span>
            <h3 className="font-serif text-lg font-bold text-white mt-3">
              No matching menu items found
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Try adjusting your search query, category, or image status filter.
            </p>
            <button
              onClick={() => {
                setSearchQuery("");
                setSelectedCategory("all");
                setFilterMode("all");
              }}
              className="mt-4 px-4 py-2 bg-[#DFB76C] text-black font-extrabold text-xs uppercase tracking-wider rounded-xl hover:brightness-110 cursor-pointer"
            >
              Reset Filters
            </button>
          </div>
        )}
      </main>

      {/* Floating Save Bar on Mobile */}
      <div className="sm:hidden sticky bottom-0 z-40 bg-[#0C0E14]/95 backdrop-blur-md border-t border-[#DFB76C]/25 p-3 flex items-center justify-between gap-2 shadow-2xl">
        <span className="text-xs text-slate-300">
          <strong className="text-[#DFB76C]">{stats.withImage}</strong> / {stats.total} Images
        </span>
        <button
          onClick={handleSaveToBrowser}
          className="px-4 py-2 bg-gradient-to-r from-[#DFB76C] to-[#C5A059] text-black font-extrabold text-xs uppercase tracking-wider rounded-xl shadow-lg shadow-[#DFB76C]/20"
        >
          Save All Changes
        </button>
      </div>

      {/* Image Preview Lightbox Modal */}
      {previewModalImg && (
        <div
          onClick={() => setPreviewModalImg(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4 cursor-pointer"
        >
          <div className="relative max-w-2xl w-full bg-[#12141A] border border-[#DFB76C]/40 rounded-2xl p-2 shadow-2xl">
            <button
              onClick={() => setPreviewModalImg(null)}
              className="absolute top-4 right-4 z-10 w-8 h-8 rounded-full bg-black/80 text-white flex items-center justify-center hover:bg-black font-bold text-sm"
            >
              &times;
            </button>
            <img
              src={previewModalImg}
              alt="Preview"
              referrerPolicy="no-referrer"
              className="w-full max-h-[80vh] object-contain rounded-xl"
            />
            <div className="p-3 text-center">
              <p className="text-xs text-slate-400 font-mono break-all">{previewModalImg}</p>
            </div>
          </div>
        </div>
      )}

      {/* Import JSON Modal */}
      {jsonModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-[#12141A] border border-[#DFB76C]/40 rounded-2xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-serif font-black text-lg text-white">
                Import JSON Image Mappings
              </h3>
              <button
                onClick={() => setJsonModalOpen(false)}
                className="text-slate-400 hover:text-white text-lg font-bold"
              >
                &times;
              </button>
            </div>
            <p className="text-xs text-slate-300">
              Paste your JSON backup object below containing <code>&#123; "item_id": "image_url", "item_id_2": "image2_url" &#125;</code>:
            </p>
            <textarea
              rows={8}
              value={jsonInput}
              onChange={(e) => setJsonInput(e.target.value)}
              placeholder='{ "bf-1": "https://...", "bf-2_2": "https://..." }'
              className="w-full px-3 py-2 bg-[#08090C] border border-[#DFB76C]/25 rounded-xl text-white text-xs font-mono focus:border-[#DFB76C] focus:outline-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setJsonModalOpen(false)}
                className="px-4 py-2 bg-transparent text-slate-400 hover:text-white text-xs font-bold rounded-xl"
              >
                Cancel
              </button>
              <button
                onClick={handleImportJSON}
                className="px-4 py-2 bg-[#DFB76C] hover:brightness-110 text-black text-xs font-extrabold uppercase tracking-wider rounded-xl cursor-pointer"
              >
                Import Mappings
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Live Online Sync Setup Modal */}
      {setupModalOpen && (
        <div
          onClick={() => setSetupModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl bg-[#12141A] border border-[#DFB76C]/40 rounded-2xl p-6 shadow-2xl space-y-4 text-xs sm:text-sm"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-serif font-black text-lg text-[#DFB76C]">
                Enable Instant Live Sync Across All Phones
              </h3>
              <button
                onClick={() => setSetupModalOpen(false)}
                className="text-slate-400 hover:text-white text-lg font-bold cursor-pointer"
              >
                &times;
              </button>
            </div>
            <p className="text-slate-300 leading-relaxed">
              So any image you paste or upload here goes online to everyone immediately without pushing code, connect a free storage store in Vercel (choose either option below once):
            </p>
            <div className="p-3.5 rounded-xl bg-[#08090C] border border-emerald-500/30 space-y-1.5">
              <p className="font-bold text-emerald-300">Option A (Easiest &bull; 3 clicks inside Vercel):</p>
              <ol className="list-decimal list-inside text-slate-300 space-y-1 text-xs">
                <li>Open your project in <strong>Vercel Dashboard</strong> &rarr; <strong>Storage</strong> tab.</li>
                <li>Click <strong>Create Database</strong> &rarr; select <strong>Upstash Redis</strong> (Free).</li>
                <li>Click <strong>Connect Project</strong>, then <strong>Redeploy</strong> once.</li>
              </ol>
            </div>
            <div className="p-3.5 rounded-xl bg-[#08090C] border border-[#DFB76C]/30 space-y-1.5">
              <p className="font-bold text-[#DFB76C]">Option B (Save directly to GitHub repo):</p>
              <ol className="list-decimal list-inside text-slate-300 space-y-1 text-xs">
                <li>Create a GitHub Personal Access Token with <strong>Contents: Read &amp; Write</strong> on <code>Moniye-lang/Paramount-intro2</code>.</li>
                <li>In Vercel &rarr; <strong>Settings &rarr; Environment Variables</strong>, add <code>GITHUB_TOKEN</code> (and optionally <code>ADMIN_PIN</code>).</li>
                <li><strong>Redeploy</strong> once. Every paste auto-saves to GitHub &amp; shows live online immediately!</li>
              </ol>
            </div>
            <div className="flex justify-end pt-1">
              <button
                onClick={() => setSetupModalOpen(false)}
                className="px-4 py-2 bg-[#DFB76C] hover:brightness-110 text-black text-xs font-extrabold uppercase tracking-wider rounded-xl cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
