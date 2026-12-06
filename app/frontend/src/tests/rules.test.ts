/**
 * Firestore Security Rules (Issue #84, ADR-0024).
 *
 * Browsers no longer read Firestore: the realtime service streams the canvas to them. The rules
 * therefore deny every client read and write; only server-side identities (IAM) reach the database.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Firestore Security Rules Policy (Issue #84, ADR-0024)', () => {
  const directPath = resolve(process.cwd(), 'infra/serverless/firestore.rules');
  const relPath = resolve(process.cwd(), '../../infra/serverless/firestore.rules');
  const rulesPath = existsSync(directPath) ? directPath : relPath;
  const content = existsSync(rulesPath) ? readFileSync(rulesPath, 'utf8') : '';
  // Comments removed, so only the rules themselves are checked.
  const rules = content.replace(/\/\/.*$/gm, '');

  it('rules file exists in the repository', () => {
    assert.equal(existsSync(rulesPath), true, `Rules file should exist at ${rulesPath}`);
    assert.match(rules, /rules_version = '2'/);
  });

  it('denies every client read and write on every document', () => {
    assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  });

  it('grants nothing anywhere: no rule allows a read or a write', () => {
    const allows = rules.match(/allow [^;]+;/g) ?? [];
    assert.deepEqual(allows, ['allow read, write: if false;']);
  });
});
