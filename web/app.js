const desktopHost = typeof location !== "undefined" && new URLSearchParams(location.search).get("desktop") === "1";
if (document.documentElement) document.documentElement.classList.toggle("desktop-host", desktopHost);

const state = {
  items: [],
  editedItems: [],
  editedByTarget: {},
  subCollections: {},
  lookup: new Map(),
  facets: { targets: [], devices: [], dates: [], tags: [] },
  settings: null,
  sourceStatus: {},
  editedStatus: {},
  auth: { enabled: false, authenticated: false, username: "" },
  stats: {},
  scan: { lastScanAt: "", durationMs: 0, cached: false },
  galleryMode: "auto",
  mergeTargets: true,
  filters: { target: "all", device: "all", tag: "all", rating: "all", dateFrom: "", dateTo: "", sort: "capture_desc" },
  query: "",
  viewMode: "switcher",
  switcherId: null,
  imageFit: "contain",
  columns: "auto",
  rows: "auto",
  captionSize: "auto",
  pageSize: 60,
  libraryRequest: 0,
  galleryPage: 0,
  pageScope: "",
  hasLibrary: false,
  r2Timer: null,
  workspace: "all",
  workflows: {},
  ratingPending: false,
  lightboxItems: [],
  lightboxItem: null,
  detailsRequest: 0,
  fitsOptions: new Map(),
};
const { compareCapture, imagePriority, mergeGalleryItems, photoRating, ratingSort, compareRatings, workflow,
  sourceItems, preferredItems, galleryItems, galleryFacets, visibleItems, sortedItems } = createGalleryModel(state);
const stageLabels = { todo: "待处理", processing: "处理中", done: "已完成" };
const $ = (selector) => document.querySelector(selector);
let unmountSwitcher = null;

function fitsOptionKey(item) { return `${state.settings?.source || ""}|${item.url}`; }

function fitsOptions(item) {
  return state.fitsOptions.get(fitsOptionKey(item)) || { mode: "auto", black: 0, brightness: 0, neutralize: false };
}

function previewUrl(item) {
  if (item.kind !== "raw") {
    return ["tif", "tiff"].includes(item.extension) ? photoRendition(item, "display") : item.url;
  }
  const options = fitsOptions(item);
  const query = new URLSearchParams({mode: options.mode, black: String(options.black), brightness: String(options.brightness), neutralize: options.neutralize ? "1" : "0"});
  return `${item.url}${item.url.includes("?") ? "&" : "?"}${query}`;
}

function photoRendition(item, variant) {
  return item.url + (item.url.includes("?") ? "&" : "?") + "preview=" + variant;
}

function thumbnailUrl(item) {
  return item.kind === "photo" ? photoRendition(item, "thumb") : previewUrl(item);
}

function syncFitsControls(item) {
  const isFits = item.kind === "raw";
  $("#fits-controls").hidden = !isFits;
  if (!isFits) return;
  const options = fitsOptions(item);
  $("#fits-mode").value = options.mode;
  $("#fits-black").value = options.black;
  $("#fits-brightness").value = options.brightness;
  $("#fits-neutralize").checked = options.neutralize;
  $("#fits-black-value").textContent = Number(options.black).toFixed(1);
  $("#fits-brightness-value").textContent = Number(options.brightness).toFixed(1);
}

function updateFitsPreview() {
  const item = state.lightboxItem;
  if (!item || item.kind !== "raw") return;
  state.fitsOptions.set(fitsOptionKey(item), {mode: $("#fits-mode").value, black: Number($("#fits-black").value), brightness: Number($("#fits-brightness").value), neutralize: $("#fits-neutralize").checked});
  const url = previewUrl(item);
  $("#preview-status").hidden = false;
  $("#preview-status").textContent = "正在更新 FITS 预览…";
  // Use the same per-image adjustment in cards, details, SUB and the lightbox.
  document.querySelectorAll("img").forEach((img) => {
    if (img.src && new URL(img.src).pathname === new URL(item.url, location.href).pathname) {
      img.hidden = false;
      img.parentElement.querySelector(".preview-error")?.remove();
      img.src = url;
    }
  });
  syncFitsControls(item);
}

function captureSourceLabel(item) {
  return ({ fits: "FITS 头记录", exif: "相机 EXIF", "exif-local": "相机 EXIF · 按本机时区解读", filename: "文件名推断", modified: "文件修改时间" })[item.captureTimeSource] || "时间来源未知";
}

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / 1024 ** index).toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));
}

function updateSectionTitle() {
  const target = state.filters.target;
  $("#section-title").textContent = state.workspace !== "all" ? ({ favorites: "收藏", todo: "待处理", processing: "处理中", done: "已完成" }[state.workspace]) : target === "all" ? "全部照片" : target === "recent" ? "最近拍摄" : target;
}

function ratingLabel(value) { return value ? `${value} 星` : "未评分"; }
function ratingEditor(item) {
  const rating = photoRating(item);
  return `<div class="rating-buttons" role="group" aria-label="照片评分">${[1,2,3,4,5].map((value) => `<button type="button" class="rating-star ${value <= rating ? "is-rated" : ""}" data-rating-value="${value}" aria-label="${value} 星" aria-pressed="${value === rating}" ${state.ratingPending ? "disabled" : ""}>${value <= rating ? "★" : "☆"}</button>`).join("")}<button type="button" class="rating-clear" data-rating-value="0" ${state.ratingPending || !rating ? "disabled" : ""}>清除评分</button></div><span class="rating-status" aria-live="polite">${ratingLabel(rating)}</span>`;
}
async function saveRating(item, value) {
  if (!item || state.ratingPending) return;
  state.ratingPending = true;
  document.querySelectorAll("[data-rating-value]").forEach((button) => { button.disabled = true; });
  try {
    const data = await postJson("/api/rating", { id: item.id, isEdited: !!item.isEdited, scope: item.ratingScope, rating: value });
    const copies = [...state.items, ...state.editedItems, ...state.lookup.values(), item];
    const relative = item.isEdited ? item.id.slice(7) : item.id;
    copies.forEach((copy) => {
      if ((copy.isEdited ? copy.id.slice(7) : copy.id) === relative && copy.ratingScope === item.ratingScope) copy.rating = data.rating;
    });
    renderGallery();
    showToast(data.rating ? `已评为 ${data.rating} 星` : "已清除评分");
  } catch (error) { showToast(`评分保存失败：${error.message}`); }
  finally {
    state.ratingPending = false;
    const detail = $("#detail-rating");
    if (detail && state.detailsItem) detail.innerHTML = ratingEditor(state.detailsItem);
    if (state.lightboxItem) $("#lightbox-rating").innerHTML = ratingEditor(state.lightboxItem);
  }
}

function renderSidebar() {
  const photos = galleryItems();
  $("#all-count").textContent = photos.length;
  $("#recent-count").textContent = Math.min(photos.length, 10);
  const targetsByName = new Map();
  for (const item of photos) {
    targetsByName.set(item.category, (targetsByName.get(item.category) || 0) + 1);
  }
  $("#target-list").innerHTML = [...targetsByName].sort(([a], [b]) => a.localeCompare(b, "zh-CN")).map(([name, count]) => `
    <button class="nav-item" data-target="${escapeHtml(name)}"><svg class="ui-icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#icon-target"/></svg><span>${escapeHtml(name)}</span><b>${count}</b></button>`).join("");
  const sessions = Object.values(state.subCollections).sort((a, b) => a.target.localeCompare(b.target, "zh-CN"));
  $("#sub-navigation").hidden = !sessions.length;
  $("#sub-target").innerHTML = '<option value="">按拍摄目标浏览…</option>' + sessions.map(c =>
    `<option value="${escapeHtml(c.target)}">${escapeHtml(c.target)} · ${c.photos + c.raw} 张</option>`).join("");
  document.querySelectorAll(".nav-item[data-target]").forEach((button) => {
    button.classList.toggle("is-active", state.workspace === "all" && button.dataset.target === state.filters.target);
  });
  document.querySelectorAll(".workflow-nav").forEach((button) => button.classList.toggle("is-active", button.dataset.workspace === state.workspace));
  const targets = [...new Map([...state.items, ...state.editedItems].filter((item) => !item.isSub).map((item) => [item.category, item])).values()];
  ["favorites", "todo", "processing", "done"].forEach((key) => {
    $("#" + key + "-count").textContent = targets.filter((item) => key === "favorites" ? workflow(item).favorite : workflow(item).stage === key).length;
  });
}

function renderFilters() {
  const facets = galleryFacets();
  const fill = (selector, firstLabel, entries) => {
    const select = $(selector);
    const current = select.value || "all";
    select.innerHTML = `<option value="all">${firstLabel}</option>${entries.map((entry) => `<option value="${escapeHtml(entry.value)}">${escapeHtml(entry.value)} · ${entry.count}</option>`).join("")}`;
    select.value = entries.some((entry) => entry.value === current) ? current : "all";
  };
  const targetSelect = $("#target-filter");
  const targetEntries = state.mergeTargets
    ? facets.targets.map(entry => ({ value: entry.value, count: 1 }))
    : (facets.targets || []);
  const targetValues = targetEntries.map((entry) => entry.value);
  const allowedTargets = ["all", "recent", ...targetValues];
  targetSelect.innerHTML = `<option value="all">全部目标</option><option value="recent">最近拍摄</option>${targetEntries.map((entry) => `<option value="${escapeHtml(entry.value)}">${escapeHtml(entry.value)} · ${entry.count}</option>`).join("")}`;
  state.filters.target = allowedTargets.includes(state.filters.target) ? state.filters.target : "all";
  targetSelect.value = state.filters.target;
  fill("#device-filter", "全部设备", facets.devices || []);
  fill("#tag-filter", "全部标签", facets.tags || []);
  state.filters.device = $("#device-filter").value;
  state.filters.tag = $("#tag-filter").value;
  $("#merge-targets").checked = state.mergeTargets;
  $("#target-filter").value = state.filters.target;
  $("#device-filter").value = state.filters.device;
  $("#tag-filter").value = state.filters.tag;
  $("#rating-filter").value = state.filters.rating || "all";
  $("#date-from").value = state.filters.dateFrom;
  $("#date-to").value = state.filters.dateTo;
  $("#sort-filter").value = state.filters.sort;
}

function renderAccess(library = state) {
  const banner = $("#access-banner");
  const edited = state.galleryMode === "edited";
  const status = (edited ? library.editedStatus : library.sourceStatus) || {};
  const label = edited ? "精选成片目录" : "图库目录";
  const hasAlternatePhotos = state.galleryMode === "auto" && state.editedItems.length > 0;
  const needsHelp = !hasAlternatePhotos && (!status.accessible || !status.mediaCount);
  banner.hidden = !needsHelp;
  if (!needsHelp) return;
  const title = $("#access-title"), message = $("#access-message");
  if (status.permissionRequired) {
    title.textContent = `需要授权访问${label}`;
    message.textContent = "重新选择文件夹，或在系统设置的“隐私与安全性”中检查文件访问权限。";
  } else if (status.accessible) {
    title.textContent = `${label}中没有可展示的照片`;
    message.textContent = "支持 FIT、FITS、JPG、PNG 和 TIFF。添加图片后可重新扫描。";
  } else {
    title.textContent = status.path ? `无法读取${label}` : `选择${label}`;
    message.textContent = status.path ? `${status.path} · ${status.reason || "请检查磁盘连接或重新选择目录"}` : "选择存有观测图像的文件夹，子目录会一起扫描。";
  }
}

function renderScan(scan = {}) {
  const status = $("#library-status");
  if (!status) return;
  const at = scan.lastScanAt ? new Date(scan.lastScanAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—";
  const label = scan.lastScanAt ? "上次扫描 " + at : "准备扫描";
  status.replaceChildren();
  const dot = document.createElement("span");
  dot.className = "status-dot";
  status.append(dot, label);
  status.title = scan.lastScanAt ? "最近扫描：" + scan.lastScanAt : "尚未完成扫描";
}

function renderLocation() {
  const status = state.galleryMode === "edited" ? state.editedStatus : state.sourceStatus;
  const path = status?.path || state.settings?.libraryPath || state.settings?.source || "";
  const shortPath = path.split("/").filter(Boolean).slice(-2).join(" / ") || path;
  $("#library-location").textContent = path ? shortPath + (status?.accessible === false ? " · 目录离线" : "") : "未选择目录";
  $("#library-location").title = path;
}

function resetFilters() {
  state.query = "";
  state.workspace = "all";
  state.filters = { target: "all", device: "all", tag: "all", rating: "all", dateFrom: "", dateTo: "", sort: "capture_desc" };
  $("#search").value = "";
  renderFilters(); renderSidebar(); updateSectionTitle(); renderGallery();
}

function activeFilters() {
  return [
    ["query", state.query && `搜索：${state.query}`],
    ["workspace", state.workspace !== "all" && ({ favorites: "收藏", ...stageLabels })[state.workspace]],
    ["target", state.filters.target !== "all" && (state.filters.target === "recent" ? "最近 10 个" : state.filters.target)],
    ["device", state.filters.device !== "all" && `设备：${state.filters.device}`],
    ["tag", state.filters.tag !== "all" && `标签：${state.filters.tag}`],
    ["rating", state.filters.rating && state.filters.rating !== "all" && (state.filters.rating === "0" ? "未评分" : `${state.filters.rating} 星及以上`)],
    ["dateFrom", state.filters.dateFrom && `自 ${state.filters.dateFrom}`],
    ["dateTo", state.filters.dateTo && `至 ${state.filters.dateTo}`],
  ].filter(([, label]) => label);
}

function removeFilter(key) {
  if (key === "query") { state.query = ""; $("#search").value = ""; }
  else if (key === "workspace") state.workspace = "all";
  else if (["dateFrom", "dateTo"].includes(key)) state.filters[key] = "";
  else if (["target", "device", "tag", "rating"].includes(key)) state.filters[key] = "all";
  renderFilters(); renderSidebar(); updateSectionTitle(); renderGallery();
}

function saveViewPreferences() {
  const { viewMode, imageFit, columns, rows, captionSize } = state;
  try { localStorage.setItem("astrolibrary.view", JSON.stringify({ version: 2, viewMode, imageFit, columns, rows, captionSize })); } catch { /* Browsing remains available when storage is restricted. */ }
}

function restoreViewPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem("astrolibrary.view") || "{}");
    if (saved.version === 2 && ["switcher", "grid", "list"].includes(saved.viewMode)) state.viewMode = saved.viewMode;
    // Older catalogues stored thumbnail density before explicit columns were available.
    saved.columns ??= { large: "1", compact: "compact" }[saved.density] || "auto";
    for (const select of document.querySelectorAll("#layout-panel select")) {
      const key = select.dataset.pref;
      if (Array.from(select.options).some(option => option.value === saved[key])) state[key] = saved[key];
      select.value = state[key];
    }
  } catch { /* Ignore corrupt or unavailable browser storage. */ }
  ["switcher", "grid", "list"].forEach((mode) => {
    $("#" + mode + "-view").classList.toggle("is-active", state.viewMode === mode);
    $("#" + mode + "-view").setAttribute("aria-pressed", String(state.viewMode === mode));
  });
}

function galleryColumns(width) {
  if (state.viewMode !== "grid") return 1;
  const narrow = matchMedia("(max-width: 620px)").matches;
  if (state.columns === "auto") return narrow ? 1 : 2;
  if (state.columns === "compact") return narrow ? 2 : Math.max(1, Math.floor((width + 24) / 234));
  // Leave room for a readable caption when a desktop layout is opened on a small screen.
  const maxColumns = Math.max(1, Math.floor((width + 16) / 156));
  return Math.min(Number(state.columns), maxColumns);
}

function applyGalleryLayout() {
  const gallery = $("#gallery");
  const columns = galleryColumns(gallery.clientWidth);
  gallery.style.setProperty("--grid-columns", columns);
  gallery.classList.toggle("is-list", state.viewMode === "list");
  gallery.classList.toggle("is-switcher", state.viewMode === "switcher");
  gallery.classList.toggle("is-compact", state.columns === "compact" || columns > 2);
  gallery.style.setProperty("--image-fit", state.imageFit);
  if (state.captionSize === "auto") gallery.style.removeProperty("--caption-size");
  else gallery.style.setProperty("--caption-size", state.captionSize + "px");
  $("#grid-columns").disabled = state.viewMode !== "grid";
  $("#grid-rows").disabled = state.viewMode === "switcher";
  $("#frame-fit").disabled = state.viewMode === "switcher";
  const pageSize = state.rows === "auto" ? 60 : Number(state.rows) * columns;
  $("#layout-summary").textContent = `当前 ${columns} 列，每页最多 ${pageSize} 项`;
  $("#layout-summary").hidden = state.viewMode === "switcher";
  return pageSize;
}

function renderGallery() {
  unmountSwitcher?.();
  unmountSwitcher = null;
  renderAccess();
  const items = sortedItems(visibleItems());
  const pageSize = applyGalleryLayout();
  // Keep the first photo from the old page in view as the page capacity changes.
  state.galleryPage = Math.floor(state.galleryPage * state.pageSize / pageSize);
  state.pageSize = pageSize;
  const scope = JSON.stringify([state.settings?.source, state.settings?.editedSource, state.mergeTargets, state.galleryMode, state.workspace, state.filters, state.query]);
  if (scope !== state.pageScope) { state.galleryPage = 0; state.switcherId = null; }
  state.pageScope = scope;
  const pages = Math.ceil(items.length / pageSize);
  state.galleryPage = Math.min(state.galleryPage, Math.max(0, pages - 1));
  const start = state.galleryPage * pageSize;
  $("#gallery-pages").hidden = state.viewMode === "switcher" || pages <= 1;
  if (pages > 1) {
    $("#gallery-page-position").textContent = `第 ${state.galleryPage + 1} / ${pages} 页 · 共 ${items.length} 项`;
    $('[data-page-step="-1"]').disabled = state.galleryPage === 0;
    $('[data-page-step="1"]').disabled = state.galleryPage + 1 === pages;
  }
  $("#result-count").textContent = `${items.length} ${state.mergeTargets ? "个目标" : "张照片"}`;
  document.querySelectorAll("[data-mode]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.mode === state.galleryMode);
    button.setAttribute("aria-pressed", String(button.dataset.mode === state.galleryMode));
  });
  const active = activeFilters();
  $("#active-filters").hidden = !active.length;
  $("#active-filters").innerHTML = `<div class="filter-chips">${active.map(([key, label]) => `<button class="filter-chip" type="button" data-remove-filter="${key}" aria-label="移除筛选：${escapeHtml(label)}">${escapeHtml(label)} <span aria-hidden="true">×</span></button>`).join("")}</div><button type="button" data-reset>全部清除</button>`;
  const advanced = active.filter(([key]) => !["query", "workspace", "target"].includes(key)).length;
  const expanded = $(".filters-bar").classList.contains("is-expanded");
  $("#toggle-filters").textContent = `${expanded ? "收起筛选" : "筛选"}${advanced ? ` (${advanced})` : ""}`;
  const invalidDates = state.filters.dateFrom && state.filters.dateTo && state.filters.dateFrom > state.filters.dateTo;
  ["#date-from", "#date-to"].forEach((id) => $(id).setAttribute("aria-invalid", String(Boolean(invalidDates))));
  if (invalidDates) {
    $("#gallery").innerHTML = `<div class="empty-state"><div><h3>日期范围需要调整</h3><p>开始日期晚于结束日期，请调整其中一个日期。</p><button class="button secondary" data-fix-dates>调整日期</button></div></div>`;
    return;
  }
  if (!items.length) {
    if (!$("#access-banner").hidden && !active.length) {
      $("#gallery").replaceChildren();
      return;
    }
    const noLibrary = !state.items.length && !state.editedItems.length;
    const sessions = Object.values(state.subCollections);
    if (noLibrary && sessions.length && state.galleryMode !== "edited" && !active.length) {
      $("#gallery").innerHTML = `<div class="empty-state"><div><h3>图库中有 ${state.stats.subRaw + state.stats.subPhotos} 张 SUB 单帧</h3><p>按目标查看拍摄日期、设备和每一帧。</p>${sessions.map(c => `<button class="button secondary" data-open-session="${escapeHtml(c.target)}">${escapeHtml(c.target)} · ${c.raw + c.photos} 张</button>`).join(" ")}</div></div>`;
      return;
    }
    const emptyTitle = state.galleryMode === "edited" && !state.editedItems.length ? "还没有精选成片" : noLibrary ? "从第一张星空开始" : state.workspace === "favorites" ? "还没有匹配的收藏" : "没有匹配的照片";
    const emptyMessage = state.galleryMode === "edited" && !state.editedItems.length ? "在本地目录与设置中选择精选成片目录，放入处理并挑选好的 JPG、PNG 或 TIFF。" : noLibrary ? "选择你存放照片的任意文件夹，整理每一次观测。" : "试试其他日期或设备，或清除筛选重新浏览。";
    $("#gallery").innerHTML = `<div class="empty-state"><div><span class="empty-orbit">◎</span><h3>${emptyTitle}</h3><p>${emptyMessage}</p><button class="button secondary" ${noLibrary || (state.galleryMode === "edited" && !state.editedItems.length) ? "data-settings" : "data-reset"}>${noLibrary || (state.galleryMode === "edited" && !state.editedItems.length) ? "本地目录与设置" : "清除筛选"}</button></div></div>`;
    return;
  }
  if (state.viewMode === "switcher") {
    unmountSwitcher = mountCardSwitcher($("#gallery"), {
      items, selectedId: state.switcherId, renderCard: renderMediaCard,
      onSelect: id => { state.switcherId = id; },
    });
  } else {
    $("#gallery").innerHTML = items.slice(start, start + pageSize).map(renderMediaCard).join("");
  }
}

function renderMediaCard(item) {
    const w = workflow(item);
    const label = state.mergeTargets && item.category !== "未分类" ? item.category : item.name;
    return `<article class="media-card" data-id="${escapeHtml(item.id)}">
      <button class="photo-preview" data-preview-id="${escapeHtml(item.id)}" aria-label="预览 ${escapeHtml(label)}"><img src="${escapeHtml(thumbnailUrl(item))}" loading="lazy" decoding="async" alt="${escapeHtml(item.name)}" /></button>
      <button class="favorite-button ${w.favorite ? "is-favorite" : ""}" data-favorite-id="${escapeHtml(item.id)}" aria-label="${w.favorite ? "取消收藏" : "收藏"} ${escapeHtml(item.category)}" aria-pressed="${w.favorite}">${w.favorite ? "★" : "☆"}</button>
      <div class="card-body"><div class="card-heading"><button class="card-title" data-info-id="${escapeHtml(item.id)}" title="${escapeHtml(item.name)} · 查看照片详情">${escapeHtml(label)}</button><span class="card-kind">${item.isEdited ? "精选成片" : item.kind === "raw" ? "FITS" : escapeHtml(item.extension.toUpperCase())}</span></div>
      <div class="card-meta"><span title="${captureSourceLabel(item)}">${escapeHtml(item.captureDate || item.modified?.slice(0, 10) || "未知日期")}${item.captureTimeSource === "modified" ? " *" : ""}</span><span class="card-device">${escapeHtml(item.device || "未知设备")}</span>${photoRating(item) ? `<span class="card-rating">★ ${photoRating(item)}</span>` : ""}${w.stage !== "todo" && w.stage !== state.workspace ? `<span>${escapeHtml(stageLabels[w.stage] || "")}</span>` : ""}</div></div>
    </article>`;
}

async function saveWorkflow(item, changes) {
  if (!item) return false;
  try {
    const data = await postJson("/api/workflow", { target: item.category, changes });
    state.workflows[data.target] = data.workflow;
    renderSidebar(); renderGallery();
    if (state.lightboxItem) updateLightboxControls();
    showToast("已保存到本地图库");
    return true;
  } catch (error) { showToast(`保存失败：${error.message}`); return false; }
}

function renderSettings(settings, sourceStatus) {
  if (!settings) return;
  $("#server-port").value = settings.port || 8765;
  $("#export-scope").value = settings.exportScope || "all";
  $("#auth-settings-status").textContent = settings.authEnabled
    ? `已启用 · ${settings.authUsername || "本机用户"}`
    : "未启用";
  $("#logout").hidden = !state.auth.authenticated;
  $("#source-path").value = settings.libraryPath || settings.source || sourceStatus?.path || "";
  $("#seestar-source").value = settings.seestarSource || "";
  $("#destination-path").value = settings.destination || "";
  $("#edited-path").value = settings.editedSource || "";
  const editedStatus = state.editedStatus.path === settings.editedSource ? state.editedStatus : settings.editedStatus || {};
  $("#edited-status").textContent = editedStatus.path ? `${editedStatus.mediaCount || 0} 张精选成片 · ${editedStatus.reason || ""}` : "尚未配置精选成片目录";
  renderR2Settings(settings.r2 || {});
  const tags = settings.tags || [];
  $("#tag-library").innerHTML = tags.length ? tags.map((tag) => `<button class="tag-chip tag-filter-chip" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`).join("") : `<small>暂无标签</small>`;
  document.querySelectorAll(".tag-filter-chip").forEach((button) => button.addEventListener("click", () => {
    state.filters.tag = button.dataset.tag;
    $("#tag-filter").value = state.filters.tag;
    closeSettings();
    renderGallery();
  }));
  renderSeestarCandidates(settings.candidates || []);
}

function renderSeestarCandidates(candidates) {
  $("#source-candidates").innerHTML = candidates.length ? `<small>自动发现的目录</small>${candidates.map((candidate) => `<button class="candidate-row" data-source="${escapeHtml(candidate.path)}"><span><strong>${escapeHtml(candidate.label || "Seestar 目录")}</strong><em>${escapeHtml(candidate.path)}</em></span><b>${candidate.mediaCountKnown ? `${candidate.mediaCountCapped ? "至少 " : ""}${candidate.mediaCount || 0} 个文件` : (candidate.hasEntries ? "已发现" : "空目录")}</b></button>`).join("")}` : `<small>暂未发现候选目录</small>`;
  document.querySelectorAll(".candidate-row").forEach((button) => button.addEventListener("click", () => { $("#seestar-source").value = button.dataset.source; }));
}

function renderR2Settings(r2) {
  $("#r2-enabled").checked = r2.enabled === true;
  $("#r2-auto-upload").checked = r2.autoUpload === true;
  $("#r2-account-id").value = r2.accountId || "";
  $("#r2-bucket").value = r2.bucket || "";
  $("#r2-access-key").value = r2.accessKeyId || "";
  $("#r2-secret-key").value = "";
  $("#r2-secret-key").placeholder = r2.secretConfigured ? "已安全保存；留空则保持不变" : "Secret Access Key";
  $("#r2-public-url").value = r2.publicBaseUrl || "";
  $("#r2-key-prefix").value = r2.keyPrefix || "astrolibrary/previews";
  const status = $("#r2-status");
  status.classList.toggle("is-error", Boolean(r2.lastError));
  status.classList.toggle("is-ok", r2.configured && !r2.lastError && !r2.syncing);
  if (!r2.configured) {
    status.textContent = "尚未配置完整凭据";
  } else if (r2.syncing) {
    status.textContent = `正在同步 · 待处理 ${r2.pending || 0} · 已上传 ${r2.uploaded || 0} · 跳过 ${r2.skipped || 0} · 失败 ${r2.failed || 0}`;
  } else {
    const last = r2.lastSyncAt ? new Date(r2.lastSyncAt).toLocaleString() : "尚未同步";
    status.textContent = r2.lastError
      ? `最近错误：${r2.lastError} · 本地映射 ${r2.mapped || 0} 条`
      : `连接配置已保存 · 本地映射 ${r2.mapped || 0} 条 · ${last} · 映射文件：${r2.mappingPath || "—"}`;
  }
  $("#sync-r2").disabled = !r2.enabled || !r2.configured || r2.syncing;
  $("#test-r2").disabled = r2.syncing;
}

function collectR2Config() {
  return {
    enabled: $("#r2-enabled").checked,
    autoUpload: $("#r2-auto-upload").checked,
    accountId: $("#r2-account-id").value.trim(),
    bucket: $("#r2-bucket").value.trim(),
    accessKeyId: $("#r2-access-key").value.trim(),
    secretAccessKey: $("#r2-secret-key").value,
    publicBaseUrl: $("#r2-public-url").value.trim(),
    keyPrefix: $("#r2-key-prefix").value.trim(),
  };
}

async function refreshR2Status() {
  window.clearTimeout(state.r2Timer);
  try {
    const response = await fetch("/api/settings", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "读取 R2 状态失败");
    state.settings = data;
    renderR2Settings(data.r2 || {});
    if (data.r2?.syncing) state.r2Timer = window.setTimeout(refreshR2Status, 1200);
    if (!data.r2?.syncing && data.r2?.lastSyncAt) await loadLibrary();
  } catch (error) {
    $("#r2-status").textContent = error.message;
    $("#r2-status").classList.add("is-error");
  }
}

async function testR2Connection() {
  const button = $("#test-r2");
  button.disabled = true;
  $("#r2-status").textContent = "正在连接 Cloudflare R2…";
  try {
    const data = await postJson("/api/r2/test", { r2: collectR2Config() });
    $("#r2-status").textContent = data.message || "R2 连接成功";
    $("#r2-status").classList.remove("is-error");
    $("#r2-status").classList.add("is-ok");
  } catch (error) {
    $("#r2-status").textContent = `连接失败：${error.message}`;
    $("#r2-status").classList.add("is-error");
  } finally {
    button.disabled = false;
  }
}

async function syncR2Now() {
  try {
    const settings = await postJson("/api/settings", { r2: collectR2Config() });
    state.settings = settings;
    $("#r2-secret-key").value = "";
    const result = await postJson("/api/r2/sync");
    showToast(result.started ? "R2 预览同步已在后台启动" : "R2 同步任务已在运行");
    await refreshR2Status();
  } catch (error) {
    showToast(`R2 同步失败：${error.message}`);
    $("#r2-status").textContent = error.message;
    $("#r2-status").classList.add("is-error");
  }
}

function openSettings() {
  if (desktopHost) {
    if (window.webkit?.messageHandlers?.openSettings) window.webkit.messageHandlers.openSettings.postMessage(null);
    else showToast("请使用菜单中的设置，或按 ⌘, 打开设置");
    return;
  }
  if (!$("#settings-panel").classList.contains("is-open")) state.settingsReturnFocus = document.activeElement;
  $("#settings-panel").inert = false;
  renderSettings(state.settings, null);
  $("#settings-panel").classList.add("is-open");
  syncModalState();
  $("#settings-backdrop").classList.add("is-open");
  $("#settings-panel").setAttribute("aria-hidden", "false");
  $("#settings-backdrop").setAttribute("aria-hidden", "false");
  $("#close-settings").focus();
  refreshR2Status();
}

function closeSettings() {
  const wasOpen = $("#settings-panel").classList.contains("is-open");
  $("#settings-panel").inert = true;
  $("#settings-panel").classList.remove("is-open");
  syncModalState();
  $("#settings-backdrop").classList.remove("is-open");
  $("#settings-panel").setAttribute("aria-hidden", "true");
  $("#settings-backdrop").setAttribute("aria-hidden", "true");
  if (wasOpen) (state.settingsReturnFocus?.isConnected ? state.settingsReturnFocus : $("#settings")).focus();
}

async function postJson(endpoint, payload = {}) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-AstroLibrary-CSRF": state.auth.csrfToken || "",
    },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (response.status === 401) {
    showAuthGate(state.auth);
  }
  if (!response.ok || data.ok === false) throw new Error(data.error || "操作失败");
  return data;
}

function showAuthGate(auth = state.auth) {
  state.auth = { ...state.auth, ...auth, enabled: true, authenticated: false };
  $("#auth-gate").hidden = false;
  syncModalState();
  $("#auth-gate").setAttribute("aria-hidden", "false");
  $("#auth-login-username").value = auth.username || "";
  $("#auth-login-password").value = "";
  $("#auth-error").textContent = "";
  window.setTimeout(() => $("#auth-login-username").focus(), 0);
}

function hideAuthGate() {
  $("#auth-gate").hidden = true;
  syncModalState();
  $("#auth-gate").setAttribute("aria-hidden", "true");
}

async function loadAuthStatus() {
  const response = await fetch("/api/auth/status");
  const auth = await response.json();
  state.auth = auth;
  if (auth.enabled && !auth.authenticated) {
    showAuthGate(auth);
    return false;
  }
  hideAuthGate();
  return true;
}

async function login(event) {
  event.preventDefault();
  const error = $("#auth-error");
  error.textContent = "登录中…";
  try {
    const data = await postJson("/api/auth/login", { username: $("#auth-login-username").value.trim(), password: $("#auth-login-password").value });
    state.auth = { ...state.auth, enabled: true, authenticated: true, username: data.username || "" };
    hideAuthGate();
    await loadLibrary();
  } catch (loginError) {
    error.textContent = loginError.message;
  }
}

async function logout() {
  try {
    await postJson("/api/auth/logout");
    state.auth = { ...state.auth, enabled: true, authenticated: false, username: "" };
    showAuthGate(state.auth);
  } catch (error) {
    showToast(`退出失败：${error.message}`);
  }
}

async function selectSource(path = null) {
  try {
    await postJson("/api/source/select", path ? { path } : {});
    closeSettings();
    showToast("图库目录已更新，正在重新扫描…");
    await loadLibrary();
  } catch (error) {
    showToast(`目录授权失败：${error.message}`);
  }
}

async function selectDestination() {
  try {
    const data = await postJson("/api/destination/select");
    state.settings = data;
    renderSettings(state.settings, null);
    showToast("导出目录已更新");
  } catch (error) {
    showToast(`导出目录未更新：${error.message}`);
  }
}

async function selectEditedSource() {
  try {
    const data = await postJson("/api/edited/select");
    state.settings = data;
    renderSettings(state.settings, null);
    showToast("精选成片目录已更新，正在扫描…");
    await loadLibrary();
  } catch (error) {
    showToast(`精选成片目录未更新：${error.message}`);
  }
}

async function saveSettings() {
  const port = $("#server-port");
  if (!port.reportValidity()) return;
  const save = $("#save-settings");
  save.disabled = true;
  try {
    const data = await postJson("/api/settings", { libraryPath: $("#source-path").value.trim(), seestarSource: $("#seestar-source").value.trim(), destination: $("#destination-path").value.trim(), editedSource: $("#edited-path").value.trim(), exportScope: $("#export-scope").value, galleryMode: state.galleryMode, mergeTargets: $("#merge-targets").checked, port: port.valueAsNumber, r2: collectR2Config() });
    state.settings = data;
    closeSettings();
    showToast("设置已保存；导出范围立即生效，端口将在下次启动时生效");
    await loadLibrary();
  } catch (error) {
    showToast(`设置保存失败：${error.message}`);
  } finally {
    save.disabled = false;
  }
}

async function updateTags(item, tags) {
  try {
    await postJson("/api/tags", { target: item.category, tags });
    await loadLibrary();
    openDetails(state.lookup.get(item.id));
    showToast("标签已更新");
  } catch (error) {
    showToast(`标签保存失败：${error.message}`);
  }
}

async function openFolder(relative) {
  try {
    await postJson("/api/open-folder", { path: relative });
    showToast("已在访达中打开 SUB 文件夹");
  } catch (error) {
    showToast(`打开文件夹失败：${error.message}`);
  }
}

async function loadSubCollection(target) {
  const libraryRequest = state.libraryRequest;
  const response = await fetch(`/api/sub-collection?target=${encodeURIComponent(target)}`);
  const data = await response.json();
  if (response.status === 401) showAuthGate(state.auth);
  if (!response.ok || data.ok === false) throw new Error(data.error || "无法加载 SUB 集合");
  const collection = { ...data.collection, loaded: true };
  if (libraryRequest !== state.libraryRequest) throw new Error("图库已刷新，请重新打开集合");
  state.subCollections[target] = collection;
  collection.groups.forEach((group) => group.items.forEach((item) => state.lookup.set(item.id, item)));
  return collection;
}

function showDetailsPanel(title) {
  const panel = $("#details-panel");
  if (!panel.classList.contains("is-open")) state.detailsReturnFocus = document.activeElement;
  $("#details-title").textContent = title;
  panel.inert = false;
  panel.classList.add("is-open");
  panel.setAttribute("aria-hidden", "false");
  $("#details-backdrop").classList.add("is-open");
  $("#details-backdrop").setAttribute("aria-hidden", "false");
  syncModalState();
  $("#close-details").focus();
}

async function showTargetDetails(target, item = null) {
  const request = ++state.detailsRequest;
  state.detailsItem = item;
  showDetailsPanel(target);
  let collection = Object.hasOwn(state.subCollections, target) ? state.subCollections[target] : null;
  if (collection && !collection.loaded) {
    $("#details-content").innerHTML = '<div class="loading-state"><span class="loader"></span><p>正在加载 SUB 集合…</p></div>';
    try {
      collection = await loadSubCollection(target);
      if (request !== state.detailsRequest) return;
    } catch (error) {
      if (request !== state.detailsRequest) return;
      $("#details-content").innerHTML = `<div class="details-empty">${escapeHtml(error.message)} <button class="button secondary" data-retry-sub>重试</button></div>`;
      $("[data-retry-sub]").onclick = () => showTargetDetails(target, item);
      return;
    }
  }
  if (item) renderPhotoDetails(item, collection);
  else {
    $("#details-content").innerHTML = '<div class="details-section-title"><span>SUB 拍摄集合</span></div><div id="session-frames"></div>';
  }
  mountSubFrames($("#session-frames"), collection, {thumbnailUrl, openLightbox, openFolder});
}

function openDetails(item) {
  if (item) return showTargetDetails(item.category, item);
}

function renderPhotoDetails(master, collection) {
  const groups = collection?.groups || [];
  const edited = Array.isArray(state.editedByTarget[master.category]) ? state.editedByTarget[master.category] : [];
  const tags = master.tags || [];
  const masters = state.items.filter((candidate) => ["photo", "raw"].includes(candidate.kind) && candidate.category === master.category).sort((a, b) => imagePriority(a) - imagePriority(b) || compareCapture(a, b));
  const masterResults = masters.length > 1 ? `<div class="details-section-title"><span>单张成片</span><b>${masters.length} 张</b></div><div class="master-results">${masters.map((version) => `<button class="master-result" data-master-id="${escapeHtml(version.id)}"><img loading="lazy" src="${escapeHtml(thumbnailUrl(version))}" alt="${escapeHtml(version.name)}" /><span>${escapeHtml(version.captureDate || version.name)}</span></button>`).join("")}</div>` : "";
  const remoteMapping = master.remoteUri ? `<section class="remote-mapping"><div class="details-section-title"><span>Cloudflare R2</span><b>已同步</b></div><code>${escapeHtml(master.remoteUri)}</code>${master.publicUri ? `<a href="${escapeHtml(master.publicUri)}" target="_blank" rel="noreferrer">打开公开预览</a>` : `<small>尚未配置公开访问地址</small>`}</section>` : "";
  $("#details-title").textContent = master.category;
  $("#details-content").innerHTML = `<div class="details-master"><img src="${escapeHtml(thumbnailUrl(master))}" alt="${escapeHtml(master.name)}" /><div><strong>${escapeHtml(master.name)}</strong><p>${escapeHtml(master.captureDate || "未知日期")} · ${escapeHtml(master.device || "未知设备")}</p><small class="capture-source">${captureSourceLabel(master)}${master.captureTimeSource === "modified" ? "，不代表实际拍摄时间" : ""}</small><span>${formatBytes(master.size)} · ${escapeHtml(master.extension.toUpperCase())}</span></div></div>
    <section class="photo-rating-editor"><div class="details-section-title"><span>照片评分</span></div><div id="detail-rating" data-item-id="${escapeHtml(master.id)}" data-scope="${escapeHtml(master.ratingScope || "")}">${ratingEditor(master)}</div></section>
    <section class="workflow-editor"><div class="details-section-title"><span>目标工作流</span><b>同一目标共享</b></div><div class="workflow-controls"><label for="workflow-stage">处理阶段</label><select id="workflow-stage">${Object.entries(stageLabels).map(([key,label]) => `<option value="${key}" ${workflow(master).stage === key ? "selected" : ""}>${label}</option>`).join("")}</select><button id="detail-favorite" class="button secondary">${workflow(master).favorite ? "★ 已收藏" : "☆ 收藏"}</button></div><label class="notes-label" for="workflow-notes">后期备注</label><textarea id="workflow-notes" rows="3" maxlength="4000" placeholder="记录拉伸、去梯度参数，或下一步处理计划…">${escapeHtml(workflow(master).notes)}</textarea><button id="save-workflow" class="button primary">保存工作流</button><div class="capture-facts"><span>曝光 <b>${escapeHtml(master.exposure || "—")}${master.exposure ? " s" : ""}</b></span><span>滤镜 <b>${escapeHtml(master.filter || "—")}</b></span></div></section>
    <a class="button secondary" href="${escapeHtml(master.originalUrl || master.url)}" download>下载原始 ${escapeHtml(master.extension.toUpperCase())}</a>
    ${masterResults}${remoteMapping}
    <section class="tag-editor"><div class="details-section-title"><span>标签</span></div><div id="detail-tags" class="detail-tags">${tags.length ? tags.map((tag) => `<button class="tag-chip detail-tag" data-remove-tag="${escapeHtml(tag)}">${escapeHtml(tag)} ×</button>`).join("") : `<small>还没有标签</small>`}</div><div class="tag-input-row"><input id="new-tag" type="text" placeholder="新标签" aria-label="新标签" /><button id="add-tag" class="button secondary">添加</button></div></section>
    <div class="details-section-title"><span>精选成片</span><b>${edited.length} 个版本</b></div>${edited.length ? `<div class="edited-results">${edited.map((version) => `<button class="edited-result" data-edited-id="${escapeHtml(version.id)}"><img loading="lazy" src="${escapeHtml(thumbnailUrl(version))}" alt="${escapeHtml(version.name)}" /><span>${escapeHtml(version.name)}</span></button>`).join("")}</div>` : `<div class="details-empty">尚未导入这个目标的精选成片。</div>`}
    <div class="details-section-title"><span>SUB 拍摄集合</span><b>${collection ? `${collection.raw} FITS · ${collection.photos} 照片` : "0 个文件"}</b></div>
    <div id="session-frames">${groups.length ? "" : '<div class="details-empty">这个目标没有关联的 SUB 集合。</div>'}</div>
    <section class="target-delete"><button id="delete-target" class="button danger" type="button">删除整个目标…</button><small>该目标在图库中的全部拍摄图和 SUB 将移入废纸篓</small></section>`;
  document.querySelectorAll(".edited-result").forEach((button) => button.addEventListener("click", () => openLightbox(state.lookup.get(button.dataset.editedId), edited)));
  document.querySelectorAll(".master-result").forEach((button) => button.addEventListener("click", () => openLightbox(state.lookup.get(button.dataset.masterId), masters)));
  document.querySelectorAll("[data-remove-tag]").forEach((button) => button.addEventListener("click", () => updateTags(master, tags.filter((tag) => tag !== button.dataset.removeTag))));
  $("#delete-target").addEventListener("click", () => previewTargetCleanup(master.category));
  $("#detail-rating").addEventListener("click", (event) => { const button = event.target.closest("[data-rating-value]"); if (button) saveRating(master, Number(button.dataset.ratingValue)); });
  $("#detail-favorite").addEventListener("click", async () => {
    if (await saveWorkflow(master, { favorite: !workflow(master).favorite })) $("#detail-favorite").textContent = workflow(master).favorite ? "★ 已收藏" : "☆ 收藏";
  });
  $("#save-workflow").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    await saveWorkflow(master, { stage: $("#workflow-stage").value, notes: $("#workflow-notes").value });
    button.disabled = false;
  });
  $("#add-tag").addEventListener("click", () => {
    const value = $("#new-tag").value.trim();
    if (value) updateTags(master, [...tags, value]);
  });
}

function closeDetails() {
  const wasOpen = $("#details-panel").classList.contains("is-open");
  state.detailsRequest++;
  $("#details-panel").inert = true;
  $("#details-panel").classList.remove("is-open");
  syncModalState();
  $("#details-backdrop").classList.remove("is-open");
  $("#details-panel").setAttribute("aria-hidden", "true");
  $("#details-backdrop").setAttribute("aria-hidden", "true");
  if (wasOpen) (state.detailsReturnFocus?.isConnected ? state.detailsReturnFocus : $("#search")).focus();
}

function openLightbox(item, sequence = null) {
  if (!item) return;
  if (!$("#lightbox").classList.contains("is-open")) {
    state.lightboxReturnFocus = document.activeElement;
    const visible = sequence || sortedItems(visibleItems());
    state.lightboxItems = visible.some((entry) => entry.id === item.id) ? visible : [...state.lookup.values()].filter((entry) => ["photo", "raw"].includes(entry.kind) && entry.category === item.category && Boolean(entry.isSub) === Boolean(item.isSub));
  }
  state.lightboxItem = item;
  $("#lightbox").classList.remove("is-zoomed");
  $("#lightbox-zoom").textContent = "预览 1:1";
  $("#lightbox-zoom").setAttribute("aria-pressed", "false");
  updateLightboxControls();
  $("#lightbox-image").hidden = false;
  $("#lightbox-image").parentElement.querySelector(".preview-error")?.remove();
  $("#preview-status").hidden = false;
  $("#preview-status").textContent = item.kind === "raw" ? "正在生成 FITS 预览…" : "正在加载图像…";
  $("#lightbox-image").parentElement.removeAttribute("data-preview-failed");
  $("#lightbox-image").src = previewUrl(item);
  syncFitsControls(item);
  $("#lightbox-image").alt = item.name;
  $("#lightbox-target").textContent = item.category;
  $("#preview-dimensions").textContent = "";
  $("#lightbox-title").textContent = item.name;
  $("#lightbox-meta").textContent = `${(item.capturedAt || item.modified || item.captureDate || "未知日期").replace("T", " ")} · ${captureSourceLabel(item)} · ${item.device || "未知设备"}`;
  $("#lightbox").classList.add("is-open");
  syncModalState();
  $("#lightbox").setAttribute("aria-hidden", "false");
  $("#close-lightbox").focus();
}

function updateLightboxControls() {
  const index = state.lightboxItems.findIndex((item) => item.id === state.lightboxItem.id);
  $("#lightbox-position").textContent = `${index + 1} / ${state.lightboxItems.length}`;
  $("#lightbox-prev").disabled = index <= 0;
  $("#lightbox-next").disabled = index >= state.lightboxItems.length - 1;
  $("#lightbox-rating").innerHTML = ratingEditor(state.lightboxItem);
  const favorite = workflow(state.lightboxItem).favorite;
  $("#lightbox-favorite").textContent = favorite ? "★ 已收藏" : "☆ 收藏";
  $("#lightbox-favorite").setAttribute("aria-pressed", String(favorite));
}
function stepLightbox(direction) {
  const index = state.lightboxItems.findIndex((item) => item.id === state.lightboxItem.id);
  const next = state.lightboxItems[index + direction];
  if (next) openLightbox(next);
}
function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("is-visible");
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.remove("is-visible"), 3200);
}

function syncModalState() {
  const gate = $("#auth-gate");
  const panels = [$("#lightbox"), $("#settings-panel"), $("#details-panel")];
  const top = gate.hidden ? panels.find(panel => panel.classList.contains("is-open")) : gate;
  panels.forEach(panel => { panel.inert = panel !== top; });
  $(".app-shell").inert = Boolean(top);
  document.body.classList.toggle("modal-open", Boolean(top));
}

function setViewMode(mode) {
  state.viewMode = ["switcher", "grid", "list"].includes(mode) ? mode : "switcher";
  saveViewPreferences();
  ["switcher", "grid", "list"].forEach(view => {
    $("#" + view + "-view").classList.toggle("is-active", state.viewMode === view);
    $("#" + view + "-view").setAttribute("aria-pressed", String(state.viewMode === view));
  });
  renderGallery();
}

function setMobileNav(open) {
  const expanded = Boolean(open);
  $("#sidebar").classList.toggle("is-open", expanded);
  $("#mobile-nav-backdrop").classList.toggle("is-open", expanded);
  $("#mobile-nav-backdrop").setAttribute("aria-hidden", String(!expanded));
  $("#mobile-menu").setAttribute("aria-expanded", String(expanded));
  $("#mobile-menu").setAttribute("aria-label", expanded ? "关闭照片库导航" : "打开照片库导航");
}

function setFiltersExpanded(open) {
  const expanded = Boolean(open);
  $(".filters-bar").classList.toggle("is-expanded", expanded);
  $("#toggle-filters").setAttribute("aria-expanded", String(expanded));
  renderGallery();
}

function closeLightbox() {
  const wasOpen = $("#lightbox").classList.contains("is-open");
  $("#lightbox").classList.remove("is-open");
  syncModalState();
  $("#lightbox").setAttribute("aria-hidden", "true");
  if (wasOpen) (state.lightboxReturnFocus?.isConnected ? state.lightboxReturnFocus : $("#search")).focus();
}

let targetCleanupPlan = null;
let targetCleanupRunning = false;

function renderTargetCleanup(status) {
  $("#target-cleanup-summary").textContent = status.phase === "scanning"
    ? `正在统计…已找到 ${status.count} 个文件`
    : status.phase === "ready"
      ? `拍摄图 ${status.masters} 个，SUB ${status.subs} 个，共 ${status.count} 个文件（${formatBytes(status.bytes)}）。`
      : `${status.running ? "正在移入废纸篓" : status.phase === "completed" ? "删除完成" : status.phase === "failed" ? "操作失败" : "操作已停止"}：已移入 ${status.moved} 个，跳过 ${status.skipped} 个，失败 ${status.failed} 个。${status.error ? ` ${status.error}` : ""}`;
  $("#confirm-target-cleanup").disabled = status.running || status.phase !== "ready" || status.count === 0;
  $("#cancel-target-cleanup").textContent = status.running ? "停止" : status.phase === "ready" ? "取消" : "关闭";
}

async function pollTargetCleanup(status) {
  while (status.running) {
    renderTargetCleanup(status);
    await new Promise((resolve) => setTimeout(resolve, 750));
    const response = await fetch("/api/cleanup-target");
    const next = await response.json();
    if (!response.ok || next.ok === false) throw new Error(next.error || "无法获取删除进度");
    if (next.jobId !== status.jobId) throw new Error("清理任务已变化，请关闭后重新统计");
    status = next;
  }
  renderTargetCleanup(status);
  return status;
}

async function previewTargetCleanup(target) {
  if (targetCleanupRunning) return;
  targetCleanupRunning = true;
  targetCleanupPlan = { target, source: state.settings?.libraryPath || state.settings?.source, mergeTargets: state.mergeTargets };
  $("#target-cleanup-title").textContent = `删除整个目标：${target}`;
  $("#target-cleanup-source").textContent = targetCleanupPlan.source;
  $("#target-cleanup-summary").textContent = "正在统计拍摄图和 SUB…";
  $("#confirm-target-cleanup").disabled = true;
  $("#cancel-target-cleanup").disabled = true;
  $("#target-cleanup-dialog").showModal();
  try {
    const status = await postJson("/api/cleanup-target/preview", targetCleanupPlan);
    targetCleanupPlan.jobId = status.jobId;
    $("#cancel-target-cleanup").disabled = false;
    const result = await pollTargetCleanup(status);
    targetCleanupPlan.token = result.token;
  } catch (error) {
    $("#target-cleanup-summary").textContent = `无法统计：${error.message}`;
  } finally {
    targetCleanupRunning = false;
    $("#cancel-target-cleanup").disabled = false;
    $("#cancel-target-cleanup").textContent = targetCleanupPlan?.token ? "取消" : "关闭";
  }
}

async function confirmTargetCleanup() {
  if (!targetCleanupPlan?.token || targetCleanupRunning) return;
  targetCleanupRunning = true;
  $("#confirm-target-cleanup").disabled = true;
  $("#cancel-target-cleanup").disabled = true;
  $("#target-cleanup-summary").textContent = "正在提交删除任务…";
  try {
    const status = await postJson("/api/cleanup-target/execute", targetCleanupPlan);
    targetCleanupPlan.token = "";
    $("#cancel-target-cleanup").disabled = false;
    await pollTargetCleanup(status);
  } catch (error) {
    $("#target-cleanup-summary").textContent = `无法确认删除结果：${error.message}。任务可能仍在后台处理，请稍后重新统计；已移入废纸篓的文件不会自动恢复。`;
  } finally {
    targetCleanupPlan = null;
    targetCleanupRunning = false;
    $("#confirm-target-cleanup").disabled = true;
    $("#cancel-target-cleanup").disabled = false;
    $("#cancel-target-cleanup").textContent = "关闭";
    closeLightbox();
    closeDetails();
    await loadLibrary(true);
  }
}

async function cancelTargetCleanup() {
  if (!targetCleanupRunning) { $("#target-cleanup-dialog").close(); return; }
  const button = $("#cancel-target-cleanup");
  button.disabled = true;
  try {
    await postJson("/api/cleanup-target/cancel", { jobId: targetCleanupPlan?.jobId });
    button.textContent = "正在停止…";
  } catch (error) { showToast(error.message); button.disabled = false; }
}

let cleanupPlan = null;
let cleanupRunning = false;

async function previewJpegCleanup() {
  const button = $("#cleanup-jpg");
  button.disabled = true;
  button.textContent = "统计 JPG…";
  try {
    cleanupPlan = await postJson("/api/cleanup-jpg/preview");
    $("#cleanup-source").textContent = cleanupPlan.source;
    $("#cleanup-summary").textContent = `共 ${cleanupPlan.count} 个 JPG / JPEG，${formatBytes(cleanupPlan.bytes)}。`;
    $("#confirm-cleanup").disabled = cleanupPlan.count === 0;
    $("#confirm-cleanup").textContent = "移入废纸篓";
    $("#cancel-cleanup").textContent = "取消";
    $("#cleanup-dialog").showModal();
  } catch (error) {
    showToast(`无法统计 JPG：${error.message}`);
  } finally {
    button.disabled = false;
    button.textContent = "清理 JPG";
  }
}

async function confirmJpegCleanup() {
  if (!cleanupPlan || cleanupRunning) return;
  cleanupRunning = true;
  $("#confirm-cleanup").disabled = true;
  $("#cancel-cleanup").disabled = true;
  $("#confirm-cleanup").textContent = "正在移入废纸篓…";
  try {
    const result = await postJson("/api/cleanup-jpg", { token: cleanupPlan.token });
    const summary = `已移入废纸篓 ${result.moved} 个，跳过 ${result.skipped} 个，失败 ${result.failed} 个。`;
    $("#cleanup-summary").textContent = summary + (result.errors.length ? ` ${result.errors.slice(0, 3).map((item) => `${item.path}：${item.error}`).join("；")}` : "");
    showToast(summary);
  } catch (error) {
    $("#cleanup-summary").textContent = `清理未完成：${error.message}。请关闭后重新统计目录。`;
  } finally {
    cleanupPlan = null;
    cleanupRunning = false;
    $("#confirm-cleanup").textContent = "移入废纸篓";
    $("#cancel-cleanup").disabled = false;
    $("#cancel-cleanup").textContent = "关闭";
    closeLightbox();
    closeDetails();
    await loadLibrary(true);
  }
}

async function detectSeestar() {
  $("#detect-seestar").disabled = true;
  try {
    const data = await postJson("/api/seestar/detect");
    renderSeestarCandidates(data.candidates || []);
  } catch (error) { showToast(error.message); }
  finally { $("#detect-seestar").disabled = false; }
}

async function importSeestar() {
  const button = $("#import-seestar");
  button.disabled = true;
  try {
    await postJson("/api/settings", { seestarSource: $("#seestar-source").value.trim() });
    await postJson("/api/seestar/import");
    while (true) {
      const response = await fetch("/api/seestar/import");
      const status = await response.json();
      if (!response.ok) throw new Error(status.error || "无法读取导入进度");
      $("#seestar-import-status").textContent = `${status.running ? "导入中" : "导入结束"}：新增 ${status.imported} 个，同名跳过 ${status.skipped} 个${status.current ? ` · ${status.current}` : ""}${status.error ? ` · ${status.error}` : ""}`;
      if (!status.running) { await loadLibrary(true); break; }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } catch (error) { showToast(`导入失败：${error.message}`); }
  finally { button.disabled = false; }
}

async function exportFiles(mode) {
  const button = mode === "jpg" ? $("#export-jpg") : $("#export-all");
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "导出中…";
  try {
    const payload = await postJson("/api/export", { mode });
    const summary = payload.output.split("\n").find((line) => line.includes("导出完成")) || "导出完成";
    showToast(summary);
  } catch (error) {
    showToast(`导出失败：${error.message}`);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function loadLibrary(forceRefresh = false) {
  const request = ++state.libraryRequest;
  $("#library-error").hidden = true;
  $("#gallery").setAttribute("aria-busy", "true");
  $("#refresh").disabled = true;
  $("#refresh").classList.add("is-loading");
  $("#library-status").innerHTML = '<span class="loader mini-loader"></span><span>扫描中…</span>';
  try {
    if (!(await loadAuthStatus()) || request !== state.libraryRequest) return;
    const response = await fetch("/api/library" + (forceRefresh ? "?refresh=1" : ""));
    const library = await response.json();
    if (request !== state.libraryRequest) return;
    if (!response.ok) throw new Error(library.error || "无法读取媒体库");
    state.hasLibrary = true;
    state.workflows = library.targetWorkflow || {};
    state.items = library.items || [];
    state.subCollections = library.subCollections || {};
    state.editedItems = library.editedItems || [];
    state.sourceStatus = library.sourceStatus || {};
    state.editedStatus = library.editedStatus || {};
    state.editedByTarget = library.editedByTarget || {};
    state.facets = library.facets || { targets: [], devices: [], dates: [], tags: [] };
    state.settings = library.settings || state.settings;
    state.stats = library.stats || {};
    state.scan = library.scan || state.scan;
    state.galleryMode = state.settings?.galleryMode || "auto";
    state.mergeTargets = state.settings?.mergeTargets !== false;
    state.lookup = new Map(state.items.map((item) => [item.id, item]));
    state.editedItems.forEach((item) => state.lookup.set(item.id, item));
    Object.values(state.subCollections).forEach((collection) => collection.groups.forEach((group) => (group.items || []).forEach((item) => state.lookup.set(item.id, item))));
    renderAccess(library);
    renderScan(state.scan);
    renderSidebar();
    renderFilters();
    renderSettings(state.settings, library.sourceStatus);
    renderLocation();
    updateSectionTitle();
    renderGallery();
  } catch (error) {
    if (request !== state.libraryRequest) return;
    $("#library-status").innerHTML = '<span class="status-dot status-dot-error"></span><span>扫描失败</span>';
    $("#library-error").hidden = false;
    $("#library-error-message").textContent = `无法更新图库：${error.message}${state.hasLibrary ? "。仍显示上次成功读取的结果。" : ""}`;
    if (!state.hasLibrary) $("#gallery").innerHTML = `<div class="empty-state"><div><span class="empty-orbit" aria-hidden="true">◎</span><h3>暂时无法读取图库</h3><p>检查图库目录和本地服务后重试。</p><button class="button primary" data-retry-library>重新读取</button><button class="button secondary" data-settings>目录与设置</button></div></div>`;
  } finally {
    if (request === state.libraryRequest) {
      $("#refresh").disabled = false;
      $("#refresh").classList.remove("is-loading");
      $("#gallery").setAttribute("aria-busy", "false");
    }
  }
}

$("#search").addEventListener("input", (event) => { state.query = event.target.value; renderGallery(); });
$("#confirm-target-cleanup").addEventListener("click", confirmTargetCleanup);
$("#cancel-target-cleanup").addEventListener("click", cancelTargetCleanup);
$("#target-cleanup-dialog").addEventListener("cancel", (event) => { if (targetCleanupRunning) event.preventDefault(); });
$("#mobile-menu").addEventListener("click", () => setMobileNav(!$("#sidebar").classList.contains("is-open")));
$("#mobile-nav-backdrop").addEventListener("click", () => setMobileNav(false));
$("#toggle-filters").addEventListener("click", () => setFiltersExpanded(!$(".filters-bar").classList.contains("is-expanded")));
$("#sub-target").addEventListener("change", event => {
  const target = event.target.value;
  if (!target) return;
  event.target.value = "";
  setMobileNav(false);
  showTargetDetails(target);
});
const libraryTools = $(".library-tools");
document.addEventListener("click", event => {
  if (libraryTools.open && (!libraryTools.contains(event.target) || event.target.closest(".library-tools-menu button"))) {
    libraryTools.open = false;
  }
});
$("#refresh").addEventListener("click", () => loadLibrary(true));
$("#settings").addEventListener("click", openSettings);
$("#cleanup-jpg").addEventListener("click", previewJpegCleanup);
$("#confirm-cleanup").addEventListener("click", confirmJpegCleanup);
$("#cancel-cleanup").addEventListener("click", () => { cleanupPlan = null; $("#cleanup-dialog").close(); });
$("#cleanup-dialog").addEventListener("cancel", (event) => { if (cleanupRunning) event.preventDefault(); else cleanupPlan = null; });
// Keep the frame stable for every supported format, with an explicit retry path.
document.addEventListener("error", (event) => {
  const image = event.target;
  if (image.tagName !== "IMG") return;
  if (image.id === "lightbox-image") $("#preview-status").hidden = true;
  image.hidden = true;
  const container = image.parentElement;
  container.setAttribute("data-preview-failed", "true");
  if (!container.querySelector(".preview-error")) {
    const message = document.createElement(container.tagName === "BUTTON" ? "span" : "button");
    if (message.tagName === "BUTTON") message.type = "button";
    message.className = "preview-error";
    message.innerHTML = '<span>无法显示预览</span><small>图像暂不可用或格式不支持 · 点击重试</small>';
    container.append(message);
  }
}, true);
document.addEventListener("load", (event) => {
  const image = event.target;
  if (image.tagName !== "IMG") return;
  image.hidden = false;
  image.parentElement.removeAttribute("data-preview-failed");
  image.parentElement.querySelector(".preview-error")?.remove();
  if (image.id === "lightbox-image") {
    $("#preview-status").hidden = true;
    $("#preview-dimensions").textContent = `预览 ${image.naturalWidth} × ${image.naturalHeight} px`;
  }
}, true);
document.addEventListener("click", (event) => {
  const failed = event.target.closest("[data-preview-failed]");
  if (!failed) return;
  const image = failed.querySelector("img");
  if (!image) return;
  event.preventDefault(); event.stopPropagation();
  failed.querySelector(".preview-error")?.remove();
  failed.removeAttribute("data-preview-failed");
  image.hidden = false;
  const url = new URL(image.src, location.href);
  url.searchParams.set("retry", String(Date.now()));
  image.src = url.href;
}, true);
$("#toggle-layout").addEventListener("click", event => {
  const panel = $("#layout-panel");
  panel.hidden = !panel.hidden;
  event.currentTarget.setAttribute("aria-expanded", String(!panel.hidden));
});
$("#layout-panel").addEventListener("change", event => {
  const select = event.target.closest("select[data-pref]");
  if (!select) return;
  state[select.dataset.pref] = select.value;
  saveViewPreferences();
  renderGallery();
});
$("#library-error").addEventListener("click", (event) => { if (event.target.closest("[data-retry-library]")) loadLibrary(true); });
$("#export-jpg").addEventListener("click", () => exportFiles("jpg"));
$("#export-all").addEventListener("click", () => exportFiles("all"));
async function setGalleryMode(mode) {
  state.galleryMode = mode;
  renderFilters();
  renderSidebar();
  renderLocation();
  renderGallery();
  try {
    state.settings = await postJson("/api/settings", { galleryMode: state.galleryMode });
  } catch (error) {
    showToast(`展示模式保存失败：${error.message}`);
  }
}
$("#merge-targets").addEventListener("change", async (event) => {
  const next = event.target.checked;
  try {
    const data = await postJson("/api/settings", { mergeTargets: next });
    state.settings = data;
    state.mergeTargets = data.mergeTargets !== false;
    await loadLibrary();
    showToast(state.mergeTargets ? "每个目标展示一张，其他版本可在详情中查看" : "已展开显示各张照片");
  } catch (error) {
    event.target.checked = state.mergeTargets;
    showToast("目标合并设置失败：" + error.message);
  }
});
$("#target-filter").addEventListener("change", (event) => { state.filters.target = event.target.value; renderSidebar(); updateSectionTitle(); renderGallery(); });
$("#device-filter").addEventListener("change", (event) => { state.filters.device = event.target.value; renderGallery(); });
$("#rating-filter").addEventListener("change", (event) => { state.filters.rating = event.target.value; renderGallery(); });
$("#tag-filter").addEventListener("change", (event) => { state.filters.tag = event.target.value; renderGallery(); });
$("#date-from").addEventListener("change", (event) => { state.filters.dateFrom = event.target.value; renderGallery(); });
$("#date-to").addEventListener("change", (event) => { state.filters.dateTo = event.target.value; renderGallery(); });
$("#sort-filter").addEventListener("change", (event) => { state.filters.sort = event.target.value; renderGallery(); });
$("#grid-view").addEventListener("click", () => setViewMode("grid"));
$("#list-view").addEventListener("click", () => setViewMode("list"));
$("#switcher-view").addEventListener("click", () => setViewMode("switcher"));
$("#clear-filters").addEventListener("click", resetFilters);
$("#pick-source-banner").addEventListener("click", () => state.galleryMode === "edited" ? selectEditedSource() : selectSource());
$("#retry-source").addEventListener("click", () => loadLibrary(true));
$("#detect-seestar").addEventListener("click", detectSeestar);
$("#import-seestar").addEventListener("click", importSeestar);
$("#pick-source").addEventListener("click", () => selectSource());
$("#pick-destination").addEventListener("click", selectDestination);
$("#pick-edited").addEventListener("click", selectEditedSource);
$("#save-settings").addEventListener("click", saveSettings);
$("#test-r2").addEventListener("click", testR2Connection);
$("#sync-r2").addEventListener("click", syncR2Now);
$("#r2-enabled").addEventListener("change", (event) => { if (!event.target.checked) $("#r2-auto-upload").checked = false; });
$("#r2-auto-upload").addEventListener("change", (event) => { if (event.target.checked) $("#r2-enabled").checked = true; });
$("#auth-form").addEventListener("submit", login);
$("#logout").addEventListener("click", logout);
$("#sidebar").addEventListener("click", (event) => {
  const button = event.target.closest(".nav-item");
  if (!button) return;
  state.workspace = button.dataset.workspace || "all";
  state.filters.target = button.dataset.target || "all";
  $("#target-filter").value = state.filters.target;
  renderSidebar(); updateSectionTitle(); renderGallery(); setMobileNav(false);
});
$("#sidebar-settings").addEventListener("click", () => { setMobileNav(false); openSettings(); });
document.querySelectorAll("[data-mode]").forEach((button) => button.addEventListener("click", () => {
  setGalleryMode(button.dataset.mode);
}));
$("#active-filters").addEventListener("click", (event) => {
  const chip = event.target.closest("[data-remove-filter]");
  if (chip) removeFilter(chip.dataset.removeFilter);
  else if (event.target.closest("[data-reset]")) resetFilters();
});
$("#gallery-pages").addEventListener("click", event => {
  const button = event.target.closest("[data-page-step]");
  if (!button || button.disabled) return;
  state.galleryPage += Number(button.dataset.pageStep);
  renderGallery();
  $("#gallery .photo-preview")?.focus();
  $("#gallery").scrollIntoView({block: "start"});
});
$("#gallery").addEventListener("click", async (event) => {
  const session = event.target.closest("[data-open-session]");
  if (session) return showTargetDetails(session.dataset.openSession);
  if (event.target.closest("[data-retry-library]")) return loadLibrary(true);
  if (event.target.closest("[data-fix-dates]")) { setFiltersExpanded(true); $("#date-from").focus(); return; }
  if (event.target.closest("[data-reset]")) return resetFilters();
  if (event.target.closest("[data-settings]")) return openSettings();
  const favorite = event.target.closest("[data-favorite-id]");
  if (favorite) { favorite.disabled = true; const item = state.lookup.get(favorite.dataset.favoriteId); await saveWorkflow(item, {favorite: !workflow(item).favorite}); favorite.disabled = false; return; }
  const info = event.target.closest("[data-info-id]");
  if (info) return openDetails(state.lookup.get(info.dataset.infoId));
  const preview = event.target.closest("[data-preview-id]");
  if (preview) openLightbox(state.lookup.get(preview.dataset.previewId));
});
["#fits-mode", "#fits-black", "#fits-brightness", "#fits-neutralize"].forEach((selector) => $(selector).addEventListener("change", updateFitsPreview));
["#fits-black", "#fits-brightness"].forEach((selector) => $(selector).addEventListener("input", (event) => {
  $(`${selector}-value`).textContent = Number(event.target.value).toFixed(1);
}));
$("#fits-reset").addEventListener("click", () => {
  if (!state.lightboxItem) return;
  state.fitsOptions.delete(fitsOptionKey(state.lightboxItem));
  syncFitsControls(state.lightboxItem);
  updateFitsPreview();
});
$("#lightbox-prev").addEventListener("click", () => stepLightbox(-1));
$("#lightbox-next").addEventListener("click", () => stepLightbox(1));
$("#lightbox-rating").addEventListener("click", (event) => { const button = event.target.closest("[data-rating-value]"); if (button) saveRating(state.lightboxItem, Number(button.dataset.ratingValue)); });
$("#lightbox-favorite").addEventListener("click", async (event) => {
  const button = event.currentTarget; button.disabled = true;
  await saveWorkflow(state.lightboxItem, {favorite: !workflow(state.lightboxItem).favorite}); button.disabled = false;
});
$("#lightbox-details").addEventListener("click", () => { closeLightbox(); openDetails(state.lightboxItem); });
$("#lightbox-zoom").addEventListener("click", () => {
  const zoomed = $("#lightbox").classList.toggle("is-zoomed");
  $("#lightbox-zoom").textContent = zoomed ? "适应屏幕" : "预览 1:1";
  $("#lightbox-zoom").setAttribute("aria-pressed", String(zoomed));
});
$("#close-lightbox").addEventListener("click", closeLightbox);
$("#lightbox").addEventListener("click", (event) => { if (event.target.id === "lightbox") closeLightbox(); });
$("#close-details").addEventListener("click", closeDetails);
$("#details-backdrop").addEventListener("click", closeDetails);
$("#close-settings").addEventListener("click", closeSettings);
$("#settings-backdrop").addEventListener("click", closeSettings);
document.addEventListener("keydown", (event) => {
  if (document.querySelector("dialog[open]") || !$("#auth-gate").hidden) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
  if (!typing && $("#lightbox").classList.contains("is-open")) {
    if (event.key === "ArrowLeft") { event.preventDefault(); stepLightbox(-1); }
    if (event.key === "ArrowRight") { event.preventDefault(); stepLightbox(1); }
    if (event.key.toLowerCase() === "f" && !event.repeat) $("#lightbox-favorite").click();
  }
  if (event.key === "Tab") {
    const panel = [$("#lightbox"), $("#settings-panel"), $("#details-panel")].find((entry) => entry.classList.contains("is-open"));
    if (panel) {
      const controls = [...panel.querySelectorAll('button:not(:disabled), input, select, textarea, a[href]')].filter((entry) => entry.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
    }
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (!document.querySelector(".lightbox.is-open, .details-panel.is-open")) {
      $("#search").focus();
      $("#search").select();
    }
  }
  if (event.key === "Escape") {
    if ($("#lightbox").classList.contains("is-open")) closeLightbox();
    else if ($("#settings-panel").classList.contains("is-open")) closeSettings();
    else if ($("#details-panel").classList.contains("is-open")) closeDetails();
    else if (libraryTools.open) { libraryTools.open = false; libraryTools.querySelector("summary").focus(); }
    else setMobileNav(false);
  }
});
restoreViewPreferences();
new ResizeObserver(() => {
  const gallery = $("#gallery");
  if (!state.hasLibrary || galleryColumns(gallery.clientWidth) === Number(gallery.style.getPropertyValue("--grid-columns"))) return;
  if (applyGalleryLayout() !== state.pageSize) renderGallery();
}).observe($("#gallery"));
loadLibrary();
