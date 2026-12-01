import * as fs from 'fs';
import * as path from 'path';
import { ConfigError } from './errors';
import type { Allowlist } from './types';

const DISPOSITION_PATH = path.resolve(process.cwd(), 'config', 'implementation-dispositions.json');
const SUPPORT_DOC_PATH = path.resolve(process.cwd(), 'docs', 'pro-rata-v1-v2-architecture.md');
const INVENTORY_DOC_PATH = path.resolve(process.cwd(), 'docs', 'deployables-export.md');
const START = '<!-- implementation-disposition:start -->';
const END = '<!-- implementation-disposition:end -->';
const INVENTORY_START = '## Deployable-contract inventory and allow-list';
const INVENTORY_END = '**Excluded (non-deployable):**';

interface ImplementationDisposition {
  contractName: string;
  sourcePath: string;
  status: 'retired' | 'experimental' | 'supported';
  deployable: boolean;
  deploymentScope: string;
  reason: string;
}

interface DispositionManifest {
  schemaVersion: number;
  implementations: ImplementationDisposition[];
}

export function validateImplementationDispositions(
  allowlist: Allowlist,
  dispositionPath: string = DISPOSITION_PATH,
  supportDocPath: string = SUPPORT_DOC_PATH,
  inventoryDocPath: string = INVENTORY_DOC_PATH,
): void {
  let manifest: DispositionManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(dispositionPath, 'utf8')) as DispositionManifest;
  } catch (e) {
    throw new ConfigError('DISPOSITION_MANIFEST_UNREADABLE', `Cannot read implementation dispositions at ${dispositionPath}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.implementations)) {
    throw new ConfigError('DISPOSITION_MANIFEST_SCHEMA', 'Implementation disposition manifest requires schemaVersion 1 and implementations[]');
  }

  const names = new Set<string>();
  const entries = new Map(allowlist.entries.map((entry) => [entry.contractName, entry]));
  for (const item of manifest.implementations) {
    if (!item || typeof item.contractName !== 'string' || typeof item.sourcePath !== 'string'
      || !['retired', 'experimental', 'supported'].includes(item.status)
      || typeof item.deployable !== 'boolean' || typeof item.deploymentScope !== 'string'
      || typeof item.reason !== 'string' || item.reason.length === 0) {
      throw new ConfigError('DISPOSITION_MANIFEST_SCHEMA', 'Each implementation disposition requires contractName, sourcePath, status, deployable, deploymentScope, and reason');
    }
    if (names.has(item.contractName)) {
      throw new ConfigError('DISPOSITION_DUPLICATE', `Duplicate implementation disposition '${item.contractName}'`);
    }
    names.add(item.contractName);

    const allowlisted = entries.get(item.contractName);
    if (item.status === 'retired' && (item.deployable || allowlisted)) {
      throw new ConfigError('RETIRED_IMPLEMENTATION_ALLOWLISTED', `Retired implementation '${item.contractName}' must not be deployable or present in the deployable allow-list`);
    }
    if (item.status !== 'retired' && item.deployable !== Boolean(allowlisted)) {
      throw new ConfigError('DISPOSITION_ALLOWLIST_MISMATCH', `Disposition for '${item.contractName}' says deployable=${item.deployable}, but allow-list presence is ${Boolean(allowlisted)}`);
    }
    if (allowlisted && allowlisted.sourcePath !== item.sourcePath) {
      throw new ConfigError('DISPOSITION_SOURCE_MISMATCH', `Disposition sourcePath for '${item.contractName}' does not match deployable allow-list`);
    }
  }

  const doc = fs.readFileSync(supportDocPath, 'utf8');
  const start = doc.indexOf(START);
  const end = doc.indexOf(END);
  if (start < 0 || end <= start) {
    throw new ConfigError('DISPOSITION_DOC_BLOCK_MISSING', `Support documentation must contain the disposition block in ${supportDocPath}`);
  }
  const actual = doc.slice(start + START.length, end).trim();
  const expected = dispositionTable(manifest.implementations);
  if (actual !== expected) {
    throw new ConfigError('DISPOSITION_DOC_MISMATCH', 'Documented implementation support table does not match config/implementation-dispositions.json');
  }

  const inventoryDoc = fs.readFileSync(inventoryDocPath, 'utf8');
  const inventoryStart = inventoryDoc.indexOf(INVENTORY_START);
  const inventoryEnd = inventoryDoc.indexOf(INVENTORY_END);
  if (inventoryStart < 0 || inventoryEnd <= inventoryStart) {
    throw new ConfigError('DEPLOYABLE_DOC_INVENTORY_MISSING', `Deployable inventory table is missing from ${inventoryDocPath}`);
  }
  const inventory = inventoryDoc.slice(inventoryStart + INVENTORY_START.length, inventoryEnd);
  const documentedNames = inventory.split('\n')
    .filter((line) => line.startsWith('|'))
    .map((line) => line.split('|')[1]?.trim() ?? '')
    .filter((name) => name !== '' && name !== 'Artifact' && !/^[-:]+$/.test(name));
  const allowedNames = allowlist.entries.map((entry) => entry.artifactName).sort();
  if (documentedNames.length !== allowedNames.length
    || [...documentedNames].sort().some((name, index) => name !== allowedNames[index])) {
    throw new ConfigError('DEPLOYABLE_DOC_INVENTORY_MISMATCH', 'Documented deployable artifact inventory does not match config/deployable-allowlist.json');
  }
}

function dispositionTable(implementations: ImplementationDisposition[]): string {
  const rows = [...implementations].sort((a, b) => a.contractName < b.contractName ? -1 : a.contractName > b.contractName ? 1 : 0);
  return [
    '| Implementation | Status | Deployable | Scope |',
    '|---|---|---:|---|',
    ...rows.map((item) => `| ${item.contractName} | ${item.status} | ${item.deployable ? 'yes' : 'no'} | ${item.deploymentScope} |`),
  ].join('\n');
}
