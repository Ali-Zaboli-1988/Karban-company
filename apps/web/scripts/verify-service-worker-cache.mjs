import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
const listeners = new Map();
const cachedEntries = new Map();
const deletedCaches = [];
const cacheName = 'karban-public-v2';

const self = {
  location: { origin: 'https://karban.example' },
  clients: { claim: async () => undefined },
  skipWaiting: async () => undefined,
  addEventListener: (name, callback) => listeners.set(name, callback),
};

const caches = {
  open: async (name) => ({
    addAll: async (urls) => cachedEntries.set(name, [...urls]),
    put: async (request) => {
      const entries = cachedEntries.get(name) ?? [];
      entries.push(request.url);
      cachedEntries.set(name, entries);
    },
  }),
  keys: async () => ['karban-public-v1', cacheName],
  delete: async (name) => {
    deletedCaches.push(name);
    return true;
  },
  match: async () => undefined,
};

const context = {
  self,
  caches,
  URL,
  Promise,
  Response,
  fetch: async () => new Response('ok', { status: 200 }),
};

vm.runInNewContext(source, context, { filename: 'sw.js' });

let pending;
listeners.get('install')({ waitUntil: (promise) => { pending = promise; } });
await pending;
assert.deepEqual(cachedEntries.get(cacheName), ['/', '/icon.svg']);

pending = undefined;
listeners.get('activate')({ waitUntil: (promise) => { pending = promise; } });
await pending;
assert.deepEqual(deletedCaches, ['karban-public-v1']);

async function navigate(pathname) {
  let response;
  listeners.get('fetch')({
    request: {
      url: `https://karban.example${pathname}`,
      method: 'GET',
      mode: 'navigate',
    },
    respondWith: (promise) => { response = promise; },
  });
  assert.ok(response, `Expected navigation handler for ${pathname}`);
  await response;
}

await navigate('/jobs');
assert.deepEqual(cachedEntries.get(cacheName), ['/', '/icon.svg']);

await navigate('/');
assert.deepEqual(cachedEntries.get(cacheName), ['/', '/icon.svg', 'https://karban.example/']);

process.stdout.write('Service Worker cache policy verified: nonce-bearing /jobs HTML is not cached and v1 cache is purged.\n');
