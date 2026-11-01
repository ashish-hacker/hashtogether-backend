import { z } from 'zod';
import { AppError } from './errors.js';

const submissionSchema = z.object({
  token: z.string().min(1),
  status: z.object({ id: z.number().int(), description: z.string() }),
  stdout: z.string().nullable().optional(),
  stderr: z.string().nullable().optional(),
  compile_output: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
  time: z.string().nullable().optional(),
  memory: z.number().nullable().optional(),
});

export function createJudge0(config, fetchImpl = fetch) {
  const headers = {
    'Content-Type': 'application/json',
    [config.JUDGE0_AUTH_HEADER]: config.JUDGE0_API_KEY,
    ...(config.JUDGE0_API_HOST ? { 'X-RapidAPI-Host': config.JUDGE0_API_HOST } : {}),
  };
  const baseUrl = config.JUDGE0_URL.replace(/\/$/, '');

  async function request(path, options = {}) {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, { ...options, headers, signal: AbortSignal.timeout(10000) });
    } catch {
      throw new AppError(503, 'RUNNER_UNAVAILABLE', 'The execution service could not be reached. Please try again later.');
    }
    if (!response.ok) {
      throw new AppError(503, 'RUNNER_UNAVAILABLE', `The execution service rejected the request (HTTP ${response.status}). Check provider access or quota.`);
    }
    try {
      return await response.json();
    } catch {
      throw new AppError(502, 'RUNNER_INVALID_RESPONSE', 'The execution service returned an unreadable response.');
    }
  }

  return {
    async submit(source, tests) {
      const payload = await request('/submissions/batch?base64_encoded=true', {
        method: 'POST',
        body: JSON.stringify({
          submissions: tests.map((test) => ({
            language_id: config.JUDGE0_PYTHON_LANGUAGE_ID,
            source_code: Buffer.from(source).toString('base64'),
            stdin: Buffer.from(test.stdin).toString('base64'),
            cpu_time_limit: 2,
            wall_time_limit: 5,
            memory_limit: 128000,
            max_file_size: 1024,
            enable_network: false,
          })),
        }),
      });
      const parsed = z.array(z.object({ token: z.string().min(1) })).safeParse(payload);
      if (!parsed.success || parsed.data.length !== tests.length || new Set(parsed.data.map((entry) => entry.token)).size !== tests.length) {
        throw new AppError(502, 'RUNNER_INVALID_RESPONSE', 'The execution service did not accept every test. Retry after checking provider configuration.');
      }
      return parsed.data.map((entry) => entry.token);
    },
    async poll(tokens) {
      const payload = await request(`/submissions/batch?tokens=${encodeURIComponent(tokens.join(','))}&base64_encoded=true&fields=token,status,stdout,stderr,compile_output,message,time,memory`);
      const parsed = z.object({ submissions: z.array(submissionSchema) }).safeParse(payload);
      if (!parsed.success || parsed.data.submissions.length !== tokens.length) {
        throw new AppError(502, 'RUNNER_INVALID_RESPONSE', 'The execution service returned incomplete test results.');
      }
      const byToken = new Map(parsed.data.submissions.map((entry) => [entry.token, entry]));
      if (byToken.size !== tokens.length || tokens.some((token) => !byToken.has(token))) {
        throw new AppError(502, 'RUNNER_INVALID_RESPONSE', 'The execution service returned mismatched test results.');
      }
      return tokens.map((token) => byToken.get(token));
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

function decode(value) {
  return value ? Buffer.from(value, 'base64').toString('utf8').slice(0, 8000) : '';
}

export function evaluateResults(tests, submissions) {
  return submissions.map((submission, index) => {
    const test = tests[index];
    const stdout = decode(submission.stdout);
    const passed = submission.status.id === 3 && sameOutput(stdout, test.expected);
    const result = {
      name: test.visible ? test.name : `Hidden test ${tests.slice(0, index + 1).filter((item) => !item.visible).length}`,
      visible: test.visible,
      passed,
      status: submission.status.id === 3 && !passed ? 'Wrong answer' : submission.status.description,
      time: submission.time ?? null,
      memory: submission.memory ?? null,
    };
    // Learner output can echo hidden input, including through error messages.
    if (test.visible) {
      Object.assign(result, {
        stdin: test.stdin,
        expected: test.expected,
        stdout,
        stderr: decode(submission.stderr),
        compileOutput: decode(submission.compile_output),
        message: decode(submission.message),
      });
    }
    return result;
  });
}
