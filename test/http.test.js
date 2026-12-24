import assert from 'node:assert/strict';
import test from 'node:test';

import { fetchHtml, parseRetryAfterMs } from '../src/http.js';

const VALID_HTML = '<html><head><title>Property for sale</title></head><body>ok</body></html>';

const makeResponse = (status, body = VALID_HTML, headers = {}) => ({
    status,
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8', ...headers }),
    text: async () => body,
});

const makeHarness = (fetchImpl) => {
    const calls = [];
    const sleeps = [];
    const sessions = [];
    const getClient = async (sessionKey) => {
        sessions.push(sessionKey);
        return {
            fetch: async (url, opts) => {
                calls.push({ url, sessionKey, opts });
                return fetchImpl(url, calls.length);
            },
        };
    };
    const sleepFn = async (ms) => {
        sleeps.push(ms);
    };
    return { getClient, sleepFn, calls, sleeps, sessions };
};

test('recovers from 429 honoring Retry-After with session rotation', async () => {
    const h = makeHarness((_, n) =>
        n === 1 ? makeResponse(429, 'rate limited', { 'retry-after': '2' }) : makeResponse(200),
    );
    const html = await fetchHtml({
        url: 'https://example.test/1',
        sessionKey: 's1',
        getClient: h.getClient,
        sleepFn: h.sleepFn,
    });
    assert.equal(html, VALID_HTML);
    assert.equal(h.calls.length, 2);
    assert.deepEqual(h.sleeps, [2000]);
    assert.notEqual(h.sessions[0], h.sessions[1]);
});

test('does not retry permanent 403 or 404', async () => {
    for (const status of [403, 404]) {
        const h = makeHarness(() => makeResponse(status));
        await assert.rejects(
            fetchHtml({ url: 'https://example.test/1', sessionKey: 's1', getClient: h.getClient, sleepFn: h.sleepFn }),
            (err) => err.status === status && err.message === `HTTP ${status}`,
        );
        assert.equal(h.calls.length, 1);
        assert.equal(h.sleeps.length, 0);
    }
});

test('recovers from network/timeout error within budget', async () => {
    const h = makeHarness((_, n) => {
        if (n === 1) throw new Error('read timeout');
        return makeResponse(200);
    });
    const html = await fetchHtml({
        url: 'https://example.test/1',
        sessionKey: 's1',
        getClient: h.getClient,
        sleepFn: h.sleepFn,
    });
    assert.equal(html, VALID_HTML);
    assert.equal(h.calls.length, 2);
});

test('exhausts bounded budget on persistent 500 and throws', async () => {
    const h = makeHarness(() => makeResponse(500));
    await assert.rejects(
        fetchHtml({
            url: 'https://example.test/1',
            sessionKey: 's1',
            getClient: h.getClient,
            sleepFn: h.sleepFn,
            maxAttempts: 3,
        }),
        /HTTP 500/,
    );
    assert.equal(h.calls.length, 3);
    assert.equal(h.sleeps.length, 2);
});

test('fails cleanly on non-HTML content type without retrying', async () => {
    const h = makeHarness(() => makeResponse(200, '{"error":1}', { 'content-type': 'application/json' }));
    await assert.rejects(
        fetchHtml({ url: 'https://example.test/1', sessionKey: 's1', getClient: h.getClient, sleepFn: h.sleepFn }),
        /Non-HTML content-type/,
    );
    assert.equal(h.calls.length, 1);
});

test('does not return malformed HTML body or block page as valid data', async () => {
    const hBody = makeHarness(() => makeResponse(200, 'plain text not html'));
    await assert.rejects(
        fetchHtml({
            url: 'https://example.test/1',
            sessionKey: 's1',
            getClient: hBody.getClient,
            sleepFn: hBody.sleepFn,
            maxAttempts: 2,
        }),
        /Response did not contain HTML/,
    );
    assert.equal(hBody.calls.length, 2);

    const hTitle = makeHarness(() =>
        makeResponse(200, '<html><head><title>Unknown Error</title></head><body>x</body></html>'),
    );
    await assert.rejects(
        fetchHtml({
            url: 'https://example.test/1',
            sessionKey: 's1',
            getClient: hTitle.getClient,
            sleepFn: hTitle.sleepFn,
            maxAttempts: 2,
        }),
        /Blocked or error page/,
    );
    assert.equal(hTitle.calls.length, 2);
});

test('parseRetryAfterMs handles seconds and caps delay', () => {
    assert.equal(parseRetryAfterMs('3'), 3000);
    assert.equal(parseRetryAfterMs('60'), 10000);
    assert.equal(parseRetryAfterMs('not-a-date'), null);
    assert.equal(parseRetryAfterMs(null), null);
});
