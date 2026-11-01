import test from 'node:test';
import assert from 'node:assert/strict';
import { createJudge0, evaluateResults } from '../src/judge0.js';

const config = {
  JUDGE0_URL: 'https://runner.example',
  JUDGE0_API_KEY: 'test-key',
  JUDGE0_AUTH_HEADER: 'X-RapidAPI-Key',
  JUDGE0_API_HOST: 'runner.example',
  JUDGE0_PYTHON_LANGUAGE_ID: 71,
};
const tests = [{ name: 'Sample', stdin: '[1,1]\n', expected: 'true', visible: true }];
const response = (data) => ({ ok: true, json: async () => data });
const encode = (value) => Buffer.from(value).toString('base64');

test('batch submission encodes Python and stdin and limits remote execution', async () => {
  let called;
  const judge = createJudge0(config, async (url, options) => {
    called = { url, options };
    return response([{ token: 'first' }]);
  });
  assert.deepEqual(await judge.submit('print("hello")', tests), ['first']);
  const payload = JSON.parse(called.options.body).submissions[0];
  assert.equal(Buffer.from(payload.source_code, 'base64').toString(), 'print("hello")');
  assert.equal(Buffer.from(payload.stdin, 'base64').toString(), '[1,1]\n');
  assert.equal(payload.language_id, 71);
  assert.equal(payload.enable_network, false);
  assert.equal(payload.expected_output, undefined);
  assert.equal(called.options.headers['X-RapidAPI-Key'], 'test-key');
});

test('partial batch acceptance and duplicate tokens are rejected', async () => {
  for (const payload of [[], [{ error: 'invalid language' }], [{ token: 'same' }, { token: 'same' }]]) {
    const judge = createJudge0(config, async () => response(payload));
    await assert.rejects(judge.submit('print(1)', [...tests, ...tests]), { code: 'RUNNER_INVALID_RESPONSE' });
  }
});

test('polling restores token order and rejects incomplete results', async () => {
  const result = (token) => ({ token, status: { id: 3, description: 'Accepted' } });
  const judge = createJudge0(config, async () => response({ submissions: [result('second'), result('first')] }));
  assert.deepEqual((await judge.poll(['first', 'second'])).map((item) => item.token), ['first', 'second']);
  const broken = createJudge0(config, async () => response({ submissions: [result('first')] }));
  await assert.rejects(broken.poll(['first', 'second']), { code: 'RUNNER_INVALID_RESPONSE' });
});

test('transport and quota failures return explicit provider errors', async () => {
  for (const fetcher of [
    async () => { throw new Error('offline'); },
    async () => ({ ok: false, status: 429 }),
  ]) {
    await assert.rejects(createJudge0(config, fetcher).submit('print(1)', tests), { code: 'RUNNER_UNAVAILABLE' });
  }
});

test('output checking accepts JSON whitespace, rejects incorrect types, and never exposes hidden diagnostics', () => {
  const submitted = { status: { id: 3, description: 'Accepted' }, stdout: encode(' true \r\n'), stderr: encode('hidden input'), compile_output: encode('secret') };
  assert.equal(evaluateResults(tests, [submitted])[0].passed, true);
  assert.equal(evaluateResults(tests, [{ ...submitted, stdout: encode('"true"') }])[0].passed, false);
  const hidden = evaluateResults([{ ...tests[0], visible: false }], [submitted])[0];
  assert.equal(hidden.name, 'Hidden test 1');
  assert.equal(hidden.stdout, undefined);
  assert.equal(hidden.stderr, undefined);
  assert.equal(hidden.compileOutput, undefined);
  assert.equal(hidden.stdin, undefined);
});
