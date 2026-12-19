import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

describe('MCP Client Opaque Owner Facade & CLI', () => {
  it('exposes only the 3 Owner-facing tools with zero internal tier terminology', () => {
    const src = readFileSync(join(process.cwd(), 'src/index.ts'), 'utf8');
    expect(src).toContain("'contact_owner'");
    expect(src).toContain("'check_owner_reply'");
    expect(src).toContain("'cancel_owner_request'");
    expect(src).not.toContain('hq_agent');
    expect(src).not.toContain('vetted_contractor');
    expect(src).not.toContain('policy_envelope');
  });

  it('supports --version and --help flags cleanly', () => {
    const tsxCli = require.resolve('tsx/cli');
    const entry = join(process.cwd(), 'src', 'index.ts');

    const versionOut = execFileSync(process.execPath, [tsxCli, entry, '--version'], {
      encoding: 'utf8',
    });
    expect(versionOut).toContain('true-autonomy-mcp');

    const helpOut = execFileSync(process.execPath, [tsxCli, entry, '--help'], {
      encoding: 'utf8',
    });
    expect(helpOut).toContain('TRUE_AUTONOMY_API_KEY');
    expect(helpOut).toContain('--test');
  });
});
