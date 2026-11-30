#!/usr/bin/env node

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const json = (response, status, body) => {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(`${JSON.stringify(body)}\n`);
};

export function createObserverHandler({ statePath, readState = readFile }) {
  return async (request, response) => {
    try {
      if (request.method !== 'GET') return json(response, 405, { error: 'method-not-allowed' });
      const url = new URL(request.url, 'http://localhost');
      const state = JSON.parse(await readState(statePath, 'utf8'));
      if (state.schema !== 'prf/network-observer-state.v1' || !Number.isSafeInteger(state.cursor?.number) || !Array.isArray(state.logs)) {
        return json(response, 503, { error: 'observer-state-invalid' });
      }
      if (url.pathname === '/health') {
        return json(response, 200, { status: 'ok', cursor: state.cursor, claim: 'finalized log collection only; PRF replay not established' });
      }
      if (url.pathname === '/head') {
        return json(response, 200, {
          schema: 'prf/evm-observed-head.v1', chainId: state.chainId,
          genesisBlockHash: state.genesisBlockHash, cursor: state.cursor,
          logCount: state.logs.length,
          completeness: state.lastSync?.completeness ?? 'bootstrap anchor only',
          acceptance: 'not-established',
        });
      }
      if (url.pathname === '/events') {
        const fromText = url.searchParams.get('fromBlock');
        const toText = url.searchParams.get('toBlock');
        if (!fromText || !toText || !/^(0|[1-9][0-9]*)$/.test(fromText) || !/^(0|[1-9][0-9]*)$/.test(toText)) {
          return json(response, 400, { error: 'valid-fromBlock-and-toBlock-required' });
        }
        const fromBlock = Number(fromText);
        const toBlock = Number(toText);
        if (!Number.isSafeInteger(fromBlock) || !Number.isSafeInteger(toBlock) || fromBlock > toBlock) {
          return json(response, 400, { error: 'invalid-block-range' });
        }
        if (toBlock > state.cursor.number) return json(response, 416, { error: 'range-exceeds-finalized-cursor', cursor: state.cursor });
        const logs = state.logs.filter((log) => {
          const block = Number(BigInt(log.blockNumber));
          return block >= fromBlock && block <= toBlock;
        });
        return json(response, 200, {
          schema: 'prf/evm-observed-event-range.v1', chainId: state.chainId,
          fromBlock, toBlock, cursor: state.cursor, logs,
          completeness: state.lastSync?.completeness ?? 'unknown', acceptance: 'not-established',
        });
      }
      return json(response, 404, { error: 'not-found' });
    } catch (error) {
      return json(response, error.code === 'ENOENT' ? 503 : 500, { error: error.code === 'ENOENT' ? 'observer-state-unavailable' : 'observer-state-read-failed' });
    }
  };
}

export function createObserverApi({ statePath, host = '127.0.0.1', port = 8787, readState = readFile }) {
  const server = createServer(createObserverHandler({ statePath, readState }));
  return {
    server,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve(server.address()));
    }),
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function main() {
  const [statePath, portText = '8787', host = '127.0.0.1'] = process.argv.slice(2);
  if (!statePath || !/^[0-9]{1,5}$/.test(portText) || Number(portText) > 65535) {
    throw new Error('usage: node scripts/network-observer-api.mjs <state.json> [port=8787] [host=127.0.0.1]');
  }
  const api = createObserverApi({ statePath, port: Number(portText), host });
  const address = await api.listen();
  console.log(`read-only observer API listening at http://${address.address}:${address.port}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
