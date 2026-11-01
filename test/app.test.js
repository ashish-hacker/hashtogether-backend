import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { AppError } from '../src/errors.js';

function fixture(overrides = {}) {
  const records = new Map();
  let tests = [];
  let finished = false;
  const store = {
    async create(data) { const id = `attempt-${records.size + 1}`; records.set(id, structuredClone(data)); return id; },
    async get(id) { return records.has(id) ? structuredClone(records.get(id)) : null; },
    async update(id, changes) { records.set(id, { ...records.get(id), ...structuredClone(changes) }); },
  };
  const judge = {
    async submit(_source, selected) { tests = selected; return selected.map((_, index) => `token-${index}`); },
    async poll(tokens) {
      return tokens.map((token, index) => ({
        token, status: finished ? { id: 3, description: 'Accepted' } : { id: 2, description: 'Processing' },
        stdout: Buffer.from(tests[index].expected).toString('base64'),
      }));
    },
  };
  const app = createApp({
    verifyToken: async (token) => {
      if (token === 'expired') throw Object.assign(new Error('expired'), { code: 'auth/id-token-expired' });
      if (token === 'outage') throw new Error('network');
      return { uid: token };
    },
    store, judge, origins: ['http://localhost:5173'],
    logger: { error() {} }, ...overrides,
  });
  return { app, records, finish: () => { finished = true; } };
}

test('health is public; problems require valid authentication and allowed origins', async () => {
  const { app } = fixture();
  await request(app).get('/health').expect(200);
  await request(app).get('/api/problems').expect(401);
  await request(app).get('/api/problems').set('Authorization', 'Bearer expired').expect(401);
  await request(app).get('/api/problems').set('Authorization', 'Bearer outage').expect(503);
  await request(app).get('/api/problems').set('Authorization', 'Bearer learner').set('Origin', 'https://untrusted.example').expect(403);
  const result = await request(app).get('/api/problems').set('Authorization', 'Bearer learner').expect(200);
  assert.equal(result.body.problems.length, 4);
  assert.equal(result.body.problems.filter((problem) => problem.available).length, 2);
});

test('problem API omits authored hints, references and hidden test content', async () => {
  const { app } = fixture();
  const { body } = await request(app).get('/api/problems/two-sum').set('Authorization', 'Bearer learner').expect(200);
  assert.equal(body.samples.length, 2);
  assert.ok(body.hiddenTestCount > 0);
  assert.equal(body.hints, undefined);
  assert.equal(body.referenceSolution, undefined);
  assert.equal(body.tests, undefined);
  await request(app).get('/api/problems/inventory-reconciliation').set('Authorization', 'Bearer learner').expect(404);
});

test('a persisted submission progresses through queued, running and passed with hidden data redacted', async () => {
  const { app, records, finish } = fixture();
  const { body: queued } = await request(app).post('/api/attempts').set('Authorization', 'Bearer learner')
    .send({ problemId: 'two-sum', source: 'print([])', mode: 'submit' }).expect(202);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.tokens, undefined);
  assert.equal(queued.source, undefined);
  assert.equal(records.get(queued.id).uid, 'learner');
  await request(app).get(`/api/attempts/${queued.id}`).set('Authorization', 'Bearer other').expect(404);
  const running = await request(app).get(`/api/attempts/${queued.id}`).set('Authorization', 'Bearer learner').expect(200);
  assert.equal(running.body.status, 'running');
  finish();
  const completed = await request(app).get(`/api/attempts/${queued.id}`).set('Authorization', 'Bearer learner').expect(200);
  assert.equal(completed.body.status, 'passed');
  assert.ok(completed.body.results.every((result) => result.passed));
  for (const result of completed.body.results.filter((result) => !result.visible)) {
    assert.equal(result.stdin, undefined);
    assert.equal(result.expected, undefined);
    assert.equal(result.stdout, undefined);
    assert.equal(result.stderr, undefined);
  }
  assert.equal(records.get(queued.id).status, 'passed');
});

test('sample runs select only visible tests; invalid input never creates an attempt', async () => {
  const { app, records, finish } = fixture();
  for (const body of [
    { problemId: 'unknown', source: 'print(1)', mode: 'samples' },
    { problemId: 'two-sum', source: ' ', mode: 'samples' },
    { problemId: 'two-sum', source: 'x'.repeat(20001), mode: 'samples' },
    { problemId: 'two-sum', source: 'print(1)', mode: 'samples', languageId: 50 },
  ]) {
    await request(app).post('/api/attempts').set('Authorization', 'Bearer learner').send(body).expect(400);
  }
  assert.equal(records.size, 0);
  const { body } = await request(app).post('/api/attempts').set('Authorization', 'Bearer learner')
    .send({ problemId: 'two-sum', source: 'print([])', mode: 'samples' }).expect(202);
  finish();
  const result = await request(app).get(`/api/attempts/${body.id}`).set('Authorization', 'Bearer learner').expect(200);
  assert.equal(result.body.results.length, 2);
  assert.ok(result.body.results.every((test) => test.visible));
});

test('provider failures remain explicit and persist failed start attempts', async () => {
  const { app, records } = fixture({
    judge: { async submit() { throw new AppError(503, 'RUNNER_UNAVAILABLE', 'Provider unavailable'); } },
  });
  const result = await request(app).post('/api/attempts').set('Authorization', 'Bearer learner')
    .send({ problemId: 'two-sum', source: 'print([])', mode: 'submit' }).expect(503);
  assert.equal(result.body.error.code, 'RUNNER_UNAVAILABLE');
  assert.equal(records.get('attempt-1').status, 'error');
});

test('stale queued attempts become errors instead of remaining pending indefinitely', async () => {
  let clock = 1000;
  const { app, records } = fixture({ now: () => clock });
  const { body } = await request(app).post('/api/attempts').set('Authorization', 'Bearer learner')
    .send({ problemId: 'two-sum', source: 'print([])', mode: 'samples' }).expect(202);
  clock += 90001;
  const result = await request(app).get(`/api/attempts/${body.id}`).set('Authorization', 'Bearer learner').expect(200);
  assert.equal(result.body.error.code, 'EXECUTION_TIMEOUT');
  assert.equal(records.get(body.id).status, 'error');
});

test('Judge0 internal errors are not counted as learner failures', async () => {
  const { app } = fixture({
    judge: {
      async submit(_source, tests) { return tests.map((_, index) => `token-${index}`); },
      async poll(tokens) { return tokens.map((token) => ({ token, status: { id: 13, description: 'Internal Error' } })); },
    },
  });
  const { body } = await request(app).post('/api/attempts').set('Authorization', 'Bearer learner')
    .send({ problemId: 'two-sum', source: 'print([])', mode: 'samples' }).expect(202);
  const result = await request(app).get(`/api/attempts/${body.id}`).set('Authorization', 'Bearer learner').expect(200);
  assert.equal(result.body.status, 'error');
  assert.equal(result.body.error.code, 'RUNNER_EXECUTION_ERROR');
});
