# HashTogether backend

Week 1-2 implementation for the CS6460 proposal: Express, Firebase Authentication,
Firestore attempt persistence, and hosted JDoodle Python execution.

[Frontend](https://github.com/ashish-hacker/hashtogether-frontend) |
[Private project board](https://github.com/users/ashish-hacker/projects/4)

## Scope and readiness

Implemented: authenticated problem API, two authored hash-map problems, sample and
hidden tests, one-credit JDoodle suite execution, private attempt persistence,
pre-authored hint content for Week 3, CI, and Render configuration.

The deployed skeleton and live end-to-end milestone are **not complete until**
Firebase Authentication, Firestore, JDoodle, Render, and Vercel are configured and
the live acceptance path below succeeds. The app has no fake runner, authentication
bypass, or local execution of learner code.

The proposal's Judge0 integration was replaced with the **official JDoodle Free
API** because the available Judge0 plan was paid. This is not the third-party
JDoodle listing on RapidAPI; its gateway key does not work with this integration.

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
| `JDOODLE_CLIENT_ID` | JDoodle's own API dashboard, not RapidAPI |
| `JDOODLE_CLIENT_SECRET` | JDoodle's own API dashboard; server-only |
| `JDOODLE_PYTHON_VERSION_INDEX` | Pinned Python version list index; default `5` is Python 3.11.5 |

Create a [JDoodle](https://www.jdoodle.com/) account, open its API dashboard,
select the **Free API plan**, and copy the Client ID and Client Secret into the
backend `.env`. Never paste secrets into chat or put them in frontend variables.
The endpoint is fixed to `https://api.jdoodle.com/v1/execute`. No RapidAPI
subscription, gateway host, or gateway key is needed. A platform/IDE plan is
separate from the API plan.

See the official [REST contract](https://www.jdoodle.com/docs/api/rest),
[credits](https://www.jdoodle.com/docs/api/credits), and
[Python version indices](https://www.jdoodle.com/docs/api/languages).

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
trusted references. Problems retain their JSON stdin/stdout contracts.
Output comparison parses JSON: insignificant whitespace is accepted, extra output
and incorrect JSON types are not. Two Sum specifies deterministic tie-breaking.

`src/suite.py` is a trusted harness sent to JDoodle together with a base64-encoded
JSON envelope containing source and test inputs. Encoding the complete envelope
prevents provider stdin escape processing from corrupting nested JSON, quotes,
backslashes, or newlines. Expected answers never leave the backend. It compiles
the learner script and executes it for each input using fresh globals and captured
stdin/stdout/stderr, preserving the authored starter's I/O behavior. Ordinary
syntax/runtime errors become per-test feedback; output is bounded to 8,192
characters per stream. All cases share one remote Python process and imported
modules: this is not per-case OS isolation or a local security sandbox.

**Each Run samples or Submit consumes one execution credit for the whole suite.**
The Free API plan provides **20 executions/day across all learners**, resets at
23:55 UTC, and refuses further execution with 429 without charging or queuing.
Unused credits do not carry over. One learner running samples and submitting both
problems uses four credits before retries. Schedule study sessions across days.
Internet access is unavailable on JDoodle Free; runtime/memory enforcement is the
provider's responsibility, not a configurable Judge0-style per-case limit.

Full submissions withhold raw stdout, stderr, compiler output, and messages for
**all cases**, even visible samples: code in a shared suite could echo hidden data
into a sample result. Only Run samples provides raw diagnostics, since that
execution contains no hidden inputs. Pass/fail and public sample input/expected
output remain visible for full submissions.

JDoodle REST returns a completed run synchronously. The API preserves the queued
attempt contract by tracking a single background execution and persisting its
result. GET status reads only Firestore; it never calls JDoodle or spends credits.
Provider/auth/quota errors become explicit attempt errors, not learner failures.
A provider-killed or prematurely exited suite that has no complete report gets
unsuccessful "Execution did not complete" feedback; it is never counted as passed.
One infinite loop can prevent the entire suite from producing a report.

Provider HTTP requests time out after 30 seconds, without automatic retries.
Shutdown waits up to 45 seconds for tracked work. This prototype has no durable
job queue: if the server crashes/restarts mid-run, status checks expire unfinished
attempts after 90 seconds. They never automatically re-execute and spend another
credit. User retries are new executions and may consume credits.

Firestore `attempts/{id}` stores owner UID, problem, mode, source, provider,
timestamps, and redacted final results. It does not store hidden input, hidden
expected output, or provider credentials. Only the backend can read/write these documents; API ownership checks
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
execution, one remote call per suite, no execution on status reads, sample
selection, cross-case hidden-data redaction, provider/quota failures, timeout,
and harness/reference correctness across all 19 authored cases.

Live acceptance: sign up in the deployed frontend; open each authored problem;
run its trusted reference through JDoodle in the learner editor; submit and confirm
all tests pass; intentionally submit an incorrect solution and inspect feedback;
verify attempts in Firestore; confirm another account cannot fetch their IDs.

Remaining hosting/service checkpoints are tracked as open GitHub issues.
