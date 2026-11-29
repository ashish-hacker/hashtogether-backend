import { AppError } from './errors.js';
import { protocolVersion, requireStudyPhase, studyStages, studyRunRef } from './evaluation.js';

export function createEvaluationStore(db) {
  const ref = (uid) => db.collection('studySessions').doc(uid);
  const value = (snap) => snap.exists ? snap.data() : null;
  function requireSession(session) {
    if (!session) throw new AppError(404, 'STUDY_NOT_FOUND', 'Study session not found.');
  }
  async function edit(uid, operation) {
    return db.runTransaction(async (tx) => {
      const session = value(await tx.get(ref(uid)));
      requireSession(session);
      const updated = await operation(session, tx);
      tx.set(ref(uid), updated);
      return updated;
    });
  }
  async function exportSession(session) {
    requireSession(session);
    const attempts = await db.collection('attempts').where('studySessionId', '==', session.id).get();
    const notes = await studyRunRef(db, session).collection('problems').get();
    const ratings = await studyRunRef(db, session).collection('ratings').get();
    const { uid, ...participant } = session;
    void uid;
    return {
      participant,
      learning: notes.docs.map((doc) => ({ problemId: doc.id, ...doc.data() })),
      attempts: attempts.docs.map((doc) => {
        const { uid, source, results, ...attempt } = doc.data();
        void uid; void source;
        return { id: doc.id, ...attempt, testCount: results?.length ?? 0, passedCount: results?.filter((item) => item.passed).length ?? 0 };
      }),
      ratings: ratings.docs.map((doc) => {
        const { reviewerUid, ...rating } = doc.data();
        void reviewerUid;
        return rating;
      }),
    };
  }
  return {
    async get(uid) { return value(await ref(uid).get()); },
    async latestAttempt(session) {
      const snapshot = await db.collection('attempts').where('studySessionId', '==', session.id).get();
      const latest = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
        .filter((attempt) => attempt.studyStage === session.stage && attempt.mode === 'submit')
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (!latest) return null;
      return { id: latest.id, mode: latest.mode, status: latest.status, results: latest.results ?? [], error: latest.error ?? null };
    },
    async enroll(uid, session, restartWithdrawnSessionId) {
      return db.runTransaction(async (tx) => {
        const existing = value(await tx.get(ref(uid)));
        if (existing && existing.status !== 'withdrawn') return existing;
        if (existing) {
          if (restartWithdrawnSessionId !== existing.id) throw new AppError(409, 'STUDY_RECONSENT_REQUIRED', 'Review the consent information again to start a new session after withdrawal.');
          tx.set(ref(uid).collection('history').doc(existing.id), existing);
          session = { ...session, repeatParticipation: true, background: { ...session.background, priorExposure: true } };
        } else if (restartWithdrawnSessionId) {
          throw new AppError(409, 'STUDY_RECONSENT_REQUIRED', 'The withdrawn session no longer matches. Reload the study page.');
        }
        const updated = { ...session, storageVersion: 2 };
        tx.set(ref(uid), updated);
        return updated;
      });
    },
    withdraw(uid, timestamp) {
      return edit(uid, (session) => ({ ...session, status: 'withdrawn', withdrawnAt: timestamp }));
    },
    advance(uid, input, timestamp) {
      return edit(uid, async (session, tx) => {
        const stage = studyStages(session.arm)[input.stage];
        requireStudyPhase(session, uid, stage?.problemId, session.id);
        if (session.stage !== input.stage) throw new AppError(409, 'STUDY_PHASE', 'This task survey has already been completed.');
        const attempt = value(await tx.get(db.collection('attempts').doc(input.attemptId)));
        if (!attempt || attempt.uid !== uid || attempt.studySessionId !== session.id || attempt.studyStage !== session.stage ||
            attempt.mode !== 'submit' || !['passed', 'failed'].includes(attempt.status)) {
          throw new AppError(409, 'STUDY_ATTEMPT_REQUIRED', 'Finish a full submission for the current study task before continuing; a failed submission is also eligible.');
        }
        const learning = value(await tx.get(studyRunRef(db, session).collection('problems').doc(stage.problemId)));
        if (stage.condition !== 'plain' && learning?.reflection?.attemptId !== input.attemptId) {
          throw new AppError(409, 'STUDY_REFLECTION_REQUIRED', 'Save your reflection for this submission before continuing.');
        }
        return { ...session, stage: session.stage + 1, stageSurveys: { ...session.stageSurveys,
          [session.stage]: { ...input, rawTlx: Object.values(input.workload).reduce((sum, score) => sum + score, 0) / 6, savedAt: timestamp } } };
      });
    },
    finish(uid, exit) {
      return edit(uid, (session) => {
        if (session.status !== 'active' || session.stage !== 4) throw new AppError(409, 'STUDY_PHASE', 'Complete the four study tasks before the exit survey.');
        return { ...session, exit, status: 'completed', finishedAt: exit.savedAt };
      });
    },
    async exportOwn(uid) {
      const current = value(await ref(uid).get());
      requireSession(current);
      const history = await ref(uid).collection('history').get();
      return { protocolVersion, sessions: await Promise.all([current, ...history.docs.map((doc) => doc.data())].map(exportSession)) };
    },
    async exportResearch() {
      const snapshot = await db.collection('studySessions').get();
      const sessions = snapshot.docs.map((doc) => doc.data()).filter((session) => session.status !== 'withdrawn');
      return { protocolVersion, exportedAt: Date.now(), sessions: await Promise.all(sessions.map(exportSession)) };
    },
    async rate(reviewerUid, rating) {
      const matches = await db.collection('studySessions').where('id', '==', rating.sessionId).limit(1).get();
      const candidate = matches.docs[0]?.data();
      requireSession(candidate);
      return db.runTransaction(async (tx) => {
        const session = value(await tx.get(ref(candidate.uid)));
        const attempt = value(await tx.get(db.collection('attempts').doc(rating.attemptId)));
        if (!session || session.status === 'withdrawn' || !attempt || attempt.studySessionId !== session.id ||
            attempt.mode !== 'submit' || !['passed', 'failed'].includes(attempt.status)) {
          throw new AppError(404, 'RATING_EVIDENCE_NOT_FOUND', 'Consented full-submission evidence not found.');
        }
        let evidence;
        if (rating.target === 'reflection') {
          const learning = value(await tx.get(studyRunRef(db, session).collection('problems').doc(attempt.problemId)));
          evidence = learning?.reflection?.attemptId === rating.attemptId ? learning.reflection : null;
        } else evidence = attempt.plan ? { restatement: attempt.restatement, plan: attempt.plan, review: attempt.planReview } : null;
        if (!evidence) throw new AppError(409, 'RATING_NO_EVIDENCE', 'There is no saved evidence for this rating target.');
        const saved = { ...rating, reviewerUid, evidence };
        tx.set(studyRunRef(db, session).collection('ratings').doc(`${rating.attemptId}-${rating.target}`), saved);
        return rating;
      });
    },
  };
}
