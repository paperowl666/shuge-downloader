import fetch from 'node-fetch';
import * as cheerio from 'cheerio';
import { EventEmitter } from 'events';
import metadataScraper from './MetadataScraper.js';

class HistoryCrawler extends EventEmitter {
    constructor() {
        super();
        this.baseUrl = 'https://www.shuge.org/collections/page/';
        this.userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';
        this.isCrawling = false;
        this.queue = [];
        this.scrapedCount = 0;
        this.visitedUrls = new Set();
    }

    async fetchListPage(pageNum) {
        const url = `${this.baseUrl}${pageNum}/`;
        console.log(`Fetching list page: ${url}`);
        const response = await fetch(url, {
            headers: { 'User-Agent': this.userAgent },
            signal: AbortSignal.timeout(30000)
        });
        if (!response.ok) {
            if (response.status === 404) return null; // End of pagination
            throw new Error(`HTTP ${response.status}`);
        }
        return await response.text();
    }

    extractLinks(html) {
        const $ = cheerio.load(html);
        const links = [];
        $('.grid-entry .grid-image').each((i, el) => {
            const href = $(el).attr('href');
            if (href && href.includes('/view/')) {
                links.push(href);
            }
        });
        return links;
    }

    async processQueue() {
        while (this.queue.length > 0) {
            if (!this.isCrawling) break;

            const url = this.queue.shift();
            if (this.visitedUrls.has(url)) continue;

            this.visitedUrls.add(url);

            try {
                const metadata = await metadataScraper.scrape(url);
                this.emit('item-scraped', metadata);
                this.scrapedCount++;
            } catch (error) {
                console.error(`Error scraping item ${url}:`, error);
                // Ensure we don't crash - continue to next item
            }

            // Delay to be nice to the server (1-2 seconds)
            await new Promise(resolve => setTimeout(resolve, 1500));
        }
    }

    async start(startPage = 1, maxPages = 5) {
        if (this.isCrawling) return;
        this.isCrawling = true;
        this.scrapedCount = 0;
        this.emit('start');

        try {
            for (let i = startPage; i <= maxPages; i++) {
                if (!this.isCrawling) break;

                try {
                    const html = await this.fetchListPage(i);
                    if (!html) break;

                    const links = this.extractLinks(html);
                    console.log(`Found ${links.length} items on page ${i}`);

                    this.queue.push(...links);

                    await this.processQueue();
                } catch (pageErr) {
                    console.error(`Failed to scrape page ${i}:`, pageErr);
                    // Continue to next page
                    continue;
                }
            }
        } catch (error) {
            console.error('Crawler error:', error);
            console.error(error.stack);
            this.emit('error', error);
        } finally {
            this.isCrawling = false;
            this.emit('finish');
        }
    }

    stop() {
        this.isCrawling = false;
        this.queue = [];
    }
}

export default new HistoryCrawler();
