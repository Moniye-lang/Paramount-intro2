export const DRINK_CATEGORY_IDS = new Set([
  "beers",
  "beverages",
  "smoothies",
  "milkshakes",
  "liqueurs",
  "liquers",
  "mixers",
  "garnish",
  "syrups",
  "energy-drinks",
  "wines-sparkling",
  "other-drinks",
  "gin",
  "rum",
  "vodka",
  "whiskey",
  "cognac-brandy",
  "tequila",
  "mocktails",
  "cocktails",
  "shots",
]);

// Whole-label match only (avoids false positives like "Chicken in Wine Sauce" or "Shot Caller Wings")
const DRINK_CATEGORY_LABEL_REGEX =
  /^(drinks?|beers?|wines?( & sparkling)?|sparkling|champagnes?|liquors?|liquers?|liqueurs?|whiskeys?|whiskys?|vodkas?|gins?|rums?|tequilas?|brandy|cognac( \/ brandy)?|cocktails?|mocktails?|shots?|smoothies?( & fresh juices)?|milkshakes?|fresh juices?|soft drinks?( & juices)?|sodas?|mixers?|syrups?|garnish|beverages?|spirits?)$/i;

export function getCategoryGroup(catOrId, categoriesList = []) {
  if (!catOrId) return "dishes";
  const catObj =
    typeof catOrId === "object"
      ? catOrId
      : categoriesList.find((c) => c && c.id === catOrId) || { id: catOrId, name: "" };

  // Explicit group is authoritative when provided
  if (catObj.group === "drinks" || catObj.group === "dishes") {
    return catObj.group;
  }

  const id = String(catObj.id || "").trim().toLowerCase();
  const name = String(catObj.name || "").trim();
  if (DRINK_CATEGORY_IDS.has(id)) return "drinks";
  if (DRINK_CATEGORY_LABEL_REGEX.test(name) || DRINK_CATEGORY_LABEL_REGEX.test(id)) {
    return "drinks";
  }
  return "dishes";
}

export function cleanImageUrl(raw) {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  if (trimmed.includes("google.com/imgres") || trimmed.includes("google.com/url")) {
    try {
      const urlObj = new URL(trimmed);
      // URLSearchParams.get() already percent-decodes once; do not double-decode
      const directImg = urlObj.searchParams.get("imgurl");
      if (directImg) return directImg.trim();
    } catch {
      // Invalid URL format; fall through to trimmed string
    }
  }
  return trimmed;
}

export function parseJsonArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function slugifyCategoryId(name, existingIds = new Set()) {
  // Slice BEFORE trimming trailing hyphens so a truncated slug never ends with "-"
  const base =
    String(name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 32)
      .replace(/^-+|-+$/g, "") || "category";

  if (!existingIds.has(base) && base !== "all") return base;
  let counter = 2;
  while (existingIds.has(`${base}-${counter}`)) {
    counter++;
  }
  return `${base}-${counter}`;
}

export function createDishId(categoryId, existingIds = new Set()) {
  const prefix =
    String(categoryId || "dish")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 4) || "dish";

  let candidate = "";
  do {
    const rand = Math.random().toString(36).slice(2, 6);
    const stamp = Date.now().toString(36).slice(-4);
    candidate = `${prefix}-${stamp}${rand}`;
  } while (existingIds.has(candidate));
  return candidate;
}

function parseOverridePrice(raw) {
  if (raw === "" || raw === null || raw === undefined) {
    return { valid: true, value: null };
  }
  if (typeof raw === "boolean") {
    return { valid: false, value: null };
  }
  if (typeof raw === "string" && !raw.trim()) {
    return { valid: true, value: null };
  }
  const num = Number(raw);
  if (Number.isFinite(num) && num >= 0) {
    return { valid: true, value: num };
  }
  return { valid: false, value: null };
}

export function applyOverridesToItem(item, overrides) {
  if (!overrides || typeof overrides !== "object") {
    return item;
  }

  const custom = overrides[item.id];
  const hasOwn = (key) => Object.prototype.hasOwnProperty.call(overrides, key);

  let image = item.image || "";
  let image2 = item.image2 || "";

  if (typeof custom === "object" && custom !== null) {
    if (custom.image !== undefined) image = custom.image;
    if (custom.image2 !== undefined) image2 = custom.image2;
  } else if (hasOwn(item.id) && typeof custom === "string") {
    image = custom;
  }

  const key2 = `${item.id}_2`;
  if (hasOwn(key2) && typeof overrides[key2] === "string") {
    image2 = overrides[key2];
  }

  const nameKey = `${item.id}__name`;
  const name =
    hasOwn(nameKey) && typeof overrides[nameKey] === "string" && overrides[nameKey].trim()
      ? overrides[nameKey]
      : typeof custom === "object" && custom?.name
        ? custom.name
        : item.name;

  const descKey = `${item.id}__description`;
  const description =
    hasOwn(descKey) && typeof overrides[descKey] === "string"
      ? overrides[descKey]
      : typeof custom === "object" && custom?.description !== undefined
        ? custom.description
        : item.description || "";

  const catKey = `${item.id}__category`;
  const category =
    hasOwn(catKey) && typeof overrides[catKey] === "string" && overrides[catKey].trim()
      ? overrides[catKey].trim()
      : typeof custom === "object" && custom?.category
        ? custom.category
        : item.category;

  // Validate price overrides strictly so invalid values (e.g. "abc", -5, true) never
  // corrupt prices or shadow a valid fallback value.
  const priceKey = `${item.id}__price`;
  let price = item.price;
  let priceApplied = false;
  if (hasOwn(priceKey)) {
    const parsed = parseOverridePrice(overrides[priceKey]);
    if (parsed.valid) {
      price = parsed.value;
      priceApplied = true;
    }
  }
  if (!priceApplied && typeof custom === "object" && custom !== null && custom.price !== undefined) {
    const parsed = parseOverridePrice(custom.price);
    if (parsed.valid) price = parsed.value;
  }

  const rangeKey = `${item.id}__priceRange`;
  let priceRange = item.priceRange;
  if (hasOwn(rangeKey)) {
    const rawRange = String(overrides[rangeKey] || "").trim();
    priceRange = rawRange || undefined;
  } else if (typeof custom === "object" && custom !== null && custom.priceRange !== undefined) {
    priceRange = String(custom.priceRange || "").trim() || undefined;
  }

  const result = {
    ...item,
    category,
    name,
    description,
    price,
    image,
    image2,
  };
  if (priceRange) {
    result.priceRange = priceRange;
  } else {
    delete result.priceRange;
  }
  return result;
}

function orderMenuCategories(categories, customOrder = []) {
  const existingAll = categories.find((c) => c.id === "all");
  const allCat = existingAll || { id: "all", name: "Full Menu" };

  const foodCats = categories.filter(
    (c) => c.id !== "all" && getCategoryGroup(c) === "dishes"
  );
  const drinkCats = categories.filter(
    (c) => c.id !== "all" && getCategoryGroup(c) === "drinks"
  );

  let defaultFood = foodCats;
  // Place both "soup" and "soups" directly after "swallow" when "swallow" is present
  if (foodCats.some((c) => c.id === "swallow")) {
    const soupIds = new Set(["soup", "soups"]);
    const soupCats = foodCats.filter((c) => soupIds.has(c.id));
    if (soupCats.length > 0) {
      const withoutSoups = foodCats.filter((c) => !soupIds.has(c.id));
      const swallowIdx = withoutSoups.findIndex((c) => c.id === "swallow");
      withoutSoups.splice(swallowIdx + 1, 0, ...soupCats);
      defaultFood = withoutSoups;
    }
  }

  const defaultOrdered = [...defaultFood, ...drinkCats];

  if (!Array.isArray(customOrder) || customOrder.length === 0) {
    return [allCat, ...defaultOrdered];
  }

  const byId = new Map(defaultOrdered.map((c) => [c.id, c]));
  const used = new Set();
  const ordered = [];

  for (const rawId of customOrder) {
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id || id === "all" || used.has(id) || !byId.has(id)) continue;
    used.add(id);
    ordered.push(byId.get(id));
  }

  // Append any categories not yet in customOrder cleanly (food after last food, drinks at end)
  const remaining = defaultOrdered.filter((c) => !used.has(c.id));
  for (const cat of remaining) {
    if (getCategoryGroup(cat) === "dishes") {
      let lastFoodIdx = -1;
      for (let i = ordered.length - 1; i >= 0; i--) {
        if (getCategoryGroup(ordered[i]) === "dishes") {
          lastFoodIdx = i;
          break;
        }
      }
      if (lastFoodIdx !== -1) {
        ordered.splice(lastFoodIdx + 1, 0, cat);
        continue;
      }
    }
    ordered.push(cat);
  }

  return [allCat, ...ordered];
}

export function resolveMenuData(baseItems, baseCategories, overrides) {
  const safeOverrides = overrides && typeof overrides === "object" ? overrides : {};

  // 1. Collect deleted categories & items from both legacy arrays and atomic keys
  const deletedCatIds = new Set(
    parseJsonArray(safeOverrides.__deleted_categories).filter((id) => id && id !== "all")
  );
  const deletedItemIds = new Set(parseJsonArray(safeOverrides.__deleted_items).filter(Boolean));

  const customCatMap = new Map();
  for (const c of parseJsonArray(safeOverrides.__custom_categories)) {
    if (c && typeof c.id === "string" && c.id && c.id !== "all" && typeof c.name === "string" && c.name.trim()) {
      customCatMap.set(c.id, c);
    }
  }

  const customItemMap = new Map();
  for (const i of parseJsonArray(safeOverrides.__custom_items)) {
    if (i && typeof i.id === "string" && i.id && typeof i.name === "string") {
      customItemMap.set(i.id, i);
    }
  }

  // Apply atomic per-entity keys (concurrent-safe across multiple devices/tabs)
  const catGroupOverrides = new Map();
  for (const [k, v] of Object.entries(safeOverrides)) {
    if (k.startsWith("__cat_group__")) {
      const id = k.slice("__cat_group__".length);
      if (id && (v === "dishes" || v === "drinks")) {
        catGroupOverrides.set(id, v);
      }
    } else if (k.startsWith("__del_item__")) {
      const id = k.slice("__del_item__".length);
      if (!id) continue;
      if (v === "1" || v === true) deletedItemIds.add(id);
      else deletedItemIds.delete(id);
    } else if (k.startsWith("__del_cat__")) {
      const id = k.slice("__del_cat__".length);
      if (!id || id === "all") continue;
      if (v === "1" || v === true) deletedCatIds.add(id);
      else deletedCatIds.delete(id);
    } else if (k.startsWith("__cat__")) {
      const id = k.slice("__cat__".length);
      if (!id || id === "all") continue;
      if (!v) {
        customCatMap.delete(id);
      } else {
        try {
          const parsed = typeof v === "string" ? JSON.parse(v) : v;
          if (parsed && typeof parsed.name === "string" && parsed.name.trim()) {
            customCatMap.set(id, { ...parsed, id });
          }
        } catch {
          // Ignore malformed category JSON
        }
      }
    } else if (k.startsWith("__item__")) {
      const id = k.slice("__item__".length);
      if (!id) continue;
      if (!v) {
        customItemMap.delete(id);
      } else {
        try {
          const parsed = typeof v === "string" ? JSON.parse(v) : v;
          if (parsed && typeof parsed.name === "string") {
            customItemMap.set(id, { ...parsed, id });
          }
        } catch {
          // Ignore malformed item JSON
        }
      }
    }
  }

  // 2. Merge active categories without duplicate IDs
  const seenCatIds = new Set();
  const categories = [];
  const deletedCategories = [];

  for (const cat of baseCategories) {
    if (!cat || !cat.id || seenCatIds.has(cat.id)) continue;
    seenCatIds.add(cat.id);
    if (cat.id !== "all" && deletedCatIds.has(cat.id)) {
      deletedCategories.push(cat);
      continue;
    }
    const groupOverride = catGroupOverrides.get(cat.id);
    categories.push(groupOverride ? { ...cat, group: groupOverride } : cat);
  }

  const customCategoryIds = new Set();
  for (const cat of customCatMap.values()) {
    if (seenCatIds.has(cat.id)) continue;
    seenCatIds.add(cat.id);
    customCategoryIds.add(cat.id);
    if (deletedCatIds.has(cat.id)) {
      deletedCategories.push(cat);
      continue;
    }
    const groupOverride = catGroupOverrides.get(cat.id);
    const effectiveGroup = groupOverride || cat.group;
    categories.push({
      id: cat.id,
      name: cat.name.trim(),
      ...(effectiveGroup ? { group: effectiveGroup } : {}),
      ...(cat.note ? { note: String(cat.note).trim() } : {}),
    });
  }

  const activeCatIdSet = new Set(categories.filter((c) => c.id !== "all").map((c) => c.id));

  // 3. Merge items without duplicate IDs
  const seenItemIds = new Set();
  const customItemIds = new Set();
  const combinedRaw = [];

  for (const item of baseItems) {
    if (!item || !item.id || seenItemIds.has(item.id)) continue;
    seenItemIds.add(item.id);
    combinedRaw.push(item);
  }

  for (const item of customItemMap.values()) {
    if (seenItemIds.has(item.id)) continue;
    seenItemIds.add(item.id);
    customItemIds.add(item.id);
    combinedRaw.push({
      id: item.id,
      category: item.category || "",
      name: item.name,
      image: item.image || "",
      image2: item.image2 || "",
      price: item.price ?? null,
      ...(item.priceRange ? { priceRange: item.priceRange } : {}),
      ...(item.time ? { time: item.time } : {}),
      description: item.description || "",
    });
  }

  const items = [];
  const deletedItems = [];

  for (const rawItem of combinedRaw) {
    const merged = applyOverridesToItem(rawItem, safeOverrides);
    if (deletedItemIds.has(rawItem.id)) {
      deletedItems.push({ base: rawItem, merged });
      continue;
    }
    // Items in an explicitly deleted category are hidden until that category is restored
    if (merged.category && deletedCatIds.has(merged.category)) {
      continue;
    }
    // Keep active items with missing or renamed categories visible (defaulting to a neutral Dishes category)
    if (!merged.category || !activeCatIdSet.has(merged.category)) {
      if (merged.category === "others" && activeCatIdSet.has("other-drinks")) {
        merged.category = "other-drinks";
      } else {
        const fallbackId = merged.category || "uncategorized";
        const fallbackLabel = merged.category
          ? String(merged.category)
            .replace(/[-_]+/g, " ")
            .replace(/\b\w/g, (ch) => ch.toUpperCase())
          : "Uncategorized";
        if (!activeCatIdSet.has(fallbackId)) {
          const fallbackGroup = catGroupOverrides.get(fallbackId) || "dishes";
          categories.push({ id: fallbackId, name: fallbackLabel, group: fallbackGroup });
          activeCatIdSet.add(fallbackId);
        }
        merged.category = fallbackId;
      }
    }
    items.push({ base: rawItem, merged });
  }

  const customOrder = parseJsonArray(safeOverrides.__category_order);

  return {
    categories: orderMenuCategories(categories, customOrder),
    items,
    deletedItems,
    deletedCategories,
    customItemIds,
    customCategoryIds,
  };
}

export function buildMenuDataSource(items, categories, overrides) {
  const { categories: resolvedCategories, items: resolvedItems } = resolveMenuData(
    items,
    categories,
    overrides
  );

  const cleanedItems = resolvedItems.map(({ merged }) => merged);

  return `// Paramount Place Official Dining & Lounge Menu\n// Generated via Paramount Menu Admin\n\nexport const CATEGORIES = ${JSON.stringify(
    resolvedCategories,
    null,
    2
  )};\n\nexport const MENU_ITEMS = ${JSON.stringify(cleanedItems, null, 2)};\n`;
}
