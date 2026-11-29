import { randomInt, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { AppError } from './errors.js';
import { getProblem, publicProblem } from './problems.js';
import { createLearningRouter } from './learning.js';

export const protocolVersion = 'hashtogether-pilot-v1';
export function studyRunRef(db, session) {
  const root = db.collection('studySessions').doc(session.uid);
  return session.storageVersion === 2 ? root.collection('runs').doc(session.id) : root;
}
export const rubric = [
  { key: 'pattern', title: 'Identify the pattern', anchors: ['Absent or incorrect', 'Relevant but vague', 'Accurate and specific to the task'] },
  { key: 'justification', title: 'Justify the approach', anchors: ['Absent or incorrect', 'Plausible but incomplete', 'Explains why the approach works with sound reasoning'] },
  { key: 'edgeCases', title: 'Consider edge cases', anchors: ['Absent or incorrect', 'Names a relevant case without explaining handling', 'Explains a relevant boundary case and how it is handled'] },
];

export function studyStages(arm) {
  const variants = arm < 2 ? ['first-unique-character', 'study-first-unique-number'] : ['study-first-unique-number', 'first-unique-character'];
  const conditions = arm % 2 === 0 ? ['scaffolded', 'plain'] : ['plain', 'scaffolded'];
  return [
    { name: 'Baseline', problemId: 'duplicate-detection', condition: 'plain' },
    ...variants.map((problemId, index) => ({ name: `Practice ${index + 1}`, problemId, condition: conditions[index] })),
    { name: 'Transfer', problemId: 'inventory-reconciliation', condition: 'transfer' },
  ];
}

export function requireStudyPhase(session, uid, problemId, sessionId) {
  if (!session || session.uid !== uid || session.id !== sessionId) throw new AppError(404, 'STUDY_NOT_FOUND', 'Study session not found.');
  const stage = studyStages(session.arm)[session.stage];
  if (session.status !== 'active' || stage?.problemId !== problemId) throw new AppError(409, 'STUDY_PHASE', 'This problem is not the active study task.');
  return stage;
}

export function studyProblem(session) {
  const stage = studyStages(session.arm)[session.stage];
  if (!stage || session.status !== 'active') return null;
  const problem = getProblem(stage.problemId);
  return publicProblem(stage.condition === 'scaffolded' ? problem : { ...problem, hints: [] });
}

function sessionView(session) {
  if (!session) return null;
  const { uid, ...content } = session;
  void uid;
  return { ...content, stages: studyStages(session.arm), problem: studyProblem(session) };
}

const text = z.string().trim().max(4000);
const scale = z.number().int().min(1).max(5);
const workloadSchema = z.object({
  mental: z.number().int().min(0).max(100),
  physical: z.number().int().min(0).max(100),
  temporal: z.number().int().min(0).max(100),
  performance: z.number().int().min(0).max(100),
  effort: z.number().int().min(0).max(100),
  frustration: z.number().int().min(0).max(100),
}).strict();
const exitSchema = z.object({
  usability: z.array(scale).length(10),
  groupExperience: z.boolean(),
  presence: z.array(scale).length(3).nullable(),
  feedback: text,
}).strict().refine((value) => value.groupExperience ? value.presence !== null : value.presence === null);

export function surveyScores(exit) {
  return { usabilityIndex: exit.usability.reduce((total, value, index) => total + (index % 2 === 0 ? value - 1 : 5 - value), 0) * 2.5 };
}

export function createEvaluationRouter({ evaluationStore, learningStore, store, now, researcherUids }) {
  const router = Router();
  const isResearcher = (req) => researcherUids.includes(req.user.uid);
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', async (req, res) => {
    const session = await evaluationStore.get(req.user.uid);
    res.json({ protocolVersion, rubric, researcher: isResearcher(req), session: session ? {
      ...sessionView(session), currentAttempt: await evaluationStore.latestAttempt(session),
    } : null });
  });
  router.post('/enroll', async (req, res) => {
    const parsed = z.object({
      consent: z.literal(true), protocolVersion: z.literal(protocolVersion), pilot: z.boolean(),
      restartWithdrawnSessionId: z.string().uuid().optional(),
      background: z.object({ pythonConfidence: scale, hashMapConfidence: scale, priorPractice: z.enum(['none', 'some', 'frequent']), priorExposure: z.boolean() }).strict(),
    }).strict().safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'INVALID_CONSENT', 'Confirm consent and complete the background questions.');
    const { restartWithdrawnSessionId, ...consent } = parsed.data;
    res.json(sessionView(await evaluationStore.enroll(req.user.uid, {
      id: randomUUID(), uid: req.user.uid, ...consent, storageVersion: 2, arm: randomInt(4), stage: 0, status: 'active',
      startedAt: now(), stageSurveys: {}, exit: null, withdrawnAt: null,
    }, restartWithdrawnSessionId)));
  });
  router.post('/withdraw', async (req, res) => res.json(sessionView(await evaluationStore.withdraw(req.user.uid, now()))));
  router.post('/advance', async (req, res) => {
    const parsed = z.object({ stage: z.number().int().min(0).max(3), attemptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), workload: workloadSchema, externalHelp: z.boolean(), notes: text }).strict().safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'INVALID_SURVEY', 'Complete the task workload survey and select a finished full submission.');
    res.json(sessionView(await evaluationStore.advance(req.user.uid, parsed.data, now())));
  });
  router.post('/exit', async (req, res) => {
    const parsed = exitSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'INVALID_SURVEY', 'Complete the usability survey; answer presence questions only if you used a group room.');
    res.json(sessionView(await evaluationStore.finish(req.user.uid, { ...parsed.data, ...surveyScores(parsed.data), savedAt: now() })));
  });
  router.get('/export', async (req, res) => res.json(await evaluationStore.exportOwn(req.user.uid)));
  router.use('/learning/:sessionId', (req, _res, next) => {
    req.studySessionId = req.params.sessionId;
    req.learningStore = learningStore.forSession(req.studySessionId);
    next();
  }, createLearningRouter({ learningStore, store, now, allowStudyProblems: true }));
  router.use('/research', (req, _res, next) => {
    if (!isResearcher(req)) throw new AppError(403, 'RESEARCHER_REQUIRED', 'Researcher access is not enabled for this account.');
    next();
  });
  router.get('/research/export', async (_req, res) => res.json(await evaluationStore.exportResearch()));
  router.post('/research/rubric', async (req, res) => {
    const rating = z.object({
      sessionId: z.string().uuid(), attemptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
      target: z.enum(['plan', 'reflection']),
      scores: z.object({ pattern: z.number().int().min(0).max(2), justification: z.number().int().min(0).max(2), edgeCases: z.number().int().min(0).max(2) }).strict(),
      comment: text,
    }).strict().safeParse(req.body);
    if (!rating.success) throw new AppError(400, 'INVALID_RATING', 'Select plan or reflection and score all three rubric criteria from 0 to 2.');
    res.json(await evaluationStore.rate(req.user.uid, { ...rating.data, savedAt: now() }));
  });
  return router;
}
