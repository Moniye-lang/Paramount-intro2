export function cleanImageUrl(raw) {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  if (trimmed.includes("google.com/imgres") || trimmed.includes("google.com/url")) {
    try {
      const urlObj = new URL(trimmed);
      const directImg = urlObj.searchParams.get("imgurl");
      if (directImg) return decodeURIComponent(directImg);
    } catch {}
  }
  return trimmed;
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
  const name = hasOwn(nameKey) && typeof overrides[nameKey] === "string" && overrides[nameKey].trim()
    ? overrides[nameKey]
    : typeof custom === "object" && custom?.name
    ? custom.name
    : item.name;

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
    name,
    price,
    ...(priceRange ? { priceRange } : { priceRange: undefined }),
    image,
    image2,
  };
}

export function buildMenuDataSource(items, categories, overrides) {
  const updatedItems = items.map((item) => {
    const merged = applyOverridesToItem(item, overrides);
    if (!merged.priceRange) {
      const { priceRange: _removed, ...rest } = merged;
      return rest;
    }
    return merged;
  });

  return `// Paramount Place Official Dining & Lounge Menu\n// Generated via Paramount Menu Admin\n\nexport const CATEGORIES = ${JSON.stringify(
    categories,
    null,
    2
  )};\n\nexport const MENU_ITEMS = ${JSON.stringify(updatedItems, null, 2)};\n`;
}
