import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError, isInvalidAuthError } from './errors.js';
import { courseSequence, getProblem, publicProblem } from './problems.js';
import { evaluateResults } from './jdoodle.js';
import { createLearningRouter, requirePlan } from './learning.js';
import { createRoomsRouter } from './rooms.js';
import { createEvaluationRouter, requireStudyPhase } from './evaluation.js';
import { createAiProvider, createAiRouter } from './ai.js';

const attemptSchema = z.object({
  problemId: z.string().refine((id) => !!getProblem(id)),
  source: z.string().min(1).max(20000).refine((source) => source.trim().length > 0),
  mode: z.enum(['samples', 'submit']),
  studySessionId: z.string().uuid().optional(),
}).strict();

function publicAttempt(id, attempt) {
  const { problemId, mode, status, createdAt, finishedAt, results, error } = attempt;
  return { id, problemId, mode, status, createdAt, finishedAt: finishedAt ?? null, results: results ?? [], error: error ?? null };
}

export function createApp({ verifyToken, store, learningStore, roomStore, evaluationStore, aiProvider = createAiProvider(), researcherUids = [], notifyRoom = async () => {}, runner, origins, trustProxyHops = 0, now = Date.now, logger = console }) {
  const app = express();
  app.locals.pendingAttempts = new Set();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxyHops);
  app.use(helmet());
  app.use(cors({
    origin(origin, callback) {
      if (!origin || origins.includes(origin)) return callback(null, true);
      callback(new AppError(403, 'ORIGIN_NOT_ALLOWED', 'This frontend origin is not allowed.'));
    },
  }));
  app.use(express.json({ limit: '128kb' }));
  app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'hashtogether-backend' }));
  app.use('/api', rateLimit({
    windowMs: 60000, limit: 120,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait one minute.' } },
  }));
  app.use('/api', async (req, _res, next) => {
    const match = /^Bearer (\S+)$/i.exec(req.get('Authorization') ?? '');
    if (!match) throw new AppError(401, 'AUTH_REQUIRED', 'Sign in to continue.');
    try {
      req.user = await verifyToken(match[1]);
    } catch (error) {
      if (isInvalidAuthError(error)) {
        throw new AppError(401, 'AUTH_INVALID', 'Your session is invalid or expired. Sign in again.');
      }
      logger.error({ code: 'AUTH_SERVICE_UNAVAILABLE' });
      throw new AppError(503, 'AUTH_SERVICE_UNAVAILABLE', 'Authentication could not be verified. Please try again later.');
    }
    next();
  });
  app.get('/api/problems', (_req, res) => res.json({ language: 'Python', topic: 'Hash maps', problems: courseSequence }));
  app.get('/api/problems/:id', (req, res) => {
    const problem = getProblem(req.params.id);
    if (!problem || problem.studyOnly) throw new AppError(404, 'PROBLEM_NOT_FOUND', 'This problem is not available yet.');
    res.json(publicProblem(problem));
  });
  app.use('/api/learning', createLearningRouter({ learningStore, store, now }));
  app.use('/api/ai', createAiRouter({ aiProvider, learningStore, evaluationStore, now }));
  if (evaluationStore) app.use('/api/study', createEvaluationRouter({ evaluationStore, learningStore, store, now, researcherUids }));
  app.use('/api/rooms', createRoomsRouter({ roomStore, now, notifyRoom }));
  const executionLimit = rateLimit({
    windowMs: 60000, limit: 5,
    keyGenerator: (req) => req.user.uid,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: { code: 'EXECUTION_RATE_LIMITED', message: 'You can start five attempts per minute. Please wait before running again.' } },
  });

  async function executeAttempt(id, attempt, tests) {
    try {
      await store.update(id, { status: 'running' });
      const submissions = await runner.execute(attempt.source, tests);
      const results = evaluateResults(tests, submissions, attempt.mode);
      const current = await store.get(id);
      if (!['queued', 'running'].includes(current.status)) return;
      await store.update(id, {
        status: results.every((result) => result.passed) ? 'passed' : 'failed',
        results, finishedAt: now(),
      });
    } catch (error) {
      logger.error({ code: error instanceof AppError ? error.code : 'EXECUTION_FAILED', errorType: error.name });
      await store.update(id, {
        status: 'error', finishedAt: now(),
        error: {
          code: error instanceof AppError ? error.code : 'EXECUTION_FAILED',
          message: error instanceof AppError ? error.message : 'The attempt could not be completed. Please try again later.',
        },
      });
    }
  }

  app.post('/api/attempts', executionLimit, async (req, res) => {
    const parsed = attemptSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'INVALID_ATTEMPT', 'Choose an available problem, a valid mode, and non-empty Python code (up to 20,000 characters).');
    const { problemId, source, mode, studySessionId } = parsed.data;
    let studyStage;
    let studyCondition;
    if (studySessionId) {
      const session = await evaluationStore?.get(req.user.uid);
      const stage = requireStudyPhase(session, req.user.uid, problemId, studySessionId);
      studyStage = session.stage;
      studyCondition = stage.condition;
      if (studyCondition !== 'plain') requirePlan(await learningStore.forSession(studySessionId).get(req.user.uid, problemId));
    } else {
      if (getProblem(problemId).studyOnly) throw new AppError(404, 'PROBLEM_NOT_FOUND', 'This task is available only in a study session.');
      requirePlan(await learningStore.get(req.user.uid, problemId));
    }
    const problem = getProblem(problemId);
    const tests = mode === 'samples' ? problem.tests.filter((test) => test.visible) : problem.tests;
    const attempt = { uid: req.user.uid, problemId, mode, source, provider: 'jdoodle', status: 'queued', createdAt: now(), results: [] };
    if (studySessionId) Object.assign(attempt, { studySessionId, studyStage, studyCondition });
    const id = await store.create(attempt);
    res.status(202).json(publicAttempt(id, attempt));
    const completion = executeAttempt(id, attempt, tests).catch((error) => {
      logger.error({ code: 'ATTEMPT_PERSISTENCE_FAILED', errorType: error.name });
    });
    app.locals.pendingAttempts.add(completion);
    completion.then(() => app.locals.pendingAttempts.delete(completion));
  });
  app.get('/api/attempts/:id', async (req, res) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(req.params.id)) throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found.');
    const id = req.params.id;
    const attempt = await store.get(id);
    if (!attempt || attempt.uid !== req.user.uid) throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found.');
    if (!['queued', 'running'].includes(attempt.status)) return res.json(publicAttempt(id, attempt));
    if (now() - attempt.createdAt > 90000) {
      const changes = { status: 'error', finishedAt: now(), error: { code: 'EXECUTION_TIMEOUT', message: 'The execution service did not finish within 90 seconds. Please retry later.' } };
      await store.update(id, changes);
      return res.json(publicAttempt(id, { ...attempt, ...changes }));
    }
    res.json(publicAttempt(id, attempt));
  });
  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Endpoint not found.')));
  app.use((error, _req, res, _next) => {
    if (error instanceof AppError) {
      logger.error({ code: error.code, status: error.status });
      return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    }
    if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
      return res.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: { code: 'INVALID_BODY', message: 'Send valid JSON smaller than 128 KB.' } });
    }
    logger.error({ code: 'INTERNAL_ERROR', errorType: error.name });
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'The request could not be completed. Please try again later.' } });
  });
  return app;
}
