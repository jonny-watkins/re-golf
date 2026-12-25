import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// AGENTS.md: every business rule in docs/rules-register.md has a server test that names its ID.
test('every rule in the rules register is named by a test, and tests name only rules that exist', () => {
  const ruleId = /\b(?:LIST|FEE|PAY|ORD|ACC|ADM)-\d{2}\b/g;
  const register = readFileSync(join('docs', 'rules-register.md'), 'utf8');
  const registered = [...register.matchAll(/^\| ((?:LIST|FEE|PAY|ORD|ACC|ADM)-\d{2}) \|/gm)].map(match => match[1]);
  assert.ok(registered.length >= 49, `expected the register's rules, found ${registered.length}`);
  assert.equal(new Set(registered).size, registered.length, 'a rule ID is used twice in the register');

  const named = new Set<string>();
  for (const file of readdirSync('tests').filter(
    name => name.endsWith('.test.ts') && name !== 'rules-register.test.ts',
  ))
    for (const match of readFileSync(join('tests', file), 'utf8').matchAll(ruleId)) named.add(match[0]);

  assert.deepEqual(
    registered.filter(id => !named.has(id)),
    [],
    'rules in the register that no test names',
  );
  assert.deepEqual(
    [...named].filter(id => !registered.includes(id)).sort(),
    [],
    'rule IDs named in tests that are not in the register',
  );
});
