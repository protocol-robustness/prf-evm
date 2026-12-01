import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUALIFICATION_FREEZE_ROOT } from './network-qualification-gate.mjs';

const DOMAIN = 'PRF_NETWORK_FOUNDATION_V1_FREEZE_V1\n';
const ROOT = /^sha256:[0-9a-f]{64}$/;
const SPEC_PATH = new URL('../docs/specs/PRF_NETWORK_FOUNDATION_V1.md', import.meta.url);
const MATRIX_PATH = new URL('../docs/specs/PRF_NETWORK_FOUNDATION_V1_MATRIX.json', import.meta.url);

function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new Error('freeze matrix contains a non-canonical JSON value');
}

export function computeNetworkFoundationFreezeRoot(specBytes, matrix) {
  if (!Buffer.isBuffer(specBytes) && typeof specBytes !== 'string') throw new Error('spec bytes are required');
  if (!matrix || typeof matrix !== 'object' || Array.isArray(matrix)) throw new Error('freeze matrix object is required');
  const { freezeRoot: _declaredRoot, ...matrixContents } = matrix;
  const specDigest = createHash('sha256').update(specBytes).digest('hex');
  const payload = `${DOMAIN}${specDigest}\n${canonicalJson(matrixContents)}`;
  return `sha256:${createHash('sha256').update(payload, 'utf8').digest('hex')}`;
}

export function verifyNetworkFoundationFreeze() {
  const specBytes = readFileSync(SPEC_PATH);
  const matrix = JSON.parse(readFileSync(MATRIX_PATH, 'utf8'));
  if (typeof matrix.freezeRoot !== 'string' || !ROOT.test(matrix.freezeRoot)) {
    throw new Error('freeze matrix must declare a lowercase sha256 freezeRoot');
  }
  if (matrix.freezeRoot !== QUALIFICATION_FREEZE_ROOT) {
    throw new Error('freeze matrix root differs from the root pinned by the qualification gate');
  }
  const computedRoot = computeNetworkFoundationFreezeRoot(specBytes, matrix);
  if (computedRoot !== matrix.freezeRoot) throw new Error('computed freeze root differs from the declared root');
  return {
    freezeRoot: computedRoot,
    specPath: 'docs/specs/PRF_NETWORK_FOUNDATION_V1.md',
    specSha256: createHash('sha256').update(specBytes).digest('hex'),
    matrixPath: 'docs/specs/PRF_NETWORK_FOUNDATION_V1_MATRIX.json',
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    console.log(JSON.stringify({ status: 'verified', ...verifyNetworkFoundationFreeze() }, null, 2));
  } catch (error) {
    console.error(`network foundation freeze verification failed: ${error.message}`);
    process.exitCode = 1;
  }
}
