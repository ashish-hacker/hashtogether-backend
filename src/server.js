import 'dotenv/config';
import { readConfig } from './config.js';
import { createFirebase } from './firebase.js';
import { createJDoodle } from './jdoodle.js';
import { createApp } from './app.js';

const config = readConfig(process.env);
const firebase = createFirebase(config);
const app = createApp({
  ...firebase,
  runner: createJDoodle(config),
  origins: config.origins,
  trustProxyHops: config.TRUST_PROXY_HOPS,
});
const server = app.listen(config.PORT, () => console.info(`HashTogether API listening on port ${config.PORT}`));
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    server.close(async () => {
      await Promise.allSettled([...app.locals.pendingAttempts]);
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 45000).unref();
  });
}
