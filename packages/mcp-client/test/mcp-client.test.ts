import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('MCP Client Opaque Owner Facade', () => {
  it('exposes only the 3 Owner-facing tools with zero internal tier terminology', () => {
    const src = readFileSync(join(process.cwd(), 'src/index.ts'), 'utf8');
    expect(src).toContain("'contact_owner'");
    expect(src).toContain("'check_owner_reply'");
    expect(src).toContain("'cancel_owner_request'");
    expect(src).not.toContain('hq_agent');
    expect(src).not.toContain('vetted_contractor');
    expect(src).not.toContain('policy_envelope');
  });
});
