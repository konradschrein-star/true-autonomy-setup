import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

describe('SCS Obsidian/Gallery Brand & Anti-Slop Audit', () => {
  const files = collectSourceFiles(join(process.cwd(), 'src'));

  it('contains zero banned purple/indigo/violet/fuchsia or dark-zinc boilerplate tokens', () => {
    const banned =
      /(indigo-|purple-|violet-|fuchsia-|#6366f1|#8b5cf6|#a855f7|#4f46e5|#818cf8|bg-zinc-950|bg-zinc-900|border-zinc-800)/i;

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content, `Banned color token in ${file}`).not.toMatch(banned);
    }
  });

  it('contains zero em dashes, en dashes, or emojis in rendered UI source', () => {
    const dashOrEmoji = /[\u2013\u2014\u{1F300}-\u{1FAFF}]/u;
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content, `Banned em/en dash or emoji in ${file}`).not.toMatch(dashOrEmoji);
    }
  });
});
