/**
 * Structured result and error codes returned by CourseOfferingService.
 * Using explicit codes avoids ambiguous boolean/exception-only flows
 * and guarantees callers can distinguish every outcome cleanly.
 */
export const ResultCode = Object.freeze({
  ENROLLED: 'ENROLLED',
  WAITLISTED: 'WAITLISTED',
  DROPPED: 'DROPPED',
  PREREQUISITES_UPDATED: 'PREREQUISITES_UPDATED'
});

export const ErrorCode = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  PREREQUISITE_NOT_MET: 'PREREQUISITE_NOT_MET',
  ALREADY_ENROLLED: 'ALREADY_ENROLLED',
  ALREADY_WAITLISTED: 'ALREADY_WAITLISTED',
  NOT_ENROLLED: 'NOT_ENROLLED'
});

/**
 * Builds a uniform success response object.
 * @param {string} code
 * @param {string} message
 * @param {Record<string, unknown>} [data]
 */
export function ok(code, message, data = {}) {
  return { ok: true, code, message, ...data };
}

/**
 * Builds a uniform failure response object.
 * @param {string} code
 * @param {string} message
 * @param {Record<string, unknown>} [data]
 */
export function fail(code, message, data = {}) {
  return { ok: false, code, message, ...data };
}
