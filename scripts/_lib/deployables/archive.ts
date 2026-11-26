import * as fs from 'fs';
import * as path from 'path';
import { ConfigError } from './errors';

/** Keep the distribution directory to a single current bundle. Historical
 * releases belong in evidence, where they cannot be mistaken for the output. */
export function assertOnlyCurrentBundle(outDir: string, currentFilename: string): void {
  if (!fs.existsSync(outDir)) return;
  const stale = fs.readdirSync(outDir)
    .filter((name) => name.endsWith('.tgz') && name !== currentFilename)
    .sort();
  if (stale.length > 0) {
    throw new ConfigError(
      'STALE_BUNDLE_ARCHIVE_PRESENT',
      `Refusing to package while non-current bundles remain in ${path.resolve(outDir)}: ${stale.join(', ')}`,
    );
  }
}
