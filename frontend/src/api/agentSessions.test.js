import assert from 'node:assert/strict';
import test from 'node:test';
import { agentSessionsApi } from './agentSessions.js';

test('external sessions use desktop routes, encode opaque IDs and submit only text and retry ID', async () => {
  const previous = globalThis.fetch, requests = [];
  globalThis.fetch = async (url, options) => { requests.push({ url, ...options }); return new Response('{}'); };
  try {
    const id='codex:session/opaque', controller=new AbortController();
    await agentSessionsApi.get(id,{signal:controller.signal});
    await agentSessionsApi.send(id,{text:'继续',client_message_id:'web-test-message',cwd:'/must-not-send',arguments:['unsafe']},{signal:controller.signal});
    await agentSessionsApi.seen(id,'2026-11-08T10:00:00Z');
    assert.equal(requests[0].url,`/api/agent-sessions/${encodeURIComponent(id)}`);
    assert.equal(requests[0].signal,controller.signal);
    assert.equal(requests[1].url,`${requests[0].url}/messages`);
    assert.deepEqual(JSON.parse(requests[1].body),{text:'继续',client_message_id:'web-test-message'});
    assert.equal(requests[1].signal,controller.signal);
    assert.equal(requests[2].url,`${requests[0].url}/seen`);
    assert.deepEqual(JSON.parse(requests[2].body),{expected_updated_at:'2026-11-08T10:00:00Z'});
    assert.ok(requests.every(item=>!item.url.startsWith('/api/app/')));
  } finally { globalThis.fetch=previous; }
});
