#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { keccak256Hex } from './network-observer.mjs';

export async function relaySignedTransaction({ intent, rpcUrl, fetchImpl = fetch }) {
  if (intent?.schema !== 'prf/signed-transaction-relay-intent.v1') throw new Error('unsupported relay intent schema');
  if (!/^0x(?:[0-9a-f]{2})+$/i.test(intent.rawTransaction ?? '')) throw new Error('rawTransaction must be non-empty hex bytes');
  if (!/^(0|[1-9][0-9]*)$/.test(String(intent.expectedChainId))) throw new Error('expectedChainId must be a decimal integer string');
  if (!/^0x[0-9a-f]{64}$/i.test(intent.expectedTransactionHash ?? '')) throw new Error('expected transaction hash is required');
  const transactionHash = keccak256Hex(intent.rawTransaction);
  if (transactionHash.toLowerCase() !== intent.expectedTransactionHash.toLowerCase()) throw new Error('raw transaction hash differs from relay intent');
  let id = 0;
  const rpc = async (method, params) => {
    const requestId = ++id;
    const response = await fetchImpl(rpcUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`RPC HTTP ${response.status} for ${method}`);
    const payload = await response.json();
    if (payload?.jsonrpc !== '2.0' || payload.id !== requestId) throw new Error(`RPC ${method} failed: response version or ID does not match request`);
    if (payload.error) throw new Error(`RPC ${method} failed: ${payload.error.message ?? 'unknown error'}`);
    if (!Object.hasOwn(payload, 'result')) throw new Error(`RPC ${method} failed: invalid response`);
    return payload.result;
  };
  if (BigInt(await rpc('eth_chainId', [])) !== BigInt(intent.expectedChainId)) throw new Error('relay RPC chain ID mismatch');
  const receipt = await rpc('eth_getTransactionReceipt', [transactionHash]);
  if (receipt) return { status: 'already-mined', transactionHash, blockHash: receipt.blockHash, blockNumber: receipt.blockNumber };
  const pending = await rpc('eth_getTransactionByHash', [transactionHash]);
  if (pending) return { status: 'already-known', transactionHash };
  const returnedHash = await rpc('eth_sendRawTransaction', [intent.rawTransaction]);
  if (typeof returnedHash !== 'string' || returnedHash.toLowerCase() !== transactionHash.toLowerCase()) throw new Error('RPC returned a different transaction hash');
  return { status: 'submitted', transactionHash };
}

async function main() {
  const [intentPath] = process.argv.slice(2);
  if (!intentPath || !process.env.PRF_EVM_RPC_URL) throw new Error('usage: PRF_EVM_RPC_URL=... node scripts/signed-transaction-relay.mjs <signed-intent.json>');
  const intent = JSON.parse(await readFile(intentPath, 'utf8'));
  const result = await relaySignedTransaction({ intent, rpcUrl: process.env.PRF_EVM_RPC_URL });
  console.log(JSON.stringify(result));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
