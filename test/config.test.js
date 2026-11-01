import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../src/config.js';

const env = {
  FRONTEND_ORIGINS: 'http://localhost:5173',
  FIREBASE_PROJECT_ID: 'test-project',
  GOOGLE_APPLICATION_CREDENTIALS: 'outside-repository.json',
  JUDGE0_URL: 'https://runner.example',
  JUDGE0_API_KEY: 'test-only',
  JUDGE0_PYTHON_LANGUAGE_ID: '71',
};

test('configuration rejects missing credentials, ambiguous credential sources and broad origins', () => {
  assert.throws(() => readConfig({ ...env, JUDGE0_API_KEY: '' }), /JUDGE0_API_KEY/);
  assert.throws(() => readConfig({ ...env, FIREBASE_SERVICE_ACCOUNT_BASE64: 'test' }), /exactly one/);
  assert.throws(() => readConfig({ ...env, FRONTEND_ORIGINS: '*' }));
  assert.throws(() => readConfig({ ...env, NODE_ENV: 'production' }), /HTTPS/);
  assert.deepEqual(readConfig(env).origins, ['http://localhost:5173']);
});
