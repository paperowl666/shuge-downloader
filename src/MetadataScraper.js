import * as cheerio from 'cheerio';
import fetch from 'node-fetch';

class MetadataScraper {
    constructor() {
        this.userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';
    }

    async fetchPage(url) {
        try {
            const response = await fetch(url, {
                headers: { 'User-Agent': this.userAgent },
                signal: AbortSignal.timeout(30000)
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.text();
        } catch (error) {
            console.error(`Failed to fetch ${url}:`, error);
            throw error;
        }
    }

    parseItemPage(html, url) {
        const $ = cheerio.load(html);
        const metadata = {
            url: url,
            title: '',
            description: '',
            author: '',
            publisher: '',
            version: '',
            download_url: null,
            thumbnail: null,
            extra: {}
        };

        // Title
        metadata.title = $('h2.av-special-heading-tag').first().text().trim();

        // Description
        metadata.description = $('.avia_textblock[itemprop="text"]').first().text().trim();

        // Metadata Map (Icon List)
        $('.avia-icon-list li').each((i, el) => {
            const key = $(el).find('.av_iconlist_title').text().trim();
            const value = $(el).find('.iconlist_content').text().trim();

            if (key && value) {
                if (key.includes('责任人')) {
                    metadata.author = value;
                } else if (key.includes('刊印')) {
                    metadata.publisher = value;
                    metadata.version = value; // Often same/similar info
                } else {
                    metadata.extra[key] = value;
                }
            }
        });

        // Thumbnail
        // Try high-res gallery image first, then content image, then slide entry
        // 2024 Fix: Shuge often uses .av-masonry-image-container for grid layouts
        const selectors = [
            '.av-horizontal-gallery-img',
            'div.av-horizontal-gallery-wrap img',
            '.av-masonry-image-container img',
            '.entry-content-wrapper img',
            '.slide-entry img',
            '.wp-post-image'
        ];

        for (const selector of selectors) {
            const els = $(selector);
            if (els.length) {
                // Iterate through all found elements to find one with a valid URL
                for (let i = 0; i < els.length; i++) {
                    const el = $(els[i]);
                    // Prioritize data-src because src is often a base64 placeholder
                    let candidate = el.attr('data-src') || el.attr('src') || el.attr('srcset');

                    if (candidate && !candidate.startsWith('data:')) {
                        candidate = candidate.split(' ')[0]; // Handle srcset "url 1024w" format
                        if (candidate.includes('wp-content/uploads')) {
                            metadata.thumbnail = candidate;
                            break;
                        }
                    }
                }
                if (metadata.thumbnail) break;
            }
        }

        // Fallback: Check noscript tags which often contain the clean img tag
        if (!metadata.thumbnail) {
            $('noscript img').each((i, el) => {
                const src = $(el).attr('src');
                if (src && src.includes('wp-content/uploads')) {
                    metadata.thumbnail = src;
                    return false; // break loop
                }
            });
        }

        // Download Link
        // Check for various cloud storage providers
        const downloadSelectors = [
            'a.avia-button[href*="s.shuge.org"]',
            'a.avia-button[href*="yun.shuge.org"]',
            'a.avia-button[href*="pan.baidu.com"]',
            'a.avia-button[href*="alywp.net"]'
        ];
        const downloadBtn = $(downloadSelectors.join(', ')).first();

        if (downloadBtn.length > 0) {
            metadata.download_url = downloadBtn.attr('href');
        }

        return metadata;
    }

    async scrape(url) {
        console.log(`Scraping metadata for: ${url}`);
        const html = await this.fetchPage(url);
        return this.parseItemPage(html, url);
    }
}

export default new MetadataScraper();

