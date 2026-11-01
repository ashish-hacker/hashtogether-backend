import 'dotenv/config';
import { readConfig } from './config.js';
import { createFirebase } from './firebase.js';
import { createJudge0 } from './judge0.js';
import { createApp } from './app.js';

const config = readConfig(process.env);
const firebase = createFirebase(config);
const app = createApp({
  ...firebase,
  judge: createJudge0(config),
  origins: config.origins,
  trustProxyHops: config.TRUST_PROXY_HOPS,
});
const server = app.listen(config.PORT, () => console.info(`HashTogether API listening on port ${config.PORT}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  });
}
