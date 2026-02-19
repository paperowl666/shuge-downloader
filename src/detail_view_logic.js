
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
