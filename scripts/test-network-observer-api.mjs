import test from 'node:test';
import assert from 'node:assert/strict';
import { createObserverHandler } from './network-observer-api.mjs';

const state = {
  schema: 'prf/network-observer-state.v1', chainId: '84532', genesisBlockHash: `0x${'1'.repeat(64)}`,
  cursor: { number: 10, hash: `0x${'a'.repeat(64)}` },
  lastSync: { completeness: 'rpc-asserted; independent witness reconstruction required' },
  logs: [{ blockNumber: '0xa', logIndex: '0x0', data: '0x' }],
};

async function invoke(handler, method, url) {
  const result = { status: null, headers: null, body: null };
  const response = {
    writeHead(status, headers) { result.status = status; result.headers = headers; },
    end(body) { result.body = body; },
  };
  await handler({ method, url }, response);
  return { ...result, json: JSON.parse(result.body) };
}

test('observer read API serves explicitly unaccepted head and bounded event ranges', async () => {
  const handler = createObserverHandler({ statePath: 'state.json', readState: async () => JSON.stringify(state) });
  const head = await invoke(handler, 'GET', '/head');
  assert.equal(head.json.acceptance, 'not-established');
  assert.match(head.json.completeness, /rpc-asserted/);
  const range = await invoke(handler, 'GET', '/events?fromBlock=10&toBlock=10');
  assert.equal(range.json.logs.length, 1);
  assert.equal(range.json.acceptance, 'not-established');
  assert.equal((await invoke(handler, 'GET', '/events?fromBlock=10&toBlock=11')).status, 416);
  assert.equal((await invoke(handler, 'GET', '/events?fromBlock=ten&toBlock=10')).status, 400);
  assert.equal((await invoke(handler, 'POST', '/events?fromBlock=10&toBlock=10')).status, 405);
});

test('observer read API fails closed when persisted state is absent', async () => {
  const handler = createObserverHandler({ statePath: 'missing.json', readState: async () => { const error = new Error('missing'); error.code = 'ENOENT'; throw error; } });
  assert.equal((await invoke(handler, 'GET', '/head')).status, 503);
});
