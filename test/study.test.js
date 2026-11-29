import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import request from 'supertest';
import { io as connect } from 'socket.io-client';
import { createStudyStores } from '../src/study-store.js';
import { createApp } from '../src/app.js';
import { createChatServer } from '../src/chat.js';
import { createEvaluationStore } from '../src/evaluation-store.js';
import { protocolVersion, studyStages } from '../src/evaluation.js';
import { getProblem } from '../src/problems.js';

function memoryFirestore() {
  const documents = new Map();
  const snapshot = (path) => ({ exists: documents.has(path), data: () => structuredClone(documents.get(path)) });
  const collection = (path, filters = [], limit = Infinity, order, last = false) => ({
    doc(id = randomUUID()) {
      const key = `${path}/${id}`;
      return { id, key, get: async () => snapshot(key), set: async (value) => documents.set(key, structuredClone(value)),
        collection: (name) => collection(`${key}/${name}`) };
    },
    where(field, operator, value) { return collection(path, [...filters, [field, operator, value]], limit, order, last); },
    limit(size) { return collection(path, filters, size, order); },
    orderBy(field) { return collection(path, filters, limit, field); },
    limitToLast(size) { return collection(path, filters, size, order, true); },
    async get() {
      let entries = [...documents].filter(([key, value]) => key.startsWith(`${path}/`) && key.split('/').length === path.split('/').length + 1 &&
        filters.every(([field, operator, expected]) => operator === 'array-contains' ? value[field].includes(expected) : value[field] === expected));
      if (order) entries.sort((a, b) => a[1][order] - b[1][order]);
      entries = last ? entries.slice(-limit) : entries.slice(0, limit);
      return { docs: entries.map(([key, value]) => ({ id: key.split('/').at(-1), data: () => structuredClone(value) })) };
    },
  });
  let gate = Promise.resolve();
  return { collection,
    runTransaction(operation) {
      const current = gate.then(async () => {
        const changes = [];
        const result = await operation({ get: async (ref) => snapshot(ref.key),
          set: (ref, value) => changes.push([ref.key, value]),
          update: (ref, value) => changes.push([ref.key, { ...documents.get(ref.key), ...value }]) });
        for (const [key, value] of changes) documents.set(key, structuredClone(value));
        return result;
      });
      gate = current.catch(() => {});
      return current;
    },
  };
}

function fixture() {
  const db = memoryFirestore();
  const stores = { ...createStudyStores(db), evaluationStore: createEvaluationStore(db) };
  const verifyToken = async (token) => {
    if (token === 'expired') throw Object.assign(new Error('Expired'), { code: 'auth/id-token-expired' });
    return { uid: token };
  };
  const logger = { error() {} };
  const app = createApp({ ...stores, verifyToken, logger, researcherUids: ['researcher'], origins: ['http://localhost:5173'],
    runner: { async execute(_source, tests) { return tests.map((item) => ({ status: 'executed', stdout: item.expected, stderr: '', compileOutput: '' })); } } });
  return { app, stores, db, verifyToken, logger };
}
const auth = (call, uid = 'one') => call.set('Authorization', `Bearer ${uid}`);
const plan = { restatement: 'Find repeated items.', plan: 'Use a set and check before adding.' };

test('study arms counterbalance order and condition, with equivalent character/number test inputs', () => {
  const arms = [0, 1, 2, 3].map(studyStages);
  assert.equal(new Set(arms.map((stages) => JSON.stringify(stages.slice(1, 3)))).size, 4);
  for (const stages of arms) {
    assert.deepEqual(stages.slice(1, 3).map((item) => item.condition).sort(), ['plain', 'scaffolded']);
    assert.equal(stages.at(-1).condition, 'transfer');
  }
  const chars = getProblem('first-unique-character').tests;
  const numbers = getProblem('study-first-unique-number').tests;
  chars.forEach((item, index) => {
    assert.equal(numbers[index].expected, item.expected);
    assert.deepEqual(JSON.parse(numbers[index].stdin), [...JSON.parse(item.stdin)].map((letter) => letter.charCodeAt(0) - 97));
  });
});

test('consented study isolates evidence, enforces conditions and advances atomically through surveys, rubric and withdrawal', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { app } = fixture();
  const enroll = { consent: true, protocolVersion, pilot: true,
    background: { pythonConfidence: 3, hashMapConfidence: 2, priorPractice: 'some', priorExposure: false } };
  await auth(request(app).post('/api/study/enroll')).send({ ...enroll, consent: false }).expect(400);
  const session = (await auth(request(app).post('/api/study/enroll')).send(enroll).expect(200)).body;
  const replay = (await auth(request(app).post('/api/study/enroll')).send(enroll).expect(200)).body;
  assert.equal(replay.id, session.id);
  assert.equal(replay.arm, session.arm);
  assert.equal((await auth(request(app).get('/api/study'), 'two').expect(200)).body.session, null);
  await auth(request(app).get('/api/study/research/export')).expect(403);
  await auth(request(app).get('/api/problems/study-first-unique-number')).expect(404);
  const prefix = `/api/study/learning/${session.id}`;
  const workload = { mental: 30, physical: 0, temporal: 20, performance: 10, effort: 40, frustration: 20 };
  let rated;
  for (let index = 0; index < 4; index++) {
    t.mock.timers.tick(61000);
    const stage = session.stages[index];
    const learning = `${prefix}/${stage.problemId}`;
    const input = { studySessionId: session.id, problemId: stage.problemId, source: 'print("test runner stub")', mode: 'submit' };
    await auth(request(app).post('/api/study/advance')).send({ stage: index, attemptId: 'nonexistent', workload, externalHelp: false, notes: '' }).expect(409);
    await auth(request(app).get(learning), 'two').expect(404);
    if (stage.condition === 'plain') {
      await auth(request(app).post(`${learning}/plan`)).send(plan).expect(403);
      await auth(request(app).post(`${learning}/hints`)).send({ tier: 1 }).expect(403);
    } else {
      await auth(request(app).post('/api/attempts')).send(input).expect(409);
      await auth(request(app).post(`${learning}/plan`)).send(plan).expect(200);
      if (stage.condition === 'scaffolded') await auth(request(app).post(`${learning}/hints`)).send({ tier: 1 }).expect(200);
      else await auth(request(app).post(`${learning}/hints`)).send({ tier: 1 }).expect(403);
    }
    const attempt = (await auth(request(app).post('/api/attempts')).send(input).expect(202)).body;
    await Promise.all([...app.locals.pendingAttempts]);
    const resumed = (await auth(request(app).get('/api/study')).expect(200)).body;
    assert.equal(resumed.session.currentAttempt.id, attempt.id);
    const survey = { stage: index, attemptId: attempt.id, workload, externalHelp: false, notes: '' };
    if (stage.condition !== 'plain') {
      await auth(request(app).post('/api/study/advance')).send(survey).expect(409);
      await auth(request(app).post(`${learning}/reflection`)).send({ attemptId: attempt.id, pattern: 'Frequency map', reasoning: 'Count then check.', nextStep: 'Empty input.' }).expect(200);
      rated = { sessionId: session.id, attemptId: attempt.id, target: 'plan', scores: { pattern: 2, justification: 1, edgeCases: 1 }, comment: 'Test rating.' };
      await auth(request(app).post('/api/study/research/rubric'), 'researcher').send(rated).expect(200);
    }
    const concurrent = await Promise.all([auth(request(app).post('/api/study/advance')).send(survey), auth(request(app).post('/api/study/advance')).send(survey)]);
    assert.deepEqual(concurrent.map((result) => result.status).sort(), [200, 409]);
    await auth(request(app).post('/api/attempts')).send(input).expect(409);
  }
  const exit = { usability: [5, 1, 5, 1, 5, 1, 5, 1, 5, 1], groupExperience: false, presence: null, feedback: '' };
  await auth(request(app).post('/api/study/exit')).send({ ...exit, presence: [3, 3, 3] }).expect(400);
  const done = await auth(request(app).post('/api/study/exit')).send(exit).expect(200);
  assert.equal(done.body.status, 'completed');
  assert.equal(done.body.exit.usabilityIndex, 100);
  assert.equal(done.body.stageSurveys[0].rawTlx, 20);
  const exported = (await auth(request(app).get('/api/study/research/export'), 'researcher').expect(200)).body;
  assert.equal(exported.sessions.length, 1);
  assert.equal(exported.sessions[0].attempts.length, 4);
  assert.equal(exported.sessions[0].participant.uid, undefined);
  assert.equal(exported.sessions[0].attempts[0].source, undefined);
  assert.equal(exported.sessions[0].attempts[0].uid, undefined);
  assert.equal(exported.sessions[0].ratings[0].reviewerUid, undefined);
  const ordinary = await auth(request(app).get('/api/learning/duplicate-detection')).expect(200);
  assert.equal(ordinary.body.sampleRuns, 0);
  assert.equal(ordinary.body.plan, '');
  await auth(request(app).post('/api/study/withdraw')).send({}).expect(200);
  assert.equal((await auth(request(app).get('/api/study/research/export'), 'researcher').expect(200)).body.sessions.length, 0);
  await auth(request(app).post('/api/study/research/rubric'), 'researcher').send(rated).expect(404);
  await auth(request(app).get('/api/study/export')).expect(200);
  const fresh = (await auth(request(app).post('/api/study/enroll')).send({ ...enroll, restartWithdrawnSessionId: session.id }).expect(200)).body;
  assert.notEqual(fresh.id, session.id);
  const afterRestart = (await auth(request(app).get('/api/study/export')).expect(200)).body;
  const old = afterRestart.sessions.find((item) => item.participant.id === session.id);
  assert.equal(old.participant.status, 'withdrawn');
  assert.equal(old.attempts.length, 4);
  assert.equal(old.ratings.length, exported.sessions[0].ratings.length);
  assert.equal(old.learning.length, 4);
  const current = afterRestart.sessions.find((item) => item.participant.id === fresh.id);
  assert.equal(current.attempts.length, 0);
  assert.equal(current.learning.length, 0);
  assert.equal(current.ratings.length, 0);
  assert.deepEqual((await auth(request(app).get('/api/study/research/export'), 'researcher').expect(200)).body.sessions.map((item) => item.participant.id), [fresh.id]);
});

test('plans gate attempts; hints are sequential, idempotent and owner-private; transfer has no hints', async () => {
  const { app } = fixture();
  const input = { problemId: 'duplicate-detection', source: 'print(True)', mode: 'samples' };
  await auth(request(app).post('/api/attempts')).send(input).expect(409);
  await auth(request(app).post('/api/learning/duplicate-detection/plan')).send(plan).expect(200);
  await auth(request(app).post('/api/learning/duplicate-detection/hints')).send({ tier: 2 }).expect(409);
  const first = await auth(request(app).post('/api/learning/duplicate-detection/hints')).send({ tier: 1 }).expect(200);
  assert.equal(first.body.revealedHints.length, 1);
  const repeat = await auth(request(app).post('/api/learning/duplicate-detection/hints')).send({ tier: 1 }).expect(200);
  assert.equal(repeat.body.hintLog.length, 1);
  const other = await auth(request(app).get('/api/learning/duplicate-detection'), 'two').expect(200);
  assert.equal(other.body.plan, '');
  assert.equal(other.body.revealedHints.length, 0);
  await auth(request(app).post('/api/learning/inventory-reconciliation/hints')).send({ tier: 1 }).expect(403);
  const attempt = await auth(request(app).post('/api/attempts')).send(input).expect(202);
  await Promise.all([...app.locals.pendingAttempts]);
  const learning = await auth(request(app).get('/api/learning/duplicate-detection')).expect(200);
  assert.equal(learning.body.sampleRuns, 1);
  assert.equal(learning.body.firstPassedAt, null);
  await auth(request(app).post('/api/learning/duplicate-detection/reflection')).send({
    attemptId: attempt.body.id, pattern: 'Set', reasoning: 'Membership', nextStep: 'Empty input',
  }).expect(409);
});

test('withdrawn legacy sessions require fresh consent; concurrent re-registration starts one isolated session and preserves old evidence', async () => {
  const { app, stores, db } = fixture();
  const legacy = {
    id: randomUUID(), uid: 'one', consent: true, protocolVersion, pilot: true, arm: 0, stage: 1,
    status: 'active', startedAt: 1, stageSurveys: {}, exit: null, withdrawnAt: null,
    background: { pythonConfidence: 3, hashMapConfidence: 2, priorPractice: 'some', priorExposure: false },
  };
  await db.collection('studySessions').doc('one').set(legacy);
  await db.collection('studySessions').doc('one').collection('problems').doc('first-unique-character').set({
    ...plan, hintLog: [{ tier: 1, requestedAt: 1 }], sampleRuns: 0, submissions: 0, firstPassedAt: null, startedAt: 1,
  });
  const oldAttemptId = await stores.store.create({
    uid: 'one', problemId: 'first-unique-character', studySessionId: legacy.id, studyStage: 1,
    mode: 'submit', status: 'running', createdAt: 2, source: 'test-only',
  });
  await auth(request(app).post('/api/study/withdraw')).send({}).expect(200);
  const consent = { consent: true, protocolVersion, pilot: true, background: legacy.background };
  await auth(request(app).post('/api/study/enroll')).send(consent).expect(409);
  await auth(request(app).post('/api/study/enroll')).send({ ...consent, restartWithdrawnSessionId: randomUUID() }).expect(409);
  await auth(request(app).post('/api/study/enroll')).send({ ...consent, consent: false, restartWithdrawnSessionId: legacy.id }).expect(400);
  const registrations = await Promise.all([1, 2].map(() => auth(request(app).post('/api/study/enroll')).send({ ...consent, restartWithdrawnSessionId: legacy.id })));
  registrations.forEach((response) => assert.equal(response.status, 200));
  const fresh = registrations[0].body;
  assert.equal(fresh.id, registrations[1].body.id);
  assert.notEqual(fresh.id, legacy.id);
  assert.equal(fresh.stage, 0);
  assert.equal(fresh.repeatParticipation, true);
  assert.equal(fresh.background.priorExposure, true);
  assert.deepEqual(fresh.stageSurveys, {});
  assert.equal(fresh.withdrawnAt, null);
  await auth(request(app).get(`/api/study/learning/${legacy.id}/first-unique-character`)).expect(404);
  const empty = await auth(request(app).get(`/api/study/learning/${fresh.id}/duplicate-detection`)).expect(200);
  assert.equal(empty.body.plan, '');
  assert.deepEqual(empty.body.hintLog, []);
  await stores.store.update(oldAttemptId, { status: 'passed', finishedAt: 10 });
  const own = (await auth(request(app).get('/api/study/export')).expect(200)).body;
  assert.equal(own.sessions.length, 2);
  const archived = own.sessions.find((item) => item.participant.id === legacy.id);
  assert.equal(archived.participant.status, 'withdrawn');
  assert.equal(archived.learning[0].plan, plan.plan);
  assert.equal(archived.learning[0].firstPassedAt, 10);
  assert.equal(archived.attempts[0].status, 'passed');
  assert.equal(own.sessions.find((item) => item.participant.id === fresh.id).attempts.length, 0);
  const research = (await auth(request(app).get('/api/study/research/export'), 'researcher').expect(200)).body;
  assert.equal(research.sessions.length, 1);
  assert.equal(research.sessions[0].participant.id, fresh.id);
  assert.equal(research.sessions[0].learning.length, 0);
});

test('full-pass counters and reflections persist, with owner/problem checks and no client-authored logs', async () => {
  const { app, stores } = fixture();
  await auth(request(app).post('/api/learning/first-unique-character/plan')).send(plan).expect(200);
  const attempt = await auth(request(app).post('/api/attempts')).send({ problemId: 'first-unique-character', source: 'print(0)', mode: 'submit' }).expect(202);
  await Promise.all([...app.locals.pendingAttempts]);
  const reflection = { attemptId: attempt.body.id, pattern: 'Frequency map', reasoning: 'Count before selecting.', nextStep: 'No unique items.' };
  await auth(request(app).post('/api/learning/first-unique-character/reflection'), 'two').send(reflection).expect(404);
  await auth(request(app).post('/api/learning/two-sum/reflection')).send(reflection).expect(404);
  const saved = await auth(request(app).post('/api/learning/first-unique-character/reflection')).send(reflection).expect(200);
  assert.equal(saved.body.reflection.status, 'passed');
  assert.equal(saved.body.submissions, 1);
  assert.ok(saved.body.firstPassedAt >= saved.body.startedAt);
  await auth(request(app).post('/api/learning/first-unique-character/plan')).send({ ...plan, hintLog: [] }).expect(400);
  const evidence = await stores.store.get(attempt.body.id);
  assert.equal(evidence.plan, plan.plan);
  assert.deepEqual(evidence.hintTiers, []);
  await stores.store.update(attempt.body.id, { status: 'error', error: { code: 'LATE_TIMEOUT' } });
  assert.equal((await stores.store.get(attempt.body.id)).status, 'passed');
});

test('plan self-reviews persist privately, reject incomplete or approval-shaped input, and reset for revised plans', async () => {
  const { app, stores } = fixture();
  const url = '/api/learning/duplicate-detection/plan';
  const review = {
    dryRuns: [
      { input: '[1,2,1]', expected: 'true', trace: 'Set {} -> {1} -> {1,2}; 1 was seen.' },
      { input: '[]', expected: 'false', trace: 'No iterations; return false.' },
    ],
    edgeCase: 'Empty input takes the final false branch.',
    reasoning: 'Before each iteration the set contains exactly earlier values.',
  };
  for (const invalid of [
    { ...review, dryRuns: review.dryRuns.slice(0, 1) },
    { ...review, reasoning: '  ' },
    { ...review, verified: true },
  ]) {
    await auth(request(app).post(url)).send({ ...plan, review: invalid }).expect(400);
  }
  await auth(request(app).post(url)).send({ ...plan, review }).expect(200);
  const loaded = await auth(request(app).get('/api/learning/duplicate-detection')).expect(200);
  assert.deepEqual(loaded.body.review, review);
  assert.equal((await auth(request(app).get('/api/learning/duplicate-detection'), 'two').expect(200)).body.review, null);
  const attempt = await auth(request(app).post('/api/attempts')).send({ problemId: 'duplicate-detection', source: 'print(True)', mode: 'samples' }).expect(202);
  await Promise.all([...app.locals.pendingAttempts]);
  assert.deepEqual((await stores.store.get(attempt.body.id)).planReview, review);
  const revised = await auth(request(app).post(url)).send({ ...plan, plan: 'Compare each pair instead.' }).expect(200);
  assert.equal(revised.body.review, null);
  assert.deepEqual((await stores.store.get(attempt.body.id)).planReview, review);
});

test('private invites, public discovery, atomic capacity, host succession and closure', async () => {
  const { app, stores } = fixture();
  const created = await auth(request(app).post('/api/rooms')).send({ name: 'Study', alias: 'One', visibility: 'private', problemId: 'two-sum' }).expect(201);
  const id = created.body.room.id;
  assert.equal(created.body.room.inviteHash, undefined);
  assert.equal(created.body.room.memberIds, undefined);
  assert.equal((await auth(request(app).get('/api/rooms')).expect(200)).body.rooms.length, 0);
  await auth(request(app).post('/api/rooms/join'), 'two').send({ roomId: id, alias: 'Two' }).expect(404);
  await auth(request(app).get(`/api/rooms/${id}`), 'two').expect(404);
  const replacement = await auth(request(app).post(`/api/rooms/${id}/invite`)).send({}).expect(200);
  await auth(request(app).post('/api/rooms/join'), 'two').send({ invite: created.body.invite, alias: 'Two' }).expect(404);
  created.body.invite = replacement.body.invite;
  const join = (uid) => auth(request(app).post('/api/rooms/join'), uid).send({ invite: created.body.invite, alias: uid });
  const responses = await Promise.all([join('two'), join('three'), join('four')]);
  assert.deepEqual(responses.map((result) => result.status).sort(), [200, 200, 409]);
  const room = await stores.roomStore.getForMember(id, 'one');
  const next = room.members[1].uid;
  await auth(request(app).post(`/api/rooms/${id}/problem`), next).send({ problemId: 'first-unique-character' }).expect(403);
  await auth(request(app).post(`/api/rooms/${id}/leave`)).send({}).expect(200);
  const remaining = await stores.roomStore.getForMember(id, next);
  assert.equal(remaining.ownerId, next);
  await auth(request(app).post(`/api/rooms/${id}/leave`), next).send({}).expect(200);
  await auth(request(app).post(`/api/rooms/${id}/leave`), remaining.members[1].uid).send({}).expect(200);
  await join('five').expect(404);
  const publicRoom = await auth(request(app).post('/api/rooms')).send({ name: 'Public', alias: 'One', visibility: 'public', problemId: 'duplicate-detection' }).expect(201);
  assert.equal((await auth(request(app).get('/api/rooms')).expect(200)).body.rooms[0].id, publicRoom.body.room.id);
});

test('real sockets enforce membership/auth and do not lose messages during history loading', { timeout: 10000 }, async (t) => {
  const { stores, verifyToken, logger } = fixture();
  const id = await stores.roomStore.create({ name: 'Chat', visibility: 'public', ownerId: 'one', members: [{ uid: 'one', name: 'One' }], memberIds: ['one'], problemId: 'two-sum', createdAt: 1, status: 'active' });
  const server = createServer();
  const chat = createChatServer(server, { ...stores, verifyToken, logger, origins: ['http://localhost:5173'] });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => chat.io.close(resolve)));
  const sockets = [];
  t.after(() => sockets.forEach((socket) => socket.disconnect()));
  async function client(uid) {
    const socket = connect(`http://127.0.0.1:${server.address().port}`, { auth: { token: uid }, reconnection: false, extraHeaders: { Origin: 'http://localhost:5173' } });
    sockets.push(socket);
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
    return socket;
  }
  const emit = (socket, event, input) => new Promise((resolve, reject) => socket.timeout(3000).emit(event, input, (error, result) => error ? reject(error) : resolve(result)));
  await assert.rejects(client('expired'), /session expired/i);
  const one = await client('one');
  const outsider = await client('two');
  assert.equal((await emit(outsider, 'room:join', { roomId: id })).error.code, 'ROOM_NOT_FOUND');
  assert.equal((await emit(one, 'room:join', { roomId: id })).data.messages.length, 0);
  await stores.roomStore.join(id, 'two', 'Two');
  const originalHistory = stores.roomStore.messages;
  let releaseHistory, snapshotTaken;
  const gate = new Promise((resolve) => { releaseHistory = resolve; });
  const snapshot = new Promise((resolve) => { snapshotTaken = resolve; });
  let delayHistory = true;
  stores.roomStore.messages = async (roomId) => {
    const history = await originalHistory(roomId);
    if (delayHistory) { delayHistory = false; snapshotTaken(); await gate; }
    return history;
  };
  const delivered = new Promise((resolve) => outsider.once('room:message', resolve));
  const joining = emit(outsider, 'room:join', { roomId: id });
  await snapshot;
  const sent = await emit(one, 'room:message', { roomId: id, text: 'What information should we remember?' });
  assert.equal((await delivered).id, sent.data.id);
  releaseHistory();
  assert.equal((await joining).data.messages.length, 0);
  assert.equal(sent.data.name, 'One');
  one.disconnect();
  const reconnected = await client('one');
  assert.equal((await emit(reconnected, 'room:join', { roomId: id })).data.messages[0].text, sent.data.text);
  await stores.roomStore.leave(id, 'one');
  assert.equal((await emit(reconnected, 'room:message', { roomId: id, text: 'Not allowed' })).error.code, 'ROOM_NOT_FOUND');
});
