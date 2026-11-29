import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createAiProvider } from '../src/ai.js';
import { createApp } from '../src/app.js';
import { getProblem } from '../src/problems.js';

const key = 'test-key-not-a-real-credential';
const feedback = { observations: ['Your plan remembers prior values.'], questions: ['What happens on an empty list?'], nextStep: 'Trace an edge case.' };
const learnerInput = {
  problem: { title: getProblem('duplicate-detection').title, statement: getProblem('duplicate-detection').statement },
  restatement: 'Detect repeated values.', plan: 'Check before adding.', source: 'print(False)',
};
const input = { provider: 'openai', apiKey: key, model: 'gpt-5-mini', consent: true, problemId: 'duplicate-detection', input: learnerInput };
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

test('provider adapters use fixed endpoints, header credentials, bounded structured feedback and no hidden content', async () => {
  const calls = [];
  const provider = createAiProvider(async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/v1/models')) return response({ data: [{ id: 'gpt-5-mini' }, { id: 'whisper-1' }] });
    if (url.includes('?pageSize=')) return response({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] });
    return url.endsWith('/responses') ?
      response({ output: [{ content: [{ type: 'output_text', text: JSON.stringify(feedback) }] }] }) :
      response({ candidates: [{ content: { parts: [{ text: JSON.stringify(feedback) }] } }] });
  });
  const signal = AbortSignal.timeout(2000);
  assert.deepEqual(await provider.models(input, signal), { models: ['gpt-5-mini'] });
  assert.deepEqual(await provider.analyze(input, signal), feedback);
  const openai = calls.at(-1);
  const body = JSON.parse(openai.options.body);
  assert.equal(body.store, false);
  assert.equal(body.max_output_tokens, 1200);
  assert.deepEqual(JSON.parse(body.input), learnerInput);
  assert.ok(!openai.options.body.includes(key));
  assert.ok(!openai.url.includes(key));
  assert.equal(openai.options.redirect, 'error');
  const gemini = { ...input, provider: 'gemini', model: 'gemini-2.5-flash' };
  assert.deepEqual(await provider.models(gemini, signal), { models: ['gemini-2.5-flash'] });
  assert.deepEqual(await provider.analyze(gemini, signal), feedback);
  const google = calls.at(-1);
  assert.equal(google.options.headers['x-goog-api-key'], key);
  const googleBody = JSON.parse(google.options.body);
  assert.deepEqual(JSON.parse(googleBody.contents[0].parts[0].text), learnerInput);
  assert.equal(googleBody.generationConfig.maxOutputTokens, 1200);
});

test('provider errors never expose credentials or raw payloads, never retry, and invalid feedback cannot claim success', async () => {
  for (const [status, code] of [[401, 'AI_CREDENTIAL_REJECTED'], [429, 'AI_QUOTA'], [500, 'AI_PROVIDER_ERROR']]) {
    let calls = 0;
    const provider = createAiProvider(async () => { calls++; return response({ error: { message: key } }, status); });
    await assert.rejects(provider.analyze(input, AbortSignal.timeout(1000)), (error) => error.code === code && !error.message.includes(key));
    assert.equal(calls, 1);
  }
  const malformed = createAiProvider(async () => response({ output: [] }));
  await assert.rejects(malformed.analyze(input, AbortSignal.timeout(1000)), (error) => error.code === 'AI_INCOMPLETE_FEEDBACK');
  const truncated = createAiProvider(async () => response({ status: 'incomplete', output: [{ content: [{ type: 'output_text', text: JSON.stringify(feedback) }] }] }));
  await assert.rejects(truncated.analyze(input, AbortSignal.timeout(1000)), (error) => error.code === 'AI_INCOMPLETE_FEEDBACK');
  const oversized = createAiProvider(async () => new Response('x'.repeat(1024 * 1024 + 1)));
  await assert.rejects(oversized.analyze(input, AbortSignal.timeout(1000)), (error) => error.code === 'AI_INVALID_RESPONSE');
  const echoed = createAiProvider(async () => response({ output: [{ content: [{ type: 'output_text', text: JSON.stringify({ ...feedback, nextStep: key }) }] }] }));
  assert.equal((await echoed.analyze(input, AbortSignal.timeout(1000))).nextStep, '[redacted]');
  const redirected = createAiProvider(async (_url, options) => {
    assert.equal(options.redirect, 'error');
    throw new Error(key);
  });
  await assert.rejects(redirected.analyze(input, AbortSignal.timeout(1000)), (error) => error.code === 'AI_UNAVAILABLE' && !error.message.includes(key));
});

test('Groq uses its own key/catalog and bounded chat completions with model-specific JSON modes', async () => {
  const calls = [];
  const provider = createAiProvider(async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/models')) return response({ data: [
      { id: 'openai/gpt-oss-20b', active: true }, { id: 'llama-3.3-70b-versatile', active: true },
      { id: 'whisper-large-v3' }, { id: 'unknown/tool-model' }, { id: 'llama-3.1-8b-instant', active: false },
    ] });
    return response({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(feedback) } }] });
  });
  const groq = { ...input, provider: 'groq', model: 'openai/gpt-oss-20b' };
  const signal = AbortSignal.timeout(2000);
  assert.deepEqual(await provider.models(groq, signal), { models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-20b'] });
  assert.equal(calls[0].url, 'https://api.groq.com/openai/v1/models');
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${key}`);
  assert.deepEqual(await provider.analyze(groq, signal), feedback);
  const strict = calls.at(-1);
  const body = JSON.parse(strict.options.body);
  assert.equal(strict.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(body.model, 'openai/gpt-oss-20b');
  assert.equal(body.response_format.json_schema.strict, true);
  assert.equal(body.max_completion_tokens, 1200);
  assert.deepEqual(JSON.parse(body.messages[1].content), learnerInput);
  assert.ok(!strict.options.body.includes(key));
  await provider.analyze({ ...groq, model: 'llama-3.3-70b-versatile' }, signal);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body).response_format, { type: 'json_object' });
  const truncated = createAiProvider(async () => response({ choices: [{ finish_reason: 'length', message: { content: JSON.stringify(feedback) } }] }));
  await assert.rejects(truncated.analyze(groq, signal), (error) => error.code === 'AI_INCOMPLETE_FEEDBACK');
  let attempts = 0;
  const limited = createAiProvider(async () => { attempts++; return response({ error: { message: key } }, 429); });
  await assert.rejects(limited.analyze(groq, signal), (error) => error.code === 'AI_QUOTA' && !error.message.includes(key));
  assert.equal(attempts, 1);
});

function fixture({ study = null, plan = true, analyze } = {}) {
  const events = [];
  const calls = [];
  const app = createApp({
    verifyToken: async (token) => ({ uid: token }), store: {}, runner: {}, origins: [], logger: { error() {} },
    evaluationStore: { async get() { return study; } },
    learningStore: {
      async get() { return plan ? { restatement: 'Task', plan: 'Approach' } : null; },
      async recordAi(_uid, _problemId, event) { events.push(event); },
    },
    aiProvider: {
      async models(credentials) { calls.push(credentials); return { models: ['gpt-5-mini'] }; },
      async analyze(credentials) { calls.push(credentials); return analyze ? analyze() : feedback; },
    },
  });
  return { app, events, calls };
}
const auth = (call) => call.set('Authorization', 'Bearer learner');

test('AI requires authentication and explicit consent, logs metadata separately, and refuses study/transfer and unsafe model inputs', async () => {
  const { app, calls, events } = fixture();
  await request(app).post('/api/ai/connect').send({ provider: 'openai', apiKey: key, consent: true }).expect(401);
  await auth(request(app).post('/api/ai/analyze')).send({ ...input, consent: false }).expect(400);
  await auth(request(app).post('/api/ai/analyze')).send({ ...input, model: '../secret' }).expect(400);
  await auth(request(app).post('/api/ai/analyze')).send({ ...input, problemId: 'inventory-reconciliation' }).expect(403);
  await auth(request(app).post('/api/ai/analyze')).send({ ...input, studySessionId: 'study' }).expect(403);
  const result = await auth(request(app).post('/api/ai/analyze')).send(input).expect(200);
  assert.equal(result.body.advisory, true);
  assert.deepEqual(result.body.feedback, feedback);
  assert.equal(calls.length, 1);
  assert.deepEqual(events.map((event) => event.status), ['requested', 'completed']);
  assert.ok(!JSON.stringify(events).includes(key));
  assert.ok(!JSON.stringify(events).includes(learnerInput.source));
  const studied = fixture({ study: { status: 'active' } });
  await auth(request(studied.app).post('/api/ai/analyze')).send(input).expect(403);
  assert.equal(studied.calls.length, 0);
  const unplanned = fixture({ plan: false });
  await auth(request(unplanned.app).post('/api/ai/analyze')).send(input).expect(409);
  assert.equal(unplanned.calls.length, 0);
});

test('connection requires separate consent and concurrent analysis cannot duplicate provider spending', async () => {
  let release, started;
  const gate = new Promise((resolve) => { release = resolve; });
  const launched = new Promise((resolve) => { started = resolve; });
  const { app, calls } = fixture({ analyze: async () => { started(); await gate; return feedback; } });
  await auth(request(app).post('/api/ai/connect')).send({ provider: 'openai', apiKey: key, consent: false }).expect(400);
  assert.equal(calls.length, 0);
  const connected = await auth(request(app).post('/api/ai/connect')).send({ provider: 'openai', apiKey: key, consent: true }).expect(200);
  assert.deepEqual(connected.body, { models: ['gpt-5-mini'] });
  const pending = auth(request(app).post('/api/ai/analyze')).send(input).then((result) => result);
  await launched;
  await auth(request(app).post('/api/ai/analyze')).send(input).expect(409);
  release();
  assert.equal((await pending).status, 200);
  assert.equal(calls.length, 2);
});

test('Groq is available through authenticated routes with the same study/transfer restrictions', async () => {
  const { app, calls } = fixture();
  const groq = { ...input, provider: 'groq', model: 'openai/gpt-oss-20b' };
  await auth(request(app).post('/api/ai/connect')).send({ provider: 'groq', apiKey: key, consent: true }).expect(200);
  await auth(request(app).post('/api/ai/analyze')).send({ ...groq, model: 'external/arbitrary-model' }).expect(400);
  await auth(request(app).post('/api/ai/analyze')).send({ ...groq, problemId: 'inventory-reconciliation' }).expect(403);
  await auth(request(app).post('/api/ai/analyze')).send(groq).expect(200);
  assert.equal(calls.at(-1).provider, 'groq');
  const study = fixture({ study: { status: 'active' } });
  await auth(request(study.app).post('/api/ai/analyze')).send(groq).expect(403);
  assert.equal(study.calls.length, 0);
});
