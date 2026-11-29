import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { AppError } from '../src/errors.js';

function fixture(t, overrides = {}) {
  const records = new Map();
  const calls = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const store = {
    async create(data) { const id = `attempt-${records.size + 1}`; records.set(id, structuredClone(data)); return id; },
    async get(id) { return records.has(id) ? structuredClone(records.get(id)) : null; },
    async update(id, changes) { records.set(id, { ...records.get(id), ...structuredClone(changes) }); },
  };
  const runner = {
    async execute(_source, tests) {
      calls.push(tests);
      await gate;
      return tests.map((test) => ({ status: 'executed', stdout: test.expected, stderr: '', compileOutput: '' }));
    },
  };
  const app = createApp({
    verifyToken: async (token) => {
      if (token === 'expired') throw Object.assign(new Error('expired'), { code: 'auth/id-token-expired' });
      if (token === 'outage') throw new Error('network');
      return { uid: token };
    },
    store, learningStore: { async get() { return { restatement: 'Solve the problem.', plan: 'Use a dictionary.' }; } }, runner, origins: ['http://localhost:5173'],
    logger: { error() {} }, ...overrides,
  });
  const finish = async () => { release(); await Promise.all([...app.locals.pendingAttempts]); };
  t.after(finish);
  return { app, records, calls, finish };
}

test('health is public; problems require valid authentication and allowed origins', async (t) => {
  const { app } = fixture(t);
  await request(app).get('/health').expect(200);
  await request(app).get('/api/problems').expect(401);
  await request(app).get('/api/problems').set('Authorization', 'Bearer expired').expect(401);
  await request(app).get('/api/problems').set('Authorization', 'Bearer outage').expect(503);
  await request(app).get('/api/problems').set('Authorization', 'Bearer learner').set('Origin', 'https://untrusted.example').expect(403);
  const result = await request(app).get('/api/problems').set('Authorization', 'Bearer learner').expect(200);
  assert.equal(result.body.problems.length, 4);
  assert.equal(result.body.problems.filter((problem) => problem.available).length, 4);
});

test('problem API omits authored hints, references and hidden test content', async (t) => {
  const { app } = fixture(t);
  const { body } = await request(app).get('/api/problems/two-sum').set('Authorization', 'Bearer learner').expect(200);
  assert.equal(body.samples.length, 2);
  assert.ok(body.hiddenTestCount > 0);
  assert.equal(body.hints, undefined);
  assert.equal(body.referenceSolution, undefined);
  assert.equal(body.tests, undefined);
  const transfer = await request(app).get('/api/problems/inventory-reconciliation').set('Authorization', 'Bearer learner').expect(200);
  assert.equal(transfer.body.hintCount, 0);
});

test('one persisted submission uses one execution; status reads never execute code again', async (t) => {
  const { app, records, calls, finish } = fixture(t);
  const { body: queued } = await request(app).post('/api/attempts').set('Authorization', 'Bearer learner')
    .send({ problemId: 'two-sum', source: 'print([])', mode: 'submit' }).expect(202);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.source, undefined);
  assert.equal(records.get(queued.id).uid, 'learner');
  await request(app).get(`/api/attempts/${queued.id}`).set('Authorization', 'Bearer other').expect(404);
  for (let index = 0; index < 3; index++) {
    const running = await request(app).get(`/api/attempts/${queued.id}`).set('Authorization', 'Bearer learner').expect(200);
    assert.equal(running.body.status, 'running');
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 11);
  await finish();
  const completed = await request(app).get(`/api/attempts/${queued.id}`).set('Authorization', 'Bearer learner').expect(200);
  assert.equal(completed.body.status, 'passed');
  assert.ok(completed.body.results.every((result) => result.passed));
  for (const result of completed.body.results) {
    assert.equal(result.diagnosticsAvailable, false);
    assert.equal(result.stdout, undefined);
    assert.equal(result.stderr, undefined);
    if (!result.visible) {
      assert.equal(result.stdin, undefined);
      assert.equal(result.expected, undefined);
    }
  }
  assert.equal(records.get(queued.id).status, 'passed');
  assert.equal(app.locals.pendingAttempts.size, 0);
});

test('sample runs execute only visible cases and provide diagnostics; invalid input never executes', async (t) => {
  const { app, records, calls, finish } = fixture(t);
  for (const body of [
    { problemId: 'unknown', source: 'print(1)', mode: 'samples' },
    { problemId: 'two-sum', source: ' ', mode: 'samples' },
    { problemId: 'two-sum', source: 'x'.repeat(20001), mode: 'samples' },
    { problemId: 'two-sum', source: 'print(1)', mode: 'samples', languageId: 50 },
  ]) {
    await request(app).post('/api/attempts').set('Authorization', 'Bearer learner').send(body).expect(400);
  }
  assert.equal(records.size, 0);
  assert.equal(calls.length, 0);
  const { body } = await request(app).post('/api/attempts').set('Authorization', 'Bearer learner')
    .send({ problemId: 'two-sum', source: 'print([])', mode: 'samples' }).expect(202);
  await finish();
  const result = await request(app).get(`/api/attempts/${body.id}`).set('Authorization', 'Bearer learner').expect(200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 2);
  assert.equal(result.body.results.length, 2);
  assert.ok(result.body.results.every((test) => test.visible && test.diagnosticsAvailable && test.stdout));
});

test('provider outages and exhausted credits persist explicit attempt errors, not learner failures', async (t) => {
  for (const [status, code] of [[503, 'RUNNER_UNAVAILABLE'], [429, 'RUNNER_DAILY_LIMIT']]) {
    const { app, records, finish } = fixture(t, {
      runner: { async execute() { throw new AppError(status, code, 'Provider request refused'); } },
    });
    const { body } = await request(app).post('/api/attempts').set('Authorization', 'Bearer learner')
      .send({ problemId: 'two-sum', source: 'print([])', mode: 'submit' }).expect(202);
    await finish();
    const result = await request(app).get(`/api/attempts/${body.id}`).set('Authorization', 'Bearer learner').expect(200);
    assert.equal(result.body.error.code, code);
    assert.equal(result.body.status, 'error');
    assert.equal(records.get(body.id).status, 'error');
  }
});

test('interrupted attempts expire without automatic re-execution or overwriting terminal results', async (t) => {
  let clock = 1000;
  const { app, records, calls, finish } = fixture(t, { now: () => clock });
  const { body } = await request(app).post('/api/attempts').set('Authorization', 'Bearer learner')
    .send({ problemId: 'two-sum', source: 'print([])', mode: 'samples' }).expect(202);
  clock += 90001;
  const result = await request(app).get(`/api/attempts/${body.id}`).set('Authorization', 'Bearer learner').expect(200);
  assert.equal(result.body.error.code, 'EXECUTION_TIMEOUT');
  await finish();
  assert.equal(records.get(body.id).status, 'error');
  assert.equal(calls.length, 1);
});
