let autoRestore = true;
let pinnedUrls = [];
let checkTimeout = null;

// Initialize state
chrome.storage.local.get(['autoRestore', 'pinnedUrls'], (result) => {
  autoRestore = result.autoRestore !== false; // default true
  pinnedUrls = result.pinnedUrls || [];
});

// Listen for settings changes
chrome.storage.onChanged.addListener((changes) => {
  if (changes.autoRestore) {
    autoRestore = changes.autoRestore.newValue;
  }
  if (changes.pinnedUrls) {
    pinnedUrls = changes.pinnedUrls.newValue || [];
    checkAndRestore();
  }
});

// Listen for tab closures
chrome.tabs.onRemoved.addListener(() => {
  if (autoRestore) checkAndRestore();
});

// Listen for tab URL updates
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // Trigger check if URL becomes available or loading completes
  if (autoRestore && (changeInfo.url || changeInfo.status === 'complete')) {
    checkAndRestore();
  }
});

// Listen for tab movements to sync Browser -> List
chrome.tabs.onMoved.addListener(() => {
  syncTabsToOptions();
});

// Check on startup - Always restore on launch
chrome.runtime.onStartup.addListener(() => {
  checkAndRestore(true);
});

// Check when extension is installed or updated - Always restore
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "openSettings",
    title: "Open Settings",
    contexts: ["action"]
  });
  checkAndRestore(true);
});

// Handle context menu clicks
chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === "openSettings") {
    chrome.action.openPopup();
  }
});

async function syncTabsToOptions() {
  try {
    const tabs = await chrome.tabs.query({ pinned: true });
    const { pinnedUrls = [] } = await chrome.storage.local.get('pinnedUrls');
    if (pinnedUrls.length === 0) return;

    // Build current order based on tab indices
    const currentOrder = pinnedUrls
      .map(url => {
        const searchStr = url.toLowerCase().replace(/\/$/, "");
        const tab = tabs.find(t => {
          const tUrl = (t.url || t.pendingUrl || "").toLowerCase().replace(/\/$/, "");
          return tUrl.includes(searchStr);
        });
        return { url, index: tab ? tab.index : -1 };
      })
      // Filter out missing ones or handle them? 
      // We should only reorder the ones that are currently open.
      .sort((a, b) => {
        if (a.index === -1) return 1;
        if (b.index === -1) return -1;
        return a.index - b.index;
      })
      .map(item => item.url);

    if (JSON.stringify(currentOrder) !== JSON.stringify(pinnedUrls)) {
      // Update storage. Note: This will trigger checkAndRestore via onChanged,
      // but checkAndRestore will see they are already in the right place.
      await chrome.storage.local.set({ pinnedUrls: currentOrder });
    }
  } catch (e) {
    console.error('Sync failed:', e);
  }
}

async function checkAndRestore(ignoreToggle = false) {
  if (pinnedUrls.length === 0) return;
  if (!autoRestore && !ignoreToggle) return;

  try {
    const tabs = await chrome.tabs.query({});
    const { inFlight = [] } = await chrome.storage.session.get('inFlight');
    const inFlightSet = new Set(inFlight);
    
    let stateChanged = false;

    for (const [index, urlToKeep] of pinnedUrls.entries()) {
      const searchStr = urlToKeep.toLowerCase().replace(/\/$/, "");
      
      let existingTab = null;
      let hasUncertainPin = false;

      for (const tab of tabs) {
        const tabUrl = (tab.url || tab.pendingUrl || "").toLowerCase().replace(/\/$/, "");
        
        if (tabUrl.includes(searchStr)) {
          existingTab = tab;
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
