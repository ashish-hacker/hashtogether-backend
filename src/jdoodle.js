import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { AppError } from './errors.js';

export const suiteScript = readFileSync(new URL('./suite.py', import.meta.url), 'utf8');

const caseSchema = z.object({
  status: z.enum(['executed', 'runtime_error', 'compilation_error', 'execution_incomplete']),
  stdout: z.string().max(8192),
  stderr: z.string().max(8192),
  compileOutput: z.string().max(8192),
});

function providerError(status) {
  if (status === 429) return new AppError(429, 'RUNNER_DAILY_LIMIT', 'JDoodle daily credits are exhausted. The Free plan resets at 23:55 UTC; no further execution is queued.');
  if ([400, 401, 403].includes(status)) return new AppError(503, 'RUNNER_CONFIGURATION_ERROR', 'JDoodle rejected the request. Check the server Client ID, Client Secret, API plan, and Python version index.');
  return new AppError(503, 'RUNNER_UNAVAILABLE', `JDoodle could not execute the request (status ${status}). Please try again later.`);
}

export function createJDoodle(config, fetchImpl = fetch) {
  return {
    async execute(source, tests) {
      let response;
      try {
        response = await fetchImpl('https://api.jdoodle.com/v1/execute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientId: config.JDOODLE_CLIENT_ID,
            clientSecret: config.JDOODLE_CLIENT_SECRET,
            language: 'python3',
            versionIndex: config.JDOODLE_PYTHON_VERSION_INDEX,
            script: suiteScript,
            stdin: Buffer.from(JSON.stringify({
              source: Buffer.from(source).toString('base64'),
              inputs: tests.map((test) => test.stdin),
            })).toString('base64'),
          }),
          signal: AbortSignal.timeout(30000),
        });
      } catch (error) {
        if (['TimeoutError', 'AbortError'].includes(error.name)) {
          throw new AppError(503, 'RUNNER_REQUEST_TIMEOUT', 'JDoodle did not respond within 30 seconds. This run may have consumed a credit; execution will not be retried automatically.');
        }
        throw new AppError(503, 'RUNNER_UNAVAILABLE', 'JDoodle could not be reached. Please try again later.');
      }
      if (!response.ok) throw providerError(response.status);
      let payload;
      try {
        payload = await response.json();
      } catch {
        throw new AppError(502, 'RUNNER_INVALID_RESPONSE', 'JDoodle returned an unreadable response.');
      }
      const parsed = z.object({
        statusCode: z.number().int(),
        output: z.string().optional(),
        error: z.string().nullable().optional(),
      }).safeParse(payload);
      if (!parsed.success) throw new AppError(502, 'RUNNER_INVALID_RESPONSE', 'JDoodle returned an invalid response.');
      if (parsed.data.statusCode !== 200) throw providerError(parsed.data.statusCode);
      if (parsed.data.error) throw new AppError(503, 'RUNNER_UNAVAILABLE', 'JDoodle reported an execution-service error. Please check provider access or retry later.');
      if (parsed.data.output === undefined) throw new AppError(502, 'RUNNER_INVALID_RESPONSE', 'JDoodle did not return program output.');
      let envelope;
      try {
        envelope = JSON.parse(parsed.data.output);
      } catch {
        // A provider timeout or early process exit can prevent the suite report.
        return tests.map(() => ({
          status: 'execution_incomplete', stdout: '', stderr: '',
          compileOutput: parsed.data.output.slice(0, 8192),
        }));
      }
      const results = z.object({ results: z.array(caseSchema) }).safeParse(envelope);
      if (!results.success || results.data.results.length !== tests.length) {
        throw new AppError(502, 'RUNNER_INVALID_RESPONSE', 'JDoodle did not return a complete test-suite report.');
      }
      return results.data.results;
    },
  };
}

function sameOutput(actual, expected) {
  try {
    return JSON.stringify(JSON.parse(actual)) === JSON.stringify(JSON.parse(expected));
  } catch {
    return false;
  }
}

export function evaluateResults(tests, submissions, mode) {
  const descriptions = {
    executed: 'Accepted',
    runtime_error: 'Runtime error',
    compilation_error: 'Compilation error',
    execution_incomplete: 'Execution did not complete (timeout, early exit, or altered runner output)',
  };
  return submissions.map((submission, index) => {
    const test = tests[index];
    const passed = submission.status === 'executed' && sameOutput(submission.stdout, test.expected);
    const result = {
      name: test.visible ? test.name : `Hidden test ${tests.slice(0, index + 1).filter((item) => !item.visible).length}`,
      visible: test.visible,
      diagnosticsAvailable: mode === 'samples' && test.visible,
      passed,
      status: submission.status === 'executed' && !passed ? 'Wrong answer' : descriptions[submission.status],
      time: null,
      memory: null,
    };
    if (test.visible) Object.assign(result, { stdin: test.stdin, expected: test.expected });
    // All cases share a sandbox. Even sample output in a full suite could echo hidden data.
    if (result.diagnosticsAvailable) {
      Object.assign(result, {
        stdout: submission.stdout, stderr: submission.stderr,
        compileOutput: submission.compileOutput, message: '',
      });
    }
    return result;
  });
}
