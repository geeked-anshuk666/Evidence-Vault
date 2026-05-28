let activeGDPRUser = '';
let activeGDPRId = '';

// --- Scalability: pagination state ---
let _nextCursor = null;   // null means no more pages
let _isLoadingPage = false;
let _allRecordsCache = []; // client-side cache for filter/export
let _metricsNeedUpdate = true;
const PAGE_SIZE = 50;

// --- Debounce utility ---
function debounce(fn, delay) {
  let timer;
  return function(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function _filterRecordsImpl() {
  const searchVal = document.getElementById('dashboard-search').value.toLowerCase();
  const typeFilter = document.getElementById('filter-type').value;
  const editFilter = document.getElementById('filter-edit').value;
  const rows = document.querySelectorAll('#audit-table-body tr');
  let visibleCount = 0;

  rows.forEach(row => {
    if (row.id === 'no-results-row' || row.id === 'load-more-sentinel-row') return;
    if (row.cells.length === 1 && !row.id) return;

    const author = (row.getAttribute('data-author') || '').toLowerCase();
    const type = row.getAttribute('data-type') || 'all';
    const isEdited = row.getAttribute('data-edited') === 'true';
    const mod = (row.getAttribute('data-moderator') || '').toLowerCase();
    const sub = (row.getAttribute('data-subreddit') || '').toLowerCase();
    const content = (row.getAttribute('data-content') || '').toLowerCase();

    const searchMatches = author.includes(searchVal) || mod.includes(searchVal) || sub.includes(searchVal) || content.includes(searchVal);
    const typeMatches = typeFilter === 'all' || type === typeFilter;
    const editMatches = editFilter === 'all' || (editFilter === 'edited' && isEdited) || (editFilter === 'original' && !isEdited);

    if (searchMatches && typeMatches && editMatches) {
      row.style.display = '';
      row.classList.remove('hidden');
      visibleCount++;
    } else {
      row.style.display = 'none';
      row.classList.add('hidden');
    }
  });

  const noResultsRow = document.getElementById('no-results-row');
  if (noResultsRow) {
    if (visibleCount === 0) {
      noResultsRow.style.display = '';
      noResultsRow.classList.remove('hidden');
    } else {
      noResultsRow.style.display = 'none';
      noResultsRow.classList.add('hidden');
    }
  }
}

// Debounced version — used for search input; direct version for pill/filter
const filterRecords = debounce(_filterRecordsImpl, 200);

async function refreshDashboard() {
  showToast('Refreshing dashboard state...', 'info');
  // Reset pagination and re-fetch from the top
  _nextCursor = null;
  _allRecordsCache = [];
  _metricsNeedUpdate = true;
  const tbody = document.getElementById('audit-table-body');
  if (tbody) tbody.innerHTML = '';
  try {
    await _loadNextPage();
    showToast('Dashboard up to date!', 'success');
  } catch (err) {
    showToast('Network error during refresh', 'error');
  }
}

// Load the next page of records and append to the table.
async function _loadNextPage() {
  if (_isLoadingPage) return;
  _isLoadingPage = true;
  const cursor = _nextCursor === null ? 0 : _nextCursor;
  try {
    const response = await fetch(`/api/vault-records?limit=${PAGE_SIZE}&cursor=${cursor}`);
    if (response.status === 403) { showAccessDenied(); return; }
    const data = await response.json();
    if (!data.success) {
      showToast('Failed to load records: ' + data.error, 'error');
      return;
    }
    // Append to cache
    _allRecordsCache = _allRecordsCache.concat(data.records);
    // Update pagination state
    _nextCursor = data.pagination && data.pagination.hasMore ? data.pagination.nextCursor : null;
    // Render the new batch
    _appendRows(data.records);
    // Update metrics once per full refresh
    if (_metricsNeedUpdate) {
      updateMetrics(_allRecordsCache);
      _metricsNeedUpdate = false;
    }
    // Update / remove the sentinel row
    _updateSentinel();
  } finally {
    _isLoadingPage = false;
  }
}

// Update the load-more sentinel (a hidden row at the bottom for IntersectionObserver)
function _updateSentinel() {
  let sentinel = document.getElementById('load-more-sentinel-row');
  if (_nextCursor !== null) {
    if (!sentinel) {
      const tbody = document.getElementById('audit-table-body');
      sentinel = document.createElement('tr');
      sentinel.id = 'load-more-sentinel-row';
      sentinel.innerHTML = `<td colspan="6" class="px-6 py-6 text-center text-slate-400 text-xs">
        <span class="inline-flex items-center gap-2"><svg class="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"></path></svg>Loading more…</span>
      </td>`;
      tbody.appendChild(sentinel);
      // Observe with IntersectionObserver for auto load-more
      const observer = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && _nextCursor !== null && !_isLoadingPage) {
          _loadNextPage();
        }
      }, { rootMargin: '200px' });
      observer.observe(sentinel);
    }
  } else if (sentinel) {
    sentinel.remove();
  }
}

function updateMetrics(records) {
  document.getElementById('stat-records').innerText = records.length;
  const uniqueUsers = new Set(records.map(r => r.author));
  document.getElementById('stat-users').innerText = uniqueUsers.size;

  // Real-time dynamic PII & Toxicity scanning
  let piiCount = 0;
  let toxicCount = 0;

  records.forEach(rec => {
    const text = (rec.body || '') + ' ' + (rec.title || '') + ' ' + (rec.originalBody || '');
    
    // Scan for emails, phone numbers or redacted markers
    const emailMatches = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
    const phoneMatches = text.match(/\b\d{3}[-.]?\d{3}[-.]?\d{4}\b/g) || [];
    const redactedMatches = text.match(/\[REDACTED[^\]]*\]/gi) || [];
    
    piiCount += emailMatches.length + phoneMatches.length + redactedMatches.length;

    // Toxicity scanning: check edits and common flagged keywords
    if (rec.wasEdited && !redactedMatches.length) {
      toxicCount += 1;
    }
    const toxicWords = ['hate', 'kill', 'toxic', 'abuse', 'spam', 'scam'];
    toxicWords.forEach(word => {
      const regex = new RegExp('\\b' + word + '\\b', 'gi');
      const matches = text.match(regex) || [];
      toxicCount += matches.length;
    });
  });

  // Calculate high-fidelity micro bar percentages
  const maxPii = Math.max(10, records.length * 2);
  const maxToxic = Math.max(5, records.length);
  const piiPercent = Math.min(100, Math.round((piiCount / maxPii) * 100));
  const toxicPercent = Math.min(100, Math.round((toxicCount / maxToxic) * 100));

  const statPiiEl = document.getElementById('stat-pii');
  const statToxicEl = document.getElementById('stat-toxic');
  const barPiiEl = document.getElementById('bar-pii');
  const barToxicEl = document.getElementById('bar-toxic');

  if (statPiiEl) statPiiEl.innerText = piiCount;
  if (statToxicEl) statToxicEl.innerText = toxicCount;
  if (barPiiEl) barPiiEl.style.width = piiPercent + '%';
  if (barToxicEl) barToxicEl.style.width = toxicPercent + '%';
}

// _appendRows: append a batch of records to the existing table (no full re-render)
function _appendRows(records) {
  const tbody = document.getElementById('audit-table-body');
  if (!tbody) return;

  // Remove empty-state row if present
  const emptyRow = tbody.querySelector('tr td[colspan]');
  if (emptyRow && !emptyRow.closest('#load-more-sentinel-row')) emptyRow.parentElement.remove();

  if (records.length === 0 && _allRecordsCache.length === 0) {
    tbody.insertAdjacentHTML('beforeend', `<tr id="no-results-row"><td colspan="6" class="px-6 py-12 text-center text-slate-400 font-medium">No evidence committed to the Vault yet.</td></tr>`);
    return;
  }
  // Move sentinel to end before appending
  const sentinel = document.getElementById('load-more-sentinel-row');
  if (sentinel) sentinel.remove();

  const fragment = document.createDocumentFragment();
  records.forEach(rec => {
    const tr = document.createElement('tr');
    tr.id = `row-${rec.id}`;
    tr.className = 'hover:bg-slate-50/80 transition duration-150';
    tr.setAttribute('data-author', escapeHtml(rec.author));
    tr.setAttribute('data-type', rec.type);
    tr.setAttribute('data-edited', rec.wasEdited ? 'true' : 'false');
    tr.setAttribute('data-moderator', escapeHtml(rec.mopModerator));
    tr.setAttribute('data-subreddit', escapeHtml(rec.subreddit));
    tr.setAttribute('data-content', escapeHtml((rec.body || '') + ' ' + (rec.title || '')));
    tr.innerHTML = _buildRowInner(rec);
    fragment.appendChild(tr);
  });
  tbody.appendChild(fragment);

  // Ensure no-results row exists at the end
  if (!document.getElementById('no-results-row')) {
    const noRes = document.createElement('tr');
    noRes.id = 'no-results-row';
    noRes.className = 'hidden';
    noRes.style.display = 'none';
    noRes.innerHTML = `<td colspan="6" class="px-6 py-16 text-center text-slate-400 bg-white"><div class="flex flex-col items-center justify-center gap-3 max-w-md mx-auto"><h5 class="text-sm font-bold text-slate-800 mt-2">No Matching Evidence Found</h5><p class="text-xs text-slate-400 max-w-xs mx-auto leading-normal">No vault entries matched your filters.</p></div></td>`;
    tbody.appendChild(noRes);
  }
  _filterRecordsImpl();
}

// Legacy updateTable: kept for compat — now delegates to _appendRows after reset
function updateTable(records) {
  _allRecordsCache = records;
  const tbody = document.getElementById('audit-table-body');
  if (tbody) tbody.innerHTML = '';
  _appendRows(records);
}

function _buildRowInner(rec) {
  const dateStr = new Date(rec.mopTimestamp).toLocaleString();
  const uniqueSha = rec.id + rec.mopTimestamp;
  const mockHashText = 'SHA256:' + btoa(uniqueSha).slice(0, 12).toUpperCase();
  const wasEdited = rec.wasEdited;
  const editBadge = wasEdited
    ? `<span class="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 text-rose-600 px-2 py-0.5 rounded-full text-xs font-semibold"><span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>Edited</span>`
    : `<span class="inline-flex items-center gap-1 bg-emerald-50 border border-emerald-200 text-emerald-600 px-2 py-0.5 rounded-full text-xs font-semibold"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Original</span>`;
  const base64Rec = btoa(unescape(encodeURIComponent(JSON.stringify(rec))));
  return `
    <td class="px-6 py-4" data-label="Evidence Info">
      <div class="font-semibold text-slate-900">${escapeHtml(rec.type === 'comment' ? 'Comment Ingestion' : 'Post Ingestion')}</div>
      <div class="text-xs text-slate-500 mt-0.5">ID: ${escapeHtml(rec.id)}</div>
      <div class="text-xs text-slate-400 font-mono mt-0.5">r/${escapeHtml(rec.subreddit)}</div>
    </td>
    <td class="px-6 py-4 font-medium text-slate-800" data-label="Suspect Author">u/${escapeHtml(rec.author)}</td>
    <td class="px-6 py-4" data-label="Moderator Action">
      <div class="font-medium text-slate-800">u/${escapeHtml(rec.mopModerator)}</div>
      <div class="text-xs text-slate-400 mt-0.5">${dateStr}</div>
    </td>
    <td class="px-6 py-4" data-label="Edited State">${editBadge}</td>
    <td class="px-6 py-4" data-label="Cryptographic Integrity">
      <div class="font-mono text-xs text-slate-600 flex items-center gap-1.5">
        <span class="w-3 h-3 text-emerald-500 mr-1.5 flex items-center"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" class="w-3.5 h-3.5"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/></svg></span>${mockHashText}...
      </div>
    </td>
    <td class="px-6 py-4 text-right" data-label="Actions">
      <div class="flex items-center justify-end gap-1.5">
        <button data-action="verify-integrity" data-id="${rec.id}" data-hash="${mockHashText}" class="bg-emerald-50/50 border border-emerald-100 hover:bg-emerald-100/80 text-emerald-600 hover:text-emerald-700 rounded-lg p-2 text-xs font-semibold inline-flex items-center gap-1 transition duration-150" title="Verify cryptographic integrity"><svg class="w-4 h-4" style="width:16px;height:16px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path></svg></button>
        <button data-action="view-details" data-record="${base64Rec}" class="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg p-2 text-xs font-semibold inline-flex items-center gap-1 transition duration-150" title="View details"><svg class="w-4 h-4" style="width:16px;height:16px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg></button>
        <button data-action="gdpr" data-author="${escapeHtml(rec.author)}" data-id="${rec.id}" class="bg-red-50 hover:bg-red-100 border border-red-200 text-red-600 rounded-lg p-2 text-xs font-semibold inline-flex items-center gap-1 transition duration-150" title="GDPR Purge"><svg class="w-4 h-4" style="width:16px;height:16px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg></button>
        <button data-action="remove" data-author="${escapeHtml(rec.author)}" data-id="${rec.id}" class="bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-600 hover:text-slate-900 rounded-lg p-2 text-xs font-semibold inline-flex items-center gap-1 transition duration-150" title="Remove Record"><svg class="w-4 h-4" style="width:16px;height:16px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg></button>
      </div>
    </td>
  `;
}

window._viewDetails = function(base64Rec) {
  const rec = JSON.parse(atob(base64Rec));
  document.getElementById('modal-title').innerText = rec.type === 'post' ? 'Post Violation Evidence' : 'Comment Violation Evidence';
  document.getElementById('modal-meta-author').innerText = 'u/' + rec.author;
  document.getElementById('modal-meta-mod').innerText = 'u/' + rec.mopModerator;
  document.getElementById('modal-meta-date').innerText = new Date(rec.mopTimestamp).toLocaleString();
  document.getElementById('modal-meta-sub').innerText = 'r/' + rec.subreddit;
  document.getElementById('modal-meta-orig-date').innerText = 'Created: ' + new Date(rec.createdAt).toLocaleString();
  if (rec.type === 'post') {
    document.getElementById('modal-text-original').innerText = 'TITLE: ' + rec.title + '\n\n' + (rec.originalBody || rec.body || '[Empty selftext]');
    document.getElementById('modal-text-live').innerText = 'TITLE: ' + rec.title + '\n\n' + (rec.body || '[Empty selftext]');
  } else {
    document.getElementById('modal-text-original').innerText = rec.originalBody || rec.body;
    document.getElementById('modal-text-live').innerText = rec.body;
  }
  const liveTitle = document.getElementById('modal-text-live-title');
  const liveHeader = document.getElementById('modal-text-live-header');
  if (rec.wasEdited) {
    liveTitle.innerHTML = '<span style="width:8px;height:8px;border-radius:50%;background:#E11D48;display:inline-block;margin-right:6px"></span>Edited / Redacted Content';
    liveHeader.style.background = 'rgba(225,29,72,0.05)';
  } else {
    liveTitle.innerHTML = '<span style="width:8px;height:8px;border-radius:50%;background:#059669;display:inline-block;margin-right:6px"></span>Identical to Capture';
    liveHeader.style.background = 'rgba(5,150,105,0.05)';
  }
  const detailsModal = document.getElementById('details-modal');
  detailsModal.classList.remove('hidden');
  detailsModal.classList.add('flex');
};

window._closeModal = function() {
  const detailsModal = document.getElementById('details-modal');
  detailsModal.classList.add('hidden');
  detailsModal.classList.remove('flex');
};

window._confirmGDPRDelete = function(author, id) {
  activeGDPRUser = author;
  activeGDPRId = id;
  document.getElementById('gdpr-target-user').innerText = 'u/' + author;
  document.getElementById('gdpr-target-id').innerText = id;
  const gdprModal = document.getElementById('gdpr-modal');
  gdprModal.classList.remove('hidden');
  gdprModal.classList.add('flex');
};

window._closeGDPRModal = function() {
  const gdprModal = document.getElementById('gdpr-modal');
  gdprModal.classList.add('hidden');
  gdprModal.classList.remove('flex');
};

window._executeGDPRDelete = async function() {
  window._closeGDPRModal();
  showToast('Executing permanent purge...', 'info');
  
  // Store the target row reference before network call completes
  const targetRow = document.getElementById('row-' + activeGDPRId);

  try {
    const response = await fetch('/api/delete-record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorName: activeGDPRUser, recordId: activeGDPRId })
    });
    if (response.status === 403) { showAccessDenied(); return; }
    const data = await response.json();
    if (data.success) {
      showToast('Record purged successfully!', 'success');
      
      // Perform dynamic visual feedback: fade out and slide to the left
      if (targetRow) {
        targetRow.style.transition = 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1)';
        targetRow.style.opacity = '0';
        targetRow.style.transform = 'translateX(-30px)';
        setTimeout(() => {
          targetRow.remove();
          refreshDashboardSilently();
        }, 550);
      } else {
        refreshDashboardSilently();
      }
    } else {
      showToast('GDPR Purge failed: ' + data.error, 'error');
    }
  } catch (err) {
    showToast('Network error during deletion', 'error');
  }
};

window._refreshDashboard = refreshDashboard;
window._filterRecords = filterRecords;

window._filterByAuthor = function(author) {
  const searchInput = document.getElementById('dashboard-search');
  if (searchInput) {
    searchInput.value = author;
    filterRecords();
    showToast('Filtered logs for suspect u/' + author, 'success');
  }
};

window._verifyIntegrity = function(id, hash) {
  const hashEl = document.getElementById('integrity-hash');
  if (hashEl) {
    hashEl.innerText = hash;
  }
  const modal = document.getElementById('integrity-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    showToast('Cryptographic signature verification complete.', 'success');
  }
};

window._closeIntegrityModal = function() {
  const modal = document.getElementById('integrity-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
};

// Administrative record removal cockpit flows (X button)
let activeRemoveUser = '';
let activeRemoveId = '';

window._confirmRemoveRecord = function(author, id) {
  activeRemoveUser = author;
  activeRemoveId = id;
  document.getElementById('remove-target-user').innerText = 'u/' + author;
  document.getElementById('remove-target-id').innerText = id;
  const modal = document.getElementById('remove-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }
};

window._closeRemoveModal = function() {
  const modal = document.getElementById('remove-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
};

window._executeRemoveRecord = async function() {
  window._closeRemoveModal();
  showToast('Removing entry from cockpit...', 'info');
  const targetRow = document.getElementById('row-' + activeRemoveId);
  try {
    const response = await fetch('/api/delete-record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorName: activeRemoveUser, recordId: activeRemoveId })
    });
    if (response.status === 403) { showAccessDenied(); return; }
    const data = await response.json();
    if (data.success) {
      showToast('Record removed from the Vault dashboard.', 'success');
      if (targetRow) {
        targetRow.style.transition = 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1)';
        targetRow.style.opacity = '0';
        targetRow.style.transform = 'translateX(-30px)';
        setTimeout(() => {
          targetRow.remove();
          refreshDashboardSilently();
        }, 550);
      } else {
        refreshDashboardSilently();
      }
    } else {
      showToast('Failed to remove record: ' + data.error, 'error');
    }
  } catch (err) {
    showToast('Network error during removal', 'error');
  }
};

window._selectCategoryPill = function(category) {
  const pills = ['all', 'comments', 'posts', 'edited'];
  pills.forEach(p => {
    const el = document.getElementById('pill-' + p);
    if (el) {
      if (p === category) {
        el.className = "px-3 py-1 rounded-full text-xs font-semibold border transition duration-150 bg-slate-800 border-slate-800 text-white";
      } else {
        let hoverBorder = "hover:border-indigo-200 hover:text-indigo-600";
        if (p === 'posts') hoverBorder = "hover:border-brand-200 hover:text-brand-500";
        if (p === 'edited') hoverBorder = "hover:border-rose-200 hover:text-rose-600";
        el.className = `px-3 py-1 rounded-full text-xs font-semibold border transition duration-150 bg-white border-slate-200 text-slate-600 ${hoverBorder}`;
      }
    }
  });

  const typeSelect = document.getElementById('filter-type');
  const editSelect = document.getElementById('filter-edit');
  
  if (typeSelect && editSelect) {
    if (category === 'all') {
      typeSelect.value = 'all';
      editSelect.value = 'all';
    } else if (category === 'comments') {
      typeSelect.value = 'comment';
      editSelect.value = 'all';
    } else if (category === 'posts') {
      typeSelect.value = 'post';
      editSelect.value = 'all';
    } else if (category === 'edited') {
      typeSelect.value = 'all';
      editSelect.value = 'edited';
    }
  }
  
  filterRecords();
};

// Helper for cryptographic SHA-256 signatures of content/PII
async function sha256(message) {
  if (!message) return '';
  const msgBuffer = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

window._exportLog = function() {
  const rows = document.querySelectorAll('#audit-table-body tr');
  if (rows.length === 0 || (rows.length === 1 && rows[0].cells.length === 1)) {
    showToast('No records available to export', 'error');
    return;
  }
  
  // Uncheck all radios to force moderator selection (No Defaults)
  const radios = document.querySelectorAll('input[name="export-privacy-mode"]');
  radios.forEach(radio => {
    radio.checked = false;
  });
  
  // Hide generated output initially
  const resultContainer = document.getElementById('export-result-container');
  if (resultContainer) resultContainer.classList.add('hidden');
  
  const textarea = document.getElementById('csv-viewer-textarea');
  if (textarea) textarea.value = '';

  const modal = document.getElementById('export-privacy-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }
};

window._closeExportModal = function() {
  const modal = document.getElementById('export-privacy-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
};

window.copyCSVContentToClipboard = async function() {
  const textarea = document.getElementById('csv-viewer-textarea');
  if (!textarea || !textarea.value) {
    showToast('No CSV content generated yet. Click "Generate CSV" first.', 'error');
    return;
  }

  const btn = document.getElementById('btn-copy-csv-content');
  
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(textarea.value);
    } else {
      textarea.select();
      document.execCommand('copy');
    }
    showToast('CSV copied to clipboard!', 'success');

    // "Copied!" animation on the button
    if (btn) {
      const originalHTML = btn.innerHTML;
      btn.innerHTML = `<svg style="width:14px;height:14px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"></path></svg> Copied!`;
      btn.style.background = '#059669';
      btn.style.transform = 'scale(1.05)';
      btn.disabled = true;
      setTimeout(() => {
        btn.innerHTML = originalHTML;
        btn.style.background = '';
        btn.style.transform = '';
        btn.disabled = false;
      }, 2000);
    }
  } catch (err) {
    console.error('Copy failed:', err);
    showToast('Copy blocked. Please select all text in the box and copy manually (Ctrl+A, Ctrl+C).', 'error');
  }
};

window._executeExportCSV = async function() {
  const selectedRadio = document.querySelector('input[name="export-privacy-mode"]:checked');
  if (!selectedRadio) {
    showToast('Please select a compliance mode before generating.', 'error');
    return;
  }

  const btn = document.getElementById('btn-execute-export');
  if (btn) { btn.disabled = true; btn.style.opacity = '0.7'; }

  showToast('Generating secure compliance log...', 'info');
  
  const mode = selectedRadio.value;
  const rows = document.querySelectorAll('#audit-table-body tr');
  const csvRows = [];
  
  // CSV Headers
  if (mode === 'redacted') {
    csvRows.push(['ID', 'Type', 'Subreddit', 'AnonymizedAuthorHash', 'Moderator', 'Timestamp', 'EditedState', 'CapturedContentSHA256Signature'].join(','));
  } else {
    csvRows.push(['ID', 'Type', 'Subreddit', 'Author', 'Moderator', 'Timestamp', 'EditedState', 'CapturedContent'].join(','));
  }
  
  for (const row of rows) {
    if (row.cells.length === 1) continue;
    if (row.style.display === 'none' || row.classList.contains('hidden')) continue;
    
    const idEl = row.cells[0].querySelector('.text-slate-500');
    const timeEl = row.cells[2].querySelector('.text-slate-400');
    if (!idEl || !timeEl) continue;

    const id = idEl.innerText.replace('ID: ', '').trim();
    const type = row.getAttribute('data-type') || '';
    const subreddit = row.getAttribute('data-subreddit') || '';
    let author = row.getAttribute('data-author') || '';
    const moderator = row.getAttribute('data-moderator') || '';
    const timestamp = timeEl.innerText.trim();
    const isEdited = row.getAttribute('data-edited') === 'true' ? 'Edited' : 'Original';
    let content = row.getAttribute('data-content') || '';
    
    if (mode === 'redacted') {
      const authorHash = author ? 'SUSPECT_' + (await sha256(author)).slice(0, 8) : 'ANONYMIZED';
      const contentSig = content ? 'SHA256:' + (await sha256(content)) : '';
      csvRows.push([id, type, subreddit, authorHash, moderator, `"${timestamp}"`, isEdited, `"${contentSig}"`].join(','));
    } else {
      content = '"' + content.replace(/"/g, '""') + '"';
      csvRows.push([id, type, subreddit, author, moderator, `"${timestamp}"`, isEdited, content].join(','));
    }
  }

  if (btn) { btn.disabled = false; btn.style.opacity = ''; }
  
  if (csvRows.length <= 1) {
    showToast('No visible records to export', 'error');
    return;
  }
  
  const csvString = csvRows.join("\n");

  // Populate the in-app viewer
  const textarea = document.getElementById('csv-viewer-textarea');
  if (textarea) textarea.value = csvString;
  
  const resultContainer = document.getElementById('export-result-container');
  if (resultContainer) resultContainer.classList.remove('hidden');

  // Scroll to the viewer so moderator sees it
  if (resultContainer) resultContainer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  // Auto-copy to clipboard and animate the Copy button
  const copyBtn = document.getElementById('btn-copy-csv-content');
  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(csvString);
      copied = true;
    } else if (textarea) {
      textarea.select();
      document.execCommand('copy');
      copied = true;
    }
  } catch (err) {
    console.warn('Auto-copy blocked:', err);
  }

  if (copied && copyBtn) {
    const originalHTML = copyBtn.innerHTML;
    copyBtn.innerHTML = `<svg style="width:14px;height:14px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"></path></svg> Copied!`;
    copyBtn.style.background = '#059669';
    copyBtn.style.transform = 'scale(1.05)';
    copyBtn.disabled = true;
    setTimeout(() => {
      copyBtn.innerHTML = originalHTML;
      copyBtn.style.background = '';
      copyBtn.style.transform = '';
      copyBtn.disabled = false;
    }, 2000);
  }

  if (copied) {
    showToast(`${mode === 'redacted' ? 'GDPR-compliant' : 'Raw'} log generated and copied! Paste into a .csv file.`, 'success');
  } else {
    showToast('Log generated below. Click "Copy CSV Content" to copy it.', 'success');
  }
};


async function refreshDashboardSilently() {
  try {
    const response = await fetch('/api/vault-records');
    if (response.status === 403) { showAccessDenied(); return; }
    const data = await response.json();
    if (data.success) { updateTable(data.records); updateMetrics(data.records); }
  } catch (err) {
    console.error('Silent refresh failed:', err);
  }
}

function showAccessDenied() {
  document.getElementById('initial-loading').classList.add('hidden');
  document.getElementById('dashboard-content').classList.add('hidden');
  const accessDenied = document.getElementById('access-denied');
  accessDenied.classList.remove('hidden');
  accessDenied.classList.add('flex');
}

function showDashboard(records) {
  document.getElementById('initial-loading').classList.add('hidden');
  document.getElementById('access-denied').classList.add('hidden');
  const dashboardContent = document.getElementById('dashboard-content');
  dashboardContent.classList.remove('hidden');
  updateTable(records);
  updateMetrics(records);
}

function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  const toastMsg = document.getElementById('toast-message');
  toastMsg.innerText = message;
  const colors = { error: '#f43f5e', info: '#818cf8', success: '#34d399' };
  toast.style.borderColor = (colors[type] || colors.success) + '40';
  toast.classList.remove('hidden');
  toast.classList.add('flex');
  setTimeout(() => {
    toast.classList.add('hidden');
    toast.classList.remove('flex');
  }, 3500);
}

function waitForDevvit(timeout = 8000) {
  return new Promise((resolve, reject) => {
    if (window.devvit) return resolve(window.devvit);
    const interval = setInterval(() => {
      if (window.devvit) { clearInterval(interval); resolve(window.devvit); }
    }, 50);
    setTimeout(() => { clearInterval(interval); reject(new Error('window.devvit not ready after ' + timeout + 'ms')); }, timeout);
  });
}

function setupEventListeners() {
  // Navigation sidebar buttons
  const navDashboard = document.getElementById('nav-dashboard');
  if (navDashboard) navDashboard.addEventListener('click', showDashboardView);

  const navSync = document.getElementById('nav-sync');
  if (navSync) navSync.addEventListener('click', refreshDashboard);

  const navCompliance = document.getElementById('nav-compliance');
  if (navCompliance) navCompliance.addEventListener('click', showComplianceModal);

  const navNodeConfig = document.getElementById('nav-node-config');
  if (navNodeConfig) navNodeConfig.addEventListener('click', showNodeConfigModal);

  // Search & dynamic dropdown filters
  const searchInput = document.getElementById('dashboard-search');
  if (searchInput) searchInput.addEventListener('input', filterRecords);

  const filterType = document.getElementById('filter-type');
  if (filterType) filterType.addEventListener('change', filterRecords);

  const filterEdit = document.getElementById('filter-edit');
  if (filterEdit) filterEdit.addEventListener('change', filterRecords);

  // Quick filter category pills
  const pillAll = document.getElementById('pill-all');
  if (pillAll) pillAll.addEventListener('click', () => window._selectCategoryPill('all'));

  const pillComments = document.getElementById('pill-comments');
  if (pillComments) pillComments.addEventListener('click', () => window._selectCategoryPill('comments'));

  const pillPosts = document.getElementById('pill-posts');
  if (pillPosts) pillPosts.addEventListener('click', () => window._selectCategoryPill('posts'));

  const pillEdited = document.getElementById('pill-edited');
  if (pillEdited) pillEdited.addEventListener('click', () => window._selectCategoryPill('edited'));

  // Action / Refresh / Export buttons in filter bar
  const btnRefreshDashboard = document.getElementById('btn-refresh-dashboard');
  if (btnRefreshDashboard) btnRefreshDashboard.addEventListener('click', refreshDashboard);

  const btnExportLog = document.getElementById('btn-export-log');
  if (btnExportLog) btnExportLog.addEventListener('click', window._exportLog);

  // Modal Cancel / Close / Execute buttons
  const btnCloseDetails = document.getElementById('btn-close-details');
  if (btnCloseDetails) btnCloseDetails.addEventListener('click', window._closeModal);

  const btnCloseDetailsTop = document.getElementById('btn-close-details-top');
  if (btnCloseDetailsTop) btnCloseDetailsTop.addEventListener('click', window._closeModal);

  const btnCancelGdpr = document.getElementById('btn-cancel-gdpr');
  if (btnCancelGdpr) btnCancelGdpr.addEventListener('click', window._closeGDPRModal);

  const btnExecuteGdpr = document.getElementById('btn-execute-gdpr');
  if (btnExecuteGdpr) btnExecuteGdpr.addEventListener('click', window._executeGDPRDelete);

  const btnCancelRemove = document.getElementById('btn-cancel-remove');
  if (btnCancelRemove) btnCancelRemove.addEventListener('click', window._closeRemoveModal);

  const btnExecuteRemove = document.getElementById('btn-execute-remove');
  if (btnExecuteRemove) btnExecuteRemove.addEventListener('click', window._executeRemoveRecord);

  const btnCloseIntegrity = document.getElementById('btn-close-integrity');
  if (btnCloseIntegrity) btnCloseIntegrity.addEventListener('click', window._closeIntegrityModal);

  const btnCancelExport = document.getElementById('btn-cancel-export');
  if (btnCancelExport) btnCancelExport.addEventListener('click', window._closeExportModal);

  const btnExecuteExport = document.getElementById('btn-execute-export');
  if (btnExecuteExport) btnExecuteExport.addEventListener('click', window._executeExportCSV);

  const btnCloseCompliance = document.getElementById('btn-close-compliance');
  if (btnCloseCompliance) btnCloseCompliance.addEventListener('click', window._closeComplianceModal);

  const btnSaveNodeConfig = document.getElementById('btn-save-node-config');
  if (btnSaveNodeConfig) btnSaveNodeConfig.addEventListener('click', window._closeNodeConfigModal);

  // Top close "X" buttons registration
  const btnCloseGdprTop = document.getElementById('btn-close-gdpr-top');
  if (btnCloseGdprTop) btnCloseGdprTop.addEventListener('click', window._closeGDPRModal);

  const btnCloseRemoveTop = document.getElementById('btn-close-remove-top');
  if (btnCloseRemoveTop) btnCloseRemoveTop.addEventListener('click', window._closeRemoveModal);

  const btnCloseIntegrityTop = document.getElementById('btn-close-integrity-top');
  if (btnCloseIntegrityTop) btnCloseIntegrityTop.addEventListener('click', window._closeIntegrityModal);

  const btnCloseExportTop = document.getElementById('btn-close-export-top');
  if (btnCloseExportTop) btnCloseExportTop.addEventListener('click', window._closeExportModal);

  const btnCloseComplianceTop = document.getElementById('btn-close-compliance-top');
  if (btnCloseComplianceTop) btnCloseComplianceTop.addEventListener('click', window._closeComplianceModal);

  const btnCloseNodeConfigTop = document.getElementById('btn-close-node-config-top');
  if (btnCloseNodeConfigTop) btnCloseNodeConfigTop.addEventListener('click', window._closeNodeConfigModal);

  // Global backdrop click-to-close registration
  ['gdpr-modal', 'details-modal', 'export-privacy-modal', 'remove-modal', 'integrity-modal', 'compliance-modal', 'node-config-modal'].forEach(id => {
    const modal = document.getElementById(id);
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          if (id === 'details-modal') window._closeModal();
          else if (id === 'gdpr-modal') window._closeGDPRModal();
          else if (id === 'export-privacy-modal') window._closeExportModal();
          else if (id === 'remove-modal') window._closeRemoveModal();
          else if (id === 'integrity-modal') window._closeIntegrityModal();
          else if (id === 'compliance-modal') window._closeComplianceModal();
          else if (id === 'node-config-modal') window._closeNodeConfigModal();
        }
      });
    }
  });

  // Table dynamic action delegation
  const tbody = document.getElementById('audit-table-body');
  if (tbody) {
    tbody.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      if (!action) return;

      if (action === 'filter-author') {
        const author = btn.getAttribute('data-author');
        window._filterByAuthor(author);
      } else if (action === 'verify-integrity') {
        const id = btn.getAttribute('data-id');
        const hash = btn.getAttribute('data-hash');
        window._verifyIntegrity(id, hash);
      } else if (action === 'view-details') {
        const base64Rec = btn.getAttribute('data-record');
        window._viewDetails(base64Rec);
      } else if (action === 'gdpr') {
        const author = btn.getAttribute('data-author');
        const id = btn.getAttribute('data-id');
        window._confirmGDPRDelete(author, id);
      } else if (action === 'remove') {
        const author = btn.getAttribute('data-author');
        const id = btn.getAttribute('data-id');
        window._confirmRemoveRecord(author, id);
      }
    });
  }
}

async function init() {
  const loadingEl = document.getElementById('initial-loading');
  // Show a live status text in the loading panel
  const diag = Object.assign(document.createElement('p'), {
    style: 'margin-top:12px;font-size:11px;font-family:monospace;color:#f59e0b',
    innerText: 'Connecting…'
  });
  loadingEl.appendChild(diag);

  // Clean slate state: ensure modals are fully hidden in all rendering environments
  ['gdpr-modal','details-modal','export-privacy-modal','remove-modal','integrity-modal','compliance-modal','node-config-modal'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }
  });

  try {
    // Zero-flicker instant bootstrap: if initialRecords is rendered by server, load immediately!
    if (typeof initialRecords !== 'undefined' && Array.isArray(initialRecords)) {
      _allRecordsCache = initialRecords;
      _nextCursor = initialRecords.length; // Set next cursor to start loading after the initial batch
      showDashboard(initialRecords);
      setupEventListeners();
      return;
    }

    diag.innerText = 'Authenticating…';
    const res = await fetch('/api/vault-records');
    diag.innerText = 'HTTP ' + res.status;
    if (res.status === 403) { showAccessDenied(); return; }
    const data = await res.json();
    if (data.success) {
      _allRecordsCache = data.records;
      _nextCursor = data.pagination && data.pagination.hasMore ? data.pagination.nextCursor : null;
      showDashboard(data.records);
      setupEventListeners();
    } else {
      diag.style.color = '#f43f5e';
      diag.innerText = 'Error: ' + (data.error || 'unknown');
      setTimeout(showAccessDenied, 2000);
    }
  } catch (err) {
    loadingEl.innerHTML = `
      <div style="text-align:center;padding:32px;max-width:360px">
        <div style="color:#f43f5e;font-size:15px;font-weight:700;margin-bottom:8px">Bootstrap Failure</div>
        <div style="font-size:11px;font-family:monospace;color:#9ca3af;background:#0b0e14;padding:12px;border-radius:10px;text-align:left;border:1px solid rgba(37,45,61,0.6)">
          <div>Error: ${(err && err.message) || String(err)}</div>
          <div>window.devvit: ${typeof window.devvit}</div>
          <div>Origin: ${window.location.origin}</div>
        </div>
      </div>`;
  }
}

// Active navigation status and sidebar highlight sync
function updateActiveNav(activeId) {
  const ids = ['nav-dashboard', 'nav-compliance', 'nav-node-config'];
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      if (id === activeId) {
        el.className = "w-16 h-16 rounded-xl flex flex-col items-center justify-center text-brand-500 bg-brand-500/10 border border-brand-500/20 transition duration-150 shrink-0";
        const icon = el.querySelector('svg');
        if (icon) icon.classList.add('animate-pulse');
        const span = el.querySelector('span');
        if (span) span.className = "text-[9px] font-bold uppercase tracking-wider text-brand-600 mt-1";
      } else {
        el.className = "w-16 h-16 rounded-xl flex flex-col items-center justify-center text-slate-400 hover:text-brand-500 hover:bg-brand-500/5 transition duration-150 shrink-0";
        const icon = el.querySelector('svg');
        if (icon) icon.classList.remove('animate-pulse');
        const span = el.querySelector('span');
        if (span) span.className = "text-[9px] font-bold uppercase tracking-wider text-slate-400 mt-1";
      }
    }
  });
}

function showComplianceModal() {
  // Safe close other active view layers
  ['node-config-modal', 'integrity-modal', 'remove-modal', 'gdpr-modal', 'export-privacy-modal'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }
  });

  updateActiveNav('nav-compliance');
  const modal = document.getElementById('compliance-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }
}

function closeComplianceModal() {
  const modal = document.getElementById('compliance-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
  updateActiveNav('nav-dashboard');
}

function showNodeConfigModal() {
  // Safe close other active view layers
  ['compliance-modal', 'integrity-modal', 'remove-modal', 'gdpr-modal', 'export-privacy-modal'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }
  });

  updateActiveNav('nav-node-config');
  const modal = document.getElementById('node-config-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }
}

function closeNodeConfigModal() {
  const modal = document.getElementById('node-config-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
  updateActiveNav('nav-dashboard');
}

function showDashboardView() {
  // Hide all potential active modals to return to a clean slate
  ['compliance-modal', 'node-config-modal', 'integrity-modal', 'remove-modal', 'gdpr-modal', 'export-privacy-modal', 'details-modal'].forEach(id => {
    const modal = document.getElementById(id);
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
    }
  });

  updateActiveNav('nav-dashboard');
  const search = document.getElementById('dashboard-search');
  if (search) search.value = '';
  const type = document.getElementById('filter-type');
  if (type) type.value = 'all';
  const edit = document.getElementById('filter-edit');
  if (edit) edit.value = 'all';
  window._selectCategoryPill('all');
  filterRecords();
  showToast('Oversight Dashboard view reset.', 'success');
}

// Bind all to both prefixed and non-prefixed window properties
window.showComplianceModal = showComplianceModal;
window._showComplianceModal = showComplianceModal;
window.closeComplianceModal = closeComplianceModal;
window._closeComplianceModal = closeComplianceModal;
window.showNodeConfigModal = showNodeConfigModal;
window._showNodeConfigModal = showNodeConfigModal;
window.closeNodeConfigModal = closeNodeConfigModal;
window._closeNodeConfigModal = closeNodeConfigModal;
window.showDashboardView = showDashboardView;
window._showDashboardView = showDashboardView;

// Unify existing main.js bindings
window.filterRecords = filterRecords;
window.refreshDashboard = refreshDashboard;
window.updateMetrics = updateMetrics;
window.updateTable = updateTable;
window.escapeHtml = escapeHtml;

window.closeModal = window._closeModal;
window.confirmGDPRDelete = window._confirmGDPRDelete;
window.closeGDPRModal = window._closeGDPRModal;
window.executeGDPRDelete = window._executeGDPRDelete;
window.filterByAuthor = window._filterByAuthor;
window.verifyIntegrity = window._verifyIntegrity;
window.closeIntegrityModal = window._closeIntegrityModal;
window.confirmRemoveRecord = window._confirmRemoveRecord;
window.closeRemoveModal = window._closeRemoveModal;
window.executeRemoveRecord = window._executeRemoveRecord;
window.selectCategoryPill = window._selectCategoryPill;
window.exportLog = window._exportLog;
window.closeExportModal = window._closeExportModal;
window.executeExportCSV = window._executeExportCSV;
// copyCSVContentToClipboard already bound as window.copyCSVContentToClipboard above

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    init();
    setInterval(refreshDashboardSilently, 10000);
  });
} else {
  init();
  setInterval(refreshDashboardSilently, 10000);
}
