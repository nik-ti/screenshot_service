
import { BrowserManager } from './browser';
import { cleanPage } from './cleaner';

export interface ScreenshotOptions {
    url: string;
    fullPage?: boolean;
}

/**
 * Detect if a URL is a Twitter/X tweet link and extract the tweet ID.
 * Returns the tweet ID if found, or null otherwise.
 */
function extractTweetId(url: string): string | null {
    // Match patterns like:
    //   https://x.com/user/status/123456789
    //   https://twitter.com/user/status/123456789
    const match = url.match(/(?:x\.com|twitter\.com)\/[^/]+\/status\/(\d+)/);
    return match ? match[1] : null;
}

export async function takeScreenshot(options: ScreenshotOptions): Promise<Buffer> {
    const browserManager = BrowserManager.getInstance();
    const context = await browserManager.getContext();
    const page = await context.newPage();

    const tweetId = extractTweetId(options.url);
    const isTwitterEmbed = !!tweetId;

    // Build the actual URL to navigate to
    const navigateUrl = isTwitterEmbed
        ? `https://platform.twitter.com/embed/Tweet.html?id=${tweetId}`
        : options.url;

    console.log(`Navigating to: ${navigateUrl}${isTwitterEmbed ? ` (tweet embed for ${options.url})` : ''}`);

    // Resource blocking to speed up loading and reduce tracking noise
    await page.route('**/*', (route) => {
        const type = route.request().resourceType();
        const url = route.request().url();

        // Don't block twitter resources when loading a twitter embed
        const blockRegex = isTwitterEmbed
            ? /google-analytics|doubleclick|googletagmanager|facebook|linkedin/
            : /google-analytics|doubleclick|googletagmanager|facebook|twitter|linkedin/;

        // Bloatware / ads / unnecessary types
        if (
            ['media', 'websocket', 'manifest', 'other'].includes(type) ||
            blockRegex.test(url)
        ) {
            return route.abort();
        }

        route.continue();
    });

    try {
        // 1. Initial navigation
        await page.goto(navigateUrl, {
            waitUntil: 'domcontentloaded',
            timeout: 25000
        });

        // 2. Soft wait for network idle
        try {
            await page.waitForLoadState('networkidle', { timeout: 4000 });
        } catch (e) {
            console.log(`Network idle timed out for ${navigateUrl}, proceeding...`);
        }

        if (isTwitterEmbed) {
            // Wait for the tweet body to fully render inside the embed
            try {
                await page.waitForSelector('.EmbeddedTweet-tweet', { timeout: 10000 });
                console.log(`Tweet embed rendered for tweet ID ${tweetId}`);
            } catch (e) {
                console.log(`Timed out waiting for tweet embed to render for tweet ID ${tweetId}`);
            }

            // Extra settle time for images/video thumbnails in the embed
            await page.waitForTimeout(2000);
        } else {
            // 3. Handle lazy loading by scrolling for non-tweet pages
            await page.evaluate(async () => {
                await new Promise<void>((resolve) => {
                    let totalHeight = 0;
                    const distance = 200;
                    const maxScroll = window.innerHeight * 2;

                    const timer = setInterval(() => {
                        const scrollHeight = document.body.scrollHeight;
                        window.scrollBy(0, distance);
                        totalHeight += distance;

                        if (totalHeight >= maxScroll || totalHeight >= scrollHeight) {
                            clearInterval(timer);
                            resolve();
                        }
                    }, 50);
                });
            });

            // Scroll back to top
            await page.evaluate(() => window.scrollTo(0, 0));
        }

        // 4. Final stabilization wait
        await page.waitForTimeout(1000);

        // 5. Clean artifacts (skip for twitter embeds — they're already clean)
        if (!isTwitterEmbed) {
            await cleanPage(page);
        }

        const buffer = await page.screenshot({
            fullPage: isTwitterEmbed ? true : (options.fullPage === true),
            type: 'png',
            animations: 'disabled'
        });

        return buffer;

    } catch (err: any) {
        console.error(`Error taking screenshot for ${navigateUrl}:`, err.message);
        throw err;
    } finally {
        await context.close();
    }
}

