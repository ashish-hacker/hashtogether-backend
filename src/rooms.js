import { randomBytes, createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { AppError } from './errors.js';
import { getProblem } from './problems.js';

export const roomIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const messageSchema = z.object({ roomId: roomIdSchema, text: z.string().trim().min(1).max(1000) }).strict();
const alias = z.string().trim().min(1).max(40);
export const inviteHash = (token) => createHash('sha256').update(token).digest('hex');

export function requireMember(room, uid) {
  if (!room || room.status !== 'active' || !room.members.some((member) => member.uid === uid)) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found or you are no longer a member.');
  }
}

export function publicRoom(id, room) {
  const { name, visibility, ownerId, members, problemId, createdAt, status } = room;
  return { id, name, visibility, ownerId, members, problemId, createdAt, status };
}

export function joinRoom(room, uid, name, hash) {
  if (!room || room.status !== 'active') throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.');
  if ((room.visibility === 'private' || hash !== undefined) && hash !== room.inviteHash) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'The invite is invalid or a valid private invite is required.');
  }
  if (room.members.some((member) => member.uid === uid)) return room;
  if (room.members.length >= 3) throw new AppError(409, 'ROOM_FULL', 'This room already has three learners.');
  return { ...room, members: [...room.members, { uid, name }], memberIds: [...room.memberIds, uid] };
}

export function leaveRoom(room, uid) {
  requireMember(room, uid);
  const members = room.members.filter((member) => member.uid !== uid);
  return { ...room, members, memberIds: members.map((member) => member.uid),
    ownerId: room.ownerId === uid ? members[0]?.uid ?? null : room.ownerId,
    status: members.length ? 'active' : 'closed' };
}

export function createRoomsRouter({ roomStore, now, notifyRoom }) {
  const router = Router();
  const notify = async (id, room) => { await notifyRoom(id, room); return publicRoom(id, room); };
  router.get('/', async (_req, res) => {
    const rooms = await roomStore.listPublic();
    res.json({ rooms: rooms.map(({ id, data }) => publicRoom(id, data)) });
  });
  router.get('/mine', async (req, res) => {
    const rooms = await roomStore.listMine(req.user.uid);
    res.json({ rooms: rooms.map(({ id, data }) => publicRoom(id, data)) });
  });
  router.post('/', async (req, res) => {
    const parsed = z.object({
      name: z.string().trim().min(1).max(60), alias,
      visibility: z.enum(['private', 'public']), problemId: z.string(),
    }).strict().safeParse(req.body);
    if (!parsed.success || !getProblem(parsed.data.problemId) || getProblem(parsed.data.problemId).studyOnly) throw new AppError(400, 'INVALID_ROOM', 'Choose a name, display name, visibility, and available problem.');
    const token = randomBytes(24).toString('base64url');
    const { alias: name, ...details } = parsed.data;
    const room = { ...details, ownerId: req.user.uid, members: [{ uid: req.user.uid, name }],
      memberIds: [req.user.uid], inviteHash: inviteHash(token), createdAt: now(), status: 'active' };
    const id = await roomStore.create(room);
    res.status(201).json({ room: publicRoom(id, room), invite: `${id}.${token}` });
  });
  router.post('/join', async (req, res) => {
    const parsed = z.object({ alias, roomId: roomIdSchema.optional(), invite: z.string().max(300).optional() }).strict().safeParse(req.body);
    if (!parsed.success || Number(!!parsed.data.roomId) + Number(!!parsed.data.invite) !== 1) throw new AppError(400, 'INVALID_INVITE', 'Enter a room invitation code or choose a public room.');
    let id = parsed.data.roomId;
    let hash;
    if (parsed.data.invite) {
      const match = /^([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{32})$/.exec(parsed.data.invite);
      if (!match) throw new AppError(400, 'INVALID_INVITE', 'The invitation code is invalid.');
      id = match[1];
      hash = inviteHash(match[2]);
    }
    const room = await roomStore.join(id, req.user.uid, parsed.data.alias, hash);
    res.json(await notify(id, room));
  });
  router.param('id', (req, _res, next, id) => {
    if (!roomIdSchema.safeParse(id).success) throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.');
    next();
  });
  router.get('/:id', async (req, res) => res.json(publicRoom(req.params.id, await roomStore.getForMember(req.params.id, req.user.uid))));
  router.get('/:id/messages', async (req, res) => {
    await roomStore.getForMember(req.params.id, req.user.uid);
    res.json({ messages: await roomStore.messages(req.params.id) });
  });
  router.post('/:id/leave', async (req, res) => {
    await notify(req.params.id, await roomStore.leave(req.params.id, req.user.uid));
    res.json({ left: true });
  });
  router.post('/:id/problem', async (req, res) => {
    const parsed = z.object({ problemId: z.string() }).strict().safeParse(req.body);
    if (!parsed.success || !getProblem(parsed.data.problemId) || getProblem(parsed.data.problemId).studyOnly) throw new AppError(400, 'INVALID_PROBLEM', 'Choose an available problem.');
    res.json(await notify(req.params.id, await roomStore.selectProblem(req.params.id, req.user.uid, parsed.data.problemId)));
  });
  router.post('/:id/invite', async (req, res) => {
    const token = randomBytes(24).toString('base64url');
    await roomStore.replaceInvite(req.params.id, req.user.uid, inviteHash(token));
    res.json({ invite: `${req.params.id}.${token}` });
  });
  return router;
}
