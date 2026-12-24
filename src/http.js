import { log } from 'apify';

const DEFAULT_TIMEOUT_MS = 30000;
const MAX_BACKOFF_MS = 10000;

const defaultSleep = (ms) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

export const parseRetryAfterMs = (raw) => {
    if (!raw) return null;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) {
        return Math.min(MAX_BACKOFF_MS, Math.round(seconds * 1000));
    }
    const when = Date.parse(raw);
    if (Number.isFinite(when)) {
        return Math.min(MAX_BACKOFF_MS, Math.max(0, when - Date.now()));
    }
    return null;
};

const isRetryableStatus = (status) => status === 429 || status >= 500;

const getBlockTitle = (html) => {
    const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() || '';
    if (/access denied|just a moment|attention required|unknown error|verify you are human/i.test(title)) {
        return title;
    }
    return null;
};

export const fetchHtml = async ({
    url,
    referer,
    sessionKey,
    getClient,
    maxAttempts = 3,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    sleepFn = defaultSleep,
}) => {
    let lastError;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        // Rotate session (proxy IP + cookie jar) only on a retry of a retryable failure.
        const attemptSessionKey = attempt === 1 ? sessionKey : `${sessionKey}_r${attempt}`;
        let retryAfterMs = null;

        try {
            const client = await getClient(attemptSessionKey);
            const response = await client.fetch(url, {
                headers: referer ? { referer } : {},
                timeout: timeoutMs,
            });

            if (response.status >= 200 && response.status < 300) {
                const contentType = (response.headers.get('content-type') || '').toLowerCase();
                if (contentType && !contentType.includes('html')) {
                    throw Object.assign(new Error(`Non-HTML content-type: ${contentType}`), { retryable: false });
                }

                const html = await response.text();
                if (typeof html !== 'string' || !/<html[\s>]/i.test(html)) {
                    throw Object.assign(new Error('Response did not contain HTML'), { retryable: true });
                }

                const blockTitle = getBlockTitle(html);
                if (blockTitle) {
                    throw Object.assign(new Error(`Blocked or error page (title: "${blockTitle}")`), {
                        retryable: true,
                    });
                }

                return html;
            }

            lastError = Object.assign(new Error(`HTTP ${response.status}`), {
                status: response.status,
                retryable: isRetryableStatus(response.status),
            });
            if (!lastError.retryable) throw lastError;

            retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        } catch (error) {
            lastError = error;
            if (error.retryable === false || (error.status && !isRetryableStatus(error.status))) {
                throw error;
            }
        }

        if (attempt < maxAttempts) {
            const backoff = Math.min(MAX_BACKOFF_MS, 800 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 400);
            const waitMs = retryAfterMs ?? backoff;
            log.warning(
                `Request failed (${lastError.message}) for ${url}: attempt ${attempt}/${maxAttempts}, retrying in ${waitMs}ms`,
            );
            await sleepFn(waitMs);
        }
    }

    throw lastError || new Error(`Request failed for ${url}`);
};
