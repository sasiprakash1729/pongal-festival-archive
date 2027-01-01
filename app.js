import { subscribeAllYears, saveYearToCloud } from "./firebase-sync.js";

const STORAGE_KEY = "pongal_festival_archive_v8";
const ADMIN_SESSION_KEY = "pongal_is_admin_session";
const ADMIN_PIN = "46efade4752255420e745ec31ea8090a8561e5d47faaab1412dea4eed9a884b5";

const GAME_CATEGORIES = ["kids", "mens", "womens"];
const PHOTO_CATEGORIES = ["kids", "mens", "womens", "general"];
const PDF_SECTION_ORDER = ["kids", "womens", "mens"];
const CATEGORY_TITLES = {
  kids: "Kids Games",
  mens: "Mens Games",
  womens: "Womens Games"
};

let isAdmin = sessionStorage.getItem(ADMIN_SESSION_KEY) === "true";
let unsubscribeAllYears = null;
let hasReceivedCloudSnapshot = false;

async function sha256Hex(value) {
  const encoded = new TextEncoder().encode(value);
  const hashBuffer = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function createEmptyYearData() {
  return {
    games: [],
    photos: [],
    driveUrl: ""
  };
}

function normalizeCategories(rawCats, fallbackCategory) {
  const valid = new Set(GAME_CATEGORIES);
  const cats = new Set();

  if (Array.isArray(rawCats)) {
    rawCats.forEach((c) => {
      if (valid.has(c)) cats.add(c);
    });
  }
  if (cats.size === 0 && fallbackCategory && valid.has(fallbackCategory)) {
    cats.add(fallbackCategory);
  }
  if (cats.size === 0) cats.add("kids");

  return Array.from(cats);
}

function normalizeWinnersBySection(game, winnerSlots, sections) {
  const bySection = {};
  const rawMap =
    game?.winnersBySection && typeof game.winnersBySection === "object"
      ? game.winnersBySection
      : null;

  sections.forEach((sec) => {
    const source = rawMap && Array.isArray(rawMap[sec]) ? rawMap[sec] : [];
    bySection[sec] = Array.from({ length: winnerSlots }, (_, i) => String(source[i] ?? ""));
  });

  if (!rawMap && Array.isArray(game?.winners) && game.winners.some((w) => String(w || "").trim())) {
    const primary = sections[0];
    bySection[primary] = Array.from({ length: winnerSlots }, (_, i) =>
      String(game.winners[i] ?? "")
    );
  }

  return bySection;
}

function sanitizeUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch {
    return "";
  }
  return "";
}

function normalizeArchive(rawData) {
  const base = { years: {} };
  if (!rawData || typeof rawData !== "object") {
    base.years["2026"] = createEmptyYearData();
    return base;
  }

  const sourceYears =
    rawData.years && typeof rawData.years === "object" ? rawData.years : rawData;

  Object.entries(sourceYears).forEach(([yearKey, yearVal]) => {
    if (!/^\d{4}$/.test(String(yearKey))) return;
    const yr = String(yearKey);
    const gamesList = [];

    if (Array.isArray(yearVal?.games)) {
      yearVal.games.forEach((g, idx) => {
        const legacyWinners = Array.isArray(g?.winners) ? g.winners.map((w) => String(w ?? "")) : [];
        const winnerSlots = Number.isFinite(Number(g?.winnerSlots))
          ? Math.max(1, Math.min(50, Number(g.winnerSlots)))
          : Math.max(3, legacyWinners.length || 3);
        const categories = normalizeCategories(g?.categories, null);
        const winnersBySection = normalizeWinnersBySection(g, winnerSlots, categories);
        const durationMins = Number.isFinite(Number(g?.durationMins))
          ? Math.max(5, Math.min(600, Number(g.durationMins)))
          : 45;

        gamesList.push({
          id: String(g?.id || `${yr}-g-${idx}-${Date.now()}`),
          name: String(g?.name || "Untitled Game"),
          scheduledAt: String(g?.scheduledAt || ""),
          durationMins,
          stopped: Boolean(g?.stopped),
          categories,
          winnerSlots,
          winnersBySection
        });
      });
    } else if (yearVal?.games && typeof yearVal.games === "object") {
      GAME_CATEGORIES.forEach((cat) => {
        const arr = Array.isArray(yearVal.games[cat]) ? yearVal.games[cat] : [];
        arr.forEach((g, idx) => {
          const legacyWinners = Array.isArray(g?.winners) ? g.winners.map((w) => String(w ?? "")) : [];
          const winnerSlots = Number.isFinite(Number(g?.winnerSlots))
            ? Math.max(1, Math.min(50, Number(g.winnerSlots)))
            : Math.max(3, legacyWinners.length || 3);
          const categories = [cat];
          const winnersBySection = normalizeWinnersBySection(
            { ...g, categories, winnersBySection: { [cat]: legacyWinners } },
            winnerSlots,
            categories
          );

          gamesList.push({
            id: String(g?.id || `${yr}-${cat}-${idx}-${Date.now()}`),
            name: String(g?.name || "Untitled Game"),
            scheduledAt: String(g?.scheduledAt || ""),
            durationMins: 45,
            stopped: Boolean(g?.stopped),
            categories,
            winnerSlots,
            winnersBySection
          });
        });
      });
    }

    const photos = Array.isArray(yearVal?.photos)
      ? yearVal.photos.map((p, idx) => ({
          id: String(p?.id || `${yr}-photo-${idx}-${Date.now()}`),
          category: PHOTO_CATEGORIES.includes(p?.category) ? p.category : "general",
          fileName: String(p?.fileName || ""),
          dataUrl: String(p?.dataUrl || p?.src || ""),
          driveUrl: sanitizeUrl(p?.driveUrl || p?.link || ""),
          caption: String(p?.caption || "")
        }))
      : [];

    base.years[yr] = {
      games: gamesList,
      photos,
      driveUrl: sanitizeUrl(yearVal?.driveUrl || "")
    };
  });

  if (Object.keys(base.years).length === 0) {
    base.years["2026"] = createEmptyYearData();
  }

  return base;
}

function loadArchive() {
  const candidateKeys = [
    STORAGE_KEY,
    "pongal_festival_archive_v7",
    "pongal_festival_archive_v6",
    "pongal_festival_archive_v5",
    "pongal_festival_archive_v4",
    "pongal_festival_archive_v3",
    "pongal_festival_archive_v2",
    "pongal_festival_archive_v1"
  ];
  for (const key of candidateKeys) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        return normalizeArchive(JSON.parse(raw));
      }
    } catch (err) {
      console.error("Failed to read localStorage key:", key, err);
    }
  }
  return normalizeArchive(null);
}

let archive = loadArchive();
let activeYear = Object.keys(archive.years).sort((a, b) => Number(b) - Number(a))[0] || "2026";
let activeTab = isAdmin ? "create" : "kids";
let editingGameContext = null;
let editingGameMeta = null;

const yearSelect = document.getElementById("year-select");
const winnersPdfBtn = document.getElementById("winners-pdf-btn");
const adminToggleBtn = document.getElementById("admin-toggle-btn");
const modeIndicator = document.getElementById("mode-indicator");
const syncCloudBtn = document.getElementById("sync-cloud-btn");
const exportJsonBtn = document.getElementById("export-json-btn");
const importJsonInput = document.getElementById("import-json-input");
const tabButtons = document.querySelectorAll(".tab-btn");
const pdfReportView = document.getElementById("pdf-report-view");

const createSection = document.getElementById("create-section");
const createHeading = document.getElementById("create-heading");
const masterGameCountEl = document.getElementById("master-game-count");
const masterGamesListEl = document.getElementById("master-games-list");

const categoryGamesSection = document.getElementById("category-games-section");
const categoryHeading = document.getElementById("category-heading");
const gameCountEl = document.getElementById("game-count");
const gamesListEl = document.getElementById("games-list");

const scheduleLiveBoard = document.getElementById("schedule-live-board");
const scheduleCurrentTitle = document.getElementById("schedule-current-title");
const scheduleCurrentMeta = document.getElementById("schedule-current-meta");
const scheduleNextList = document.getElementById("schedule-next-list");

const memoriesSection = document.getElementById("memories-section");
const photoCountEl = document.getElementById("photo-count");
const driveAlbumLink = document.getElementById("drive-album-link");
const driveUrlInput = document.getElementById("drive-url-input");
const saveDriveUrlBtn = document.getElementById("save-drive-url-btn");

const addGameForm = document.getElementById("add-game-form");
const gameNameInput = document.getElementById("game-name");
const gameTimeInput = document.getElementById("game-time");
const gameDurationInput = document.getElementById("game-duration");
const winnerCountSelect = document.getElementById("winner-count-select");
const customCountWrap = document.getElementById("custom-count-wrap");
const customWinnerCountInput = document.getElementById("custom-winner-count");

const addPhotoForm = document.getElementById("add-photo-form");
const photoCategorySelect = document.getElementById("photo-category");
const photoFilesInput = document.getElementById("photo-files");
const photoDriveLinkInput = document.getElementById("photo-drive-link");
const photoCaptionInput = document.getElementById("photo-caption");
const photosGridEl = document.getElementById("photos-grid");

const winnersModal = document.getElementById("winners-modal");
const modalTitle = document.getElementById("modal-title");
const closeModalBtn = document.getElementById("close-modal-btn");
const winnersForm = document.getElementById("winners-form");
const modalWinnerInputs = document.getElementById("modal-winner-inputs");

const editGameModal = document.getElementById("edit-game-modal");
const editGameModalTitle = document.getElementById("edit-game-modal-title");
const closeEditGameModalBtn = document.getElementById("close-edit-game-modal-btn");
const editGameForm = document.getElementById("edit-game-form");
const editGameNameInput = document.getElementById("edit-game-name");
const editGameTimeInput = document.getElementById("edit-game-time");
const editGameDurationInput = document.getElementById("edit-game-duration");
const editGameSlotsInput = document.getElementById("edit-game-slots");

const adminModal = document.getElementById("admin-modal");
const closeAdminModalBtn = document.getElementById("close-admin-modal-btn");
const adminLoginForm = document.getElementById("admin-login-form");
const adminPinInput = document.getElementById("admin-pin-input");
const adminError = document.getElementById("admin-error");

function applyAdminUI() {
  document.querySelectorAll(".admin-only").forEach((el) => {
    el.classList.toggle("hidden", !isAdmin);
  });

  if (isAdmin) {
    modeIndicator.textContent = "Admin Edit Mode";
    modeIndicator.classList.remove("mode-view");
    modeIndicator.classList.add("mode-admin");
    adminToggleBtn.textContent = "Logout Admin";
    adminToggleBtn.classList.add("unlocked");
  } else {
    modeIndicator.textContent = "View Only Mode";
    modeIndicator.classList.remove("mode-admin");
    modeIndicator.classList.add("mode-view");
    adminToggleBtn.textContent = "Admin Login";
    adminToggleBtn.classList.remove("unlocked");
    closeWinnersModal();
    closeEditGameModal();
    if (activeTab === "create") {
      activeTab = "kids";
    }
  }

  renderYearSelect();
  renderActiveSection();
}

function ensureYear(year) {
  const yr = String(year);
  if (!archive.years[yr]) {
    archive.years[yr] = createEmptyYearData();
  }
  if (!Array.isArray(archive.years[yr].games)) {
    archive.years[yr].games = [];
  }
  if (!Array.isArray(archive.years[yr].photos)) {
    archive.years[yr].photos = [];
  }
  if (typeof archive.years[yr].driveUrl !== "string") {
    archive.years[yr].driveUrl = "";
  }
  return yr;
}

function syncActiveYearToCloud() {
  if (!isAdmin) return;
  const yr = ensureYear(activeYear);
  saveYearToCloud(yr, archive.years[yr]).catch((err) => {
    console.error("Cloud sync failed:", err);
    alert("Saved locally, but Firestore sync failed. Check Firestore rules and config.");
  });
}

function attachAllYearsListener() {
  if (typeof unsubscribeAllYears === "function") {
    unsubscribeAllYears();
  }
  unsubscribeAllYears = subscribeAllYears((cloudYearsMap) => {
    const normalizedCloud = normalizeArchive({ years: cloudYearsMap });
    const nextYears = { ...archive.years };

    Object.entries(normalizedCloud.years).forEach(([yr, data]) => {
      nextYears[yr] = data;
    });

    archive.years = nextYears;

    const sortedYears = Object.keys(archive.years).sort((a, b) => Number(b) - Number(a));
    if (!hasReceivedCloudSnapshot && sortedYears.length > 0 && !archive.years[activeYear]?.games?.length) {
      activeYear = sortedYears[0];
    }
    hasReceivedCloudSnapshot = true;

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(archive));
    } catch {
      // Ignore quota errors on cache
    }

    renderYearSelect();
    renderActiveSection();
  });
}

function saveArchive() {
  if (!isAdmin) return false;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(archive));
    syncActiveYearToCloud();
    return true;
  } catch (err) {
    alert("Storage limit reached in browser. Export JSON to back up, or keep fewer/smaller highlight photos and use Google Drive links.");
    return false;
  }
}

function getSelectedCategories() {
  return Array.from(document.querySelectorAll('input[name="game-category"]:checked')).map(
    (el) => el.value
  );
}

function getWinnerSlotCount() {
  if (winnerCountSelect.value === "custom") {
    const parsed = parseInt(customWinnerCountInput.value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 50) : 3;
  }
  return parseInt(winnerCountSelect.value, 10);
}

function formatTiming(isoString) {
  if (!isoString) return "Timing not set";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  });
}

function getSectionWinners(game, section) {
  if (!game.winnersBySection || typeof game.winnersBySection !== "object") {
    game.winnersBySection = {};
  }
  if (!Array.isArray(game.winnersBySection[section])) {
    game.winnersBySection[section] = Array(game.winnerSlots).fill("");
  }
  return game.winnersBySection[section];
}

function hasRecordedWinners(winners) {
  return Array.isArray(winners) && winners.some((w) => w && w.trim().length > 0);
}

function toggleGameStopped(yr, gameId) {
  if (!isAdmin) return;
  const game = archive.years[yr]?.games?.find((g) => g.id === gameId);
  if (!game) return;
  game.stopped = !Boolean(game.stopped);
  saveArchive();
  renderActiveSection();
}

function renderYearSelect() {
  const years = Object.keys(archive.years)
    .filter((yr) => /^\d{4}$/.test(yr))
    .sort((a, b) => Number(b) - Number(a));
  if (!years.includes("2026")) years.push("2026");
  years.sort((a, b) => Number(b) - Number(a));

  yearSelect.innerHTML = "";
  years.forEach((yr) => {
    const opt = document.createElement("option");
    opt.value = yr;
    opt.textContent = yr;
    if (yr === activeYear) opt.selected = true;
    yearSelect.appendChild(opt);
  });

  if (isAdmin) {
    const addOpt = document.createElement("option");
    addOpt.value = "__new__";
    addOpt.textContent = "+ Add Year";
    yearSelect.appendChild(addOpt);
  }
}

function openWinnersModal(gameId, section) {
  if (!isAdmin) return;
  const yr = ensureYear(activeYear);
  const game = archive.years[yr].games.find((g) => g.id === gameId);
  if (!game) return;

  const winners = getSectionWinners(game, section);
  editingGameContext = { year: yr, gameId, section };
  modalTitle.textContent = `${CATEGORY_TITLES[section] || section} Winners — ${game.name} (${yr})`;
  modalWinnerInputs.innerHTML = "";

  for (let i = 0; i < game.winnerSlots; i += 1) {
    const label = document.createElement("label");
    label.textContent = `Winner #${i + 1}`;

    const input = document.createElement("input");
    input.type = "text";
    input.name = "winner";
    input.placeholder = `Rank ${i + 1} name`;
    input.value = winners[i] || "";

    label.appendChild(input);
    modalWinnerInputs.appendChild(label);
  }

  winnersModal.classList.remove("hidden");
}

function closeWinnersModal() {
  editingGameContext = null;
  winnersModal.classList.add("hidden");
  modalWinnerInputs.innerHTML = "";
}

function openEditGameModal(yr, gameId) {
  if (!isAdmin) return;
  const game = archive.years[yr]?.games?.find((g) => g.id === gameId);
  if (!game) return;

  editingGameMeta = { year: yr, gameId };
  editGameModalTitle.textContent = `Edit Game — ${game.name} (${yr})`;
  editGameNameInput.value = game.name || "";
  editGameTimeInput.value = game.scheduledAt || "";
  editGameDurationInput.value = String(game.durationMins || 45);
  editGameSlotsInput.value = String(game.winnerSlots || 3);

  const selected = new Set(game.categories || []);
  document.querySelectorAll('input[name="edit-game-category"]').forEach((cb) => {
    cb.checked = selected.has(cb.value);
  });

  editGameModal.classList.remove("hidden");
}

function closeEditGameModal() {
  editingGameMeta = null;
  if (editGameModal) {
    editGameModal.classList.add("hidden");
  }
}

function buildGameCard(game, yr, { section = null, showOrderControls = false } = {}) {
  const card = document.createElement("article");
  card.className = "game-card";

  const head = document.createElement("div");
  head.className = "game-card-head";

  const titleWrap = document.createElement("div");
  const title = document.createElement("h3");
  title.style.display = "inline";
  title.textContent = `${game.name} (${game.winnerSlots} slots)`;

  const status = document.createElement("span");
  const sections = game.categories;
  const completed = section
    ? hasRecordedWinners(getSectionWinners(game, section))
    : sections.some((sec) => hasRecordedWinners(getSectionWinners(game, sec)));

  if (game.stopped) {
    status.className = "status-badge status-stopped";
    status.textContent = "Stopped";
  } else {
    status.className = `status-badge ${completed ? "status-completed" : "status-scheduled"}`;
    status.textContent = completed ? "Winners Added" : "Scheduled";
  }

  titleWrap.appendChild(title);
  titleWrap.appendChild(status);
  head.appendChild(titleWrap);

  if (isAdmin) {
    const actions = document.createElement("div");
    actions.className = "card-actions";

    if (showOrderControls) {
      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "secondary-btn";
      upBtn.textContent = "Up";
      upBtn.addEventListener("click", () => moveGame(yr, game.id, -1));

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "secondary-btn";
      downBtn.textContent = "Down";
      downBtn.addEventListener("click", () => moveGame(yr, game.id, 1));

      actions.appendChild(upBtn);
      actions.appendChild(downBtn);
    }

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "secondary-btn";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openEditGameModal(yr, game.id));
    actions.appendChild(editBtn);

    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "secondary-btn";
    stopBtn.textContent = game.stopped ? "Reopen" : "Stop Game";
    stopBtn.addEventListener("click", () => toggleGameStopped(yr, game.id));
    actions.appendChild(stopBtn);

    if (section) {
      const secWinners = getSectionWinners(game, section);
      const winnersBtn = document.createElement("button");
      winnersBtn.type = "button";
      winnersBtn.className = "secondary-btn";
      winnersBtn.textContent = hasRecordedWinners(secWinners) ? "Edit Winners" : "Add Winners";
      winnersBtn.addEventListener("click", () => openWinnersModal(game.id, section));
      actions.appendChild(winnersBtn);
    } else {
      sections.forEach((sec) => {
        const secWinners = getSectionWinners(game, sec);
        const winnersBtn = document.createElement("button");
        winnersBtn.type = "button";
        winnersBtn.className = "secondary-btn";
        winnersBtn.textContent = `${hasRecordedWinners(secWinners) ? "Edit" : "Add"} ${sec}`;
        winnersBtn.addEventListener("click", () => openWinnersModal(game.id, sec));
        actions.appendChild(winnersBtn);
      });
    }

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "delete-btn";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => {
      const list = archive.years[yr].games;
      const idx = list.findIndex((g) => g.id === game.id);
      if (idx !== -1) {
        list.splice(idx, 1);
        saveArchive();
        renderActiveSection();
      }
    });
    actions.appendChild(delBtn);

    head.appendChild(actions);
  }

  const timing = document.createElement("p");
  timing.className = "game-timing";
  timing.textContent = `Timing: ${formatTiming(game.scheduledAt)} • ${game.durationMins || 45} min`;

  const tags = document.createElement("div");
  tags.className = "cat-tags";
  sections.forEach((cat) => {
    const pill = document.createElement("span");
    pill.className = "cat-pill";
    pill.textContent = cat;
    tags.appendChild(pill);
  });

  card.appendChild(head);
  card.appendChild(timing);
  card.appendChild(tags);

  if (section) {
    const secWinners = getSectionWinners(game, section);
    if (hasRecordedWinners(secWinners)) {
      const ol = document.createElement("ol");
      ol.className = "winner-list";
      for (let i = 0; i < game.winnerSlots; i += 1) {
        const li = document.createElement("li");
        li.textContent = secWinners[i] || "—";
        ol.appendChild(li);
      }
      card.appendChild(ol);
    } else {
      const pending = document.createElement("p");
      pending.className = "hint";
      pending.style.marginBottom = "0";
      pending.textContent = `No ${section} winners recorded yet.`;
      card.appendChild(pending);
    }
  } else {
    const grid = document.createElement("div");
    grid.className = "section-winners-grid";
    sections.forEach((sec) => {
      const box = document.createElement("div");
      box.className = "section-winner-box";

      const boxTitle = document.createElement("div");
      boxTitle.className = "section-winner-title";
      boxTitle.textContent = sec;
      box.appendChild(boxTitle);

      const secWinners = getSectionWinners(game, sec);
      if (hasRecordedWinners(secWinners)) {
        const ol = document.createElement("ol");
        ol.className = "winner-list";
        for (let i = 0; i < game.winnerSlots; i += 1) {
          const li = document.createElement("li");
          li.textContent = secWinners[i] || "—";
          ol.appendChild(li);
        }
        box.appendChild(ol);
      } else {
        const empty = document.createElement("p");
        empty.className = "hint";
        empty.style.marginBottom = "0";
        empty.textContent = "Pending";
        box.appendChild(empty);
      }
      grid.appendChild(box);
    });
    card.appendChild(grid);
  }

  return card;
}

function renderScheduleBoard(sectionGames, sectionLabel) {
  const now = Date.now();
  const activeOrUpcoming = sectionGames
    .filter((g) => !g.stopped)
    .map((g) => {
      const startMs = Date.parse(g.scheduledAt);
      const durationMs = (g.durationMins || 45) * 60 * 1000;
      return { game: g, startMs, endMs: startMs + durationMs };
    })
    .filter((item) => Number.isFinite(item.startMs) && now <= item.endMs)
    .sort((a, b) => a.startMs - b.startMs);

  const liveMatch = activeOrUpcoming.find((item) => now >= item.startMs && now <= item.endMs);
  const upcomingMatches = activeOrUpcoming.filter((item) => item.startMs > now).slice(0, 3);

  if (liveMatch) {
    scheduleCurrentTitle.textContent = liveMatch.game.name;
    scheduleCurrentMeta.textContent = `Live since ${formatTiming(liveMatch.game.scheduledAt)} (${liveMatch.game.durationMins || 45} min)`;
  } else {
    scheduleCurrentTitle.textContent = "No game right now";
    scheduleCurrentMeta.textContent = `No active ${sectionLabel} game right now.`;
  }

  scheduleNextList.innerHTML = "";
  if (upcomingMatches.length === 0) {
    const li = document.createElement("li");
    li.textContent = "No upcoming games scheduled.";
    scheduleNextList.appendChild(li);
  } else {
    upcomingMatches.forEach((item) => {
      const li = document.createElement("li");
      li.textContent = `${item.game.name} — ${formatTiming(item.game.scheduledAt)}`;
      scheduleNextList.appendChild(li);
    });
  }
}

function moveGame(yr, gameId, delta) {
  if (!isAdmin) return;
  const list = archive.years[yr].games;
  const idx = list.findIndex((g) => g.id === gameId);
  if (idx === -1) return;
  const target = idx + delta;
  if (target < 0 || target >= list.length) return;
  const [item] = list.splice(idx, 1);
  list.splice(target, 0, item);
  saveArchive();
  renderMasterGames();
}

function renderMasterGames() {
  const yr = ensureYear(activeYear);
  const games = archive.years[yr].games;
  createHeading.textContent = `Create Games (${yr})`;
  masterGameCountEl.textContent = `${games.length} ${games.length === 1 ? "game" : "games"}`;

  masterGamesListEl.innerHTML = "";
  if (games.length === 0) {
    masterGamesListEl.innerHTML = `<p class="hint">No games created for ${yr} yet. Select Kids, Mens, or Womens above.</p>`;
    return;
  }

  games.forEach((game) => {
    masterGamesListEl.appendChild(buildGameCard(game, yr, { showOrderControls: true }));
  });
}

function renderCategoryGames() {
  const yr = ensureYear(activeYear);
  const allGames = archive.years[yr].games;
  const filtered = allGames.filter(
    (g) => Array.isArray(g.categories) && g.categories.includes(activeTab)
  );

  scheduleLiveBoard.classList.remove("hidden");
  renderScheduleBoard(filtered, CATEGORY_TITLES[activeTab] || activeTab);

  categoryHeading.textContent = `${CATEGORY_TITLES[activeTab]} (${yr})`;
  gameCountEl.textContent = `${filtered.length} ${filtered.length === 1 ? "game" : "games"}`;

  gamesListEl.innerHTML = "";
  if (filtered.length === 0) {
    gamesListEl.innerHTML = `<p class="hint">No ${activeTab} games in ${yr} yet.</p>`;
    return;
  }

  filtered.forEach((game) => {
    gamesListEl.appendChild(
      buildGameCard(game, yr, { section: activeTab, showOrderControls: false })
    );
  });
}

function renderPhotos() {
  const yr = ensureYear(activeYear);
  const yearData = archive.years[yr];
  const photos = yearData.photos;

  if (yearData.driveUrl) {
    driveAlbumLink.href = yearData.driveUrl;
    driveAlbumLink.classList.remove("hidden");
  } else {
    driveAlbumLink.classList.add("hidden");
  }
  driveUrlInput.value = yearData.driveUrl || "";

  photoCountEl.textContent = `${photos.length} ${photos.length === 1 ? "photo" : "photos"}`;

  photosGridEl.innerHTML = "";
  if (photos.length === 0) {
    photosGridEl.innerHTML = `<p class="hint">No highlight memories added for ${yr} yet.</p>`;
    return;
  }

  photos.forEach((photo, idx) => {
    const card = document.createElement("article");
    card.className = "photo-card";

    if (photo.dataUrl) {
      const img = document.createElement("img");
      img.src = photo.dataUrl;
      img.alt = photo.caption || photo.fileName || "Pongal memory";
      card.appendChild(img);
    } else {
      const placeholder = document.createElement("div");
      placeholder.className = "photo-placeholder";
      placeholder.textContent = photo.driveUrl
        ? "Stored in Google Drive (open link below)"
        : "No embedded image";
      card.appendChild(placeholder);
    }

    const meta = document.createElement("div");
    meta.className = "photo-meta";

    const tag = document.createElement("span");
    tag.className = "photo-tag";
    tag.textContent = photo.category;

    const caption = document.createElement("p");
    caption.textContent = photo.caption || "Pongal highlight";

    meta.appendChild(tag);
    meta.appendChild(caption);

    if (photo.driveUrl) {
      const link = document.createElement("a");
      link.className = "photo-drive-link";
      link.href = photo.driveUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Open in Google Drive";
      meta.appendChild(link);
    }

    if (isAdmin) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "delete-btn";
      delBtn.textContent = "Remove";
      delBtn.addEventListener("click", () => {
        photos.splice(idx, 1);
        saveArchive();
        renderPhotos();
      });
      meta.appendChild(delBtn);
    }

    card.appendChild(meta);
    photosGridEl.appendChild(card);
  });
}

function renderActiveSection() {
  tabButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.category === activeTab);
  });

  createSection.classList.toggle("hidden", !isAdmin || activeTab !== "create");
  categoryGamesSection.classList.toggle(
    "hidden",
    !GAME_CATEGORIES.includes(activeTab)
  );
  memoriesSection.classList.toggle("hidden", activeTab !== "memories");

  if (activeTab === "create" && isAdmin) {
    renderMasterGames();
  } else if (activeTab === "memories") {
    renderPhotos();
  } else {
    renderCategoryGames();
  }
}

function buildWinnersPdfReport() {
  const yr = ensureYear(activeYear);
  const allGames = archive.years[yr].games;

  pdfReportView.innerHTML = "";

  const heading = document.createElement("h1");
  heading.className = "pdf-doc-title";
  heading.textContent = `Pongal Festival Winners — ${yr}`;

  const sub = document.createElement("p");
  sub.className = "pdf-doc-sub";
  sub.textContent = "Order: Kids -> Womens -> Mens (one by one)";

  pdfReportView.appendChild(heading);
  pdfReportView.appendChild(sub);

  PDF_SECTION_ORDER.forEach((section) => {
    const secBlock = document.createElement("section");
    secBlock.className = "pdf-section";

    const secTitle = document.createElement("h2");
    secTitle.className = "pdf-section-title";
    secTitle.textContent = section;
    secBlock.appendChild(secTitle);

    const games = allGames.filter(
      (g) => Array.isArray(g.categories) && g.categories.includes(section)
    );

    if (games.length === 0) {
      const empty = document.createElement("p");
      empty.textContent = "No games recorded.";
      secBlock.appendChild(empty);
    } else {
      games.forEach((game) => {
        const gDiv = document.createElement("div");
        gDiv.className = "pdf-game";

        const gHead = document.createElement("div");
        gHead.className = "pdf-game-head";
        gHead.textContent = game.name;

        const gTime = document.createElement("div");
        gTime.className = "pdf-game-time";
        gTime.textContent = `Timing: ${formatTiming(game.scheduledAt)}`;

        const ol = document.createElement("ol");
        ol.className = "pdf-winners";
        const winners = getSectionWinners(game, section);
        for (let i = 0; i < game.winnerSlots; i += 1) {
          const li = document.createElement("li");
          li.textContent = winners[i] || "—";
          ol.appendChild(li);
        }

        gDiv.appendChild(gHead);
        gDiv.appendChild(gTime);
        gDiv.appendChild(ol);
        secBlock.appendChild(gDiv);
      });
    }

    pdfReportView.appendChild(secBlock);
  });
}

function compressImageToDataUrl(file, maxWidth = 960, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => reject(new Error("Image decode failed"));
      img.src = reader.result;
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

adminToggleBtn.addEventListener("click", () => {
  if (isAdmin) {
    isAdmin = false;
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    applyAdminUI();
  } else {
    adminError.classList.add("hidden");
    adminPinInput.value = "";
    adminModal.classList.remove("hidden");
    adminPinInput.focus();
  }
});

closeAdminModalBtn.addEventListener("click", () => {
  adminModal.classList.add("hidden");
});

adminModal.addEventListener("click", (e) => {
  if (e.target === adminModal) adminModal.classList.add("hidden");
});

adminLoginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  adminError.classList.add("hidden");

  if (!window.crypto?.subtle) {
    adminError.textContent = "Secure hash check requires HTTPS or localhost.";
    adminError.classList.remove("hidden");
    return;
  }

  const enteredHash = await sha256Hex(adminPinInput.value);
  const expectedHash = ADMIN_PIN.trim().toLowerCase();

  if (enteredHash === expectedHash) {
    isAdmin = true;
    sessionStorage.setItem(ADMIN_SESSION_KEY, "true");
    adminModal.classList.add("hidden");
    activeTab = "create";
    applyAdminUI();
  } else {
    adminError.textContent = "Incorrect PIN. Try again.";
    adminError.classList.remove("hidden");
  }
});

winnerCountSelect.addEventListener("change", () => {
  const isCustom = winnerCountSelect.value === "custom";
  customCountWrap.classList.toggle("hidden", !isCustom);
});

addGameForm.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!isAdmin) return;
  const yr = ensureYear(activeYear);

  const name = gameNameInput.value.trim();
  const scheduledAt = gameTimeInput.value;
  const durationMins = Math.max(5, Math.min(600, parseInt(gameDurationInput.value, 10) || 45));
  const selectedCategories = getSelectedCategories();
  if (!name || !scheduledAt) return;

  if (selectedCategories.length === 0) {
    alert("Select at least one category (Kids, Mens, or Womens).");
    return;
  }

  const winnerSlots = getWinnerSlotCount();
  const winnersBySection = {};
  selectedCategories.forEach((cat) => {
    winnersBySection[cat] = Array(winnerSlots).fill("");
  });

  archive.years[yr].games.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    scheduledAt,
    durationMins,
    stopped: false,
    categories: selectedCategories,
    winnerSlots,
    winnersBySection
  });

  if (saveArchive()) {
    addGameForm.reset();
    gameDurationInput.value = "45";
    customCountWrap.classList.add("hidden");
    renderMasterGames();
  }
});

editGameForm?.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!isAdmin || !editingGameMeta) return;

  const { year, gameId } = editingGameMeta;
  const game = archive.years[year]?.games?.find((g) => g.id === gameId);
  if (!game) return;

  const name = editGameNameInput.value.trim();
  const scheduledAt = editGameTimeInput.value;
  const durationMins = Math.max(5, Math.min(600, parseInt(editGameDurationInput.value, 10) || 45));
  const winnerSlots = Math.max(1, Math.min(50, parseInt(editGameSlotsInput.value, 10) || 3));
  const categories = Array.from(
    document.querySelectorAll('input[name="edit-game-category"]:checked')
  ).map((el) => el.value);

  if (!name || !scheduledAt) return;
  if (categories.length === 0) {
    alert("Select at least one category (Kids, Mens, or Womens).");
    return;
  }

  const prevMap =
    game.winnersBySection && typeof game.winnersBySection === "object"
      ? game.winnersBySection
      : {};
  const nextWinnersBySection = {};
  categories.forEach((sec) => {
    const existing = Array.isArray(prevMap[sec]) ? prevMap[sec] : [];
    nextWinnersBySection[sec] = Array.from({ length: winnerSlots }, (_, i) =>
      String(existing[i] ?? "")
    );
  });

  game.name = name;
  game.scheduledAt = scheduledAt;
  game.durationMins = durationMins;
  game.winnerSlots = winnerSlots;
  game.categories = categories;
  game.winnersBySection = nextWinnersBySection;

  saveArchive();
  closeEditGameModal();
  renderActiveSection();
});

closeEditGameModalBtn?.addEventListener("click", closeEditGameModal);
editGameModal?.addEventListener("click", (e) => {
  if (e.target === editGameModal) closeEditGameModal();
});

winnersForm.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!isAdmin || !editingGameContext) return;

  const { year, gameId, section } = editingGameContext;
  const game = archive.years[year]?.games?.find((g) => g.id === gameId);
  if (!game) return;

  const values = Array.from(modalWinnerInputs.querySelectorAll("input")).map((el) => el.value.trim());
  if (!game.winnersBySection || typeof game.winnersBySection !== "object") {
    game.winnersBySection = {};
  }
  game.winnersBySection[section] = values;

  saveArchive();
  closeWinnersModal();
  renderActiveSection();
});

closeModalBtn.addEventListener("click", closeWinnersModal);
winnersModal.addEventListener("click", (e) => {
  if (e.target === winnersModal) closeWinnersModal();
});

winnersPdfBtn.addEventListener("click", () => {
  buildWinnersPdfReport();
  window.print();
});

saveDriveUrlBtn.addEventListener("click", () => {
  if (!isAdmin) return;
  const yr = ensureYear(activeYear);
  const raw = driveUrlInput.value.trim();
  const safeUrl = sanitizeUrl(raw);
  if (raw && !safeUrl) {
    alert("Enter a valid http:// or https:// Google Drive URL.");
    return;
  }
  archive.years[yr].driveUrl = safeUrl;
  saveArchive();
  renderPhotos();
});

addPhotoForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!isAdmin) return;
  const yr = ensureYear(activeYear);

  const files = Array.from(photoFilesInput.files || []);
  const driveUrl = sanitizeUrl(photoDriveLinkInput.value);
  if (files.length === 0 && !driveUrl) {
    alert("Select at least one highlight photo or paste a Google Drive link.");
    return;
  }

  const category = photoCategorySelect.value;
  const caption = photoCaptionInput.value.trim();
  const snapshot = JSON.stringify(archive);

  if (files.length > 0) {
    for (const file of files) {
      const dataUrl = await compressImageToDataUrl(file);
      archive.years[yr].photos.unshift({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        category,
        fileName: file.name,
        dataUrl,
        driveUrl,
        caption: caption || "Pongal highlight"
      });
    }
  } else {
    archive.years[yr].photos.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      category,
      fileName: "",
      dataUrl: "",
      driveUrl,
      caption: caption || "Google Drive Album"
    });
  }

  if (!saveArchive()) {
    archive = JSON.parse(snapshot);
    return;
  }

  addPhotoForm.reset();
  renderPhotos();
});

syncCloudBtn?.addEventListener("click", () => {
  if (!isAdmin) return;
  syncActiveYearToCloud();
  alert(`Synced ${activeYear} archive to Firestore.`);
});

tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const targetTab = btn.dataset.category;
    if (targetTab === "create" && !isAdmin) return;
    activeTab = targetTab;
    renderActiveSection();
  });
});

yearSelect.addEventListener("change", () => {
  const previousYear = activeYear;
  if (yearSelect.value === "__new__") {
    if (!isAdmin) {
      activeYear = previousYear;
      renderYearSelect();
      return;
    }
    const nextYear = prompt("Enter festival year (e.g., 2027):");
    const cleaned = nextYear ? nextYear.trim() : "";
    if (/^\d{4}$/.test(cleaned)) {
      closeWinnersModal();
      closeEditGameModal();
      activeYear = ensureYear(cleaned);
      saveArchive();
    } else if (cleaned) {
      alert("Enter a 4-digit year (e.g., 2027).");
      activeYear = previousYear;
    } else {
      activeYear = previousYear;
    }
    renderYearSelect();
    renderActiveSection();
    return;
  }

  closeWinnersModal();
  closeEditGameModal();
  activeYear = ensureYear(yearSelect.value);
  renderYearSelect();
  renderActiveSection();
});

exportJsonBtn.addEventListener("click", () => {
  if (!isAdmin) return;
  const blob = new Blob([JSON.stringify(archive, null, 2)], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pongal-archive-${activeYear}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

importJsonInput.addEventListener("change", async (e) => {
  if (!isAdmin) return;
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    archive = normalizeArchive(parsed);
    closeWinnersModal();
    closeEditGameModal();
    activeYear = Object.keys(archive.years).sort((a, b) => Number(b) - Number(a))[0] || "2026";
    saveArchive();
    renderYearSelect();
    renderActiveSection();
  } catch (err) {
    alert("Invalid JSON file.");
  }
  importJsonInput.value = "";
});

ensureYear(activeYear);
applyAdminUI();
attachAllYearsListener();