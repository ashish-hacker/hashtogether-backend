import { Server } from 'socket.io';
import { z } from 'zod';
import { AppError, isInvalidAuthError } from './errors.js';
import { messageSchema, publicRoom, roomIdSchema } from './rooms.js';

export function createChatServer(server, { verifyToken, roomStore, origins, now = Date.now, logger = console }) {
  const io = new Server(server, {
    cors: { origin: origins }, maxHttpBufferSize: 8192,
    allowRequest: (req, done) => done(null, !req.headers.origin || origins.includes(req.headers.origin)),
  });
  const recent = new Map();
  const channel = (id) => `room:${id}`;
  async function verify(token) {
    if (typeof token !== 'string' || !token) throw new AppError(401, 'AUTH_REQUIRED', 'Sign in to use group chat.');
    try { return await verifyToken(token); }
    catch (error) {
      const invalid = isInvalidAuthError(error);
      throw new AppError(invalid ? 401 : 503, invalid ? 'AUTH_INVALID' : 'AUTH_SERVICE_UNAVAILABLE',
        invalid ? 'Your session expired. Sign in again.' : 'Authentication is unavailable. Please retry later.');
    }
  }
  io.use(async (socket, next) => {
    try {
      const user = await verify(socket.handshake.auth.token);
      socket.data.uid = user.uid;
      next();
    } catch (error) {
      logger.error({ code: error.code, status: error.status });
      const failure = new Error(error.message);
      failure.data = { code: error.code };
      next(failure);
    }
  });
  async function notifyRoom(id, room) {
    for (const socket of await io.in(channel(id)).fetchSockets()) {
      if (room.status !== 'active' || !room.memberIds.includes(socket.data.uid)) {
        socket.emit('room:removed');
        await socket.leave(channel(id));
      } else socket.emit('room:updated', publicRoom(id, room));
    }
  }
  io.on('connection', (socket) => {
    function handle(event, operation) {
      socket.on(event, async (input, ack) => {
        try {
          if (typeof ack !== 'function') throw new AppError(400, 'ACK_REQUIRED', 'Chat requests must include a response callback.');
          const user = await verify(socket.handshake.auth.token);
          if (user.uid !== socket.data.uid) throw new AppError(401, 'AUTH_INVALID', 'Sign in again.');
          ack({ data: await operation(input) });
        } catch (error) {
          logger.error({ code: error instanceof AppError ? error.code : 'CHAT_FAILED', errorType: error.name });
          const failure = { error: { code: error instanceof AppError ? error.code : 'CHAT_FAILED',
            message: error instanceof AppError ? error.message : 'Chat could not be updated. Please retry.' } };
          if (typeof ack === 'function') ack(failure);
          else socket.emit('room:error', failure.error);
        }
      });
    }
    handle('room:join', async (input) => {
      const parsed = z.object({ roomId: roomIdSchema }).strict().safeParse(input);
      if (!parsed.success) throw new AppError(400, 'INVALID_ROOM', 'Choose a valid room.');
      const { roomId } = parsed.data;
      await roomStore.getForMember(roomId, socket.data.uid);
      await socket.join(channel(roomId));
      try {
        const messages = await roomStore.messages(roomId);
        const room = await roomStore.getForMember(roomId, socket.data.uid);
        return { room: publicRoom(roomId, room), messages };
      } catch (error) {
        await socket.leave(channel(roomId));
        throw error;
      }
    });
    handle('room:message', async (input) => {
      const parsed = messageSchema.safeParse(input);
      if (!parsed.success) throw new AppError(400, 'INVALID_MESSAGE', 'Write a message of 1 to 1,000 characters.');
      const { roomId, text } = parsed.data;
      if (!socket.rooms.has(channel(roomId))) throw new AppError(409, 'CHAT_NOT_JOINED', 'Reconnect to the room before sending.');
      const timestamp = now();
      for (const [uid, times] of recent) if (times.at(-1) < timestamp - 10000) recent.delete(uid);
      const times = (recent.get(socket.data.uid) ?? []).filter((time) => time > timestamp - 10000);
      if (times.length >= 10) throw new AppError(429, 'CHAT_RATE_LIMITED', 'Send at most ten messages per ten seconds.');
      recent.set(socket.data.uid, [...times, timestamp]);
      const message = await roomStore.send(roomId, socket.data.uid, text, timestamp);
      const room = await roomStore.getForMember(roomId, socket.data.uid);
      await notifyRoom(roomId, room);
      io.to(channel(roomId)).emit('room:message', message);
      return message;
    });
  });
  return { io, notifyRoom };
}
