import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createJDoodle, evaluateResults, suiteScript } from '../src/jdoodle.js';
import { problems } from '../src/problems.js';

const config = {
  JDOODLE_CLIENT_ID: 'test-client',
  JDOODLE_CLIENT_SECRET: 'test-secret',
  JDOODLE_PYTHON_VERSION_INDEX: '5',
};
const tests = [{ name: 'Sample', stdin: '[1,1]\n', expected: 'true', visible: true }];
const submitted = { status: 'executed', stdout: 'true\n', stderr: '', compileOutput: '' };
const response = (data) => ({ ok: true, json: async () => data });

test('an entire suite is one authenticated execution and expected answers are not sent', async () => {
  let called;
  let count = 0;
  const runner = createJDoodle(config, async (url, options) => {
    count++;
    called = { url, options };
    return response({ statusCode: 200, output: JSON.stringify({ results: [submitted, submitted] }) });
  });
  await runner.execute('print(True)', [...tests, ...tests]);
  assert.equal(count, 1);
  assert.equal(called.url, 'https://api.jdoodle.com/v1/execute');
  const payload = JSON.parse(called.options.body);
  assert.equal(payload.language, 'python3');
  assert.equal(payload.versionIndex, '5');
  assert.equal(payload.clientSecret, 'test-secret');
  assert.equal(payload.script, suiteScript);
  assert.match(payload.stdin, /^[A-Za-z0-9+/]+=*$/);
  const input = JSON.parse(Buffer.from(payload.stdin, 'base64').toString('utf8'));
  assert.deepEqual(input.inputs, ['[1,1]\n', '[1,1]\n']);
  assert.equal(Buffer.from(input.source, 'base64').toString(), 'print(True)');
  assert.equal(input.expected, undefined);
});

test('HTTP and payload quota errors are explicit and never retried', async () => {
  for (const result of [{ ok: false, status: 429 }, response({ statusCode: 429, error: 'quota' })]) {
    let calls = 0;
    const runner = createJDoodle(config, async () => { calls++; return result; });
    await assert.rejects(runner.execute('print(1)', tests), { code: 'RUNNER_DAILY_LIMIT', status: 429 });
    assert.equal(calls, 1);
  }
  await assert.rejects(createJDoodle(config, async () => ({ ok: false, status: 401 })).execute('print(1)', tests), { code: 'RUNNER_CONFIGURATION_ERROR' });
});

test('successful JDoodle responses with a null error field retain actual test results', async () => {
  const runner = createJDoodle(config, async () => response({
    statusCode: 200, error: null,
    output: JSON.stringify({ results: [submitted] }),
    compilationStatus: null, isExecutionSuccess: true,
  }));
  const results = await runner.execute('print("true")', tests);
  assert.equal(evaluateResults(tests, results, 'samples')[0].passed, true);
});

test('transport, malformed responses and incomplete reports cannot become successful results', async () => {
  await assert.rejects(createJDoodle(config, async () => { throw new Error('offline'); }).execute('print(1)', tests), { code: 'RUNNER_UNAVAILABLE' });
  await assert.rejects(createJDoodle(config, async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); }).execute('print(1)', tests), { code: 'RUNNER_REQUEST_TIMEOUT' });
  for (const data of [{ output: 'true' }, { statusCode: 200, output: '{"results":[]}' }, { statusCode: 200, error: 'internal' }]) {
    await assert.rejects(createJDoodle(config, async () => response(data)).execute('print(1)', tests));
  }
});

test('provider-killed suites produce explicit unsuccessful feedback, with diagnostics only in sample mode', async () => {
  const runner = createJDoodle(config, async () => response({ statusCode: 200, output: 'Execution timed out' }));
  const submissions = await runner.execute('print(1)', tests);
  const samples = evaluateResults(tests, submissions, 'samples');
  assert.equal(samples[0].passed, false);
  assert.match(samples[0].status, /did not complete/);
  assert.equal(samples[0].compileOutput, 'Execution timed out');
  assert.equal(evaluateResults(tests, submissions, 'submit')[0].compileOutput, undefined);
});

test('JSON whitespace is accepted but incorrect types and non-executed programs fail', () => {
  assert.equal(evaluateResults(tests, [submitted], 'samples')[0].passed, true);
  assert.equal(evaluateResults(tests, [{ ...submitted, stdout: '"true"' }], 'samples')[0].passed, false);
  assert.equal(evaluateResults(tests, [{ ...submitted, status: 'runtime_error' }], 'samples')[0].passed, false);
});

test('full-suite outputs cannot leak hidden data through visible samples', () => {
  const testcases = [...tests, { ...tests[0], visible: false, stdin: 'hidden input' }];
  const results = evaluateResults(testcases, testcases.map(() => ({ ...submitted, stdout: 'hidden input', stderr: 'secret', compileOutput: 'secret' })), 'submit');
  for (const result of results) {
    assert.equal(result.diagnosticsAvailable, false);
    assert.equal(result.stdout, undefined);
    assert.equal(result.stderr, undefined);
    assert.equal(result.compileOutput, undefined);
  }
  assert.equal(results[1].stdin, undefined);
  assert.equal(results[1].expected, undefined);
});

function runTrustedFixture(source, inputs) {
  // Only trusted test fixtures/references execute locally, never learner submissions.
  const execution = spawnSync(process.env.PYTHON_COMMAND ?? 'python', ['-c', suiteScript], {
    input: Buffer.from(JSON.stringify({ source: Buffer.from(source).toString('base64'), inputs })).toString('base64'),
    encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(execution.error);
  assert.equal(execution.status, 0, execution.stderr);
  return JSON.parse(execution.stdout).results;
}

test('the suite harness preserves stdin/stdout behavior across every authored reference case', () => {
  for (const problem of problems) {
    const results = runTrustedFixture(problem.referenceSolution, problem.tests.map((test) => test.stdin));
    assert.ok(evaluateResults(problem.tests, results, 'submit').every((result) => result.passed), problem.title);
  }
});

test('the opaque suite envelope preserves nested JSON quotes, backslashes, newlines and Unicode', () => {
  const value = { text: 'quoted "value"\\path\nnext line', unicode: '\u2603' };
  const input = `${JSON.stringify(value)}\n`;
  const results = runTrustedFixture('import json\nimport sys\nprint(json.dumps(json.load(sys.stdin)))', [input]);
  assert.equal(results[0].status, 'executed');
  assert.deepEqual(JSON.parse(results[0].stdout), value);
});

test('fresh globals, syntax/runtime failures, SystemExit and bounded output are handled by the harness', () => {
  const fresh = runTrustedFixture('print("state" in globals())\nstate = 1', ['[]', '[]']);
  assert.deepEqual(fresh.map((result) => result.stdout.trim()), ['False', 'False']);
  assert.equal(runTrustedFixture('def broken(:', ['[]'])[0].status, 'compilation_error');
  assert.equal(runTrustedFixture('raise ValueError("fixture error")', ['[]'])[0].status, 'runtime_error');
  assert.equal(runTrustedFixture('import sys\nprint("true")\nsys.exit(0)', ['[]'])[0].status, 'executed');
  assert.equal(runTrustedFixture('import sys\nsys.stderr.write("x" * 8192)\nsys.exit(1)', ['[]'])[0].status, 'runtime_error');
  const excessive = runTrustedFixture('print("x" * 8193)', ['[]'])[0];
  assert.equal(excessive.status, 'runtime_error');
  assert.match(excessive.stderr, /Output exceeded/);
});
