document.addEventListener('DOMContentLoaded', () => {
  const toggle = document.getElementById('auto-restore-toggle');
  const form = document.getElementById('add-url-form');
  const input = document.getElementById('new-url-input');
  const list = document.getElementById('url-list');

  let currentUrls = [];

  // Load saved settings
  chrome.storage.local.get(['autoRestore', 'pinnedUrls'], (result) => {
    toggle.checked = result.autoRestore !== false;
    currentUrls = result.pinnedUrls || [];
    renderList(currentUrls);
    
    // Allow transitions after initial state is set
    setTimeout(() => {
      document.body.classList.remove('no-transitions');
    }, 100);
  });

  // Handle toggle change
  toggle.addEventListener('change', (e) => {
    chrome.storage.local.set({ autoRestore: e.target.checked });
  });

  // Handle form submission
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    let newUrl = input.value.trim();
    if (!newUrl) return;

    if (!newUrl.startsWith('http://') && !newUrl.startsWith('https://')) {
      if (!newUrl.startsWith('www.') && newUrl.split('.').length === 2) {
        newUrl = 'https://www.' + newUrl;
      } else {
        newUrl = 'https://' + newUrl;
      }
    }

    if (!currentUrls.includes(newUrl)) {
      currentUrls.push(newUrl);
      chrome.storage.local.set({ pinnedUrls: currentUrls }, () => {
        renderList(currentUrls);
        input.value = '';
      });
    }
  });

  // Event Delegation for List Actions
  list.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;

    const li = btn.closest('li');
    const index = Array.from(list.children).indexOf(li);
    if (index === -1) return;

    if (btn.classList.contains('btn-delete')) {
      handleDelete(index);
    } else if (btn.classList.contains('btn-up')) {
      handleMove(index, -1);
    } else if (btn.classList.contains('btn-down')) {
      handleMove(index, 1);
    } else if (btn.classList.contains('btn-edit')) {
      handleEdit(li, index);
    }
  });

  function handleEdit(li, index) {
    const textSpan = li.querySelector('.url-text');
    const editBtn = li.querySelector('.btn-edit');
    const isEditing = li.classList.toggle('editing');

    if (isEditing) {
      const currentUrl = currentUrls[index];
      textSpan.innerHTML = `<input type="text" class="edit-input" value="${currentUrl}">`;
      editBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
      editBtn.title = 'Save URL';
      
      const input = textSpan.querySelector('input');
      input.focus();
      input.select();
      
      // Save on Enter
      input.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') handleEdit(li, index);
      });
    } else {
      const input = textSpan.querySelector('input');
      const newUrl = input.value.trim();
      
      if (newUrl && newUrl !== currentUrls[index]) {
        currentUrls[index] = newUrl;
        chrome.storage.local.set({ pinnedUrls: currentUrls });
      }
      
      textSpan.textContent = getDisplayUrl(currentUrls[index]);
      editBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>';
      editBtn.title = 'Edit URL';
    }
  }

  function handleDelete(index) {
    const urlToDelete = currentUrls[index];
    currentUrls.splice(index, 1);
    
    chrome.storage.local.set({ pinnedUrls: currentUrls }, () => {
      renderList(currentUrls);
      
      // Close associated pinned tabs in the browser
      chrome.tabs.query({ pinned: true }, (tabs) => {
        tabs.forEach(tab => {
          const tabUrl = (tab.url || tab.pendingUrl || "").toLowerCase().replace(/\/$/, "");
          if (areUrlsMatching(urlToDelete, tabUrl)) {
            chrome.tabs.remove(tab.id).catch(() => {}); // Ignore errors if tab already closed
          }
        });
      });
    });
  }

  function handleMove(index, direction) {
    const newIndex = index + direction;
    if (newIndex < 0 || newIndex >= currentUrls.length) return;

    // Update Array
    const [item] = currentUrls.splice(index, 1);
    currentUrls.splice(newIndex, 0, item);
    
    // Persist
    chrome.storage.local.set({ pinnedUrls: currentUrls });

    // Update DOM directly (Smooth swap)
    const items = Array.from(list.children);
    const currentItem = items[index];
    const targetItem = items[newIndex];

    if (direction === -1) {
      list.insertBefore(currentItem, targetItem);
    } else {
      list.insertBefore(currentItem, targetItem.nextSibling);
    }

    // Trigger glow animation
    [currentItem, targetItem].forEach(li => {
      const num = li.querySelector('.item-number');
      if (num) {
        num.classList.remove('number-glow');
        void num.offsetWidth; // Force reflow
        num.classList.add('number-glow');
      }
    });

    // Refresh metadata (numbers/buttons) without re-rendering everything
    updateListMetadata();
  }

  function updateListMetadata() {
    const items = Array.from(list.children);
    items.forEach((li, idx) => {
      const num = li.querySelector('.item-number');
      if (num) num.textContent = (idx + 1).toString().padStart(2, '0');
      
      const upBtn = li.querySelector('.btn-up');
      const downBtn = li.querySelector('.btn-down');
      if (upBtn) upBtn.disabled = idx === 0;
      if (downBtn) downBtn.disabled = idx === items.length - 1;
    });
  }

  function getDisplayUrl(url) {
    return url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  }

  function renderList(urls) {
    list.innerHTML = '';
    if (urls.length === 0) {
      const emptyMsg = document.createElement('div');
      emptyMsg.className = 'empty-state';
      emptyMsg.textContent = 'No pinned URLs yet. Add one above!';
      list.appendChild(emptyMsg);
      return;
    }

    urls.forEach((url, index) => {
      const li = document.createElement('li');
      li.innerHTML = `
        <div class="item-info">
          <span class="item-number">${(index + 1).toString().padStart(2, '0')}</span>
          <span class="url-text">${getDisplayUrl(url)}</span>
        </div>
        <div class="item-actions">
          <div class="reorder-group">
            <button class="btn-icon btn-up" ${index === 0 ? 'disabled' : ''} title="Move Up">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"></polyline></svg>
            </button>
            <button class="btn-icon btn-down" ${index === urls.length - 1 ? 'disabled' : ''} title="Move Down">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
            </button>
          </div>
          <button class="btn-icon btn-edit" title="Edit URL">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
          </button>
          <button class="btn-delete" title="Remove pin">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
              <line x1="10" y1="11" x2="10" y2="17"></line>
              <line x1="14" y1="11" x2="14" y2="17"></line>
            </svg>
          </button>
        </div>
      `;
      list.appendChild(li);
    });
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
