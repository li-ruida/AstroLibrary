// DOM-free catalog selectors. Browsing preferences never modify image files.
// Kept as a classic script so the embedded WebKit host needs no bundler.
function createGalleryModel(state) {
  function captureSortValue(item) {
    if (typeof item.captureTimestamp === "number" && Number.isFinite(item.captureTimestamp)) return item.captureTimestamp * 1000;
    const parsed = Date.parse(item.capturedAt || item.captureDate || item.modified || "");
    return Number.isFinite(parsed) ? parsed : null;
  }
  function compareCapture(a, b, ascending = false) {
    const x = captureSortValue(a), y = captureSortValue(b);
    if (x === null && y !== null) return 1;
    if (x !== null && y === null) return -1;
    return x === null ? 0 : (ascending ? x - y : y - x);
  }
  function imagePriority(item) {
    return item.kind === "raw" ? 0 : item.isEdited ? 1 : 2;
  }

  function mergeGalleryItems(items) {
    if (!state.mergeTargets) return items;
    const grouped = new Map();
    items.forEach((item) => {
      const current = grouped.get(item.category);
      if (!current || (ratingSort() ? compareRatings(item, current) < 0 :
          imagePriority(item) < imagePriority(current) || (imagePriority(item) === imagePriority(current) && compareCapture(item, current) < 0))) {
        grouped.set(item.category, item);
      }
    });
    return [...grouped.values()];
  }

  function photoRating(item) { return Number.isInteger(item?.rating) && item.rating >= 1 && item.rating <= 5 ? item.rating : 0; }
  function ratingSort() { return ["rating_desc", "rating_asc"].includes(state.filters.sort); }
  function compareRatings(a, b) {
    const x = photoRating(a), y = photoRating(b);
    if (!x && y) return 1;
    if (x && !y) return -1;
    return (state.filters.sort === "rating_asc" ? x - y : y - x)
      || imagePriority(a) - imagePriority(b) || compareCapture(a, b) || a.id.localeCompare(b.id);
  }
  function workflow(item) {
    const key = item.category.split(" - ", 1)[0].trim();
    return Object.hasOwn(state.workflows, key) ? state.workflows[key] : { favorite: false, stage: "todo", notes: "" };
  }

  function sourceItems() {
    const originals = state.items.filter((item) => ["photo", "raw"].includes(item.kind));
    return state.galleryMode === "source" ? originals : state.galleryMode === "edited" ? state.editedItems : [...state.editedItems, ...originals];
  }
  function preferredItems(items) {
    if (state.galleryMode === "auto" && !ratingSort()) {
      const best = new Map();
      items.forEach((item) => best.set(item.category, Math.min(best.get(item.category) ?? Infinity, imagePriority(item))));
      items = items.filter((item) => imagePriority(item) === best.get(item.category));
    }
    return mergeGalleryItems(items);
  }
  function galleryItems() { return preferredItems(sourceItems()); }

  function galleryFacets() {
    const counts = { targets: new Map(), devices: new Map(), tags: new Map() };
    for (const item of sourceItems()) {
      for (const [facet, values] of [["targets", [item.category]], ["devices", [item.device]], ["tags", item.tags || []]]) {
        for (const value of values) {
          if (value) counts[facet].set(value, (counts[facet].get(value) || 0) + 1);
        }
      }
    }
    return Object.fromEntries(Object.entries(counts).map(([name, entries]) => [name,
      [...entries].sort(([a], [b]) => a.localeCompare(b, "zh-CN")).map(([value, count]) => ({ value, count }))]));
  }

  function visibleItems() {
    const terms = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = sourceItems().filter((item) => {
      const w = workflow(item);
      const workspaceMatch = state.workspace === "all" || (state.workspace === "favorites" ? w.favorite : w.stage === state.workspace);
      const targetMatch = ["all", "recent"].includes(state.filters.target) || item.category === state.filters.target;
      const deviceMatch = state.filters.device === "all" || item.device === state.filters.device;
      const tagMatch = state.filters.tag === "all" || (item.tags || []).includes(state.filters.tag);
      const ratingMatch = !state.filters.rating || state.filters.rating === "all" || (state.filters.rating === "0" ? !photoRating(item) : photoRating(item) >= Number(state.filters.rating));
      const fromMatch = !state.filters.dateFrom || item.captureDate >= state.filters.dateFrom;
      const toMatch = !state.filters.dateTo || item.captureDate <= state.filters.dateTo;
      const searchable = `${item.name || ""} ${item.category || ""} ${item.device || ""} ${item.captureDate || ""} ${item.extension || ""} ${(item.tags || []).join(" ")} ${w.notes || ""}`.toLowerCase();
      const searchMatch = terms.every((term) => searchable.includes(term));
      return workspaceMatch && targetMatch && deviceMatch && tagMatch && ratingMatch && fromMatch && toMatch && searchMatch;
    });
    const items = preferredItems(filtered);
    return state.filters.target === "recent" ? items.sort((a, b) => compareCapture(a, b) || a.id.localeCompare(b.id)).slice(0, 10) : items;
  }

  function sortedItems(items) {
    const byDate = (a, b) => compareCapture(a, b, state.filters.sort === "capture_asc");
    return [...items].sort((a, b) => {
      if (ratingSort()) return compareRatings(a, b);
      if (state.filters.sort === "target") return a.category.localeCompare(b.category, "zh-CN") || byDate(a, b) || a.id.localeCompare(b.id);
      if (state.filters.sort === "device") return (a.device || "").localeCompare(b.device || "", "zh-CN") || byDate(a, b) || a.id.localeCompare(b.id);
      // FIT preference chooses a representative; it must not override the user's sort order.
      return byDate(a, b) || a.id.localeCompare(b.id);
    });
  }

  return { captureSortValue, compareCapture, imagePriority, mergeGalleryItems, photoRating, ratingSort, compareRatings, workflow,
    sourceItems, preferredItems, galleryItems, galleryFacets, visibleItems, sortedItems };
}
if (typeof module !== "undefined" && module.exports) module.exports = { createGalleryModel };
