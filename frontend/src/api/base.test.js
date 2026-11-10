import assert from 'node:assert/strict';
import test from 'node:test';

import { setAuthToken } from './authToken.js';
import { invalidateSharedRead, request, sharedRead } from './base.js';
import { ApiError } from './errors.js';

test('base request preserves bearer auth, JSON headers, and response parsing', async () => {
  const restore = installRequestGlobals(async (url, options) => {
    assert.equal(url, '/api/example');
    const headers = new Headers(options.headers);
    assert.equal(headers.get('Authorization'), 'Bearer test-token');
    assert.equal(headers.get('Content-Type'), 'application/json');
    assert.equal(headers.get('X-Codex-Client'), 'xuanwu-web');
    assert.equal(headers.get('X-Request-ID'), 'request-1');
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });

  try {
    setAuthToken('test-token');
    assert.deepEqual(await request('/api/example', {
      headers: { 'X-Request-ID': 'request-1' },
    }), { ok: true });
  } finally {
    restore();
  }
});

test('base request preserves error message and status semantics', async () => {
  const restore = installRequestGlobals(async () => new Response(
    JSON.stringify({ message: 'permission denied' }),
    { status: 403 },
  ));

  try {
    await assert.rejects(request('/api/forbidden'), (error) => {
      assert.ok(error instanceof Error);
      assert.ok(error instanceof ApiError);
      assert.equal(error.name, 'Error');
      assert.equal(error.message, 'permission denied');
      assert.equal(error.status, 403);
      return true;
    });
  } finally {
    restore();
  }
});

test('base request preserves empty 204 response semantics', async () => {
  const restore = installRequestGlobals(async () => new Response(null, { status: 204 }));
  try {
    assert.equal(await request('/api/no-content'), null);
  } finally {
    restore();
  }
});

test('base request shares one in-flight GET for identical URLs', async () => {
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const restore = installRequestGlobals(async () => {
    calls += 1;
    await gate;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  try {
    const first = request('/api/shared');
    const second = request('/api/shared');
    release();
    assert.deepEqual(await Promise.all([first, second]), [{ ok: true }, { ok: true }]);
    assert.equal(calls, 1);
  } finally {
    restore();
  }
});

test('shared reads reuse successful responses only within the same login, respect expiry and explicit refresh', async () => {
  let calls = 0;
  const path = '/api/test-shared-scope';
  const restore = installRequestGlobals(async () => Response.json(++calls));
  try {
    setAuthToken('first-user');
    assert.equal(await sharedRead(path, 30_000), 1);
    assert.equal(await sharedRead(path, 30_000), 1);
    setAuthToken('second-user');
    assert.equal(await sharedRead(path, 30_000), 2);
    assert.equal(await sharedRead(path, 0, { fresh: true }), 3);
    assert.equal(await sharedRead(path, 30_000), 4);
    invalidateSharedRead(path);
    assert.equal(await sharedRead(path, 30_000), 5);
  } finally {
    invalidateSharedRead(path);
    restore();
  }
});

test('a write during a shared read prevents a late stale response, failures can be retried', async () => {
  const path = '/api/test-shared-race';
  let release;
  let reads = 0;
  const restore = installRequestGlobals(async (_url, options) => {
    if (options.method === 'PATCH') return new Response(null, { status: 204 });
    reads++;
    if (reads === 1) return new Promise(resolve => { release = resolve; });
    if (reads === 3) return new Response('unavailable', { status: 503 });
    return Response.json(reads);
  });
  try {
    const pending = sharedRead(path, 30_000);
    assert.equal(pending, sharedRead(path, 30_000, { fresh: true }));
    await request(path, { method: 'PATCH' });
    assert.equal(await sharedRead(path, 30_000), 2);
    release(Response.json(1));
    assert.equal(await pending, 2);
    await assert.rejects(sharedRead(path, 30_000, { fresh: true }), { status: 503 });
    assert.equal(await sharedRead(path, 30_000), 4);
  } finally {
    invalidateSharedRead(path);
    restore();
  }
});

class MemoryStorage {
  constructor() {
    this.items = new Map();
  }

  getItem(key) {
    return this.items.has(key) ? this.items.get(key) : null;
  }

  setItem(key, value) {
    this.items.set(key, String(value));
  }

  removeItem(key) {
    this.items.delete(key);
  }
}

function installRequestGlobals(fetchImpl) {
  const previousDocument = globalThis.document;
  const previousFetch = globalThis.fetch;
  const previousStorage = globalThis.localStorage;
  globalThis.document = { cookie: '' };
  globalThis.fetch = fetchImpl;
  globalThis.localStorage = new MemoryStorage();

  return () => {
    restoreGlobal('document', previousDocument);
    restoreGlobal('fetch', previousFetch);
    restoreGlobal('localStorage', previousStorage);
  };
}

function restoreGlobal(key, value) {
  if (value === undefined) {
    delete globalThis[key];
    return;
  }
  globalThis[key] = value;
}
