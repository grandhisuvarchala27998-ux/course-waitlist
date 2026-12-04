# Course Waitlist Service

A bounded course-registration service slice implementing **enrollment**, **dropping**, and **FIFO waitlist promotion** for a single course offering, built with zero external dependencies on Node.js.

## Deliverables Index
- **Core Service**: [src/courseOfferingService.js](src/courseOfferingService.js), [src/mutex.js](src/mutex.js), [src/errors.js](src/errors.js)
- **CLI & HTTP Adapters**: [src/cli.js](src/cli.js), [src/server.js](src/server.js)
- **Automated Tests**: [test/courseOfferingService.test.js](test/courseOfferingService.test.js)
- **Design Specification & Limitations**: [DESIGN.md](DESIGN.md)
- **AI Prompt & Use Record**: [AI_USE_RECORD.md](AI_USE_RECORD.md)
- **Containerization**: [Dockerfile](Dockerfile)

---

## Prerequisites
- **Node.js** `>= 20.0.0` (tested on `v26.13.1`; uses built-in `node:test`, `node:http`, `node:readline`, and `node:assert/strict` with **no external npm dependencies**).

---

## Quick Start & Commands

### 1. Run Automated Tests
```bash
node --test test/courseOfferingService.test.js
```
*(Note: On Windows PowerShell where `npm.ps1` execution policy may be restricted, invoke `node --test test/courseOfferingService.test.js` directly.)*

### 2. Run Interactive CLI Prototype
```bash
node src/cli.js
```
Optional environment variables: `COURSE_ID` (default `CS-201`), `COURSE_CAPACITY` (default `2`), `COURSE_PREREQS` (default `CS-101`).

Example session:
```text
waitlist> enroll alice CS-101
waitlist> enroll bob CS-101
waitlist> enroll carol CS-101
waitlist> drop alice
waitlist> state
```

### 3. Run Minimal HTTP JSON Service
```bash
node src/server.js
```
Server listens on `http://localhost:3000` (override with `PORT`). Every response includes `X-Response-Time-Ms`.

- `GET /health` — Liveness check
- `GET /offering` — Current offering state (`enrolled`, `waitlist`, `availableSeats`)
- `POST /enroll` — JSON body: `{"learnerId": "alice", "completedPrerequisites": ["CS-101"]}`
- `POST /drop` — JSON body: `{"learnerId": "alice"}`

### 4. Run with Docker (Optional)
```bash
docker build -t course-waitlist-service .
docker run --rm course-waitlist-service node --test test/courseOfferingService.test.js
docker run --rm -p 3000:3000 course-waitlist-service
```

---

## Key Assumptions & Policies
1. **Prerequisite Rule**: A learner must have completed all `requiredPrerequisites` to enroll or be promoted. Ineligible learners are rejected at enrollment (`PREREQUISITE_NOT_MET`) and are **not** waitlisted.
2. **Ineligible Waitlisted Learner Policy (Skip & Retain)**: If a waitlisted learner becomes ineligible while waiting, they are **skipped** during promotion and **retained** at their FIFO waitlist position until they become eligible again.
3. **Scope Boundary**: Per assessment guidelines, authentication/login, frontend UI, multi-course catalog, payments, and external databases are intentionally excluded.
