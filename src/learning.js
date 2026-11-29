import { Router } from 'express';
import { z } from 'zod';
import { AppError } from './errors.js';
import { getProblem } from './problems.js';

const note = z.string().trim().min(1).max(4000);
const reviewSchema = z.object({
  dryRuns: z.array(z.object({ input: note, expected: note, trace: note }).strict()).length(2),
  edgeCase: note,
  reasoning: note,
}).strict();
const planSchema = z.object({ restatement: note, plan: note, review: reviewSchema.optional() }).strict();
const reflectionSchema = z.object({
  attemptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  pattern: note, reasoning: note, nextStep: note,
}).strict();

export function emptyLearning() {
  return { restatement: '', plan: '', review: null, hintLog: [], aiLog: [], sampleRuns: 0, submissions: 0, startedAt: null, firstPassedAt: null, reflection: null };
}

function publicLearning(problem, record) {
  const data = { ...emptyLearning(), ...record };
  return { ...data, revealedHints: data.hintLog.map(({ tier, requestedAt }) => ({ tier, requestedAt, text: problem.hints[tier - 1] })) };
}

export function requirePlan(record) {
  if (!record?.restatement?.trim() || !record?.plan?.trim()) {
    throw new AppError(409, 'PLAN_REQUIRED', 'Restate the problem and save an approach before running code or requesting hints.');
  }
}

export function createLearningRouter({ learningStore, store, now, allowStudyProblems = false }) {
  const router = Router();
  router.param('problemId', (req, _res, next, id) => {
    req.problem = getProblem(id);
    if (!req.problem || (req.problem.studyOnly && !allowStudyProblems)) throw new AppError(404, 'PROBLEM_NOT_FOUND', 'Problem not found.');
    next();
  });
  router.get('/:problemId', async (req, res) => {
    res.json(publicLearning(req.problem, await (req.learningStore ?? learningStore).get(req.user.uid, req.problem.id)));
  });
  router.post('/:problemId/plan', async (req, res) => {
    const parsed = planSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'INVALID_PLAN', 'Complete the restatement and approach; if including a self-review, complete two dry runs, an edge case and correctness reasoning (1 to 4,000 characters per field).');
    res.json(publicLearning(req.problem, await (req.learningStore ?? learningStore).savePlan(req.user.uid, req.problem.id, parsed.data, now())));
  });
  router.post('/:problemId/hints', async (req, res) => {
    if (!req.problem.hints.length) throw new AppError(403, 'HINT_FREE_TRANSFER', 'This transfer problem intentionally has no authored hints.');
    const parsed = z.object({ tier: z.number().int().min(1).max(req.problem.hints.length) }).strict().safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'INVALID_HINT', 'Request an available hint tier.');
    const record = await (req.learningStore ?? learningStore).revealHint(req.user.uid, req.problem.id, parsed.data.tier, now());
    res.json(publicLearning(req.problem, record));
  });
  router.post('/:problemId/reflection', async (req, res) => {
    const parsed = reflectionSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'INVALID_REFLECTION', 'Complete all three reflection prompts (1 to 4,000 characters each).');
    const attempt = await store.get(parsed.data.attemptId);
    if (!attempt || attempt.uid !== req.user.uid || attempt.problemId !== req.problem.id || (attempt.studySessionId ?? null) !== (req.studySessionId ?? null)) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found.');
    }
    if (attempt.mode !== 'submit' || !['passed', 'failed'].includes(attempt.status)) {
      throw new AppError(409, 'REFLECTION_NOT_READY', 'Complete a full submission before reflecting on its feedback.');
    }
    res.json(publicLearning(req.problem, await (req.learningStore ?? learningStore).saveReflection(req.user.uid, req.problem.id, {
      ...parsed.data, status: attempt.status, savedAt: now(),
    })));
  });
  return router;
}
