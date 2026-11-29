import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { problems, getProblem } from '../src/problems.js';

for (const problem of [...problems, getProblem('study-first-unique-number')]) {
  test(`${problem.title}: authored reference passes all sample and hidden cases`, () => {
    for (const testcase of problem.tests) {
      // Only trusted authored reference code runs locally, never learner submissions.
      const execution = spawnSync(process.env.PYTHON_COMMAND ?? 'python', ['-c', problem.referenceSolution], {
        input: testcase.stdin, encoding: 'utf8', timeout: 5000,
      });
      assert.ifError(execution.error);
      assert.equal(execution.status, 0, `${testcase.name}: ${execution.stderr}`);
      assert.deepEqual(JSON.parse(execution.stdout), JSON.parse(testcase.expected), testcase.name);
    }
  });
}
