import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError } from './errors.js';
import { courseSequence, getProblem, publicProblem } from './problems.js';
import { evaluateResults } from './judge0.js';

const attemptSchema = z.object({
  problemId: z.enum(['duplicate-detection', 'two-sum']),
  source: z.string().min(1).max(20000).refine((source) => source.trim().length > 0),
  mode: z.enum(['samples', 'submit']),
}).strict();

function publicAttempt(id, attempt) {
  const { problemId, mode, status, createdAt, finishedAt, results, error } = attempt;
  return { id, problemId, mode, status, createdAt, finishedAt: finishedAt ?? null, results: results ?? [], error: error ?? null };
}

export function createApp({ verifyToken, store, judge, origins, trustProxyHops = 0, now = Date.now, logger = console }) {
  const app = express();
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
      if (typeof error.code === 'string' && [
        'auth/id-token-expired', 'auth/id-token-revoked', 'auth/argument-error',
        'auth/invalid-id-token', 'auth/user-disabled', 'auth/user-not-found',
      ].includes(error.code)) {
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
    if (!problem) throw new AppError(404, 'PROBLEM_NOT_FOUND', 'This problem is not available yet.');
    res.json(publicProblem(problem));
  });
  const executionLimit = rateLimit({
    windowMs: 60000, limit: 5,
    keyGenerator: (req) => req.user.uid,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: { code: 'EXECUTION_RATE_LIMITED', message: 'You can start five attempts per minute. Please wait before running again.' } },
  });
  app.post('/api/attempts', executionLimit, async (req, res) => {
    const parsed = attemptSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'INVALID_ATTEMPT', 'Choose an available problem, a valid mode, and non-empty Python code (up to 20,000 characters).');
    const { problemId, source, mode } = parsed.data;
    const problem = getProblem(problemId);
    const tests = mode === 'samples' ? problem.tests.filter((test) => test.visible) : problem.tests;
    const attempt = { uid: req.user.uid, problemId, mode, source, status: 'queued', createdAt: now(), tokens: [], results: [] };
    const id = await store.create(attempt);
    try {
      const tokens = await judge.submit(source, tests);
      await store.update(id, { tokens });
    } catch (error) {
      await store.update(id, {
        status: 'error', finishedAt: now(),
        error: { code: error instanceof AppError ? error.code : 'EXECUTION_FAILED', message: error instanceof AppError ? error.message : 'The attempt could not be started. Please try again.' },
      });
      throw error;
    }
    res.status(202).json(publicAttempt(id, attempt));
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
    if (!attempt.tokens.length) return res.json(publicAttempt(id, attempt));
    const submissions = await judge.poll(attempt.tokens);
    let changes;
    if (submissions.some((submission) => submission.status.id <= 2)) {
      changes = { status: 'running' };
    } else if (submissions.some((submission) => submission.status.id >= 13)) {
      logger.error({ code: 'RUNNER_EXECUTION_ERROR' });
      changes = {
        status: 'error', finishedAt: now(),
        error: { code: 'RUNNER_EXECUTION_ERROR', message: 'The execution service encountered an internal error. Check provider configuration or retry later.' },
      };
    } else {
      const problem = getProblem(attempt.problemId);
      const tests = attempt.mode === 'samples' ? problem.tests.filter((test) => test.visible) : problem.tests;
      const results = evaluateResults(tests, submissions);
      changes = { status: results.every((result) => result.passed) ? 'passed' : 'failed', results, finishedAt: now() };
    }
    await store.update(id, changes);
    res.json(publicAttempt(id, { ...attempt, ...changes }));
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
