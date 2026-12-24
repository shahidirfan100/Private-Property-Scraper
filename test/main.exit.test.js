import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('fatal input error exits promptly with non-zero code (no finally exit-0 mask, no hang)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-exit-test-'));
    try {
        const kvDir = path.join(tmp, 'key_value_stores', 'default');
        fs.mkdirSync(kvDir, { recursive: true });
        fs.writeFileSync(path.join(kvDir, 'INPUT.json'), JSON.stringify({ startUrls: ['not-a-valid-url'] }));

        const t0 = Date.now();
        const r = spawnSync(process.execPath, ['src/main.js'], {
            encoding: 'utf8',
            timeout: 30000,
            env: { ...process.env, CRAWLEE_STORAGE_DIR: tmp },
        });
        const elapsedMs = Date.now() - t0;

        assert.equal(r.error, undefined, `process timed out or errored: ${r.error?.message || ''}`);
        assert.equal(r.status, 1);
        assert.ok(elapsedMs < 25000, `exit took too long: ${elapsedMs}ms`);
        assert.match(`${r.stdout || ''}${r.stderr || ''}`, /Run failed: No valid start URLs provided/);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
