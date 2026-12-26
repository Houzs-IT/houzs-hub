// When a release may skip the checks (scripts/ci-already-passed.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { alreadyPassed } from '../../scripts/ci-already-passed.mjs';

const run = (over = {}) => ({ id: 7, path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: 'success', ...over });
const ask = (pulls, tree = 'same') => alreadyPassed({ tree, workflow: 'ci.yml', pulls });

test('a pass on the same files counts', () => assert.equal(ask([{ tree: 'same', runs: [run()] }]), 7));

test('anything else runs the checks', () => {
  const no = [
    [], [{ tree: 'other', runs: [run()] }], [{ tree: 'same', runs: [] }],
    ...[{ conclusion: 'failure' }, { conclusion: 'cancelled' }, { status: 'in_progress', conclusion: null }, { event: 'workflow_dispatch' }, { path: '.github/workflows/deploy.yml' }]
      .map((over) => [{ tree: 'same', runs: [run(over)] }]),
    [{ tree: 'same', runs: [run({ id: 8, conclusion: 'failure' }), run()] }],
  ];
  for (const pulls of no) assert.equal(ask(pulls), null, JSON.stringify(pulls));
  assert.equal(ask([{ tree: undefined, runs: [run()] }], undefined), null, 'no tree to compare');
});
