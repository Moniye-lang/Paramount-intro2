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

const DRINK_NAME_REGEX =
  /\b(drink|drinks|beer|beers|wine|wines|sparkling|champagne|liquor|liquer|liquers|liqueur|liqueurs|whiskey|whisky|vodka|gin|rum|tequila|brandy|cognac|cocktail|cocktails|mocktail|mocktails|shot|shots|smoothie|smoothies|milkshake|milkshakes|juice|juices|soda|mixer|mixers|syrup|syrups|garnish|beverage|beverages|spirit|spirits|bitters|stout)\b/i;

export function getCategoryGroup(catOrId, categoriesList = []) {
  if (!catOrId) return "dishes";
  const catObj =
    typeof catOrId === "object"
      ? catOrId
      : categoriesList.find((c) => c && c.id === catOrId) || { id: catOrId, name: "" };

  const id = String(catObj.id || "").toLowerCase();
  if (DRINK_CATEGORY_IDS.has(id)) return "drinks";
  if (catObj.group === "drinks") return "drinks";
  if (catObj.group === "dishes") return "dishes";
  if (DRINK_NAME_REGEX.test(`${id} ${catObj.name || ""}`)) return "drinks";
  return "dishes";
}

export function cleanImageUrl(raw) {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  if (trimmed.includes("google.com/imgres") || trimmed.includes("google.com/url")) {
    try {
      const urlObj = new URL(trimmed);
      const directImg = urlObj.searchParams.get("imgurl");
      if (directImg) return decodeURIComponent(directImg);
    } catch {
      // Invalid URL format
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
  const base =
    String(name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "category";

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

  const priceKey = `${item.id}__price`;
  let price = item.price;
  if (hasOwn(priceKey)) {
    const raw = overrides[priceKey];
    if (raw === "" || raw === null || raw === undefined) {
      price = null;
    } else {
      const num = Number(raw);
      if (Number.isFinite(num) && num >= 0) price = num;
    }
  } else if (typeof custom === "object" && custom !== null && custom.price !== undefined) {
    price = custom.price;
  }

  const rangeKey = `${item.id}__priceRange`;
  let priceRange = item.priceRange;
  if (hasOwn(rangeKey)) {
    const rawRange = String(overrides[rangeKey] || "").trim();
    priceRange = rawRange || undefined;
  } else if (typeof custom === "object" && custom !== null && custom.priceRange !== undefined) {
    priceRange = String(custom.priceRange || "").trim() || undefined;
  }

  return {
    ...item,
    category,
    name,
    description,
    price,
    ...(priceRange ? { priceRange } : { priceRange: undefined }),
    image,
    image2,
  };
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
  for (const [k, v] of Object.entries(safeOverrides)) {
    if (k.startsWith("__del_item__")) {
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
    categories.push(cat);
  }

  const customCategoryIds = new Set();
  for (const cat of customCatMap.values()) {
    customCategoryIds.add(cat.id);
    if (seenCatIds.has(cat.id) || deletedCatIds.has(cat.id)) continue;
    seenCatIds.add(cat.id);
    categories.push({
      id: cat.id,
      name: cat.name.trim(),
      ...(cat.group ? { group: cat.group } : {}),
      ...(cat.note ? { note: String(cat.note).trim() } : {}),
    });
  }

  const activeCatIdSet = new Set(categories.filter((c) => c.id !== "all").map((c) => c.id));

  // 3. Merge items without duplicate IDs
  const seenItemIds = new Set();
  const baseItemIds = new Set();
  const customItemIds = new Set();
  const combinedRaw = [];

  for (const item of baseItems) {
    if (!item || !item.id || seenItemIds.has(item.id)) continue;
    seenItemIds.add(item.id);
    baseItemIds.add(item.id);
    combinedRaw.push(item);
  }

  for (const item of customItemMap.values()) {
    customItemIds.add(item.id);
    if (seenItemIds.has(item.id)) continue;
    seenItemIds.add(item.id);
    combinedRaw.push({
      id: item.id,
      category: item.category || "starters",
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
    if (deletedCatIds.has(merged.category)) {
      continue;
    }
    // Never silently drop a non-deleted item if its category ID was renamed/orphaned
    if (!activeCatIdSet.has(merged.category)) {
      if (merged.category === "others" && activeCatIdSet.has("other-drinks")) {
        merged.category = "other-drinks";
      } else {
        const fallbackLabel = String(merged.category || "Other")
          .replace(/[-_]+/g, " ")
          .replace(/\b\w/g, (ch) => ch.toUpperCase());
        const fallbackId = merged.category || "other-drinks";
        if (!activeCatIdSet.has(fallbackId)) {
          categories.push({ id: fallbackId, name: fallbackLabel });
          activeCatIdSet.add(fallbackId);
        }
        merged.category = fallbackId;
      }
    }
    items.push({ base: rawItem, merged });
  }

  // Sort categories so "Full Menu" is first, followed by ALL food categories together,
  // then ALL drink categories together (preserving relative order within each group).
  const allCat = categories.filter((c) => c.id === "all");
  const foodCats = categories.filter(
    (c) => c.id !== "all" && getCategoryGroup(c) === "dishes"
  );
  // Keep custom "soup" category positioned directly after "swallow" (alongside "soups")
  const soupIdx = foodCats.findIndex((c) => c.id === "soup");
  const swallowIdx = foodCats.findIndex((c) => c.id === "swallow");
  if (soupIdx !== -1 && swallowIdx !== -1) {
    const [soupCat] = foodCats.splice(soupIdx, 1);
    const newSwallowIdx = foodCats.findIndex((c) => c.id === "swallow");
    foodCats.splice(newSwallowIdx + 1, 0, soupCat);
  }
  const drinkCats = categories.filter(
    (c) => c.id !== "all" && getCategoryGroup(c) === "drinks"
  );
  const orderedCategories = [...allCat, ...foodCats, ...drinkCats];

  return {
    categories: orderedCategories,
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

  const cleanedItems = resolvedItems.map(({ merged }) => {
    if (!merged.priceRange) {
      const { priceRange: _removed, ...rest } = merged;
      return rest;
    }
    return merged;
  });

  return `// Paramount Place Official Dining & Lounge Menu\n// Generated via Paramount Menu Admin\n\nexport const CATEGORIES = ${JSON.stringify(
    resolvedCategories,
    null,
    2
  )};\n\nexport const MENU_ITEMS = ${JSON.stringify(cleanedItems, null, 2)};\n`;
}
