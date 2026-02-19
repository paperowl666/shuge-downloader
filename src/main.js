// === Shuge Downloader Frontend ===

const API_BASE = '';
let works = [];
let status = {};
let settings = {};
let pollTimerId = null;
const searchInput = document.getElementById('search-input');

// === DOM Elements ===
const worksGrid = document.getElementById('works-grid');
const emptyState = document.getElementById('empty-state');
const loadingState = document.getElementById('loading-state');
const statusDot = document.querySelector('.status-dot');
const statusText = document.getElementById('status-text');
const btnCheckNow = document.getElementById('btn-check-now');
const btnSync = document.getElementById('btn-sync');
const btnSettings = document.getElementById('btn-settings');
const btnCloseSettings = document.getElementById('btn-close-settings');
const btnSaveSettings = document.getElementById('btn-save-settings');
const settingsPanel = document.getElementById('settings-panel');
const lastCheckEl = document.querySelector('#stat-last-check .stat-value');
const crawlerEl = document.querySelector('#stat-crawler .stat-value');

// Detail View Elements
const detailView = document.getElementById('detail-view');
const btnCloseDetail = document.getElementById('btn-close-detail');
const detailTitle = document.getElementById('detail-title');
const detailThumb = document.getElementById('detail-thumb');
const detailDesc = document.getElementById('detail-desc');
const detailTags = document.getElementById('detail-tags');
const detailActions = document.getElementById('detail-actions');
const detailOriginalLink = document.getElementById('detail-original-link');

// Meta fields
const metaAuthor = document.querySelector('#meta-author .meta-value');
const metaPublisher = document.querySelector('#meta-publisher .meta-value');
const metaDate = document.querySelector('#meta-date .meta-value');

// === API Helpers ===
async function api(endpoint, options = {}) {
    try {
        const res = await fetch(`${API_BASE}${endpoint}`, {
            headers: { 'Content-Type': 'application/json' },
            ...options
        });
        return await res.json();
    } catch (err) {
        console.error(`API error: ${endpoint}`, err);
        return null;
    }
}

// === Data Fetching ===
async function fetchStatus() {
    const data = await api('/api/status');
    if (data) {
        status = data;
        renderStatus();
        renderStats();
    }
    return data;
}

async function fetchWorks() {
    const data = await api('/api/works');
    if (data) {
        works = data;
        renderWorks(works); // Call renderWorks with the full list
    }
    return data;
}

async function fetchSettings() {
    const data = await api('/api/settings');
    if (data) {
        settings = data;
        renderSettings();
    }
    return data;
}

// === Rendering ===
function renderStatus() {
    statusDot.className = 'status-dot';

    if (status.lastCheck) {
        const ago = timeAgo(new Date(status.lastCheck));
        statusText.textContent = `Checked ${ago}`;
    } else {
        statusDot.classList.add('connecting');
        statusText.textContent = 'Ready';
    }
}

function renderStats() {
    setText('stat-total', '.stat-value', status.totalWorks || 0);
    setText('stat-completed', '.stat-value', status.withLinks || 0);

    if (status.lastCheck) {
        lastCheckEl.textContent = timeAgo(new Date(status.lastCheck));
    } else {
        lastCheckEl.textContent = '—';
    }

    const crawlerEl = document.querySelector('#stat-crawler .stat-value');
    if (status.crawler && status.crawler.status === 'scanning') {
        crawlerEl.textContent = `Scanning... (${status.crawler.itemsFound} found)`;
        crawlerEl.classList.add('pulsing');
        if (btnSync) btnSync.classList.add('loading');
    } else {
        crawlerEl.textContent = status.crawler ? status.crawler.status : 'Idle';
        crawlerEl.classList.remove('pulsing');
        if (btnSync) btnSync.classList.remove('loading');
    }
}

function setText(parentId, selector, value) {
    const el = document.querySelector(`#${parentId} ${selector}`);
    if (el) el.textContent = value;
}

// --- Search & Filtering ---
function filterWorks(searchTerm) {
    if (!searchTerm) {
        renderWorks(works); // Render all works if search term is empty
        return;
    }

    const lowerTerm = searchTerm.toLowerCase();
    const filtered = works.filter(work => {
        // Search in: Title (Chinese), Slug (Pinyin), Author, Description, Metadata values
        return (work.title && work.title.toLowerCase().includes(lowerTerm)) ||
            (work.slug && work.slug.replace(/_/g, ' ').toLowerCase().includes(lowerTerm)) ||
            (work.author && work.author.toLowerCase().includes(lowerTerm)) ||
            (work.description && work.description.toLowerCase().includes(lowerTerm)) ||
            (work.metadata && Object.values(work.metadata).some(val => typeof val === 'string' && val.toLowerCase().includes(lowerTerm)));
    });

    renderWorks(filtered);
}

if (searchInput) {
    searchInput.addEventListener('input', (e) => {
        filterWorks(e.target.value);
    });
}

function formatPinyinTitle(slug) {
    if (!slug) return '';
    // Convert 'zhong_song_tu_xiao_zhao_juan' -> 'Zhong Song Tu Xiao Zhao Juan'
    return slug.split('_')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
}

function renderWorks(worksToRender) {
    loadingState.classList.add('hidden');

    // Clear the grid
    worksGrid.innerHTML = '';

    if (!worksToRender || worksToRender.length === 0) {
        if (searchInput && searchInput.value) {
            worksGrid.innerHTML = `<div class="empty-search" style="grid-column: 1/-1; text-align: center; padding: 40px;">
                <div style="font-size: 48px; margin-bottom: 20px;">🔍</div>
                <h3>No matches found</h3>
                <p>Try a different keyword</p>
            </div>`;
            emptyState.classList.add('hidden');
        } else {
            emptyState.classList.remove('hidden');
        }
        return;
    }

    emptyState.classList.add('hidden');

    worksToRender.forEach(work => {
        const date = work.pubDate ? formatDate(work.pubDate) : '';
        const categories = (work.categories || [])
            .map(c => `<span class="work-card-category">${escapeHtml(c)}</span>`)
            .join('');

        const thumbHtml = work.thumbnail
            ? `<img class="work-card-thumb" src="${escapeHtml(work.thumbnail)}" alt="${escapeHtml(work.title)}" loading="lazy" onerror="this.onerror=null; this.parentNode.innerHTML='<div class=\'work-card-thumb missing\'>${work.title?.[0] || '書'}</div>'">`
            : `<div class="work-card-thumb missing">${work.title?.[0] || '書'}</div>`;

        const desc = work.description
            ? `<p class="work-card-desc">${escapeHtml(truncate(work.description, 150))}</p>`
            : '';

        let fileInfo = '';
        const infoParts = [];
        if (work.fileFormat) infoParts.push(work.fileFormat);
        if (work.fileSize) infoParts.push(work.fileSize);
        if (work.archiveDir) infoParts.push(work.archiveDir);
        if (infoParts.length) {
            fileInfo = `<div class="work-card-file-info">${infoParts.map(p => `<span>${escapeHtml(p)}</span>`).join('')}</div>`;
        }

        // Storage links
        const links = work.storageLinks || [];
        let storageHtml = '';
        if (links.length > 0) {
            storageHtml = `<div class="storage-links">${links.map(l => {
                const isDirect = l.provider === '书格存储' || l.provider === '黑白版';
                let btnHtml = `<a class="storage-link" href="${escapeHtml(l.url)}" target="_blank" rel="noopener" title="${escapeHtml(l.provider)}">${escapeHtml(l.provider)}</a>`;
                if (isDirect && work.status !== 'downloading' && work.status !== 'completed') {
                    btnHtml += `<button class="btn-icon-download" onclick="window.downloadWork('${work.slug}', '${escapeHtml(l.url)}')" title="Download directly">↓</button>`;
                }
                return `<div class="link-group">${btnHtml}</div>`;
            }).join('')}</div>`;
        } else if (work.downloadUrl) {
            storageHtml = `<div class="storage-links"><a class="storage-link" href="${escapeHtml(work.downloadUrl)}" target="_blank" rel="noopener">下载页面</a></div>`;
        }

        if (work.status === 'downloading') {
            storageHtml = `
           <div class="progress-container">
               <div class="progress-bar" style="width: ${work.downloadProgress}%"></div>
               <span class="progress-text">${work.downloadProgress}%</span>
           </div>`;
        } else if (work.status === 'completed') {
            const fileName = work.filePath ? work.filePath.split(/[\\/]/).pop() : '';
            const downloadLink = `/downloads/${encodeURIComponent(fileName)}`;
            storageHtml = `
            <div class="download-complete">
                <a href="${downloadLink}" target="_blank" class="badge-success-link" title="Open PDF">✓ Downloaded</a>
                <a href="${downloadLink}" target="_blank" class="file-path" title="${escapeHtml(work.filePath)}">${escapeHtml(fileName)}</a>
            </div>`;
        } else if (work.status === 'error') {
            storageHtml += `<div class="error-msg" title="${escapeHtml(work.error)}">Error: ${escapeHtml(work.slug)}</div>`;
        }

        // Pinyin Title
        const pinyinTitle = formatPinyinTitle(work.slug);

        const card = document.createElement('article');
        card.className = 'work-card';
        card.dataset.slug = work.slug;
        card.innerHTML = `
          ${thumbHtml}
          <div class="work-card-body">
            <h3 class="work-card-title">
              <a href="?work=${work.slug}" onclick="window.handleWorkClick(event, '${work.slug}')">${escapeHtml(work.title)}</a>
            </h3>
            <div class="work-card-subtitle-pinyin">${escapeHtml(pinyinTitle)}</div>
            <div class="work-card-meta">
              <span class="work-card-date">${date}</span>
              ${categories}
            </div>
            ${work.author || work.publisher ? `<div class="work-card-submeta">
                ${work.author ? `<span title="Author">👤 ${escapeHtml(work.author)}</span>` : ''}
                ${work.publisher ? `<span title="Publisher">🏢 ${escapeHtml(work.publisher)}</span>` : ''}
            </div>` : ''}
            ${desc}
            ${fileInfo}
          </div>
          <div class="work-card-footer">
            ${storageHtml}
          </div>
        `;
        worksGrid.appendChild(card);
    });
}

// === Settings ===
function renderSettings() {
    document.getElementById('setting-interval').value = settings.pollIntervalMinutes || 60;
}

async function saveSettings() {
    const payload = {
        pollIntervalMinutes: parseInt(document.getElementById('setting-interval').value) || 60,
    };

    const res = await api('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
    if (res) {
        settings = res;
        showToast('Settings saved', 'success');
        settingsPanel.classList.add('hidden');
    }
}

// === Event Listeners ===
btnCheckNow.addEventListener('click', async () => {
    btnCheckNow.classList.add('loading');
    btnCheckNow.disabled = true;
    showToast('Checking feed...', 'info');

    const res = await api('/api/check-now', { method: 'POST' });

    btnCheckNow.classList.remove('loading');
    btnCheckNow.disabled = false;

    if (res?.ok) {
        showToast(`Found ${res.newCount} new work${res.newCount !== 1 ? 's' : ''}`, 'success');
        await refreshAll();
    } else {
        showToast(res?.error || 'Check failed', 'error');
    }
});

if (btnSync) {
    btnSync.addEventListener('click', async () => {
        btnSync.classList.add('loading');
        showToast('Starting background sync...', 'info');
        const res = await api('/api/sync', { method: 'POST' });
        if (res?.ok) {
            showToast('Sync started', 'success');
            await refreshAll();
        } else {
            showToast(res?.error || 'Sync failed', 'error');
            btnSync.classList.remove('loading');
        }
    });
}

btnSettings.addEventListener('click', () => {
    settingsPanel.classList.toggle('hidden');
});

btnCloseSettings.addEventListener('click', () => {
    settingsPanel.classList.add('hidden');
});

btnSaveSettings.addEventListener('click', saveSettings);

// === Actions ===
window.downloadWork = async function (slug, url) {
    const btn = document.querySelector(`article[data-slug="${slug}"] .btn-icon-download`);
    if (btn) btn.disabled = true;
    showToast('Starting download...', 'info');

    const res = await api(`/api/download/${slug}`, {
        method: 'POST',
        body: JSON.stringify({ url })
    });

    if (res?.ok) {
        showToast('Download started', 'success');
        await refreshAll(); // Update UI immediately
    } else {
        showToast(res?.error || 'Download failed', 'error');
        if (btn) btn.disabled = false;
    }
};

// === Polling ===
async function refreshAll() {
    await Promise.all([fetchStatus(), fetchWorks()]);
}

function startPolling() {
    if (pollTimerId) clearInterval(pollTimerId);
    pollTimerId = setInterval(refreshAll, 2000); // Poll faster for progress updates
}

// === Helpers ===
function timeAgo(date) {
    const diff = Math.floor((Date.now() - date.getTime()) / 1000);
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
}

function formatDate(dateStr) {
    try {
        const d = new Date(dateStr);
        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    } catch {
        return dateStr;
    }
}

function truncate(str, len) {
    if (!str) return '';
    return str.length > len ? str.slice(0, len) + '…' : str;
}

function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(message, type = 'info') {
    document.querySelectorAll('.toast').forEach(t => t.remove());

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => {
        toast.classList.add('out');
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// === Init ===
async function init() {
    try {
        await Promise.all([fetchStatus(), fetchWorks(), fetchSettings()]);
        loadingState.classList.add('hidden');
        startPolling();
    } catch (err) {
        console.error('Init error:', err);
        loadingState.querySelector('p').textContent = 'Failed to connect to server';
        statusDot.classList.add('error');
        statusText.textContent = 'Disconnected';
    }
}

init();

// === Detail View Logic ===
window.handleWorkClick = function (e, slug) {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return; // Allow new tab
    e.preventDefault();
    openDetailView(slug);
};

function openDetailView(slug) {
    const work = works.find(w => w.slug === slug);
    if (!work) return;

    // Update URL
    const url = new URL(window.location);
    url.searchParams.set('work', slug);
    window.history.pushState({ work: slug }, '', url);

    // Populate Content
    detailTitle.textContent = work.title;
    detailThumb.style.backgroundImage = work.thumbnail ? `url('${work.thumbnail}')` : 'none';
    detailDesc.innerHTML = (work.description || 'No description available.').replace(/\n/g, '<br>');

    // Meta
    metaAuthor.textContent = work.author || 'Unknown';
    metaPublisher.textContent = work.publisher || 'Unknown';
    metaDate.textContent = work.pubDate ? formatDate(work.pubDate) : 'Unknown';

    // Tags
    detailTags.innerHTML = (work.categories || []).map(c =>
        `<span class="work-card-category">${escapeHtml(c)}</span>`
    ).join('');

    // Original Link
    detailOriginalLink.href = work.link;

    // Actions
    const links = work.storageLinks || [];
    let actionsHtml = '';

    if (work.status === 'downloading') {
        actionsHtml = `<div class="progress-container">
            <div class="progress-bar" style="width: ${work.downloadProgress}%"></div>
            <span class="progress-text">Downloading... ${work.downloadProgress}%</span>
        </div>`;
    } else if (work.status === 'completed') {
        const fileName = work.filePath ? work.filePath.split(/[\\/]/).pop() : '';
        actionsHtml = `<a href="/downloads/${encodeURIComponent(fileName)}" target="_blank" class="btn btn-primary" style="width:100%; text-align:center; text-decoration:none;">Open PDF</a>`;
    } else {
        if (links.length > 0) {
            // Cloud Drives
            actionsHtml = links.map(l => {
                const isDirect = l.provider === '书格存储' || l.provider === '黑白版';
                if (isDirect) {
                    return `<button class="btn btn-primary" onclick="window.downloadWork('${work.slug}', '${escapeHtml(l.url)}')" style="width:100%; margin-bottom:10px;">Download from ${escapeHtml(l.provider)}</button>`;
                }
                return `<a href="${escapeHtml(l.url)}" target="_blank" class="btn btn-secondary" style="width:100%; text-align:center; text-decoration:none; margin-bottom:10px; display:block;">Open ${escapeHtml(l.provider)}</a>`;
            }).join('');
        } else if (work.downloadUrl) {
            actionsHtml = `<a href="${escapeHtml(work.downloadUrl)}" target="_blank" class="btn btn-secondary" style="width:100%; text-align:center; text-decoration:none;">Go to Download Page</a>`;
        } else {
            actionsHtml = `<p class="text-muted">No download links available</p>`;
        }
    }
    detailActions.innerHTML = actionsHtml;

    // Show Overlay
    detailView.classList.remove('hidden');
}

function closeDetailView() {
    detailView.classList.add('hidden');
    const url = new URL(window.location);
    url.searchParams.delete('work');
    window.history.pushState({}, '', url);
}

// Close handlers
btnCloseDetail.addEventListener('click', closeDetailView);
detailView.addEventListener('click', (e) => {
    if (e.target === detailView) closeDetailView();
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !detailView.classList.contains('hidden')) closeDetailView();
});

// Routing
window.addEventListener('popstate', (e) => {
    const params = new URLSearchParams(window.location.search);
    const slug = params.get('work');
    if (slug) {
        // Need to ensure works are loaded
        if (works.length > 0) openDetailView(slug);
    } else {
        detailView.classList.add('hidden');
    }
});
