# AI Prompt and Use Record

This document records how AI was used as an engineering assistant for this assessment, including prompts, response summaries, review decisions (accepted, edited, or rejected), affected files, and independent verification evidence. No credentials, secrets, or sensitive data were included in any prompt.

---

## Activity 1: Architecture & Edge-Case Decomposition
- **Prompt Summary**:
  *"Design a bounded Node.js service for single-course enrollment, drop, and FIFO waitlist promotion with prerequisite checks. Identify concurrency hazards, duplicate request edge cases, and the tradeoffs between skip-and-remove vs. skip-and-retain when an ineligible learner reaches the front of the waitlist."*
- **AI Response Summary**:
  Suggested a single `CourseOfferingService` class backed by `Set` for enrolled learners, an array + `Set` for the FIFO waitlist, a promise-based `AsyncMutex` to serialize async mutations, and structured `{ ok, code, message }` return objects instead of throwing exceptions for expected domain failures. Highlighted that skip-and-retain preserves FIFO fairness if prerequisites are temporarily pending, whereas skip-and-remove keeps the queue clean.
- **Decision**: **Accepted with edits**
  - *Accepted*: `AsyncMutex` serialization, structured result codes, and dual `Array` + `Set` waitlist representation.
  - *Edited*: Explicitly added `updateLearnerPrerequisites` so the skip-and-retain policy could be deterministically exercised and verified when a waitlisted learner's eligibility changes mid-queue.
- **Files Informed**: [DESIGN.md](DESIGN.md), [src/courseOfferingService.js](src/courseOfferingService.js), [src/mutex.js](src/mutex.js), [src/errors.js](src/errors.js)

---

## Activity 2: Core Service & Mutex Implementation Review
- **Prompt Summary**:
  *"Implement `AsyncMutex.runExclusive` and `CourseOfferingService` (`enroll`, `drop`, `getState`) in ESM JavaScript with zero external dependencies, ensuring errors in one queued task do not deadlock subsequent tasks."*
- **AI Response Summary**:
  Generated `AsyncMutex` chaining `this.#tail.then(() => fn())` and resetting `#tail` on both fulfillment and rejection, plus `CourseOfferingService` with input normalization, prerequisite checking, and `drop` promotion loop.
- **Decision**: **Accepted with edits**
  - *Accepted*: `AsyncMutex` promise-chain pattern and `#normalizeId` / `#getMissingPrerequisites` helpers.
  - *Edited*: Added strict validation for `completedPrerequisites` (rejecting strings passed as iterables, since `typeof "CS-101"[Symbol.iterator] === 'function'` in JavaScript would iterate characters `'C'`, `'S'`, etc.) and added constructor guards for non-negative integer `capacity`.
  - *Rejected*: AI initially suggested returning HTTP-specific status codes directly from `CourseOfferingService`. Rejected to keep the core domain service transport-agnostic; HTTP mapping was isolated in [src/server.js](src/server.js).
- **Files Informed**: [src/courseOfferingService.js](src/courseOfferingService.js), [src/server.js](src/server.js)

---

## Activity 3: Test Suite & Concurrency Verification
- **Prompt Summary**:
  *"Write `node:test` cases covering available capacity, full capacity FIFO waitlisting, duplicate enrollments, prerequisite failures, skip-and-retain promotion, invalid/repeated drops, concurrent `Promise.all` bursts, and a 1,000-op latency check."*
- **AI Response Summary**:
  Produced 9 test cases in `test/courseOfferingService.test.js` using `node:test` and `node:assert/strict`, including an HTTP integration test and a `Promise.all` burst test.
- **Decision**: **Accepted with edits**
  - *Edited*: Strengthened the concurrency test to verify not just `enrolledCount <= capacity`, but also strict disjointness (`enrolled ∩ waitlist = ∅`) and duplicate-drop resistance within the same concurrent burst.
- **Files Informed**: [test/courseOfferingService.test.js](test/courseOfferingService.test.js)

---

## Independent Verification Evidence
1. **Unit, Concurrency, HTTP & Latency Tests**:
   Executed `node --test test/courseOfferingService.test.js` on Node.js `v26.13.1`.
   - **Result**: 9/9 tests passed (`pass 9, fail 0`), total suite duration ~1.1s.
   - **Latency**: 1,000 sequential `enroll`/`drop` operations completed in ~8.6 ms (~0.0086 ms/op).
2. **Code Review Catch Verified**:
   Verified that passing a raw string `'CS-101'` as `completedPrerequisites` returns `INVALID_INPUT` rather than silently iterating character-by-character.
