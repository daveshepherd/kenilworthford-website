import { API_CACHE, cachedJSON, fetchJSON } from './api-cache';

// Native JavaScript replacement using Intl.RelativeTimeFormat
function formatTimeAgo(date) {
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const diffMs = Date.now() - new Date(date).getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffDay > 0) return rtf.format(-diffDay, "day");
  if (diffHour > 0) return rtf.format(-diffHour, "hour");
  if (diffMin > 0) return rtf.format(-diffMin, "minute");
  return rtf.format(-diffSec, "second");
}

const HOUR = 3600000;
// How often to fetch the status while the page is visible
const REFRESH_INTERVAL = 15 * 60000;
// When the page is shown again, fetch the status if it's older than this
const REFRESH_WHEN_SHOWN_AFTER = 60000;
// How often to update the reading's age, such as "5 minutes ago"
const AGE_INTERVAL = 60000;

const readingsApi = `${window.__runtime_configuration.apiEndpoint}/status`;
let refreshTimer = null;
let lastFetchTime = 0;
let lastResult = null;
// Whether the page shows a status from the network, rather than the cache
let showingFreshStatus = false;

// Fetch and update status data. If the network fails, the page keeps what it
// shows, which may be the last known status from the cache.
function fetchStatus() {
  fetchJSON(readingsApi)
    .then(function (result) {
      lastFetchTime = Date.now();
      showFreshStatus(result);
    })
    .catch((error) => console.error("Error fetching data:", error));
}

function showFreshStatus(result) {
  showingFreshStatus = true;
  showStatus(result);
  updateAppBadge(result);
}

function showStatus(result) {
  lastResult = result;
  updateStatusDisplay(result);
}

// Show the last known status straight away, until the network answers. Its
// time shows how old it is, and it shows as unavailable after 3 hours.
function showCachedStatus() {
  cachedJSON(readingsApi).then(function (result) {
    if (result && !showingFreshStatus) {
      showStatus(result);
    }
  });
}

// The service worker refreshes the cached status when a push says the ford's
// state has changed, and tells the open pages
function listenForStatusUpdates() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", function (event) {
    if (event.data && event.data.type === "api-updated" && event.data.cacheName === API_CACHE) {
      cachedJSON(readingsApi).then(function (result) {
        if (result) {
          lastFetchTime = Date.now();
          showFreshStatus(result);
        }
      });
    }
  });
}

// A dot on the installed app's icon while the ford is flooded or impassable,
// as the service worker sets when a push arrives. This keeps it right when a
// push was missed.
function updateAppBadge(result) {
  if (!("setAppBadge" in navigator)) return;
  const recent = Date.now() - new Date(result.lastUpdate).getTime() <= HOUR * 3;
  const flooded = result.state === "flooded" || result.state === "impassable";
  const update = recent && flooded ? navigator.setAppBadge() : navigator.clearAppBadge();
  update.catch((error) => console.error("Error updating the app badge:", error));
}

// Update the DOM with status data
function updateStatusDisplay(result) {
  const dateTime = formatTimeAgo(result.lastUpdate);
  const lastUpdateDateTime = new Date(result.lastUpdate).toISOString();

  document.getElementById("lastUpdated").innerHTML =
    `<time datetime="${lastUpdateDateTime}">${dateTime}</time>`;

  if (
    new Date().getTime() - new Date(result.lastUpdate).getTime() >
    HOUR * 3
  ) {
    document.getElementById("siteStatus").textContent =
      "Sorry, there are no recent readings available from the Environment Agency.";
    document.getElementById("fordStatus").textContent = "Unavailable";
    document.getElementById("statusPanel").className = "status-box status-grey";
  } else {
    document.getElementById("siteStatus").textContent = "";
    if (result.state === "impassable") {
      document.getElementById("fordStatus").textContent = "Yes";
      document.getElementById("statusPanel").className =
        "status-box status-red";
    } else if (result.state === "flooded") {
      document.getElementById("fordStatus").textContent = "Yes";
      document.getElementById("statusPanel").className =
        "status-box status-orange";
    } else {
      document.getElementById("fordStatus").textContent = "No";
      document.getElementById("statusPanel").className =
        "status-box status-green";
    }
    if (result.direction === "rising") {
      document.getElementById("statusIcon").innerHTML =
        '<i class="material-icons direction-icon rising">trending_up</i>';
    } else if (result.direction === "falling") {
      document.getElementById("statusIcon").innerHTML =
        '<i class="material-icons direction-icon falling">trending_down</i>';
    } else {
      document.getElementById("statusIcon").innerHTML = "";
    }
  }
}

// Fetch the status every 15 minutes while the page is visible. Browsers pause
// or slow timers in hidden pages, so instead of relying on them, the page
// fetches the status when it's shown again.
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(function () {
    fetchStatus();
    scheduleRefresh();
  }, REFRESH_INTERVAL);
}

function handleShown() {
  if (Date.now() - lastFetchTime > REFRESH_WHEN_SHOWN_AFTER) {
    fetchStatus();
  }
  scheduleRefresh();
}

function initializeStatus() {
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      clearTimeout(refreshTimer);
    } else {
      handleShown();
    }
  });
  // A page restored from the back/forward cache
  window.addEventListener("pageshow", function (event) {
    if (event.persisted) {
      handleShown();
    }
  });
  window.addEventListener("online", fetchStatus);

  // Keep the reading's age current, and show it as unavailable once it's old
  setInterval(function () {
    if (lastResult && !document.hidden) {
      updateStatusDisplay(lastResult);
    }
  }, AGE_INTERVAL);

  document.addEventListener("DOMContentLoaded", function () {
    showCachedStatus();
    listenForStatusUpdates();
    fetchStatus();
    scheduleRefresh();
  });
}

initializeStatus();
