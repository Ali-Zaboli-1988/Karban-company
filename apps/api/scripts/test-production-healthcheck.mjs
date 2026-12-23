import assert from 'node:assert/strict';
import { checkProductionHealth } from './production-healthcheck.mjs';

const calls = [];
const healthyFetch = async (url, options) => {
  calls.push({ url, options });
  return new Response(JSON.stringify({ status: url.endsWith('/ready') ? 'ready' : 'operational' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};

const result = await checkProductionHealth({ baseUrl: 'https://status.example.test', fetchImpl: healthyFetch });
assert.deepEqual(result, { status: 'healthy', checkedEndpoints: 2 });
assert.equal(calls.length, 2);
assert.ok(calls[0].url.endsWith('/api/v1/health/ready'));
assert.ok(calls[1].url.endsWith('/api/v1/health/status'));
assert.equal(calls[0].options.redirect, 'error');

await assert.rejects(
  checkProductionHealth({ baseUrl: 'http://status.example.test', fetchImpl: healthyFetch }),
  /require HTTPS/,
);
await assert.rejects(
  checkProductionHealth({ baseUrl: 'https://user:pass@example.test', fetchImpl: healthyFetch }),
  /must not contain credentials/,
);
await assert.rejects(
  checkProductionHealth({ baseUrl: 'https://example.test/path', fetchImpl: healthyFetch }),
  /must not contain credentials/,
);
await assert.rejects(
  checkProductionHealth({ baseUrl: 'http://127.0.0.1:3000', fetchImpl: async () => new Response('{"status":"degraded"}', { status: 200 }) }),
  /unexpected health status/,
);
await assert.rejects(
  checkProductionHealth({ baseUrl: 'https://example.test', timeoutMs: 31_000, fetchImpl: healthyFetch }),
  /between 100 and 30000/,
);
await assert.rejects(
  checkProductionHealth({ baseUrl: 'https://example.test', fetchImpl: async () => new Response('unavailable', { status: 503 }) }),
  /returned HTTP 503/,
);
await assert.rejects(
  checkProductionHealth({ baseUrl: 'https://example.test', fetchImpl: async () => new Response('not-json', { status: 200 }) }),
  /invalid JSON/,
);
await assert.rejects(
  checkProductionHealth({ baseUrl: 'https://example.test', fetchImpl: async () => { throw new Error('connection refused'); } }),
  /network error/,
);

process.stdout.write('Production health-check tests passed.\n');
