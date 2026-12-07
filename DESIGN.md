# Design Specification: Course Waitlist Service Slice

## 1. Service Boundary & Scope
This project implements a single bounded service slice (`CourseOfferingService`) for **one course offering** supporting:
- Learner enrollment (`enroll`)
- Dropping an enrolled learner (`drop`)
- Deterministic FIFO waitlist promotion (`drop` -> promote earliest eligible waitlisted learner)
- Prerequisite eligibility enforcement

In accordance with the assessment scope boundaries, this service intentionally omits:
- User authentication / identity integrations (e.g., login, OAuth, JWT)
- Frontend UI, course catalog, multi-term registration, or payments
- External database provisioning or deployment orchestration

Two thin adapters wrap the core service for manual and automated verification:
- **CLI Prototype** ([src/cli.js](src/cli.js)) for interactive command-line testing
- **Minimal HTTP Server** ([src/server.js](src/server.js)) using Node's built-in `node:http` with `X-Response-Time-Ms` latency headers

---

## 2. Architecture & Data Model

```
┌───────────────────────────┐
│   CLI (src/cli.js)        │
│   HTTP (src/server.js)    │
└─────────────┬─────────────┘
              │ calls
              ▼
┌───────────────────────────┐
│ CourseOfferingService     │
│ (src/courseOfferingService.js)
│  ├── AsyncMutex (FIFO)    │
│  ├── #enrolled: Set       │
│  ├── #waitlist: string[]  │
│  ├── #waitlistSet: Set    │
│  └── #learnerPrerequisites│
└───────────────────────────┘
```

### State Entities
- **`courseId`** (`string`): Unique identifier for the single offering (e.g., `CS-201`).
- **`capacity`** (`number`): Non-negative integer maximum seats.
- **`requiredPrerequisites`** (`Set<string>`): Course IDs a learner must have completed to be eligible.
- **`#enrolled`** (`Set<string>`): Currently enrolled learner IDs. Preserves uniqueness in $O(1)$.
- **`#waitlist`** (`string[]`) + **`#waitlistSet`** (`Set<string>`): Ordered FIFO queue of waitlisted learner IDs paired with an $O(1)$ membership index to prevent duplicate waitlist entries.
- **`#learnerPrerequisites`** (`Map<string, Set<string>>`): Tracks each eligible/waitlisted learner's completed prerequisites so eligibility can be re-evaluated at promotion time.

---

## 3. API & Error Contract

Every service operation returns a structured result object (`{ ok: boolean, code: string, message: string, ... }`) defined in [src/errors.js](src/errors.js) rather than throwing for expected domain outcomes.

| Operation | Outcome / Error Code | HTTP Status | State Mutation |
| :--- | :--- | :--- | :--- |
| `enroll(learnerId, prereqs)` | `ENROLLED` | `200` | Adds to `#enrolled` |
| `enroll(learnerId, prereqs)` | `WAITLISTED` | `200` | Appends to `#waitlist` |
| `enroll(learnerId, prereqs)` | `ALREADY_ENROLLED` | `409` | None |
| `enroll(learnerId, prereqs)` | `ALREADY_WAITLISTED` | `409` | None |
| `enroll(learnerId, prereqs)` | `PREREQUISITE_NOT_MET` | `422` | None (not waitlisted) |
| `enroll` / `drop` | `INVALID_INPUT` | `400` | None |
| `drop(learnerId)` | `DROPPED` | `200` | Removes from `#enrolled`; promotes earliest eligible from `#waitlist` if available |
| `drop(learnerId)` | `NOT_ENROLLED` | `409` | None (handles duplicate drops safely) |

---

## 4. Enrollment, Capacity & Waitlist Invariants

The service enforces the following invariants across all sequential and concurrent calls:
1. **Capacity Bound**: `0 <= #enrolled.size <= capacity` at all times.
2. **Disjoint Sets**: `#enrolled ∩ #waitlistSet = ∅` (a learner is never both enrolled and waitlisted).
3. **No Duplicates**: Each `learnerId` appears at most once in `#enrolled` and at most once in `#waitlist`.
4. **Input Hygiene**: Invalid inputs (`null`, non-string, empty/whitespace `learnerId`, non-iterable prerequisites) fail fast with `INVALID_INPUT` before any state mutation.
5. **Idempotent-Safe Duplicate Drops**: Dropping a learner who is not enrolled (including a repeated `drop`) returns `NOT_ENROLLED` without incrementing available seats or triggering spurious promotions.

---

## 5. Prerequisite & Waitlist-Promotion Policy

- **Prerequisite Rule**: A learner is eligible if and only if every ID in `requiredPrerequisites` is present in their `completedPrerequisites`.
- **Ineligible Enrollment**: Rejected immediately with `PREREQUISITE_NOT_MET` (returns `missingPrerequisites`). Ineligible learners are **never** added to the waitlist.
- **Ineligible Waitlisted Learner Policy (Skip & Retain)**:
  - If a waitlisted learner's prerequisites are later revoked or become unsatisfied (via `updateLearnerPrerequisites`), and they reach the front of the queue during a `drop`:
    1. They are **skipped** (not promoted) and **retained** at their existing FIFO waitlist position.
    2. Scanning continues from index `0` forward to promote the **earliest eligible** waitlisted learner behind them.
    3. If no eligible learner exists, the seat remains open (`availableSeats` increases by 1) and the ineligible learner remains waiting.
    4. If the retained learner later regains eligibility, they retain their original FIFO priority for the next open seat.
  - **Tradeoff vs. Skip-and-Remove**: Retaining preserves FIFO fairness for transient hold/grade-posting delays, at the cost of keeping ineligible entries in `#waitlist` (and $O(W)$ scan on `drop`).
  - **Concrete Example**:
    - Enrolled: `[E1]`, Waitlist: `[W1, W2]` (`W1` is ahead of `W2`).
    - `W1`'s prerequisite is revoked, then `E1` drops.
    - **Skip-and-Retain** promotes `W2` and leaves Waitlist as `[W1]` (with `W1` keeping priority once their prerequisite is restored).
    - **Skip-and-Remove** would permanently evict `W1` from the waitlist, forcing `W1` to re-join at the back.

---

## 6. Concurrency & Persistence Approach

- **Concurrency (`AsyncMutex`)**: [src/mutex.js](src/mutex.js) implements a FIFO promise-chain mutex (`runExclusive`). Every `enroll`, `drop`, `updateLearnerPrerequisites`, and `getState` call acquires this mutex. Even when multiple async callers invoke `enroll` and `drop` simultaneously via `Promise.all`, state transitions execute strictly serially, preventing TOCTOU (time-of-check to time-of-use) over-enrollment or double-promotion.
- **Persistence**: An in-memory store was chosen per the fallback specification ("a small service or command-line prototype with an in-memory store is sufficient"). If migrated to a relational database, the `AsyncMutex` boundary maps directly to a `SERIALIZABLE` transaction or `SELECT ... FOR UPDATE` row lock on the course offering record.

---

## 7. Latency & Complexity

- **`enroll`**: $O(P + 1)$ where $P = |\text{requiredPrerequisites}|$ (hash-set lookups + array push).
- **`drop`**: $O(W \cdot P)$ worst case where $W = |\text{waitlist}|$ (linear scan for earliest eligible learner + `Array.prototype.splice`).
- **Measured Performance**: Automated benchmark in [test/courseOfferingService.test.js](test/courseOfferingService.test.js) executes 1,000 sequential `enroll`/`drop` operations in ~8.6 ms total (~0.0086 ms/op).
- **HTTP Observability**: Every HTTP response includes an `X-Response-Time-Ms` header measured with `process.hrtime.bigint()`.

---

## 8. Limitations & Follow-Up Risks

1. **In-Memory Volatility**: All enrollment and waitlist state is lost on process restart; production use requires durable storage with transactional locking.
2. **Single-Process Lock**: `AsyncMutex` serializes requests within a single Node.js process. Horizontal scaling across multiple instances would require distributed locking or database-level row locks (`FOR UPDATE`).
3. **Waitlist Scan Cost**: `Array.prototype.splice` and linear eligibility scanning are $O(W)$, which is negligible for typical class waitlists (tens to hundreds) but would need a doubly-linked list or indexed queue for massive cohorts.
4. **No Waitlist Leave Operation**: Waitlisted learners cannot currently remove themselves from the waitlist via `drop` (which is scoped strictly to enrolled learners); adding a dedicated `leaveWaitlist(learnerId)` method is a straightforward extension.
