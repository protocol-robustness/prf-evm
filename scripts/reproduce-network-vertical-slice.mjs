#!/usr/bin/env node

import { spawnSync } from 'node:child_process';

const command = ['test', '--match-path', 'test/PrfNetworkVerticalSlice.t.sol', '-vvvv'];
const rootPattern = /emit SyntheticVerticalSliceRoots\(\s*definitionRoot: (0x[0-9a-fA-F]{64}),\s*operationId: (0x[0-9a-fA-F]{64}),\s*dispositionRoot: (0x[0-9a-fA-F]{64}),\s*allocationRoot: (0x[0-9a-fA-F]{64}),\s*checkpointRoot: (0x[0-9a-fA-F]{64})\s*\)/;

function runIsolatedSlice(label) {
  const result = spawnSync('forge', command, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`${label}: could not start Forge: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${label}: Forge vertical slice failed (exit ${result.status})\n${result.stderr}\n${result.stdout}`);
  const output = `${result.stdout}\n${result.stderr}`;
  const match = output.match(rootPattern);
  if (!match) throw new Error(`${label}: Forge output did not contain the synthetic vertical-slice root event`);
  const [, definitionRoot, operationId, dispositionRoot, allocationRoot, checkpointRoot] = match;
  return { label, definitionRoot, operationId, dispositionRoot, allocationRoot, checkpointRoot };
}

const runs = [runIsolatedSlice('forge-process-a'), runIsolatedSlice('forge-process-b')];
const fields = ['definitionRoot', 'operationId', 'dispositionRoot', 'allocationRoot', 'checkpointRoot'];
for (const field of fields) {
  if (runs[0][field] !== runs[1][field]) throw new Error(`isolated Forge runs disagree on ${field}`);
}

process.stdout.write(`${JSON.stringify({
  schema: 'prf/network-vertical-slice-process-reproduction.v1',
  runs,
  matchedRoots: fields,
  limitation: 'two separate local Forge EVM executions; not independent network nodes or researcher ratification',
}, null, 2)}\n`);
