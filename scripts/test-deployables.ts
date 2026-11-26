#!/usr/bin/env ts-node
/**
 * Export tests (round-trip + determinism + adversarial integrity).
 *
 * Usage:
 *   pnpm deployables:test
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { exportDeployables } from './_lib/deployables/export';
import { validateDeployables, readManifest } from './_lib/deployables/validate';
import { loadAllowlist } from './_lib/deployables/allowlist';
import { ConfigError } from './_lib/deployables/errors';
import { normalizeForgeSourcePath } from './_lib/deployables/forge-artifact';
import { sha256HexOfBuffer } from './_lib/hash';
import { validateImplementationDispositions } from './_lib/deployables/dispositions';
import { assertOnlyCurrentBundle } from './_lib/deployables/archive';

const OUT_DIR = path.resolve(process.cwd(), 'out');
const ALLOWLIST = loadAllowlist();

let passed = 0;
let failed = 0;
const failures: string[] = [];

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    failures.push(name);
    console.log(`  ✗ ${name}`);
    console.log(`      ${e instanceof Error ? e.message : String(e)}`);
  }
}

function tmpdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'prf-deployables-'));
}

function expectThrows(fn: () => void, code: string): void {
  try {
    fn();
    throw new Error(`expected ConfigError '${code}' but no error thrown`);
  } catch (e) {
    if (e instanceof ConfigError && e.code === code) return;
    throw new Error(`expected ConfigError '${code}' but got: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function main(): void {
  if (!fs.existsSync(path.join(OUT_DIR, 'PrfStatementAdmission.sol', 'PrfStatementAdmission.json'))) {
    console.error('Foundry build output not found. Run `forge build` first.');
    process.exit(2);
  }

  const expectedCount = ALLOWLIST.entries.length;

  test('normalizes project-local absolute Foundry source paths', () => {
    const absolute = path.join(process.cwd(), 'src', 'core', 'PrfStatementAdmission.sol');
    const normalized = normalizeForgeSourcePath(absolute, process.cwd());
    if (normalized !== 'src/core/PrfStatementAdmission.sol') {
      throw new Error(`expected project-relative source path, got '${normalized}'`);
    }
    if (normalizeForgeSourcePath('src\\core\\PrfStatementAdmission.sol', process.cwd()) !== 'src/core/PrfStatementAdmission.sol') {
      throw new Error('relative source path separators were not normalized');
    }
  });

  test('does not normalize source paths outside the project root', () => {
    const external = path.resolve(process.cwd(), '..', 'external', 'Contract.sol');
    if (normalizeForgeSourcePath(external, process.cwd()) !== external) {
      throw new Error('external absolute source path was incorrectly accepted as project-local');
    }
  });

  test('exports all allow-listed artifacts', () => {
    const dir = tmpdir();
    const r = exportDeployables({ exportDir: dir });
    expectNotThrows(() => validateDeployables({ exportDir: dir }));
    if (Object.keys(r.manifest.artifacts).length !== expectedCount) {
      throw new Error(`expected ${expectedCount} artifacts, got ${Object.keys(r.manifest.artifacts).length}`);
    }
    // duplicate artifact identity guard is enforced by allow-list loader
    const names = new Set(ALLOWLIST.entries.map((e) => e.artifactName));
    if (names.size !== expectedCount) throw new Error('duplicate artifact identities present');
  });

  test('re-export is deterministic (identical bundle root + file hashes)', () => {
    const a = tmpdir();
    const b = tmpdir();
    const ra = exportDeployables({ exportDir: a });
    const rb = exportDeployables({ exportDir: b });
    if (ra.manifest.bundleRoot !== rb.manifest.bundleRoot) {
      throw new Error(`bundleRoot differs: ${ra.manifest.bundleRoot} vs ${rb.manifest.bundleRoot}`);
    }
    for (const name of Object.keys(ra.manifest.artifacts)) {
      const fa = sha256HexOfBuffer(fs.readFileSync(path.join(a, 'artifacts', `${name}.json`)));
      const fb = sha256HexOfBuffer(fs.readFileSync(path.join(b, 'artifacts', `${name}.json`)));
      if (fa !== fb) throw new Error(`artifact '${name}' file differs between runs`);
    }
    if (ra.manifest.source.commit !== rb.manifest.source.commit) {
      throw new Error('source commit differs between runs (unexpected)');
    }
  });

  test('source/build provenance is recorded', () => {
    const dir = tmpdir();
    exportDeployables({ exportDir: dir });
    const m = readManifest(dir);
    if (!m.source.repository || !m.source.commit || m.source.commit === 'unknown-local') {
      throw new Error('source provenance absent');
    }
    if (!m.build.compiler.version || m.build.compiler.version === 'unknown') {
      throw new Error('compiler provenance absent');
    }
  });

  test('retired V1 Shortfall implementations cannot re-enter the deployable allow-list', () => {
    const withRetired = {
      ...ALLOWLIST,
      entries: [...ALLOWLIST.entries, {
        artifactName: 'OnchainShortfallReserveV1',
        contractName: 'OnchainShortfallReserveV1',
        sourcePath: 'src/applications/shortfall/OnchainShortfallReserveV1.sol',
        scopeHint: 'prf' as const,
        category: 'application' as const,
      }],
    };
    expectThrows(() => validateImplementationDispositions(withRetired), 'RETIRED_IMPLEMENTATION_ALLOWLISTED');
  });

  test('V1 allocator remains an experimental standalone deployable', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config/implementation-dispositions.json'), 'utf8')) as {
      implementations: Array<{ contractName: string; status: string; deployable: boolean; deploymentScope: string }>;
    };
    const allocator = manifest.implementations.find((item) => item.contractName === 'ProductionProRataAllocatorV1');
    if (!allocator || allocator.status !== 'experimental' || !allocator.deployable || allocator.deploymentScope !== 'standalone-pro-rata-only') {
      throw new Error('ProductionProRataAllocatorV1 must remain experimental and standalone-deployable');
    }
  });

  test('support documentation must match machine-readable implementation dispositions', () => {
    const dir = tmpdir();
    const doc = path.join(dir, 'support.md');
    fs.writeFileSync(doc, fs.readFileSync(path.join(process.cwd(), 'docs/pro-rata-v1-v2-architecture.md'), 'utf8').replace('OnchainShortfallReserveV1 | retired', 'OnchainShortfallReserveV1 | supported'));
    expectThrows(() => validateImplementationDispositions(ALLOWLIST, undefined, doc), 'DISPOSITION_DOC_MISMATCH');
  });

  test('documented deployable inventory cannot diverge from the allow-list', () => {
    const dir = tmpdir();
    const doc = path.join(dir, 'inventory.md');
    fs.writeFileSync(doc, fs.readFileSync(path.join(process.cwd(), 'docs/deployables-export.md'), 'utf8').replace('| OnchainShortfallReserveV2 |', '| OnchainShortfallReserveV1 |'));
    expectThrows(() => validateImplementationDispositions(ALLOWLIST, undefined, undefined, doc), 'DEPLOYABLE_DOC_INVENTORY_MISMATCH');
  });

  test('distribution directory rejects stale bundle archives', () => {
    const dir = tmpdir();
    fs.writeFileSync(path.join(dir, 'current.tgz'), 'current');
    fs.writeFileSync(path.join(dir, 'retired.tgz'), 'old');
    expectThrows(() => assertOnlyCurrentBundle(dir, 'current.tgz'), 'STALE_BUNDLE_ARCHIVE_PRESENT');
    fs.rmSync(path.join(dir, 'retired.tgz'));
    assertOnlyCurrentBundle(dir, 'current.tgz');
  });

  test('every allow-listed artifact has non-empty bytecode', () => {
    const dir = tmpdir();
    const r = exportDeployables({ exportDir: dir });
    for (const entry of ALLOWLIST.entries) {
      const rec = r.manifest.artifacts[entry.artifactName]!;
      const art = JSON.parse(fs.readFileSync(path.join(dir, rec.artifactFile), 'utf8'));
      if (!art.bytecode || art.bytecode.length === 0 || !art.deployedBytecode || art.deployedBytecode.length === 0) {
        throw new Error(`bytecode empty for ${entry.artifactName}`);
      }
    }
  });

  test('tampered artifact file fails validation', () => {
    const dir = tmpdir();
    exportDeployables({ exportDir: dir });
    const name = ALLOWLIST.entries[0]!.artifactName;
    const file = path.join(dir, 'artifacts', `${name}.json`);
    const buf = fs.readFileSync(file);
    buf[0] = buf[0] === 0x7b ? 0x7c : 0x7b;
    fs.writeFileSync(file, buf);
    expectThrows(() => validateDeployables({ exportDir: dir }), 'ARTIFACT_FILE_HASH_MISMATCH');
  });

  test('manifest hash tamper fails bundle root validation', () => {
    const dir = tmpdir();
    const r = exportDeployables({ exportDir: dir });
    const m = readManifest(dir);
    // flip a byte in the manifest but leave bundleRoot stale
    const p = path.join(dir, 'manifest.json');
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    raw.artifacts[ALLOWLIST.entries[0]!.artifactName] = { ...raw.artifacts[ALLOWLIST.entries[0]!.artifactName], abiSha256: '0'.repeat(64) };
    fs.writeFileSync(p, JSON.stringify(raw));
    expectThrows(() => validateDeployables({ exportDir: dir }), 'BUNDLE_ROOT_MISMATCH');
    void r;
  });

  test('extra non-allow-listed artifact file is rejected (non-deployable exclusion)', () => {
    const dir = tmpdir();
    exportDeployables({ exportDir: dir });
    fs.writeFileSync(path.join(dir, 'artifacts', 'IPrfProofVerifier.json'), '{}');
    expectThrows(() => validateDeployables({ exportDir: dir }), 'NON_DEPLOYABLE_EXPORTED');
  });

  test('removing an allow-listed artifact file is rejected', () => {
    const dir = tmpdir();
    exportDeployables({ exportDir: dir });
    const name = ALLOWLIST.entries[0]!.artifactName;
    fs.rmSync(path.join(dir, 'artifacts', `${name}.json`));
    expectThrows(() => validateDeployables({ exportDir: dir }), 'ALLOWLISTED_FILE_MISSING');
  });

  console.log('');
  console.log(`Deployables tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log(`Failures: ${failures.join(', ')}`);
    process.exit(1);
  }
}

function expectNotThrows(fn: () => void): void {
  fn();
}

main();
