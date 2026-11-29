# HashTogether backend

Week 1-4 implementation for the CS6460 proposal: Express, Firebase Authentication,
Firestore learning/attempt persistence, hosted JDoodle Python execution, and Socket.IO chat.

[Frontend](https://github.com/ashish-hacker/hashtogether-frontend) |
[Private project board](https://github.com/users/ashish-hacker/projects/4)

## Scope and readiness

Implemented: four authored hash-map problems, sample and hidden tests, one-credit
JDoodle execution, private attempts and learning evidence, opt-in sequential hints,
plan-before-code and post-submission reflection, and three-person public/invite-only
rooms with persistent approach chat. Inventory Reconciliation is hint-free.

The deployed skeleton and live end-to-end milestone are **not complete until**
Firebase Authentication, Firestore, JDoodle, Render, and Vercel are configured and
the live acceptance path below succeeds. The app has no fake runner, authentication
bypass, or local execution of learner code.

The proposal's Judge0 integration was replaced with the **official JDoodle Free
API** because the available Judge0 plan was paid. This is not the third-party
JDoodle listing on RapidAPI; its gateway key does not work with this integration.

Weeks 3-4 meet the contracted solo/group scope. Code stays individual in rooms;
Yjs shared editing, voice, whiteboards, and generated hints remain stretch goals.
Rubric scoring, surveys, spaced-review scheduling and the study remain later work.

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
client reads/writes: only this authenticated backend's Admin SDK accesses learning,
attempts, rooms and messages. No permissive client rules are needed for chat.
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
| GET | `/api/problems` | Four available problems, including a hint-free transfer task |
| GET | `/api/problems/:id` | Statement, starter, visible samples, hidden test count; no reference/hints/hidden inputs |
| POST | `/api/attempts` | `202` with queued attempt ID |
| GET | `/api/attempts/:id` | Owner-only status and redacted test results |
| GET | `/api/learning/:problemId` | Own plan, revealed hints, counters and reflection |
| POST | `/api/learning/:problemId/plan` | Save `{restatement, plan, review?}` before execution |
| POST | `/api/learning/:problemId/hints` | Reveal `{tier}` sequentially; retries do not double-log |
| POST | `/api/learning/:problemId/reflection` | Save `{attemptId, pattern, reasoning, nextStep}` for an own passed/failed full submission |
| GET | `/api/rooms` | Up to 30 active public rooms; no private invites |
| GET | `/api/rooms/mine` | Own active room memberships |
| POST | `/api/rooms` | Create `{name, alias, visibility, problemId}`; returns room and invite code |
| POST | `/api/rooms/join` | Join with `{alias, invite}` or `{alias, roomId}` for a public room |
| GET | `/api/rooms/:id` | Member-only room metadata |
| GET | `/api/rooms/:id/messages` | Member-only latest 100 messages |
| POST | `/api/rooms/:id/problem` | Host selects `{problemId}` |
| POST | `/api/rooms/:id/invite` | Host replaces older invitation codes |
| POST | `/api/rooms/:id/leave` | Leave; host transfers to first remaining member, or empty room closes |

First save a restatement and approach. Attempt creation atomically increments
sample/submission counters and snapshots the saved plan and revealed hint tiers.
Optional `review` is `{dryRuns: [{input, expected, trace}, {input, expected, trace}],
edgeCase, reasoning}`; each text field is trimmed and limited to 1-4,000 characters.
It records private learner-authored reasoning, not verified correctness, and is
snapshotted into attempts as `planReview`. Saving without `review` clears the
previous review; it is not a prerequisite for execution or hints.
Only successful full submissions record the first-pass timestamp. Plans/hints
are private per learner even in rooms. No rubric or learning-gain score is inferred
from hint count; external help is not monitored.

Socket.IO runs on the same HTTP server/port. Handshake auth is `{token: <Firebase ID token>}`.
`room:join` takes `{roomId}` and returns room plus history via an acknowledgement.
`room:message` takes `{roomId, text}` and acknowledges the persisted message.
Responses use `{data}` or the standard `{error}` envelope. Clients receive
`room:message`, `room:updated`, and `room:removed` events. Each operation verifies
the session and membership; ten messages/ten seconds per user, 1,000 characters
per message, and bounded incoming payloads limit prototype usage.

Capacity/membership, hints and attempt evidence use Firestore transactions. Invite
codes contain a random secret stored only as a hash; private rooms cannot be joined
by ID alone. Treat invites as shareable access links, not invitations bound to
specific email addresses. The host can replace an invite if it is shared too broadly.
Room membership and messages survive restart; live broadcasts/rate limits are
single-process. Run one backend instance until a Socket.IO adapter and distributed
rate limits are introduced. Reconnecting restores persisted history, not unsent
messages. A timed-out send may already have persisted: check history before resending.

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
Unused credits do not carry over. Running samples and submitting each of the four
problems uses eight credits before retries. Schedule study sessions across days.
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

`learners/{uid}/problems/{problemId}` stores restatement, plan, hint-tier timestamps,
sample/submission counts, first-pass time and latest reflection. `rooms/{id}` stores
membership, owner, problem and invite hash; its `messages` subcollection stores
sender ID, chosen display name, text and server time. Do not solicit private
information in chat. Include these records and attempt source in the study's
consent and retention/deletion policy.

## Deployment

### Week 5-6 pilot and researcher tooling

The `/api/study` routes require Firebase authentication and return `no-store`
responses. Consent is mandatory for enrollment, never for ordinary practice.
`STUDY_RESEARCHER_UIDS` is an explicit comma-separated Firebase UID allowlist
(empty by default); do not use client role flags, email domains or public exports.
Configure it in the backend environment and restart to enable researcher tools.

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/study` | Own session/current full attempt, rubric anchors, researcher eligibility |
| POST | `/api/study/enroll` | Consent/protocol version, pilot label and background; atomic assignment or fresh consent after withdrawal |
| POST | `/api/study/advance` | Current stage, terminal full attempt, six workload ratings, external-help flag and notes |
| POST | `/api/study/exit` | Ten usability responses, optional group presence responses and feedback |
| POST | `/api/study/withdraw` | Exclude participation from future research exports |
| GET | `/api/study/export` | Owner-only pseudonymous session evidence |
| GET | `/api/study/research/export` | Allowlisted researcher export, excluding withdrawn sessions |
| POST | `/api/study/research/rubric` | Allowlisted researcher plan/reflection rating with evidence snapshot |
| GET/POST | `/api/study/learning/:sessionId/:problemId[/plan,/hints,/reflection]` | Isolated study learning records, active-stage/owner/support checks |

Study execution uses the existing `/api/attempts` API with an optional UUID
`studySessionId`. Transactions re-check the current session before saving attempts,
notes or hints. Plain tasks cannot save plans or reveal hints through study routes.
Transfer allows plans/reflection but has no authored hints. Survey advancement
requires a passed/failed **full** submission (not samples, provider errors or pending
work), plus reflection when support is enabled. Concurrent advances cannot skip
stages. Refresh restores the latest full attempt so it can be polled or reflected on.

`studySessions/{uid}` stores the protocol, opaque participant ID, random arm,
background, pilot flag, consent timestamp, phase, surveys and withdrawal/completion.
New sessions use `runs/{sessionId}/problems` for isolated learning evidence and
`runs/{sessionId}/ratings` for researcher rubric scores/evidence. Existing sessions
without `storageVersion: 2` still read their original `problems`/`ratings` paths.
Study attempts remain in `attempts`, tagged with
session, stage and support condition. Existing deny-all client Firestore rules
still apply. No new composite indexes are needed for these queries.

After withdrawal, re-enrollment must include the current withdrawn UUID as
`restartWithdrawnSessionId` plus fresh consent/background responses. The transaction
archives the withdrawn metadata in `history/{oldSessionId}` and creates one new
session with separate evidence paths; concurrent requests cannot create duplicate
sessions. Old notes, attempts and ratings are retained, never restored into research
exports. Owner exports include current and withdrawn history. Late old-attempt
updates use their recorded storage version and cannot alter a new session's progress.
New repeat sessions flag `repeatParticipation` and prior exposure; do not treat
them as independent participants in analysis.

Two equivalent character/number frequency problems and four random arms
counterbalance practice task order and scaffold/plain order. Pilot enrollment
does not guarantee balanced allocation in a small sample. The contrast is the
whole scaffold bundle, not a hint-only experiment. Prior exposure/external help
are recorded, not prevented. The original ordinary four-problem path is unchanged.

Pilot instruments use raw (unweighted) NASA-TLX dimensions and **custom**
usability/presence questions. The 0-100 usability index is not validated SUS,
and presence is not the full Community of Inquiry survey. Finalize/review
instruments before recruiting the main study; export raw answers and protocol
version so instrument changes cannot silently be pooled.

Exports omit account UIDs, reviewer UIDs, code and individual test diagnostics;
free text is not automatically anonymous. Store downloads privately. Withdrawal
excludes future exports/rating access but does not delete retained records or
recall downloads. Establish a retention/deletion date with participants before
recruiting. No AI provider receives these data.

### Pilot checklist (human actions, not completed study results)

1. Confirm course/institutional requirements, participant eligibility, consent
   wording, researcher contact, retention/deletion date and final survey instruments.
2. Configure researcher UIDs and test Google/Apple/Microsoft after their provider
   registrations are ready; keep email/password available.
3. Schedule one or two consenting pilot users with basic Python knowledge.
   Mark their sessions as **pilot** and record prior exposure to these problems.
4. Warm the Render service and check the shared JDoodle quota. Four full
   submissions per participant already use four of the project's 20 daily credits;
   samples/retries use more. Do not promise a 5-10-person study in one free-tier day.
5. Check consent, assigned conditions, all hint tiers in the scaffolded task,
   failed-submission recovery, reflections, surveys, refresh/resumption, mobile
   layout, private exports, rubric scoring, and withdrawal exclusion.
6. Ask the pilot user to explain confusing steps. Revise usability issues, freeze
   the protocol/instruments, and then recruit real participants. Separate pilots,
   external-help cases and prior-exposure cases in analysis. Technical smoke tests
   are not participant observations or evidence of learning gains.

### AI integration boundary

Live Sign in with ChatGPT plan usage is **not enabled**. The private app needs
OpenAI approval/client registration and eligible Responses API scopes; see
the frontend README for official links and required consent/token/study safeguards.
No consumer-session scraping, Codex-token reuse, Gemini subscription assumptions,
or fabricated AI feedback is used. Provider registrations and participant data
collection remain external work.

### User-provided API-key coaching

`POST /api/ai/connect` accepts `{provider: "openai"|"gemini"|"groq", apiKey, consent: true}`
and lists supported text models using the credential in provider headers (never
URLs). `POST /api/ai/analyze` additionally requires `model`, `problemId`, and
`input: {problem: {title, statement}, restatement, plan, source}` matching the
previewed public problem. A saved plan and explicit sharing consent are required.
No API keys are persisted in this service, logs or Firestore. The frontend keeps
them in memory only and forgets the connection on reload/disconnect/sign-out.
This is ordinary API billing/quota, not consumer subscription or custom-GPT/Gem access.

Fixed allowlisted HTTPS endpoints:
OpenAI `/v1/models` and `/v1/responses`; Gemini `/v1beta/models` and
`/v1beta/models/{model}:generateContent`; Groq `https://api.groq.com/openai/v1/models`
and `/openai/v1/chat/completions`. Redirects are refused; model identifiers
cannot inject paths. Responses are bounded to 1 MiB and validated as advisory
observations/questions/next step. OpenAI requests use `store: false`; provider
retention policies still apply. Errors/refusals/incomplete responses are sanitized,
and accidental credential echoes are redacted. There is no output execution.

The API rejects study-only/transfer problems, explicit study-session requests and
users with an active study session, including calls made outside the study UI.
Ordinary-learning `aiLog` holds only provider/model, request/completion timestamps
and statuses (latest 100 events), separate from `hintLog`. Prompts, responses and
keys are not stored there. This does not make AI feedback an assessment score.

Limits: five connection/analysis calls per minute per UID, one concurrent request
per UID per process, 12-second upstream timeout and 1,200 output tokens. Requests
are not automatically retried; timeout/failure can still incur provider charges.
Configure user-side spending limits; these caps are not a currency budget.
Use one backend instance until rate limits are distributed.

Deploy only over HTTPS. Do not enable request-body/header logging in your reverse
proxy, APM or hosting layer for these routes; keys pass transiently through the
backend. The app cannot revoke a user's provider key: users do that in their
provider console. Live provider testing requires a user-supplied working key;
fixture tests verify contracts without spending real credits.

The frontend's **How to get an API key** section links to official OpenAI, Google
AI Studio and Groq key dashboards with creation steps and quota/billing warnings.
Groq free plans are rate-limited, not unlimited credits. Groq model listing filters
inactive/unsupported models; known strict-schema models use `json_schema` and
supported Llama text models use `json_object` plus server-side schema validation.
Both modes share the 1,200-token cap, credential redaction, consent, no-retry policy,
and study/transfer denial. No paid upgrade or fallback is initiated by this app.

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
