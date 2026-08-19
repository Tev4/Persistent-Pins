let autoRestore = true;
let pinnedUrls = [];
let isInitialized = false;

// Initialize state
const initPromise = chrome.storage.local.get(['autoRestore', 'pinnedUrls']).then((result) => {
  autoRestore = result.autoRestore !== false; // default true
  pinnedUrls = result.pinnedUrls || [];
  isInitialized = true;
});

async function ensureInitialized() {
  if (!isInitialized) await initPromise;
}

// Listen for settings changes
chrome.storage.onChanged.addListener(async (changes) => {
  await ensureInitialized();
  let triggerCheck = false;

  if (changes.autoRestore) {
    autoRestore = changes.autoRestore.newValue;
    // If auto-restore was just turned on, trigger a check instantly
    if (autoRestore) triggerCheck = true;
  }
  if (changes.pinnedUrls) {
    pinnedUrls = changes.pinnedUrls.newValue || [];
    triggerCheck = true;
  }

  if (triggerCheck) {
    checkAndRestore();
  }
});

// Listen for tab closures
chrome.tabs.onRemoved.addListener(async () => {
  await ensureInitialized();
  if (autoRestore) checkAndRestore();
});

// Listen for tab URL updates
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  await ensureInitialized();
  // Trigger check if URL becomes available or loading completes
  if (autoRestore && (changeInfo.url || changeInfo.status === 'complete')) {
    checkAndRestore();
  }
});

// Listen for tab movements to sync Browser -> List
chrome.tabs.onMoved.addListener(async () => {
  await ensureInitialized();
  syncTabsToOptions();
});

// Check on startup - Always restore on launch
chrome.runtime.onStartup.addListener(async () => {
  await ensureInitialized();
  checkAndRestore(true);
});

// Check when extension is installed or updated - Always restore
chrome.runtime.onInstalled.addListener(async () => {
  chrome.contextMenus.create({
    id: "openSettings",
    title: "Open Settings",
    contexts: ["action"]
  });
  await ensureInitialized();
  checkAndRestore(true);
});

// Handle context menu clicks
chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === "openSettings") {
    chrome.action.openPopup();
  }
});

function areUrlsMatching(storedUrl, tabUrl) {
  const cleanStored = storedUrl.toLowerCase().replace(/\/$/, "");
  const cleanTab = tabUrl.toLowerCase().replace(/\/$/, "");

  // Check if a URL is a PoE search URL (PoE 1 or PoE 2)
  const isPoeSearch = (urlStr) => {
    try {
      const url = new URL(urlStr);
      const hostMatches = url.hostname === 'pathofexile.com' || url.hostname.endsWith('.pathofexile.com');
      const pathMatches = /\/trade2?\/search(\/|$)/.test(url.pathname);
      return hostMatches && pathMatches;
    } catch (e) {
      return urlStr.includes('pathofexile.com') && (/\/trade2?\/search(\/|$)/.test(urlStr) || urlStr.includes('/search'));
    }
  };

  if (isPoeSearch(cleanStored) && isPoeSearch(cleanTab)) {
    const getPoeDetails = (urlStr) => {
      try {
        const url = new URL(urlStr);
        const parts = url.pathname.split('/').filter(Boolean);
        const searchIdx = parts.indexOf('search') !== -1 ? parts.indexOf('search') : parts.findIndex(p => p.startsWith('search'));
        if (searchIdx !== -1) {
          const league = parts[searchIdx + 1] || null;
          const searchId = parts[searchIdx + 2] || null;
          return { league, searchId };
        }
      } catch (e) {
        // ignore
      }
      // Regex fallback
      const match = urlStr.match(/\/trade2?\/search\/([^/?#]+)(?:\/([^/?#]+))?/);
      if (match) {
        return { league: match[1], searchId: match[2] || null };
      }
      return { league: null, searchId: null };
    };

    const storedDetails = getPoeDetails(cleanStored);
    const tabDetails = getPoeDetails(cleanTab);

    // If both have search IDs, they must match exactly
    if (storedDetails.searchId && tabDetails.searchId) {
      return storedDetails.searchId === tabDetails.searchId;
    }
    // If one or both are missing a search ID (e.g. main search page), fallback to comparing league
    return storedDetails.league === tabDetails.league;
  }

  // Fallback to original matching logic
  return cleanTab.includes(cleanStored);
}

async function syncTabsToOptions() {
  try {
    await ensureInitialized();
    const tabs = await chrome.tabs.query({ pinned: true });
    const { pinnedUrls: storedUrls = [] } = await chrome.storage.local.get('pinnedUrls');
    if (storedUrls.length === 0) return;

    // Build current order based on tab indices
    const matchedTabIds = new Set();
    const currentOrder = storedUrls
      .map(url => {
        const tab = tabs.find(t => {
          if (matchedTabIds.has(t.id)) return false;
          const tUrl = (t.url || t.pendingUrl || "").toLowerCase().replace(/\/$/, "");
          if (areUrlsMatching(url, tUrl)) {
            matchedTabIds.add(t.id);
            return true;
          }
          return false;
        });
        return { url, index: tab ? tab.index : -1 };
      })
      .sort((a, b) => {
        if (a.index === -1) return 1;
        if (b.index === -1) return -1;
        return a.index - b.index;
      })
      .map(item => item.url);

    if (JSON.stringify(currentOrder) !== JSON.stringify(storedUrls)) {
      await chrome.storage.local.set({ pinnedUrls: currentOrder });
    }
  } catch (e) {
    console.error('Sync failed:', e);
  }
}

async function checkAndRestore(ignoreToggle = false) {
  await ensureInitialized();
  if (pinnedUrls.length === 0) return;
  if (!autoRestore && !ignoreToggle) return;

  try {
    const tabs = await chrome.tabs.query({});
    const { inFlight = [] } = await chrome.storage.session.get('inFlight');
    const inFlightSet = new Set(inFlight);
    
    let stateChanged = false;
    const matchedTabIds = new Set();

    for (const [index, urlToKeep] of pinnedUrls.entries()) {
      let existingTab = null;
      let hasUncertainPin = false;

      for (const tab of tabs) {
        if (matchedTabIds.has(tab.id)) continue;
        const tabUrl = (tab.url || tab.pendingUrl || "").toLowerCase().replace(/\/$/, "");
        
        if (areUrlsMatching(urlToKeep, tabUrl)) {
          existingTab = tab;
          matchedTabIds.add(tab.id);
          break;
        }

        if (tab.pinned && !tabUrl && tab.status === 'loading') {
          hasUncertainPin = true;
        }
      }
      
      if (existingTab) {
        if (inFlightSet.has(urlToKeep)) {
          inFlightSet.delete(urlToKeep);
          stateChanged = true;
        }
        
        // Ensure the tab is in the correct position (List -> Browser sync)
        if (existingTab.index !== index) {
          try {
            await chrome.tabs.move(existingTab.id, { index });
          } catch (e) {
            console.error('Move failed:', e);
          }
        }
      } else if (!hasUncertainPin) {
        // Tab is truly missing and no uncertain pins are loading.
        if (!inFlightSet.has(urlToKeep)) {
          inFlightSet.add(urlToKeep);
          stateChanged = true;
          
          try {
            const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
            const targetWindow = windows.find(w => w.focused) || windows[0];
            
            if (targetWindow) {
              await chrome.tabs.create({
                windowId: targetWindow.id,
                url: urlToKeep,
                pinned: true,
                index: index,
                active: false
              });
            } else {
              inFlightSet.delete(urlToKeep);
              stateChanged = true;
            }
          } catch (e) {
            inFlightSet.delete(urlToKeep);
            stateChanged = true;
          }
        }
      }
    }

    if (stateChanged) {
      await chrome.storage.session.set({ inFlight: Array.from(inFlightSet) });
    }
  } catch (err) {
    console.error('Check failed:', err);
  }
}


