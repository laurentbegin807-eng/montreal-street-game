const map = new maplibregl.Map({
  container: "map",
  style: "https://basemaps.cartocdn.com/gl/dark-matter-nolabels-gl-style/style.json",
  center: [-73.567, 45.5017],
  zoom: 11
});

let streetsData = null;
let nameIndex = null;

// Anti-doublons + score
let foundKeys = new Set();



// Pour afficher la liste dans l’ordre où tu les trouves
let foundPrettyNames = [];

// --- Helpers UI ---
let feedbackTimer = null;

function setFeedback(text, type = "ok") {
  const el = document.getElementById("feedback");
  if (!el) return;

  // Reset classes
  el.classList.remove("ok", "warn", "bad", "show");

  // Apply color class
  el.classList.add(type);

  // Set text
  el.textContent = text;

  // Trigger fade-in
  // (force reflow so transitions always fire)
  void el.offsetWidth;
  el.classList.add("show");

  // Reset timer if already running
  if (feedbackTimer) clearTimeout(feedbackTimer);

  // Fade out after 3 seconds
  feedbackTimer = setTimeout(() => {
    el.classList.remove("show");
    feedbackTimer = null;
  }, 3000);
}



function updateScore() {
  const el = document.getElementById("score");
  if (el) el.textContent = `Score: ${foundKeys.size}`;
}

function updateFoundList() {
  const box = document.getElementById("foundList");
  if (!box) return;

  const itemsHtml = foundPrettyNames
    .slice()
    .reverse()
    .map(n => `<div class="item">${escapeHtml(n)}</div>`)
    .join("");

  box.innerHTML = `
    <div class="title">Trouvées (${foundPrettyNames.length})</div>
    ${itemsHtml || `<div class="item" style="opacity:.8">Aucune pour l’instant</div>`}
  `;
}

// Avoid HTML injection
function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// --- Normalization for matching ---
function normalizeName(s) {
  return (s || "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[-’'`]/g, " ")
    .replace(/[^\w\s]/g, " ")
    .replace(/\b(rue|avenue|av|boulevard|boul|bd|chemin|ch|route|rte|autoroute|allee|all|place|pl|pont|cote|côte)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function baseNameFromGeobaseProps(props) {
  if (!props) return "";

  // GeoBase: souvent le vrai nom est dans NOM_VOIE
  const nom = props.NOM_VOIE ?? props.NOM ?? "";
  if (String(nom).trim()) return String(nom).trim();

  // Sinon: on part de ODONYME (ex: "Rue Oxford") et on enlève le type
  const od = props.ODONYME ? String(props.ODONYME).trim() : "";
  if (!od) return "";

  // Enlève les mots-type au début (rue/avenue/boul/etc) et les directions
  return od
    .replace(/^(rue|avenue|av\.?|boulevard|boul\.?|bd|chemin|ch\.?|route|rte|autoroute|allee|all\.?|place|pl)\s+/i, "")
    .replace(/\s+\b(est|ouest|nord|sud)\b$/i, "")
    .trim();
}

function baseKeyFromInput(input) {
  // normalise puis enlève aussi les mots-type si l’utilisateur les tape
  const normalized = normalizeName(input);
  return normalized
    .replace(/\b(rue|avenue|av|boulevard|boul|bd|chemin|ch|route|rte|autoroute|allee|all|place|pl|pont|cote|côte)\b/g, " ")
    .replace(/\b(est|ouest|nord|sud|e|w|n|s)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}


// GeoBase Montreal: try ODONYME first, else rebuild from parts
function getGeobaseStreetName(props) {
  if (!props) return "";

  if (props.ODONYME && String(props.ODONYME).trim()) {
    return String(props.ODONYME).trim();
  }

  const typ = props.TYP_VOIE ?? props.TYPE_VOIE ?? props.TYPE ?? "";
  const lie = props.LIE_VOIE ?? props.LIAISON ?? props.LIEU ?? "";
  const nom = props.NOM_VOIE ?? props.NOM ?? props.VOIE ?? "";
  const dir = props.DIR_VOIE ?? props.DIRECTION ?? props.DIR ?? "";

  const parts = [typ, lie, nom, dir]
    .map(v => String(v || "").trim())
    .filter(Boolean);

  return parts.join(" ").trim();
}
// Tooltip (popup) on hover
const hoverPopup = new maplibregl.Popup({
  closeButton: false,
  closeOnClick: false,
  offset: 10
});


// Build index: normalizedName -> { idxs: [...], pretty: "..." }
function buildIndex(features) {
  const idx = new Map();

  for (let i = 0; i < features.length; i++) {
    const f = features[i];

    const basePretty = baseNameFromGeobaseProps(f.properties); // ex: "Oxford"
    const key = normalizeName(basePretty);                     // ex: "oxford"
    if (!key) continue;

    if (!idx.has(key)) {
      idx.set(key, { idxs: [], pretty: basePretty || key });
    }
    idx.get(key).idxs.push(i);

    // garde un joli nom à afficher
    if (basePretty && idx.get(key).pretty.length < basePretty.length) {
      idx.get(key).pretty = basePretty;
    }
  }

  return idx;
}


map.on("load", async () => {
  const res = await fetch("streets.geojson");
  streetsData = await res.json();

  if (!streetsData || streetsData.type !== "FeatureCollection" || !Array.isArray(streetsData.features)) {
    console.error("streets.geojson is not a valid GeoJSON FeatureCollection.");
    setFeedback("❌ Erreur: streets.geojson n’est pas un GeoJSON valide.");
    return;
  }

  streetsData.features.forEach((f, i) => {
    if (!f.properties) f.properties = {};
    if (f.id === undefined || f.id === null) f.id = i;
    if (f.properties.found === undefined) f.properties.found = false;
  });

  nameIndex = buildIndex(streetsData.features);

  map.addSource("streets", {
    type: "geojson",
    data: streetsData
  });

  map.addLayer({
    id: "streets-layer",
    type: "line",
    source: "streets",
    paint: {
      "line-color": "#555",
      "line-width": 1
    }
  });

  map.addLayer({
    id: "streets-found",
    type: "line",
    source: "streets",
    filter: ["==", ["get", "found"], true],
    paint: {
      "line-color": "#00ff00",
      "line-width": 3
    }
  });

    // Show street name when hovering a green (found) street
  map.on("mousemove", "streets-found", (e) => {
    map.getCanvas().style.cursor = "pointer";

    const feature = e.features && e.features[0];
    if (!feature) return;

    const name = getGeobaseStreetName(feature.properties) || "Rue (sans nom)";

    hoverPopup
      .setLngLat(e.lngLat)
      .setHTML(escapeHtml(name))
      .addTo(map);
  });

  map.on("mouseleave", "streets-found", () => {
    map.getCanvas().style.cursor = "";
    hoverPopup.remove();
  });


  updateScore();
  updateFoundList();
  setFeedback("Entrez une rue pour commencer");
});

document.getElementById("streetInput").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;

  const input = e.target.value.trim();
  e.target.value = "";
  if (!input) return;

  if (!streetsData || !nameIndex) return;

  const key = baseKeyFromInput(input);

  // Déjà trouvé
  if (foundKeys.has(key)) {
    setFeedback("Déjà trouvée", "warn");
    return;
  }

  const entry = nameIndex.get(key);
  if (!entry) {
    setFeedback("Introuvable", "bad");

    return;
  }

  // Mark all segments as found
  for (const idx of entry.idxs) {
    streetsData.features[idx].properties.found = true;
  }

  // Update score + list
  foundKeys.add(key);
  foundPrettyNames.push(entry.pretty);

  updateScore();
  updateFoundList();
  setFeedback(`Rue trouvée: ${entry.pretty}`, "ok");


  // Redraw
  map.getSource("streets").setData(streetsData);
});

// ---- Menu wiring (safe) ----
const menu = document.getElementById("menu");
const menuBtn = document.getElementById("menuBtn");
const closeMenu = document.getElementById("closeMenu");
const resetBtn = document.getElementById("resetGame");

function resetGame() {
  // If data or source not ready, don't crash
  const src = map.getSource && map.getSource("streets");
  if (!streetsData || !src) return;

  // Reset all features to not found
  streetsData.features.forEach(f => {
    if (f.properties) f.properties.found = false;
  });

  // Reset score + lists
  foundKeys.clear();
  foundPrettyNames = [];

  updateScore();
  updateFoundList();

  // Hide feedback immediately (fade-out)
  const fb = document.getElementById("feedback");
  if (fb) fb.classList.remove("show");

  // Redraw
  src.setData(streetsData);
}

// Toggle menu
if (menuBtn && menu) {
  menuBtn.addEventListener("click", () => {
    menu.classList.toggle("show");
  });
}

// Close menu
if (closeMenu && menu) {
  closeMenu.addEventListener("click", () => {
    menu.classList.remove("show");
  });
}

// Reset button
if (resetBtn) {
  resetBtn.addEventListener("click", () => {
    resetGame();
    if (menu) menu.classList.remove("show");
  });
}

function resetGame() {
  if (!streetsData) return;
  const src = map.getSource && map.getSource("streets");
  if (!src) return;

  // Reset all features
  streetsData.features.forEach(f => {
    if (f.properties) f.properties.found = false;
  });

  // Reset score + lists
  foundKeys.clear();
  foundPrettyNames = [];

  updateScore();
  updateFoundList();

  // Hide feedback
  const fb = document.getElementById("feedback");
  if (fb) fb.classList.remove("show");

  src.setData(streetsData);
}



// ---- Timed mode wiring (safe) ----
let timedMode = false;
let timerSeconds = 300; // 5 min
let timerInterval = null;

function formatTime(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function updateTimerUI() {
  const timerEl = document.getElementById("timer");
  if (timerEl) timerEl.textContent = formatTime(timerSeconds);
}

function showEndOverlay() {
  const endOverlay = document.getElementById("endOverlay");
  const endScoreValue = document.getElementById("endScoreValue");
  if (!endOverlay || !endScoreValue) return;



  endScoreValue.textContent = String(foundKeys.size);
  endOverlay.classList.add("show");

  const input = document.getElementById("streetInput");
  if (input) input.disabled = true;
}

function hideEndOverlay() {
  const endOverlay = document.getElementById("endOverlay");
  if (endOverlay) endOverlay.classList.remove("show");

  const input = document.getElementById("streetInput");
  if (input) input.disabled = false;
}

function startTimedMode() {
  timedMode = true;

  // reset game + start timer
  resetGame();

  timerSeconds = 300;
  const timerEl = document.getElementById("timer");
  if (timerEl) {
    timerEl.style.display = "block";
    updateTimerUI();
  }

  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    timerSeconds -= 1;
    if (timerSeconds < 0) timerSeconds = 0;

    updateTimerUI();

    if (timerSeconds === 0) {
      clearInterval(timerInterval);
      timerInterval = null;
      showEndOverlay();
    }
  }, 1000);
}

function stopTimedModeToFreePlay() {
  timedMode = false;

  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }

  const timerEl = document.getElementById("timer");
  if (timerEl) timerEl.style.display = "none";

  hideEndOverlay();
  resetGame();
  if (timedModeBtn) timedModeBtn.textContent = "mode chrono";

}

// Button hookups
const timedModeBtn = document.getElementById("timedModeBtn");
if (timedModeBtn) {
  timedModeBtn.addEventListener("click", () => {
    if (!timedMode) {
      // ➜ passer en mode chrono
      startTimedMode();
      timedModeBtn.textContent = "Mode régulier";
    } else {
      // ➜ revenir au mode normal
      stopTimedModeToFreePlay();
      timedModeBtn.textContent = "Mode chrono";
    }

    const menu = document.getElementById("menu");
    if (menu) menu.classList.remove("show");
  });
}


const replayBtn = document.getElementById("replayBtn");
if (replayBtn) {
  replayBtn.addEventListener("click", () => {
    hideEndOverlay();
    startTimedMode();
  });
}

const endClose = document.getElementById("endClose");
if (endClose) {
  endClose.addEventListener("click", () => {
    stopTimedModeToFreePlay();
  });
}

