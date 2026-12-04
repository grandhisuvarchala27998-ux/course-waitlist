import { AsyncMutex } from './mutex.js';
import { ErrorCode, ResultCode, fail, ok } from './errors.js';

/**
 * Bounded service for a single course offering supporting:
 * - Enrollment when capacity remains and prerequisites are met
 * - FIFO waitlisting for eligible learners when full
 * - Dropping an enrolled learner with earliest-eligible FIFO promotion
 *
 * Ineligible Waitlist Policy (Skip & Retain):
 * - Ineligible learners are rejected at enrollment time and never added to the waitlist.
 * - If a waitlisted learner's prerequisites are later revoked or become unsatisfied,
 *   they are skipped during promotion and remain in their FIFO waitlist position
 *   until they become eligible again.
 */
export class CourseOfferingService {
  #courseId;
  #capacity;
  #requiredPrerequisites;
  #enrolled = new Set();
  #waitlist = [];
  #waitlistSet = new Set();
  #learnerPrerequisites = new Map();
  #mutex = new AsyncMutex();

  /**
   * @param {object} config
   * @param {string} config.courseId - Unique identifier for the course offering.
   * @param {number} config.capacity - Non-negative integer seat capacity.
   * @param {Iterable<string>} [config.requiredPrerequisites=[]] - Prerequisite course IDs.
   */
  constructor({ courseId, capacity, requiredPrerequisites = [] }) {
    if (typeof courseId !== 'string' || courseId.trim().length === 0) {
      throw new TypeError('courseId must be a non-empty string.');
    }
    if (!Number.isInteger(capacity) || capacity < 0) {
      throw new RangeError('capacity must be a non-negative integer.');
    }

    this.#courseId = courseId.trim();
    this.#capacity = capacity;
    this.#requiredPrerequisites = new Set(
      Array.from(requiredPrerequisites, (p) => {
        if (typeof p !== 'string' || p.trim().length === 0) {
          throw new TypeError('Each prerequisite must be a non-empty string.');
        }
        return p.trim();
      })
    );
  }

  /**
   * Enrolls an eligible learner or places them on the FIFO waitlist if full.
   * Serialized via AsyncMutex to preserve capacity and uniqueness invariants.
   *
   * @param {string} learnerId
   * @param {Iterable<string>} [completedPrerequisites=[]]
   * @returns {Promise<object>}
   */
  enroll(learnerId, completedPrerequisites = []) {
    return this.#mutex.runExclusive(() => {
      const normalizedId = this.#normalizeId(learnerId);
      if (!normalizedId) {
        return fail(ErrorCode.INVALID_INPUT, 'learnerId must be a non-empty string.');
      }

      const parsedPrereqs = this.#parsePrerequisites(completedPrerequisites);
      if (!parsedPrereqs) {
        return fail(
          ErrorCode.INVALID_INPUT,
          'completedPrerequisites must be an iterable of non-empty strings.'
        );
      }

      if (this.#enrolled.has(normalizedId)) {
        return fail(
          ErrorCode.ALREADY_ENROLLED,
          `Learner "${normalizedId}" is already enrolled in ${this.#courseId}.`,
          { learnerId: normalizedId }
        );
      }

      if (this.#waitlistSet.has(normalizedId)) {
        const position = this.#waitlist.indexOf(normalizedId) + 1;
        return fail(
          ErrorCode.ALREADY_WAITLISTED,
          `Learner "${normalizedId}" is already on the waitlist at position ${position}.`,
          { learnerId: normalizedId, position }
        );
      }

      const missing = this.#getMissingPrerequisites(parsedPrereqs);
      if (missing.length > 0) {
        return fail(
          ErrorCode.PREREQUISITE_NOT_MET,
          `Learner "${normalizedId}" is missing prerequisites: ${missing.join(', ')}.`,
          { learnerId: normalizedId, missingPrerequisites: missing }
        );
      }

      this.#learnerPrerequisites.set(normalizedId, parsedPrereqs);

      if (this.#enrolled.size < this.#capacity) {
        this.#enrolled.add(normalizedId);
        return ok(
          ResultCode.ENROLLED,
          `Learner "${normalizedId}" enrolled in ${this.#courseId}.`,
          {
            learnerId: normalizedId,
            enrolledCount: this.#enrolled.size,
            availableSeats: this.#capacity - this.#enrolled.size
          }
        );
      }

      this.#waitlist.push(normalizedId);
      this.#waitlistSet.add(normalizedId);
      return ok(
        ResultCode.WAITLISTED,
        `Course ${this.#courseId} is full; learner "${normalizedId}" added to waitlist at position ${this.#waitlist.length}.`,
        {
          learnerId: normalizedId,
          position: this.#waitlist.length,
          waitlistCount: this.#waitlist.length
        }
      );
    });
  }

  /**
   * Drops an enrolled learner and promotes the earliest eligible waitlisted learner.
   * Duplicate drops or drops for non-enrolled learners return NOT_ENROLLED without mutating state.
   *
   * @param {string} learnerId
   * @returns {Promise<object>}
   */
  drop(learnerId) {
    return this.#mutex.runExclusive(() => {
      const normalizedId = this.#normalizeId(learnerId);
      if (!normalizedId) {
        return fail(ErrorCode.INVALID_INPUT, 'learnerId must be a non-empty string.');
      }

      if (!this.#enrolled.has(normalizedId)) {
        return fail(
          ErrorCode.NOT_ENROLLED,
          `Learner "${normalizedId}" is not currently enrolled in ${this.#courseId}.`,
          { learnerId: normalizedId }
        );
      }

      this.#enrolled.delete(normalizedId);

      let promotedLearnerId = null;
      if (this.#enrolled.size < this.#capacity) {
        for (let i = 0; i < this.#waitlist.length; i += 1) {
          const candidateId = this.#waitlist[i];
          const candidatePrereqs = this.#learnerPrerequisites.get(candidateId) ?? new Set();
          if (this.#getMissingPrerequisites(candidatePrereqs).length === 0) {
            this.#waitlist.splice(i, 1);
            this.#waitlistSet.delete(candidateId);
            this.#enrolled.add(candidateId);
            promotedLearnerId = candidateId;
            break;
          }
          // Skip-and-retain policy: ineligible learner stays at their waitlist index.
        }
      }

      return ok(
        ResultCode.DROPPED,
        promotedLearnerId
          ? `Learner "${normalizedId}" dropped; waitlisted learner "${promotedLearnerId}" promoted.`
          : `Learner "${normalizedId}" dropped; no eligible waitlisted learner to promote.`,
        {
          droppedLearnerId: normalizedId,
          promotedLearnerId,
          enrolledCount: this.#enrolled.size,
          availableSeats: this.#capacity - this.#enrolled.size,
          waitlistCount: this.#waitlist.length
        }
      );
    });
  }

  /**
   * Updates the recorded completed prerequisites for a learner (e.g. if a grade
   * is posted or revoked while they are on the waitlist).
   *
   * @param {string} learnerId
   * @param {Iterable<string>} completedPrerequisites
   * @returns {Promise<object>}
   */
  updateLearnerPrerequisites(learnerId, completedPrerequisites) {
    return this.#mutex.runExclusive(() => {
      const normalizedId = this.#normalizeId(learnerId);
      if (!normalizedId) {
        return fail(ErrorCode.INVALID_INPUT, 'learnerId must be a non-empty string.');
      }

      const parsedPrereqs = this.#parsePrerequisites(completedPrerequisites);
      if (!parsedPrereqs) {
        return fail(
          ErrorCode.INVALID_INPUT,
          'completedPrerequisites must be an iterable of non-empty strings.'
        );
      }

      this.#learnerPrerequisites.set(normalizedId, parsedPrereqs);
      return ok(
        ResultCode.PREREQUISITES_UPDATED,
        `Updated prerequisites for learner "${normalizedId}".`,
        {
          learnerId: normalizedId,
          completedPrerequisites: Array.from(parsedPrereqs)
        }
      );
    });
  }

  /**
   * Returns a defensive snapshot of the current offering state.
   * @returns {Promise<object>}
   */
  getState() {
    return this.#mutex.runExclusive(() => ({
      courseId: this.#courseId,
      capacity: this.#capacity,
      requiredPrerequisites: Array.from(this.#requiredPrerequisites),
      enrolledCount: this.#enrolled.size,
      availableSeats: this.#capacity - this.#enrolled.size,
      waitlistCount: this.#waitlist.length,
      enrolled: Array.from(this.#enrolled),
      waitlist: [...this.#waitlist]
    }));
  }

  #normalizeId(value) {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  #parsePrerequisites(value) {
    if (value == null) {
      return new Set();
    }
    if (typeof value === 'string' || typeof value[Symbol.iterator] !== 'function') {
      return null;
    }
    const result = new Set();
    for (const item of value) {
      if (typeof item !== 'string' || item.trim().length === 0) {
        return null;
      }
      result.add(item.trim());
    }
    return result;
  }

  #getMissingPrerequisites(completedSet) {
    const missing = [];
    for (const req of this.#requiredPrerequisites) {
      if (!completedSet.has(req)) {
        missing.push(req);
      }
    }
    return missing;
  }
}
