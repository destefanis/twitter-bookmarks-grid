// Bookmarks data — loaded from bookmarks-data.json
let ALL_BOOKMARKS = [];
let FOLDERS = [];
let ALL_TAGS = []; // [{ name, count }] sorted by count desc
let BOOKMARKS_WITH_IMAGES = [];
let activeFolder = "All";
let activeTags = new Set(); // tag names — AND'd together
let LISTS = {}; // { listName: Set<bookmarkId> } — in-memory
let activeLists = new Set(); // selected list names — AND'd together
let TOTAL_WITH_IMAGES = 0; // total filterable bookmarks (set once at load)

const CONFIG = {
  COLS: 5,
  GAP: 18,
  easingFactor: 0.1,
  POOL_SIZE: 500,
  BUFFER: 600, // px buffer outside viewport to pre-render
};

const state = {
  cameraOffset: { x: 0, y: 0 },
  targetOffset: { x: 0, y: 0 },
  isDragging: false,
  previousMousePosition: { x: 0, y: 0 },
  dragStartPosition: { x: 0, y: 0 },
  hasDragged: false,
  touchStart: null,
  lightboxOpen: false,
  lightboxItem: null,
  lightboxAnimating: false,
};

const viewport = document.getElementById("viewport");
const container = document.getElementById("container");
const grid = document.getElementById("grid");
const overlay = document.getElementById("lightbox-overlay");
const lightboxClose = document.getElementById("lightbox-close");
const lightboxTitle = document.getElementById("lightbox-title");
const lightboxLink = document.getElementById("lightbox-link");
const lightboxCopy = document.getElementById("lightbox-copy");
const lightboxSave = document.getElementById("lightbox-save");
const lightboxSaveMenu = document.getElementById("lightbox-save-menu");

// --- Masonry layout data (pure data, no DOM) ---
let layoutItems = []; // flat array: { key, bookmark, x, y, w, h }
let colWidth = 0;
let totalWidth = 0;
let maxColHeight = 0;

const buildMasonryLayout = () => {
  const vw = window.innerWidth;
  const gap = CONFIG.GAP;

  colWidth = Math.floor((vw - gap) / CONFIG.COLS);
  totalWidth = colWidth * CONFIG.COLS;

  const colHeights = new Array(CONFIG.COLS).fill(0);
  const columns = Array.from({ length: CONFIG.COLS }, () => []);

  for (const bm of BOOKMARKS_WITH_IMAGES) {
    let minCol = 0;
    for (let c = 1; c < CONFIG.COLS; c++) {
      if (colHeights[c] < colHeights[minCol]) minCol = c;
    }

    const img = bm.images[0];
    const aspect = img.width / img.height;
    const itemW = colWidth - gap;
    const itemH = itemW / aspect;

    const x = minCol * colWidth + gap / 2;
    const y = colHeights[minCol] + gap / 2;

    columns[minCol].push({ bookmark: bm, x, y, w: itemW, h: itemH });
    colHeights[minCol] += itemH + gap;
  }

  maxColHeight = Math.max(...colHeights);

  // Flatten into a single array with stable keys
  layoutItems = [];
  for (let col = 0; col < CONFIG.COLS; col++) {
    for (let row = 0; row < columns[col].length; row++) {
      const item = columns[col][row];
      layoutItems.push({
        key: `${col}-${row}`,
        ...item,
      });
    }
  }
};

// --- DOM Pool ---
const pool = []; // all pool elements
const freePool = []; // available elements
const activeMap = new Map(); // visKey → { poolEl, layoutItem, screenX, screenY }
const elToBookmark = new WeakMap(); // poolEl → bookmark (for click handler)

const createPool = () => {
  grid.innerHTML = "";
  pool.length = 0;
  freePool.length = 0;
  activeMap.clear();

  for (let i = 0; i < CONFIG.POOL_SIZE; i++) {
    const el = document.createElement("div");
    el.className = "grid-item";
    el.style.display = "none";
    el.innerHTML = `<img src="" alt="" loading="lazy" decoding="async">`;
    grid.appendChild(el);
    pool.push(el);
    freePool.push(el);
  }
};

const acquireElement = () => {
  if (freePool.length === 0) return null;
  const el = freePool.pop();
  el.style.display = "";
  return el;
};

const releaseElement = (el) => {
  el.style.display = "none";
  el.style.visibility = "";
  freePool.push(el);
};

// --- Twitter image sizing ---
// Twitter serves different sizes via ?format=jpg&name=small|medium|large|orig
const twitterImageUrl = (url, size = "small") => {
  // Strip any existing params
  const base = url.split("?")[0];
  const ext = base.match(/\.(jpg|jpeg|png)$/i);
  const format = ext ? ext[1].toLowerCase() : "jpg";
  return `${base}?format=${format}&name=${size}`;
};

// --- Virtualized Renderer ---

// Wraps a value into [0, period) range
const wrap = (value, period) => ((value % period) + period) % period;

const renderVisibleItems = () => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const buf = CONFIG.BUFFER;

  // The pool element the lightbox is using — don't touch it
  const lightboxEl = state.lightboxItem?.element || null;

  // Use current eased position for rendering transforms
  const camX = state.cameraOffset.x;
  const camY = state.cameraOffset.y;

  // Use the UNION of current + target area for culling,
  // so items at the scroll destination are pre-created
  const minCullX = Math.min(camX, state.targetOffset.x);
  const maxCullX = Math.max(camX, state.targetOffset.x);
  const minCullY = Math.min(camY, state.targetOffset.y);
  const maxCullY = Math.max(camY, state.targetOffset.y);

  // Compute tile range covering the full cull area + buffer
  const startTileX = Math.floor((minCullX - buf) / totalWidth);
  const endTileX = Math.floor((maxCullX + vw + buf) / totalWidth);
  const startTileY = Math.floor((minCullY - buf) / maxColHeight);
  const endTileY = Math.floor((maxCullY + vh + buf) / maxColHeight);

  const visibleThisFrame = new Set();

  for (let i = 0; i < layoutItems.length; i++) {
    const item = layoutItems[i];

    for (let ty = startTileY; ty <= endTileY; ty++) {
      for (let tx = startTileX; tx <= endTileX; tx++) {
        // World position of this item in this tile
        const worldX = item.x + tx * totalWidth;
        const worldY = item.y + ty * maxColHeight;

        // Screen position (for rendering)
        const sx = worldX - camX;
        const sy = worldY - camY;

        // Also check against target position (for pre-loading)
        const txs = worldX - state.targetOffset.x;
        const tys = worldY - state.targetOffset.y;

        // Visible if on screen at current cam OR at target cam
        const visibleAtCam =
          sx + item.w >= -buf && sx <= vw + buf &&
          sy + item.h >= -buf && sy <= vh + buf;
        const visibleAtTarget =
          txs + item.w >= -buf && txs <= vw + buf &&
          tys + item.h >= -buf && tys <= vh + buf;

        if (!visibleAtCam && !visibleAtTarget) {
          continue;
        }

        const visKey = `${item.key}_${tx}_${ty}`;
        visibleThisFrame.add(visKey);

        const existing = activeMap.get(visKey);
        if (existing) {
          // Don't reposition the element the lightbox is using (it's hidden)
          if (existing.poolEl !== lightboxEl) {
            existing.poolEl.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
          }
          existing.screenX = sx;
          existing.screenY = sy;
        } else {
          const el = acquireElement();
          if (!el) continue;

          const img = el.querySelector("img");
          const src = twitterImageUrl(item.bookmark.images[0].url, "medium");
          if (img.src !== src) {
            img.src = src;
            img.alt = item.bookmark.text.substring(0, 60);
          }

          el.style.width = `${item.w}px`;
          el.style.height = `${item.h}px`;
          el.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
          el.classList.toggle("in-list", bookmarkInAnyList(item.bookmark.id));

          elToBookmark.set(el, item.bookmark);
          activeMap.set(visKey, {
            poolEl: el,
            layoutItem: item,
            screenX: sx,
            screenY: sy,
          });
        }
      }
    }
  }

  // Release elements that are no longer visible
  // But never release the element the lightbox is using
  for (const [visKey, entry] of activeMap) {
    if (!visibleThisFrame.has(visKey) && entry.poolEl !== lightboxEl) {
      releaseElement(entry.poolEl);
      elToBookmark.delete(entry.poolEl);
      activeMap.delete(visKey);
    }
  }
};

// --- Lightbox ---

const DRAG_THRESHOLD = 5;

const easeInOutQuart = (t) =>
  t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2;

// Slight overshoot then settle — gives a soft bounce
const easeOutBack = (t) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

const animateValue = (from, to, duration, onUpdate, onDone, easing = easeInOutQuart) => {
  const start = performance.now();
  const tick = (now) => {
    const elapsed = Math.min((now - start) / duration, 1);
    const eased = easing(elapsed);
    onUpdate(from + (to - from) * eased);
    if (elapsed < 1) requestAnimationFrame(tick);
    else if (onDone) onDone();
  };
  requestAnimationFrame(tick);
};

let lightboxClone = null;

const openLightbox = (el, bookmark) => {
  if (state.lightboxOpen || state.lightboxAnimating) return;

  state.lightboxAnimating = true;
  state.lightboxOpen = true;
  state.lightboxItem = { element: el, bookmark };

  const rect = el.getBoundingClientRect();

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxW = vw * 0.7;
  const maxH = vh * 0.7;

  const aspectRatio = rect.width / rect.height;
  let targetW, targetH;
  if (maxW / maxH > aspectRatio) {
    targetH = maxH;
    targetW = targetH * aspectRatio;
  } else {
    targetW = maxW;
    targetH = targetW / aspectRatio;
  }

  const startX = rect.left;
  const startY = rect.top;
  const startW = rect.width;
  const startH = rect.height;
  // End position: centered in viewport at target size
  const endX = (vw - targetW) / 2;
  const endY = (vh - targetH) / 2;

  el.style.visibility = "hidden";

  lightboxClone = el.cloneNode(true);
  lightboxClone.classList.add("lightbox-active");
  lightboxClone.style.width = `${startW}px`;
  lightboxClone.style.height = `${startH}px`;
  lightboxClone.style.display = "";
  lightboxClone.style.visibility = "visible";
  lightboxClone.style.transform = `translate3d(${startX}px, ${startY}px, 0)`;
  // Layer high-res image on top that fades in when loaded
  if (bookmark) {
    const hiRes = new Image();
    hiRes.src = twitterImageUrl(bookmark.images[0].url, "4096x4096");
    hiRes.alt = "";
    hiRes.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:24px;opacity:0;transition:opacity 0.3s ease;";
    hiRes.onload = () => { hiRes.style.opacity = "1"; };
    lightboxClone.appendChild(hiRes);

    // For videos/gifs, overlay a native <video> player with fallback
    if (bookmark.images[0].type === "video" || bookmark.images[0].type === "animated_gif") {
      const addPlayOnTwitter = (container) => {
        const playBtn = document.createElement("button");
        playBtn.className = "lightbox-play-btn";
        playBtn.innerHTML = `<span class="play-pill visible"><img src="assets/play-icon.svg" class="play-pill-icon" alt=""><span>Play on Twitter</span></span>`;
        playBtn.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;z-index:2;pointer-events:auto;";
        playBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          window.open(bookmark.url, "_blank");
        });
        container.appendChild(playBtn);
      };

      if (bookmark.images[0].videoUrl) {
        const isGif = bookmark.images[0].type === "animated_gif";
        const video = document.createElement("video");
        video.src = `/proxy-video?url=${encodeURIComponent(bookmark.images[0].videoUrl)}`;
        video.controls = !isGif;
        video.autoplay = true;
        video.loop = isGif;
        video.muted = true;
        video.playsInline = true;
        video.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:24px;z-index:2;opacity:0;transition:opacity 0.3s ease;";
        video.addEventListener("playing", () => { video.style.opacity = "1"; }, { once: true });
        video.addEventListener("error", () => {
          video.remove();
          addPlayOnTwitter(lightboxClone);
        });
        video.addEventListener("click", (e) => e.stopPropagation());
        lightboxClone.appendChild(video);
      } else {
        addPlayOnTwitter(lightboxClone);
      }
    }
  }
  document.body.appendChild(lightboxClone);

  overlay.classList.add("active");

  if (bookmark) {
    lightboxTitle.textContent =
      bookmark.text.length > 120
        ? bookmark.text.substring(0, 120) + "…"
        : bookmark.text;
    lightboxLink.href = bookmark.url;
    lightboxLink.textContent = `@${bookmark.authorHandle}`;
  }

  // Position info just below the media
  const lightboxInfo = document.getElementById("lightbox-info");
  lightboxInfo.style.top = `${endY + targetH + 16}px`;

  // Show copy button only for still images
  const isVideo = bookmark && (bookmark.images[0].type === "video" || bookmark.images[0].type === "animated_gif");
  lightboxCopy.style.display = isVideo ? "none" : "";
  lightboxCopy.classList.remove("copied");

  // Reset and sync save-to-list button state
  closeSaveMenu();
  updateSaveButtonState();

  // Store for close animation
  state.lightboxItem._startX = startX;
  state.lightboxItem._startY = startY;
  state.lightboxItem._startW = startW;
  state.lightboxItem._startH = startH;
  state.lightboxItem._endX = endX;
  state.lightboxItem._endY = endY;
  state.lightboxItem._endW = targetW;
  state.lightboxItem._endH = targetH;

  // Scale duration with travel distance so far items don't rush
  const dx = endX - startX;
  const dy = endY - startY;
  const distance = Math.sqrt(dx * dx + dy * dy);
  const baseDuration = 0.45;
  const springDuration = baseDuration + Math.min(distance / 2000, 0.25);
  const springTransition = { type: "spring", duration: springDuration, bounce: 0.15 };

  Motion.animate(
    lightboxClone,
    {
      width: [`${startW}px`, `${targetW}px`],
      height: [`${startH}px`, `${targetH}px`],
      transform: [
        `translate3d(${startX}px, ${startY}px, 0)`,
        `translate3d(${endX}px, ${endY}px, 0)`,
      ],
    },
    springTransition
  ).then(() => {
    state.lightboxAnimating = false;
  });

};

const closeLightbox = () => {
  if (!state.lightboxOpen || state.lightboxAnimating || !state.lightboxItem)
    return;

  state.lightboxAnimating = true;
  const { element: el } = state.lightboxItem;

  // Pause any playing video before closing
  const video = lightboxClone?.querySelector("video");
  if (video) video.pause();

  closeSaveMenu();
  overlay.classList.remove("active");

  // Animate from current lightbox size back to the grid element's position
  const originalRect = el.getBoundingClientRect();
  const endX = originalRect.left;
  const endY = originalRect.top;
  const endW = originalRect.width;
  const endH = originalRect.height;

  const fromX = state.lightboxItem._endX;
  const fromY = state.lightboxItem._endY;
  const fromW = state.lightboxItem._endW;
  const fromH = state.lightboxItem._endH;

  const closeTransition = { type: "spring", duration: 0.4, bounce: 0 };

  Motion.animate(
    lightboxClone,
    {
      width: [`${fromW}px`, `${endW}px`],
      height: [`${fromH}px`, `${endH}px`],
      transform: [
        `translate3d(${fromX}px, ${fromY}px, 0)`,
        `translate3d(${endX}px, ${endY}px, 0)`,
      ],
    },
    closeTransition
  ).then(() => {
    lightboxClone.remove();
    lightboxClone = null;
    el.style.visibility = "";
    state.lightboxOpen = false;
    state.lightboxItem = null;
    state.lightboxAnimating = false;
  });
};

const copyLightboxImage = async () => {
  if (!state.lightboxItem?.bookmark) return;
  const bookmark = state.lightboxItem.bookmark;
  const imgUrl = twitterImageUrl(bookmark.images[0].url, "4096x4096");
  try {
    const resp = await fetch(imgUrl);
    const blob = await resp.blob();
    // Convert to PNG for clipboard compatibility
    const canvas = document.createElement("canvas");
    const img = new Image();
    img.crossOrigin = "anonymous";
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = URL.createObjectURL(blob);
    });
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d").drawImage(img, 0, 0);
    URL.revokeObjectURL(img.src);
    const pngBlob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/png")
    );
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": pngBlob }),
    ]);

    const copyIcon = lightboxCopy.querySelector(".lightbox-copy-icon");
    const checkIcon = lightboxCopy.querySelector(".lightbox-check-icon");
    const springIn = { type: "spring", duration: 0.2, bounce: 0.25 };
    const springOut = { type: "spring", duration: 0.15, bounce: 0 };

    // Animate copy icon out, check icon in
    Motion.animate(copyIcon, { opacity: 0, scale: 0.5 }, springOut);
    Motion.animate(checkIcon, { opacity: 1, scale: 1 }, springIn);

    // Revert after 1s
    setTimeout(() => {
      Motion.animate(checkIcon, { opacity: 0, scale: 0.5 }, springOut);
      Motion.animate(copyIcon, { opacity: 1, scale: 1 }, springIn);
    }, 1000);
  } catch (err) {
    console.error("Failed to copy image:", err);
  }
};

// --- Input Handlers ---

const onMouseDown = (e) => {
  if (state.lightboxOpen) return;
  state.isDragging = true;
  state.hasDragged = false;
  state.dragStartPosition = { x: e.clientX, y: e.clientY };
  viewport.classList.add("grabbing");
  state.previousMousePosition = { x: e.clientX, y: e.clientY };
};

const onMouseMove = (e) => {
  if (!state.isDragging) return;

  const totalDx = e.clientX - state.dragStartPosition.x;
  const totalDy = e.clientY - state.dragStartPosition.y;
  if (Math.sqrt(totalDx * totalDx + totalDy * totalDy) > DRAG_THRESHOLD) {
    state.hasDragged = true;
  }

  const deltaX = e.clientX - state.previousMousePosition.x;
  const deltaY = e.clientY - state.previousMousePosition.y;

  state.targetOffset.x -= deltaX;
  state.targetOffset.y -= deltaY;

  state.previousMousePosition = { x: e.clientX, y: e.clientY };
};

const onMouseUp = (e) => {
  const wasDragging = state.isDragging;
  state.isDragging = false;
  viewport.classList.remove("grabbing");

  if (wasDragging && !state.hasDragged && !state.lightboxOpen) {
    const target = e.target.closest(".grid-item");
    if (target) {
      const bookmark = elToBookmark.get(target);
      if (bookmark) openLightbox(target, bookmark);
    }
  }
};

const onTouchStart = (e) => {
  if (e.touches.length === 1) {
    state.touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }
};

const onTouchMove = (e) => {
  if (e.touches.length === 1 && state.touchStart) {
    e.preventDefault();
    const deltaX = e.touches[0].clientX - state.touchStart.x;
    const deltaY = e.touches[0].clientY - state.touchStart.y;

    state.targetOffset.x -= deltaX;
    state.targetOffset.y -= deltaY;

    state.touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }
};

const onTouchEnd = () => {
  state.touchStart = null;
};

const onWheel = (e) => {
  e.preventDefault();
  if (state.lightboxOpen) return;
  state.targetOffset.x += e.deltaX;
  state.targetOffset.y += e.deltaY;
};

const onWindowResize = () => {
  buildMasonryLayout();
  // Return all active elements to pool
  for (const [visKey, entry] of activeMap) {
    releaseElement(entry.poolEl);
    activeMap.delete(visKey);
  }
  renderVisibleItems();
};

// --- Animation Loop ---

const animate = () => {
  requestAnimationFrame(animate);

  const dx = state.targetOffset.x - state.cameraOffset.x;
  const dy = state.targetOffset.y - state.cameraOffset.y;

  if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
    state.cameraOffset.x += dx * CONFIG.easingFactor;
    state.cameraOffset.y += dy * CONFIG.easingFactor;
    renderVisibleItems();
  }
};

// --- Init ---

// --- Folder filter ---

let isTransitioning = false;

const matchesFilters = (b) => {
  if (!b.images || b.images.length === 0) return false;
  if (activeFolder !== "All") {
    if (!b.folders || !b.folders.includes(activeFolder)) return false;
  }
  if (activeTags.size > 0) {
    const tags = b.tags || [];
    for (const t of activeTags) {
      if (!tags.includes(t)) return false;
    }
  }
  if (activeLists.size > 0) {
    for (const listName of activeLists) {
      const set = LISTS[listName];
      if (!set || !set.has(b.id)) return false;
    }
  }
  return true;
};

const applyFilters = () => {
  if (isTransitioning) return;
  isTransitioning = true;

  // Animate out
  grid.style.transition = "opacity 0.2s ease";
  grid.style.opacity = "0";

  setTimeout(() => {
    BOOKMARKS_WITH_IMAGES = ALL_BOOKMARKS.filter(matchesFilters);
    updateBookmarkCount();

    state.cameraOffset.x = 0;
    state.cameraOffset.y = 0;
    state.targetOffset.x = 0;
    state.targetOffset.y = 0;

    for (const [visKey, entry] of activeMap) {
      releaseElement(entry.poolEl);
      activeMap.delete(visKey);
    }

    buildMasonryLayout();
    renderVisibleItems();

    // Animate in
    void grid.offsetHeight;
    grid.style.transition = "opacity 0.3s ease";
    grid.style.opacity = "1";

    setTimeout(() => {
      grid.style.transition = "";
      isTransitioning = false;
    }, 300);
  }, 250);
};

const setFolder = (folder) => {
  if (folder === activeFolder) return;
  activeFolder = folder;
  updatePillLabel();
  applyFilters();
};

const toggleTag = (tag) => {
  if (activeTags.has(tag)) activeTags.delete(tag);
  else activeTags.add(tag);
  updateTagPillLabel();
  applyFilters();
};

const clearTags = () => {
  if (activeTags.size === 0) return;
  activeTags.clear();
  updateTagPillLabel();
  applyFilters();
};

const getPillBar = () => {
  let bar = document.getElementById("pill-bar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "pill-bar";
    document.body.appendChild(bar);
  }
  return bar;
};

const createFolderPill = () => {
  const pill = document.createElement("div");
  pill.id = "folder-pill";
  pill.className = "folder-pill";
  pill.innerHTML = `<span id="folder-pill-label">All</span><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><polyline points="3,4.5 6,7.5 9,4.5"/></svg>`;

  const dropdown = document.createElement("div");
  dropdown.id = "folder-dropdown";
  dropdown.className = "folder-dropdown";
  pill.appendChild(dropdown);

  getPillBar().appendChild(pill);

  const buildDropdown = () => {
    dropdown.innerHTML = "";
    const options = ["All", ...FOLDERS.map((f) => f.name)];
    for (const name of options) {
      const item = document.createElement("button");
      item.className = "folder-dropdown-item" + (name === activeFolder ? " active" : "");
      item.textContent = name;
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        setFolder(name);
        dropdown.classList.remove("open");
      });
      dropdown.appendChild(item);
    }
  };

  pill.addEventListener("click", (e) => {
    e.stopPropagation();
    // Clicks inside an open dropdown shouldn't toggle the pill
    if (dropdown.contains(e.target) && e.target !== pill) return;
    buildDropdown();
    const willOpen = !dropdown.classList.contains("open");
    document.querySelectorAll(".folder-dropdown.open").forEach((d) => d.classList.remove("open"));
    if (willOpen) dropdown.classList.add("open");
  });

  document.addEventListener("click", () => {
    dropdown.classList.remove("open");
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") dropdown.classList.remove("open");
  });
};

const updatePillLabel = () => {
  const label = document.getElementById("folder-pill-label");
  if (label) label.textContent = activeFolder;
};

// --- Tag filter ---

const collectTags = () => {
  const counts = new Map();
  for (const b of ALL_BOOKMARKS) {
    if (!b.images || b.images.length === 0) continue;
    if (!b.tags) continue;
    for (const t of b.tags) counts.set(t, (counts.get(t) || 0) + 1);
  }
  ALL_TAGS = [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
};

const createTagPill = () => {
  if (ALL_TAGS.length === 0) return;

  const pill = document.createElement("div");
  pill.id = "tag-pill";
  pill.className = "folder-pill folder-pill--tags";
  pill.innerHTML = `<span id="tag-pill-label">Tags</span><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><polyline points="3,4.5 6,7.5 9,4.5"/></svg>`;

  const dropdown = document.createElement("div");
  dropdown.id = "tag-dropdown";
  dropdown.className = "folder-dropdown folder-dropdown--tags";
  pill.appendChild(dropdown);

  getPillBar().appendChild(pill);

  const buildDropdown = () => {
    dropdown.innerHTML = "";

    // Clear row — only visible when something is selected
    if (activeTags.size > 0) {
      const clearBtn = document.createElement("button");
      clearBtn.className = "folder-dropdown-item tag-clear-btn";
      clearBtn.textContent = `Clear (${activeTags.size})`;
      clearBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        clearTags();
        buildDropdown();
      });
      dropdown.appendChild(clearBtn);
    }

    for (const { name, count } of ALL_TAGS) {
      const item = document.createElement("button");
      const selected = activeTags.has(name);
      item.className = "folder-dropdown-item tag-dropdown-item" + (selected ? " active" : "");
      item.innerHTML = `
        <span class="tag-check" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
        </span>
        <span class="tag-name">${name}</span>
        <span class="tag-count">${count.toLocaleString()}</span>
      `;
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleTag(name);
        buildDropdown();
      });
      dropdown.appendChild(item);
    }
  };

  pill.addEventListener("click", (e) => {
    e.stopPropagation();
    if (dropdown.contains(e.target) && e.target !== pill) return;
    buildDropdown();
    const willOpen = !dropdown.classList.contains("open");
    document.querySelectorAll(".folder-dropdown.open").forEach((d) => d.classList.remove("open"));
    if (willOpen) dropdown.classList.add("open");
  });

  document.addEventListener("click", () => {
    dropdown.classList.remove("open");
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") dropdown.classList.remove("open");
  });
};

const updateTagPillLabel = () => {
  const label = document.getElementById("tag-pill-label");
  if (!label) return;
  label.textContent = activeTags.size > 0 ? `Tags · ${activeTags.size}` : "Tags";
  const pill = document.getElementById("tag-pill");
  if (pill) pill.classList.toggle("has-selection", activeTags.size > 0);
};

// --- Custom lists (user-curated, persisted in localStorage) ---

const LISTS_STORAGE_KEY = "bookmark-lists-v1";

const loadLists = () => {
  try {
    const raw = localStorage.getItem(LISTS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    LISTS = {};
    for (const [name, ids] of Object.entries(parsed)) {
      LISTS[name] = new Set(ids);
    }
  } catch (e) {
    console.warn("Failed to load lists:", e);
  }
};

const saveLists = () => {
  const plain = {};
  for (const [name, set] of Object.entries(LISTS)) {
    plain[name] = [...set];
  }
  localStorage.setItem(LISTS_STORAGE_KEY, JSON.stringify(plain));
};

const createList = (name) => {
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (!LISTS[trimmed]) LISTS[trimmed] = new Set();
  saveLists();
  return trimmed;
};

const deleteList = (name) => {
  delete LISTS[name];
  activeLists.delete(name);
  saveLists();
};

const toggleBookmarkInList = (listName, bmId) => {
  if (!LISTS[listName]) LISTS[listName] = new Set();
  if (LISTS[listName].has(bmId)) LISTS[listName].delete(bmId);
  else LISTS[listName].add(bmId);
  saveLists();
};

const bookmarkInAnyList = (bmId) => {
  for (const set of Object.values(LISTS)) {
    if (set.has(bmId)) return true;
  }
  return false;
};

const refreshAllListMarkers = () => {
  for (const entry of activeMap.values()) {
    const bm = elToBookmark.get(entry.poolEl);
    if (!bm) continue;
    entry.poolEl.classList.toggle("in-list", bookmarkInAnyList(bm.id));
  }
};

const getListNames = () => Object.keys(LISTS);

// --- List filter pill ---

const createListPill = () => {
  const pill = document.createElement("div");
  pill.id = "list-pill";
  pill.className = "folder-pill folder-pill--tags";
  pill.innerHTML = `<span id="list-pill-label">Lists</span><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><polyline points="3,4.5 6,7.5 9,4.5"/></svg>`;

  const dropdown = document.createElement("div");
  dropdown.id = "list-dropdown";
  dropdown.className = "folder-dropdown folder-dropdown--tags";
  pill.appendChild(dropdown);

  getPillBar().appendChild(pill);

  const buildDropdown = () => {
    dropdown.innerHTML = "";

    if (activeLists.size > 0) {
      const clearBtn = document.createElement("button");
      clearBtn.className = "folder-dropdown-item tag-clear-btn";
      clearBtn.textContent = `Clear (${activeLists.size})`;
      clearBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        activeLists.clear();
        updateListPillLabel();
        applyFilters();
        buildDropdown();
      });
      dropdown.appendChild(clearBtn);
    }

    const names = getListNames();
    if (names.length === 0) {
      const empty = document.createElement("div");
      empty.className = "save-menu-empty";
      empty.textContent = "No lists yet. Open a bookmark to create one.";
      dropdown.appendChild(empty);
      return;
    }

    for (const name of names) {
      const count = LISTS[name].size;
      const selected = activeLists.has(name);
      const row = document.createElement("div");
      row.className = "folder-dropdown-item tag-dropdown-item list-dropdown-item" + (selected ? " active" : "");
      row.innerHTML = `
        <span class="tag-check" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
        </span>
        <span class="tag-name"></span>
        <span class="tag-count"></span>
        <button class="list-delete" aria-label="Delete list" title="Delete list">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      `;
      row.querySelector(".tag-name").textContent = name;
      row.querySelector(".tag-count").textContent = count.toLocaleString();

      row.addEventListener("click", (e) => {
        if (e.target.closest(".list-delete")) return;
        e.stopPropagation();
        if (activeLists.has(name)) activeLists.delete(name);
        else activeLists.add(name);
        updateListPillLabel();
        applyFilters();
        buildDropdown();
      });

      row.querySelector(".list-delete").addEventListener("click", (e) => {
        e.stopPropagation();
        if (!confirm(`Delete list "${name}"? This cannot be undone.`)) return;
        deleteList(name);
        updateListPillLabel();
        refreshAllListMarkers();
        applyFilters();
        buildDropdown();
      });

      dropdown.appendChild(row);
    }
  };

  pill.addEventListener("click", (e) => {
    e.stopPropagation();
    if (dropdown.contains(e.target) && e.target !== pill) return;
    buildDropdown();
    const willOpen = !dropdown.classList.contains("open");
    document.querySelectorAll(".folder-dropdown.open").forEach((d) => d.classList.remove("open"));
    if (willOpen) dropdown.classList.add("open");
  });

  document.addEventListener("click", () => {
    dropdown.classList.remove("open");
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") dropdown.classList.remove("open");
  });
};

const updateListPillLabel = () => {
  const label = document.getElementById("list-pill-label");
  if (!label) return;
  label.textContent = activeLists.size > 0 ? `Lists · ${activeLists.size}` : "Lists";
  const pill = document.getElementById("list-pill");
  if (pill) pill.classList.toggle("has-selection", activeLists.size > 0);
};

// --- Lightbox "save to list" menu ---

const buildSaveMenu = () => {
  lightboxSaveMenu.innerHTML = "";
  const bm = state.lightboxItem?.bookmark;
  if (!bm) return;

  const names = getListNames();

  if (names.length > 0) {
    const header = document.createElement("div");
    header.className = "save-menu-header";
    header.textContent = "Save to";
    lightboxSaveMenu.appendChild(header);

    for (const name of names) {
      const inList = LISTS[name].has(bm.id);
      const row = document.createElement("button");
      row.className = "save-menu-item" + (inList ? " active" : "");
      row.innerHTML = `
        <span class="tag-check" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
        </span>
        <span class="save-menu-name"></span>
      `;
      row.querySelector(".save-menu-name").textContent = name;
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleBookmarkInList(name, bm.id);
        updateSaveButtonState();
        refreshAllListMarkers();
        buildSaveMenu();
      });
      lightboxSaveMenu.appendChild(row);
    }
  } else {
    const empty = document.createElement("div");
    empty.className = "save-menu-empty";
    empty.textContent = "No lists yet — create one:";
    lightboxSaveMenu.appendChild(empty);
  }

  const newRow = document.createElement("div");
  newRow.className = "save-menu-new";
  newRow.innerHTML = `<input type="text" placeholder="New list…" maxlength="60">`;
  const input = newRow.querySelector("input");
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      const name = createList(input.value);
      if (name) {
        toggleBookmarkInList(name, bm.id);
        updateSaveButtonState();
        refreshAllListMarkers();
        // Rebuild the list pill dropdown too if it's open
        const listDrop = document.getElementById("list-dropdown");
        if (listDrop && listDrop.classList.contains("open")) {
          listDrop.classList.remove("open"); // force fresh rebuild next open
        }
        buildSaveMenu();
      }
    } else if (e.key === "Escape") {
      closeSaveMenu();
    }
  });
  lightboxSaveMenu.appendChild(newRow);
};

const openSaveMenu = () => {
  buildSaveMenu();
  lightboxSaveMenu.classList.add("open");
};

const closeSaveMenu = () => {
  lightboxSaveMenu.classList.remove("open");
};

const updateSaveButtonState = () => {
  const bm = state.lightboxItem?.bookmark;
  if (!bm) {
    lightboxSave.classList.remove("has-lists");
    return;
  }
  lightboxSave.classList.toggle("has-lists", bookmarkInAnyList(bm.id));
};

// --- Bookmark counter (top-left) ---

const createBookmarkCounter = () => {
  const el = document.createElement("div");
  el.id = "bookmark-count";
  el.innerHTML = `<span class="count-value">0</span><span class="count-label">bookmarks</span>`;
  document.body.appendChild(el);
  updateBookmarkCount();
};

const updateBookmarkCount = () => {
  const el = document.getElementById("bookmark-count");
  if (!el) return;
  const current = BOOKMARKS_WITH_IMAGES.length;
  const valueEl = el.querySelector(".count-value");
  if (current === TOTAL_WITH_IMAGES) {
    valueEl.textContent = current.toLocaleString();
  } else {
    valueEl.textContent = `${current.toLocaleString()} / ${TOTAL_WITH_IMAGES.toLocaleString()}`;
  }
};

// --- Init ---

const init = async () => {
  try {
    const res = await fetch("./bookmarks-data.json");
    const data = await res.json();
    // Support both old format (array) and new format ({ folders, bookmarks })
    if (Array.isArray(data)) {
      ALL_BOOKMARKS = data;
      FOLDERS = [];
    } else {
      ALL_BOOKMARKS = data.bookmarks || [];
      FOLDERS = data.folders || [];
    }
    BOOKMARKS_WITH_IMAGES = ALL_BOOKMARKS.filter(
      (b) => b.images && b.images.length > 0
    );
    TOTAL_WITH_IMAGES = BOOKMARKS_WITH_IMAGES.length;
    console.log(
      `Loaded ${BOOKMARKS_WITH_IMAGES.length} bookmarks with images, ${FOLDERS.length} folders`
    );
  } catch (e) {
    console.error("Failed to load bookmarks data:", e);
    return;
  }

  collectTags();
  loadLists();
  buildMasonryLayout();
  createPool();
  renderVisibleItems();
  createFolderPill();
  createTagPill();
  createListPill();
  createBookmarkCounter();

  // Pre-warm Motion's animation engine so first lightbox open doesn't stutter
  const warmup = document.createElement("div");
  warmup.style.cssText = "position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;";
  document.body.appendChild(warmup);
  Motion.animate(warmup, { opacity: [0, 1] }, { duration: 0.01 }).then(() => warmup.remove());

  viewport.addEventListener("mousedown", onMouseDown);
  viewport.addEventListener("mousemove", onMouseMove);
  viewport.addEventListener("mouseup", onMouseUp);
  viewport.addEventListener("mouseleave", onMouseUp);
  viewport.addEventListener("wheel", onWheel, { passive: false });
  viewport.addEventListener("touchstart", onTouchStart);
  viewport.addEventListener("touchmove", onTouchMove, { passive: false });
  viewport.addEventListener("touchend", onTouchEnd);
  window.addEventListener("resize", onWindowResize);

  lightboxClose.addEventListener("click", (e) => {
    e.stopPropagation();
    closeLightbox();
  });
  lightboxCopy.addEventListener("click", (e) => {
    e.stopPropagation();
    copyLightboxImage();
  });
  lightboxSave.addEventListener("click", (e) => {
    e.stopPropagation();
    if (lightboxSaveMenu.classList.contains("open")) closeSaveMenu();
    else openSaveMenu();
  });
  lightboxSaveMenu.addEventListener("click", (e) => {
    // clicks inside the menu shouldn't bubble to the overlay and close the lightbox
    e.stopPropagation();
  });
  overlay.addEventListener("click", (e) => {
    if (lightboxSaveMenu.classList.contains("open")) {
      closeSaveMenu();
      return;
    }
    if (e.target === overlay) closeLightbox();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (lightboxSaveMenu.classList.contains("open")) {
      closeSaveMenu();
      return;
    }
    if (state.lightboxOpen) closeLightbox();
  });

  animate();
};

init();
