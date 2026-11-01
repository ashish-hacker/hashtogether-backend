# HashTogether backend

Week 1-2 implementation for the CS6460 proposal: Express, Firebase Authentication,
Firestore attempt persistence, and hosted Judge0 Python execution.

[Frontend](https://github.com/ashish-hacker/hashtogether-frontend) |
[Private project board](https://github.com/users/ashish-hacker/projects/4)

## Scope and readiness

Implemented: authenticated problem API, two authored hash-map problems, sample and
hidden tests, bounded Judge0 execution/polling, private attempt persistence,
pre-authored hint content for Week 3, CI, and Render configuration.

The deployed skeleton and live end-to-end milestone are **not complete until**
Firebase Authentication, Firestore, Judge0, Render, and Vercel are configured and
the live acceptance path below succeeds. The app has no fake runner, authentication
bypass, or local execution of learner code.

Weeks 3-4 will add hint UI/logging, plan/reflection fields, group rooms/chat/invites,
and problems 3-4. Yjs, voice, whiteboards, and generated hints are stretch goals.

## Local setup

Requires Node.js 22+ and npm. Python 3 is needed only for tests of trusted authored
reference solutions; production does not need Python.

```powershell
Set-Location Q:\Personal\HashTogether\hashtogether-backend
npm ci
Copy-Item .env.example .env
# Edit .env before starting.
npm run dev
```

Do not overwrite an already configured `.env`. Required settings:

| Variable | Source |
| --- | --- |
| `FIREBASE_PROJECT_ID` | Firebase console > Project settings > General |
| `GOOGLE_APPLICATION_CREDENTIALS` | Absolute local path to the Admin service-account JSON, stored outside Git |
| `FIREBASE_SERVICE_ACCOUNT_BASE64` | Hosting alternative to the JSON path; configure exactly one credential source |
| `FRONTEND_ORIGINS` | Exact frontend origins, comma-separated, no trailing slash or wildcard |
| `JUDGE0_URL` | Your hosted Judge0 API base URL |
| `JUDGE0_API_KEY` | Provider dashboard; keep server-only |
| `JUDGE0_AUTH_HEADER` | `X-RapidAPI-Key` for RapidAPI, or `X-Auth-Token` for a compatible direct provider |
| `JUDGE0_API_HOST` | Required for RapidAPI, matching its provider dashboard |
| `JUDGE0_PYTHON_LANGUAGE_ID` | Python 3 ID from your provider's `GET /languages`; example `71` must be verified |

In a **dedicated Firebase project**, enable Authentication > Email/Password and
create a default Cloud Firestore database. Register a Firebase Web app for the
frontend. Generate the Admin JSON from Project settings > Service accounts.

Publish `firestore.rules` before using the prototype. These rules deny all direct
client reads/writes: only this authenticated backend's Admin SDK accesses attempts.
Use the Firebase console Rules editor, or an already installed Firebase CLI:

```powershell
firebase deploy --only firestore:rules --project YOUR_PROJECT_ID
```

Do not apply these deny-all rules to a project serving unrelated apps.

## API contract

All `/api/*` routes require `Authorization: Bearer <Firebase ID token>`.
`GET /health` is a process health check, **not** proof of provider readiness.

| Method | Route | Response |
| --- | --- | --- |
| GET | `/health` | Public process status |
| GET | `/api/problems` | Python course sequence; two available and two planned problems |
| GET | `/api/problems/:id` | Statement, starter, visible samples, hidden test count; no reference/hints/hidden inputs |
| POST | `/api/attempts` | `202` with queued attempt ID |
| GET | `/api/attempts/:id` | Owner-only status and redacted test results |

POST body:

```json
{
  "problemId": "duplicate-detection",
  "source": "import json\nimport sys\nprint(json.dumps(len(set(json.load(sys.stdin))) == 0))",
  "mode": "samples"
}
```

This is an input-shape example, **not a correct reference solution**. Use `samples`
to run visible cases, or `submit` to run all cases. Poll the returned ID about
every 1.2 seconds. States: `queued`, `running`, `passed`, `failed`, `error`.

Errors use `{ "error": { "code": "...", "message": "..." } }`. Authentication,
ownership, input, quota, service failures, and timeout errors are explicit.
Five starts per user per minute and an IP request limit control prototype use.
Limits are process-local, not a distributed production quota.

## Execution and authored content

`src/problems.js` is the backend-only source for statements, tests, hints, and
trusted references. JSON stdin/stdout makes execution language-independent.
Output comparison parses JSON: insignificant whitespace is accepted, extra output
and incorrect JSON types are not. Two Sum specifies deterministic tie-breaking.

Judge0 receives base64 source and stdin, CPU/wall/memory/file limits, and
`enable_network: false`. Expected output stays on this backend. Each test is one
provider submission; a sample run uses 2 submissions, and full submissions use
8 (Duplicate Detection) or 11 (Two Sum). Check quota before a study.

Hidden stdout, stderr, compiler output, and messages are never returned, since
learner code can echo hidden input. Sample diagnostics are available for debugging.
Provider internal errors do not count as incorrect learner answers.
HTTP requests time out after 10 seconds; unfinished attempts become errors after
90 seconds when checked. Execution is never retried automatically.

Firestore `attempts/{id}` stores owner UID, problem, mode, source, timestamps,
tokens, and redacted final results. It does not store hidden input or expected
output. Only the backend can read/write these documents; API ownership checks
prevent reading another learner's attempt. Establish a retention/deletion policy
before collecting study data.

## Deployment

1. Authorize Render's GitHub integration to access this private repository.
2. Create a Blueprint from `render.yaml`, or a Node web service with `npm ci`,
   `npm start`, and health path `/health`. Use Node 22+.
3. Set the variables marked `sync: false`. Set `NODE_ENV=production`,
   `TRUST_PROXY_HOPS=1`, and exact HTTPS Vercel origin(s).
4. For Render, set `FIREBASE_SERVICE_ACCOUNT_BASE64` through its secret environment
   dashboard and leave `GOOGLE_APPLICATION_CREDENTIALS` unset. Encode the local
   JSON using a trusted local utility; never commit/upload it to GitHub.
5. Put the resulting HTTPS Render origin in Vercel's `VITE_API_URL`; redeploy
   the frontend after updating build-time variables.

Render free services can sleep; a cold start may exceed the frontend request
timeout. Retry after wake-up. Use a warm service during a scheduled peer study.
Provider-specific runner access and Firebase configuration must be checked live.

## Verification

```powershell
npm run lint
npm test
```

Tests use in-memory persistence and a fixture runner **only in test files**.
They cover token rejection, ownership, input validation, queued/running/terminal
execution, sample selection, hidden-data redaction, provider failures, timeout,
and reference correctness across all 19 authored cases.

Live acceptance: sign up in the deployed frontend; open each authored problem;
run its trusted reference through Judge0 in the learner editor; submit and confirm
all tests pass; intentionally submit an incorrect solution and inspect feedback;
verify attempts in Firestore; confirm another account cannot fetch their IDs.

Remaining hosting/service checkpoints are tracked as open GitHub issues.
