import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../src/config.js';

const env = {
  FRONTEND_ORIGINS: 'http://localhost:5173',
  FIREBASE_PROJECT_ID: 'test-project',
  GOOGLE_APPLICATION_CREDENTIALS: 'outside-repository.json',
  JDOODLE_CLIENT_ID: 'test-client',
  JDOODLE_CLIENT_SECRET: 'test-secret',
  JDOODLE_PYTHON_VERSION_INDEX: '5',
};

test('configuration rejects missing credentials, ambiguous credential sources and broad origins', () => {
  assert.throws(() => readConfig({ ...env, JDOODLE_CLIENT_SECRET: '' }), /JDOODLE_CLIENT_SECRET/);
  assert.throws(() => readConfig({ ...env, JDOODLE_CLIENT_ID: '' }), /JDOODLE_CLIENT_ID/);
  assert.throws(() => readConfig({ ...env, JDOODLE_PYTHON_VERSION_INDEX: '3.11' }), /VERSION_INDEX/);
  assert.throws(() => readConfig({ ...env, FIREBASE_SERVICE_ACCOUNT_BASE64: 'test' }), /exactly one/);
  assert.throws(() => readConfig({ ...env, FRONTEND_ORIGINS: '*' }));
  assert.throws(() => readConfig({ ...env, NODE_ENV: 'production' }), /HTTPS/);
  assert.deepEqual(readConfig(env).origins, ['http://localhost:5173']);
});
