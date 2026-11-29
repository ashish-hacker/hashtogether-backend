import { AppError } from './errors.js';
import { emptyLearning, requirePlan } from './learning.js';
import { joinRoom, leaveRoom, requireMember } from './rooms.js';
import { requireStudyPhase, studyRunRef } from './evaluation.js';

export function createStudyStores(db) {
  const sessionRef = (uid) => db.collection('studySessions').doc(uid);
  const learningRef = (uid, problemId, session) => (session ? studyRunRef(db, session) : db.collection('learners').doc(uid)).collection('problems').doc(problemId);
  const roomRef = (id) => db.collection('rooms').doc(id);
  const data = (snapshot) => snapshot.exists ? snapshot.data() : null;
  async function editLearning(uid, problemId, edit, sessionId) {
    return db.runTransaction(async (transaction) => {
      let session;
      if (sessionId) {
        session = data(await transaction.get(sessionRef(uid)));
        const stage = requireStudyPhase(session, uid, problemId, sessionId);
        if (stage.condition === 'plain') throw new AppError(403, 'STUDY_SUPPORT_DISABLED', 'Planning support, authored hints and reflection are unavailable in this study condition.');
      }
      const ref = learningRef(uid, problemId, session);
      const before = data(await transaction.get(ref)) ?? emptyLearning();
      const after = edit(before);
      transaction.set(ref, after);
      return after;
    });
  }
  async function editRoom(id, uid, edit) {
    const ref = roomRef(id);
    return db.runTransaction(async (transaction) => {
      const room = data(await transaction.get(ref));
      requireMember(room, uid);
      const updated = edit(room);
      transaction.set(ref, updated);
      return updated;
    });
  }
  const list = (snapshot) => snapshot.docs.map((doc) => ({ id: doc.id, data: doc.data() }));
  function makeLearningStore(sessionId) { return {
    async get(uid, problemId) {
      const session = sessionId ? data(await sessionRef(uid).get()) : null;
      if (sessionId) requireStudyPhase(session, uid, problemId, sessionId);
      return data(await learningRef(uid, problemId, session).get());
    },
    savePlan(uid, problemId, notes, timestamp) {
      return editLearning(uid, problemId, (before) => ({ ...before, ...notes, review: notes.review ?? null, startedAt: before.startedAt ?? timestamp }), sessionId);
    },
    revealHint(uid, problemId, tier, requestedAt) {
      return editLearning(uid, problemId, (before) => {
        requirePlan(before);
        if (tier <= before.hintLog.length) return before;
        if (tier !== before.hintLog.length + 1) throw new AppError(409, 'HINT_ORDER', 'Request the next hint tier, not a later tier.');
        return { ...before, hintLog: [...before.hintLog, { tier, requestedAt }] };
      }, sessionId);
    },
    saveReflection(uid, problemId, reflection) {
      return editLearning(uid, problemId, (before) => ({ ...before, reflection }), sessionId);
    },
    recordAi(uid, problemId, entry) {
      return editLearning(uid, problemId, (before) => ({ ...before, aiLog: [...(before.aiLog ?? []), entry].slice(-100) }), sessionId);
    },
  }; }
  const learningStore = { ...makeLearningStore(), forSession: makeLearningStore };
  const roomStore = {
    async create(room) { const ref = db.collection('rooms').doc(); await ref.set(room); return ref.id; },
    async getForMember(id, uid) { const room = data(await roomRef(id).get()); requireMember(room, uid); return room; },
    async listPublic() { return list(await db.collection('rooms').where('visibility', '==', 'public').where('status', '==', 'active').limit(30).get()); },
    async listMine(uid) { return list(await db.collection('rooms').where('memberIds', 'array-contains', uid).limit(30).get()); },
    async join(id, uid, name, hash) {
      const ref = roomRef(id);
      return db.runTransaction(async (transaction) => {
        const updated = joinRoom(data(await transaction.get(ref)), uid, name, hash);
        transaction.set(ref, updated);
        return updated;
      });
    },
    leave(id, uid) { return editRoom(id, uid, (room) => leaveRoom(room, uid)); },
    selectProblem(id, uid, problemId) {
      return editRoom(id, uid, (room) => {
        if (room.ownerId !== uid) throw new AppError(403, 'HOST_REQUIRED', 'Only the room host can change the group problem.');
        return { ...room, problemId };
      });
    },
    replaceInvite(id, uid, hash) {
      return editRoom(id, uid, (room) => {
        if (room.ownerId !== uid) throw new AppError(403, 'HOST_REQUIRED', 'Only the room host can create an invite.');
        return { ...room, inviteHash: hash };
      });
    },
    async messages(id) {
      const snapshot = await roomRef(id).collection('messages').orderBy('createdAt').limitToLast(100).get();
      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    },
    async send(id, uid, text, createdAt) {
      const ref = roomRef(id);
      const messageRef = ref.collection('messages').doc();
      return db.runTransaction(async (transaction) => {
        const room = data(await transaction.get(ref));
        requireMember(room, uid);
        const message = { uid, name: room.members.find((member) => member.uid === uid).name, text, createdAt };
        transaction.set(messageRef, message);
        return { id: messageRef.id, ...message };
      });
    },
  };
  const store = {
    async create(attempt) {
      const ref = db.collection('attempts').doc();
      await db.runTransaction(async (transaction) => {
        const session = attempt.studySessionId ? data(await transaction.get(sessionRef(attempt.uid))) : null;
        const stage = attempt.studySessionId ? requireStudyPhase(session, attempt.uid, attempt.problemId, attempt.studySessionId) : null;
        const progress = learningRef(attempt.uid, attempt.problemId, session);
        const record = data(await transaction.get(progress)) ?? emptyLearning();
        if (!stage || stage.condition !== 'plain') requirePlan(record);
        const counter = attempt.mode === 'samples' ? 'sampleRuns' : 'submissions';
        transaction.set(ref, { ...attempt, ...(session ? { studyStorageVersion: session.storageVersion ?? 1 } : {}),
          restatement: record.restatement, plan: record.plan, planReview: record.review ?? null,
          hintTiers: record.hintLog.map(({ tier }) => tier) });
        transaction.set(progress, { ...record, startedAt: record.startedAt ?? attempt.createdAt, [counter]: (record[counter] ?? 0) + 1 });
      });
      return ref.id;
    },
    async get(id) { return data(await db.collection('attempts').doc(id).get()); },
    async update(id, changes) {
      const ref = db.collection('attempts').doc(id);
      await db.runTransaction(async (transaction) => {
        const attempt = data(await transaction.get(ref));
        if (!attempt) throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found.');
        if (changes.status && !['queued', 'running'].includes(attempt.status)) return;
        const progress = learningRef(attempt.uid, attempt.problemId, attempt.studySessionId ? {
          uid: attempt.uid, id: attempt.studySessionId, storageVersion: attempt.studyStorageVersion,
        } : null);
        const record = data(await transaction.get(progress));
        transaction.update(ref, changes);
        if (changes.status === 'passed' && attempt.mode === 'submit' && record && record.firstPassedAt === null) {
          transaction.update(progress, { firstPassedAt: changes.finishedAt });
        }
      });
    },
  };
  return { learningStore, roomStore, store };
}
