import express from 'express';
import cors from 'cors';
import { parseString } from 'xml2js';
import * as cheerio from 'cheerio';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import https from 'https';
import http from 'http';
import historyCrawler from './src/HistoryCrawler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const DEFAULT_DOWNLOAD_DIR = path.join(__dirname, 'downloads');

// --- State Management ---
function loadState() {
    try {
        const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        // Ensure defaults
        if (!data.crawler) data.crawler = { status: 'idle', pagesScanned: 0, itemsFound: 0, lastRun: null };
        return data;
    } catch {
        return {
            works: {},
            lastCheck: null,
            crawler: { status: 'idle', pagesScanned: 0, itemsFound: 0, lastRun: null },
            settings: {
                pollIntervalMinutes: 60,
                downloadDir: DEFAULT_DOWNLOAD_DIR,
                autoDownload: true
            }
        };
    }
}

function saveState(state) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    // Don't save transient crawler status effectively, or maybe do? 
    // Actually, simple is fine.
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

let state = loadState();
// Reset crawler status in case of crash/restart
state.crawler.status = 'idle';
saveState(state);

// --- Crawler Events ---
historyCrawler.on('start', () => {
    state.crawler.status = 'scanning';
    state.crawler.pagesScanned = 0;
    state.crawler.itemsFound = 0;
    state.crawler.lastRun = new Date().toISOString();
    saveState(state);
});

historyCrawler.on('item-scraped', async (metadata) => {
    state.crawler.itemsFound++;

    // Extract slug from URL or metadata
    // metadata.url is like https://www.shuge.org/view/slug/
    const slug = metadata.url.split('/view/')[1].replace('/', '');

    if (slug) {
        let storageLinks = [];
        if (metadata.download_url) {
            // Check if it's already a direct storage link
            if (metadata.download_url.includes('yun.shuge.org')) {
                const id = metadata.download_url.split('/@s/')[1] || metadata.download_url.split('/').pop();
                storageLinks.push({ provider: '书格存储', url: metadata.download_url, id });
            } else if (metadata.download_url.includes('pan.baidu.com')) {
                storageLinks.push({ provider: '百度网盘', url: metadata.download_url });
            } else if (metadata.download_url.includes('alywp.net') || metadata.download_url.includes('alipan.com')) {
                storageLinks.push({ provider: '阿里云盘', url: metadata.download_url });
            } else {
                // Try to resolve short link (s.shuge.org)
                try {
                    storageLinks = await getStorageLinks(metadata.download_url);
                } catch (err) {
                    console.error(`[Crawler] Failed to resolve links for ${slug}:`, err.message);
                }
            }
        }

        state.works[slug] = {
            ...state.works[slug], // Preserve existing (like status)
            slug: slug,
            title: metadata.title,
            description: metadata.description,
            author: metadata.author,
            publisher: metadata.publisher,
            version: metadata.version,
            link: metadata.url,
            thumbnail: metadata.thumbnail,
            downloadUrl: metadata.download_url,
            storageLinks: storageLinks,
            // If we have a download URL, we can potentially use it, 
            // but the existing logic uses specific "storage links".
            // The scraping logic in `server.js` (scrapeArtworkPage) 
            // had logic for thumbnails etc. We might want to merge that later.
            // For now, let's just store the rich metadata.
            metadata: metadata.extra,
            lastUpdated: new Date().toISOString()
        };
        saveState(state);
    }
});

historyCrawler.on('finish', () => {
    state.crawler.status = 'idle';
    saveState(state);
});

historyCrawler.on('error', (err) => {
    state.crawler.status = 'error';
    state.crawler.error = err.message;
    saveState(state);
});

// --- HTTP Fetch Helper ---
function fetchUrl(url) {
    return new Promise((resolve, reject) => {
        const handler = (res) => {
            // Follow redirects
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                fetchUrl(res.headers.location).then(resolve).catch(reject);
                return;
            }
            if (res.statusCode !== 200) {
                reject(new Error(`HTTP ${res.statusCode} for ${url}`));
                res.resume();
                return;
            }
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
            res.on('error', reject);
        };

        const mod = url.startsWith('https') ? https : http;
        const req = mod.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 ShugeDL/1.0' } }, handler);
        req.on('error', reject);
        req.setTimeout(30000, () => { req.destroy(); reject(new Error('Timeout')); });
    });
}

// --- Download file with progress ---


// --- RSS Parser ---
async function parseRSS() {
    console.log('[RSS] Fetching feed...');
    const xml = await fetchUrl('https://www.shuge.org/feed/');
    return new Promise((resolve, reject) => {
        parseString(xml, (err, result) => {
            if (err) return reject(err);
            const items = result?.rss?.channel?.[0]?.item || [];
            const parsed = items.map(item => ({
                title: item.title?.[0] || '',
                link: item.link?.[0] || '',
                pubDate: item.pubDate?.[0] || '',
                description: item.description?.[0] || '',
                slug: (item.link?.[0] || '').replace(/.*\/view\//, '').replace(/\/$/, '')
            }));
            console.log(`[RSS] Found ${parsed.length} items`);
            resolve(parsed);
        });
    });
}

// --- Page Scraper ---
async function scrapeArtworkPage(url) {
    console.log(`[Scraper] Fetching: ${url}`);
    const html = await fetchUrl(url);
    const $ = cheerio.load(html);

    // Extract download link - it's a link to s.shuge.org
    let downloadUrl = null;
    $('a').each((_, el) => {
        const href = $(el).attr('href');
        if (href && href.includes('s.shuge.org')) {
            downloadUrl = href;
        }
    });

    // Extract thumbnail - shuge.org uses lazy-loading where:
    //   - src is a base64 SVG placeholder (data:image/svg+xml...)
    //   - data-src has the real image URL
    //   - srcset sometimes has resolution variants
    let thumbnail = '';

    // Helper: reject known non-artwork images (logos, icons, theme assets)
    const isArtworkUrl = (url) => {
        if (!url || url.startsWith('data:')) return false;
        if (!url.includes('/wp-content/uploads/')) return false;
        // Reject logo, favicon, and common theme assets
        if (/logo|favicon|icon|theme|banner/i.test(url)) return false;
        return true;
    };

    // Strategy 1: Check data-src first (lazy-loaded real URLs)
    $('img').each((_, el) => {
        if (thumbnail) return;
        const dataSrc = $(el).attr('data-src') || '';
        if (isArtworkUrl(dataSrc)) {
            thumbnail = dataSrc;
            return;
        }
    });

    // Strategy 2: Check srcset for highest resolution variant
    if (!thumbnail) {
        $('img').each((_, el) => {
            if (thumbnail) return;
            const srcset = $(el).attr('srcset') || '';
            if (!srcset.includes('/wp-content/uploads/') || /logo|favicon|icon|theme|banner/i.test(srcset)) return;

            const parts = srcset.split(',').map(s => s.trim()).filter(Boolean);
            let bestUrl = '';
            let bestWidth = 0;
            for (const part of parts) {
                const tokens = part.split(/\s+/);
                const url = tokens[0];
                const w = parseInt(tokens[1]) || 0;
                if (w > bestWidth) { bestWidth = w; bestUrl = url; }
            }
            if (bestUrl) thumbnail = bestUrl;
        });
    }

    // Strategy 3: Check regular src (non-placeholder)
    if (!thumbnail) {
        $('img').each((_, el) => {
            if (thumbnail) return;
            const src = $(el).attr('src') || '';
            if (isArtworkUrl(src)) {
                thumbnail = src;
            }
        });
    }

    // Strategy 4: og:image meta tag
    if (!thumbnail) {
        thumbnail = $('meta[property="og:image"]').attr('content') || '';
    }

    // Strategy 5: noscript fallback (clean img tags without lazy-loading)
    if (!thumbnail) {
        $('noscript').each((_, el) => {
            if (thumbnail) return;
            const inner = $(el).html() || '';
            const match = inner.match(/<img[^>]+src=["']([^"']*wp-content\/uploads\/[^"']+)["']/i);
            if (match && isArtworkUrl(match[1])) thumbnail = match[1];
        });
    }

    // Extract categories
    const categories = [];
    $('a[rel="tag"]').each((_, el) => {
        categories.push($(el).text().trim());
    });

    // Extract file info from the metadata section
    let fileName = '';
    let fileFormat = '';
    let fileSize = '';
    let archiveDir = '';

    // Look for the structured metadata
    const text = $.html();

    // File name
    const nameMatch = text.match(/文件名[：:]\s*([^<]+)/);
    if (nameMatch) fileName = nameMatch[1].trim();

    // File format
    const formatMatch = text.match(/文件格式[：:]\s*([^<]+)/);
    if (formatMatch) fileFormat = formatMatch[1].trim();

    // File size - look for 原色版 size
    const sizeMatch = text.match(/原色版[^<]*文件大小[：:]\s*([^<]+)/);
    if (sizeMatch) fileSize = sizeMatch[1].trim();

    // Archive directory
    const dirMatch = text.match(/存档目录[：:]\s*([^<]+)/);
    if (dirMatch) archiveDir = dirMatch[1].trim();

    // Description - strip HTML tags for clean text
    let description = $('meta[property="og:description"]').attr('content') || '';
    if (!description) {
        // Fallback: get text content from the main entry, strip img tags and HTML
        const entryContent = $('.entry-content').first().text() || '';
        description = entryContent.slice(0, 300).trim();
    }
    // Clean any residual HTML
    description = description.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

    return {
        downloadUrl,
        thumbnail,
        categories,
        fileName,
        fileFormat,
        fileSize,
        archiveDir,
        description
    };
}

// --- Parse storage links from the s.shuge.org redirect URL ---
// The redirect URL format: f.shuge.org/dl/N/?t=title&d=code&yun=X&hb=X&ay=X&bd=X&dou=X
// Each parameter encodes a storage provider ID
async function getStorageLinks(shortUrl) {
    return new Promise((resolve, reject) => {
        const mod = shortUrl.startsWith('https') ? https : http;
        const req = mod.get(shortUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 ShugeDL/1.0' }
        }, (res) => {
            res.resume();

            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                const redirectUrl = res.headers.location;
                try {
                    const url = new URL(redirectUrl);
                    const params = url.searchParams;
                    const links = [];

                    const yun = params.get('yun');
                    if (yun) links.push({ provider: '书格存储', url: `https://yun.shuge.org/@s/${yun}` });

                    const hb = params.get('hb');
                    if (hb) links.push({ provider: '黑白版', url: `https://bw.shuge.org/@s/${hb}` });

                    const ay = params.get('ay');
                    if (ay) links.push({ provider: '阿里云盘', url: `https://www.alipan.com/s/${ay}` });

                    const bd = params.get('bd');
                    if (bd) links.push({ provider: '百度网盘', url: `https://pan.baidu.com/s/${bd}?pwd=6666` });

                    const dou = params.get('dou');
                    if (dou) links.push({ provider: '豆包云盘', url: `https://feishu.doubao.com/drive/file/${dou}` });

                    console.log(`[Portal] Found ${links.length} storage links for ${shortUrl}`);
                    resolve(links);
                } catch (err) {
                    console.error(`[Portal] URL parse error: ${err.message}`);
                    resolve([]);
                }
            } else {
                resolve([]);
            }
        });
        req.on('error', (err) => {
            console.error(`[Portal] Fetch error: ${err.message}`);
            resolve([]);
        });
        req.setTimeout(15000, () => { req.destroy(); resolve([]); });
    });
}

// --- Check for new works ---
async function checkForNewWorks() {
    try {
        const items = await parseRSS();
        let newCount = 0;

        for (const item of items) {
            if (state.works[item.slug]) continue; // Already tracked

            console.log(`[New Work] ${item.title} (${item.slug})`);

            // Scrape the artwork page
            let pageData = {};
            try {
                pageData = await scrapeArtworkPage(item.link);
            } catch (err) {
                console.error(`[Scraper Error] ${item.slug}: ${err.message}`);
            }

            // Scrape the download portal for cloud storage links
            let storageLinks = [];
            if (pageData.downloadUrl) {
                try {
                    storageLinks = await getStorageLinks(pageData.downloadUrl);
                } catch (err) {
                    console.error(`[Portal Error] ${item.slug}: ${err.message}`);
                }
            }

            state.works[item.slug] = {
                slug: item.slug,
                title: item.title,
                link: item.link,
                pubDate: item.pubDate,
                description: pageData.description || stripHtml(item.description || ''),
                thumbnail: pageData.thumbnail || extractFirstImgSrc(item.description || ''),
                categories: pageData.categories || [],
                downloadUrl: pageData.downloadUrl || null,
                fileName: pageData.fileName || '',
                fileFormat: pageData.fileFormat || '',
                fileSize: pageData.fileSize || '',
                archiveDir: pageData.archiveDir || '',
                storageLinks: storageLinks,
                status: state.works[item.slug]?.status || 'pending',
                downloadProgress: state.works[item.slug]?.downloadProgress || 0,
                downloadedBytes: state.works[item.slug]?.downloadedBytes || 0,
                totalBytes: state.works[item.slug]?.totalBytes || 0,
                filePath: state.works[item.slug]?.filePath || null,
                error: state.works[item.slug]?.error || null,
                addedAt: new Date().toISOString()
            };
            newCount++;
        }

        state.lastCheck = new Date().toISOString();
        saveState(state);
        console.log(`[Check] Complete. ${newCount} new works found.`);
        return newCount;
    } catch (err) {
        console.error(`[Check Error] ${err.message}`);
        throw err;
    }
}

const activeDownloads = new Map(); // destPath -> workId

// --- Download a work ---
async function startDownload(slug, providerUrl) {
    const work = state.works[slug];
    if (!work) throw new Error('Work not found');
    if (work.status === 'downloading') throw new Error('Already downloading');

    // Transform view URL to download URL for supported providers
    // yun.shuge.org/@s/ID -> yun.shuge.org/sd/ID/
    // bw.shuge.org/@s/ID -> bw.shuge.org/sd/ID/
    let downloadUrl = providerUrl;
    if (providerUrl.includes('yun.shuge.org/@s/')) {
        downloadUrl = providerUrl.replace('/@s/', '/sd/') + '/';
    } else if (providerUrl.includes('bw.shuge.org/@s/')) {
        downloadUrl = providerUrl.replace('/@s/', '/sd/') + '/';
    } else {
        throw new Error('Direct download not supported for this provider');
    }

    work.status = 'downloading';
    work.downloadProgress = 0;
    work.error = null;
    saveState(state);

    try {
        console.log(`[Download] Starting ${work.title} from ${downloadUrl}`);

        // Create a safe filename
        const safeTitle = work.slug.replace(/[^a-zA-Z0-9_-]/g, '_');
        // We assume PDF for now, but content-disposition might give us better name/ext later
        const ext = 'pdf';
        const destPath = path.join(state.settings.downloadDir, `${safeTitle}.${ext}`);

        activeDownloads.set(destPath, slug);

        const result = await downloadFile(downloadUrl, destPath);

        activeDownloads.delete(destPath);
        work.status = 'completed';
        work.downloadProgress = 100;
        work.downloadedBytes = result.bytes;
        work.totalBytes = result.totalBytes || result.bytes;
        work.filePath = destPath;
        saveState(state);
        console.log(`[Download] Complete: ${work.title} (${formatBytes(result.bytes)})`);
    } catch (err) {
        work.status = 'error';
        work.error = err.message;
        saveState(state);
        console.error(`[Download Error] ${work.title}: ${err.message}`);
        activeDownloads.delete(path.join(state.settings.downloadDir, `${work.slug.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`)); // Cleanup map
        throw err;
    }
}

function downloadFile(url, destPath) {
    return new Promise((resolve, reject) => {
        const mod = url.startsWith('https') ? https : http;
        const req = mod.get(url, {
            headers: { 'User-Agent': 'Mozilla/5.0 ShugeDL/1.0' }
        }, (res) => {
            // Follow redirects
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                downloadFile(res.headers.location, destPath).then(resolve).catch(reject);
                return;
            }
            if (res.statusCode !== 200) {
                reject(new Error(`HTTP ${res.statusCode}`));
                res.resume();
                return;
            }

            const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
            let receivedBytes = 0;
            const dir = path.dirname(destPath);
            fs.mkdirSync(dir, { recursive: true });
            const fileStream = fs.createWriteStream(destPath);

            res.on('data', chunk => {
                receivedBytes += chunk.length;
                // Update progress in state
                const workId = activeDownloads.get(destPath);
                if (workId && state.works[workId]) {
                    state.works[workId].downloadProgress = totalBytes > 0
                        ? Math.round((receivedBytes / totalBytes) * 100)
                        : -1;
                    state.works[workId].downloadedBytes = receivedBytes;
                    state.works[workId].totalBytes = totalBytes;
                }
            });

            res.pipe(fileStream);

            fileStream.on('finish', () => {
                fileStream.close();
                resolve({ bytes: receivedBytes, totalBytes });
            });

            fileStream.on('error', err => {
                fs.unlink(destPath, () => { }); // Delete failed file
                reject(err);
            });
        });

        req.on('error', reject);
        req.setTimeout(600000, () => { req.destroy(); reject(new Error('Download timeout')); });
    });
}

function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function stripHtml(html) {
    return html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

function extractFirstImgSrc(html) {
    const match = html.match(/<img[^>]+src=["']([^"']+)["']/i);
    return match ? match[1] : '';
}

// --- Express App ---
const app = express();
app.use(cors());
app.use(express.json());
app.use('/downloads', express.static(state.settings.downloadDir)); // Serve downloaded files
app.use(express.static(path.join(__dirname, 'dist'))); // Serve built frontend



// API Routes
app.get('/api/works', (req, res) => {
    const works = Object.values(state.works)
        .sort((a, b) => new Date(b.pubDate || b.addedAt) - new Date(a.pubDate || a.addedAt));
    res.json(works);
});

app.get('/api/status', (req, res) => {
    const works = Object.values(state.works);
    res.json({
        lastCheck: state.lastCheck,
        nextCheck: state.lastCheck
            ? new Date(new Date(state.lastCheck).getTime() + state.settings.pollIntervalMinutes * 60000).toISOString()
            : null,
        totalWorks: works.length,
        withLinks: works.filter(w => (w.storageLinks || []).length > 0).length,
        downloading: works.filter(w => w.status === 'downloading').length,
        completed: works.filter(w => w.status === 'completed').length,
        pollIntervalMinutes: state.settings.pollIntervalMinutes,
        crawler: state.crawler
    });
});

app.post('/api/sync', (req, res) => {
    try {
        if (state.crawler.status === 'scanning') {
            return res.json({ ok: false, message: 'Scan already in progress' });
        }
        // Start non-blocking, scan up to 100 pages for now (or make it configurable)
        historyCrawler.start(1, 100).catch(err => console.error('[Crawler Error]', err));
        res.json({ ok: true, message: 'Scan started' });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/download/:slug', async (req, res) => {
    try {
        const { url } = req.body;
        if (!url) throw new Error('URL is required');
        // Non-blocking start
        startDownload(req.params.slug, url).catch(err => {
            console.error(`[Async Download Error] ${err.message}`);
        });
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/check-now', async (req, res) => {
    try {
        const newCount = await checkForNewWorks();
        res.json({ ok: true, newCount });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.get('/api/settings', (req, res) => {
    res.json(state.settings);
});

app.post('/api/settings', (req, res) => {
    const { pollIntervalMinutes } = req.body;
    if (pollIntervalMinutes !== undefined) state.settings.pollIntervalMinutes = Math.max(5, pollIntervalMinutes);
    saveState(state);
    setupPolling();
    res.json(state.settings);
});

// SPA fallback — serve index.html for any non-API route
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

// --- Polling ---
let pollTimer = null;

function setupPolling() {
    if (pollTimer) clearInterval(pollTimer);
    const interval = state.settings.pollIntervalMinutes * 60 * 1000;
    pollTimer = setInterval(() => {
        checkForNewWorks().catch(err => {
            console.error('[Poll Error]', err.message);
        });
    }, interval);
    console.log(`[Polling] Every ${state.settings.pollIntervalMinutes} minutes`);
}

// --- Start ---
const PORT = 3000;
app.listen(PORT, () => {
    console.log(`[Server] Running on http://localhost:${PORT}`);
    fs.mkdirSync(state.settings.downloadDir, { recursive: true });
    setupPolling();

    // Initial check on startup
    console.log('[Server] Running initial feed check...');
    checkForNewWorks().catch(err => {
        console.error('[Startup Check Error]', err.message);
    });
});
