import test from 'node:test';
import assert from 'node:assert/strict';
import { CourseOfferingService } from '../src/courseOfferingService.js';
import { ErrorCode, ResultCode } from '../src/errors.js';
import { createServer } from '../src/server.js';

function createSampleService(overrides = {}) {
  return new CourseOfferingService({
    courseId: 'CS-201',
    capacity: 2,
    requiredPrerequisites: ['CS-101'],
    ...overrides
  });
}

test('AC1: Enrollment succeeds when capacity remains and prerequisites are met', async () => {
  const service = createSampleService();

  const res1 = await service.enroll('learner-1', ['CS-101']);
  assert.equal(res1.ok, true);
  assert.equal(res1.code, ResultCode.ENROLLED);
  assert.equal(res1.enrolledCount, 1);
  assert.equal(res1.availableSeats, 1);

  const res2 = await service.enroll('learner-2', ['CS-101', 'MATH-100']);
  assert.equal(res2.ok, true);
  assert.equal(res2.code, ResultCode.ENROLLED);
  assert.equal(res2.enrolledCount, 2);
  assert.equal(res2.availableSeats, 0);

  const state = await service.getState();
  assert.deepEqual(state.enrolled, ['learner-1', 'learner-2']);
  assert.deepEqual(state.waitlist, []);
});

test('AC2: Full capacity places eligible learner on FIFO waitlist once; duplicates do not create duplicate records', async () => {
  const service = createSampleService({ capacity: 1 });

  await service.enroll('learner-1', ['CS-101']);

  const wl1 = await service.enroll('learner-2', ['CS-101']);
  assert.equal(wl1.ok, true);
  assert.equal(wl1.code, ResultCode.WAITLISTED);
  assert.equal(wl1.position, 1);

  const wl2 = await service.enroll('learner-3', ['CS-101']);
  assert.equal(wl2.ok, true);
  assert.equal(wl2.code, ResultCode.WAITLISTED);
  assert.equal(wl2.position, 2);

  // Duplicate enrolled request
  const dupEnrolled = await service.enroll('learner-1', ['CS-101']);
  assert.equal(dupEnrolled.ok, false);
  assert.equal(dupEnrolled.code, ErrorCode.ALREADY_ENROLLED);

  // Duplicate waitlisted request
  const dupWaitlist = await service.enroll('learner-2', ['CS-101']);
  assert.equal(dupWaitlist.ok, false);
  assert.equal(dupWaitlist.code, ErrorCode.ALREADY_WAITLISTED);
  assert.equal(dupWaitlist.position, 1);

  const state = await service.getState();
  assert.deepEqual(state.enrolled, ['learner-1']);
  assert.deepEqual(state.waitlist, ['learner-2', 'learner-3']);
});

test('AC3: Dropping an enrolled learner opens a seat and promotes the earliest eligible waitlisted learner (FIFO)', async () => {
  const service = createSampleService({ capacity: 2 });

  await service.enroll('A', ['CS-101']);
  await service.enroll('B', ['CS-101']);
  await service.enroll('C', ['CS-101']);
  await service.enroll('D', ['CS-101']);

  const dropRes = await service.drop('A');
  assert.equal(dropRes.ok, true);
  assert.equal(dropRes.code, ResultCode.DROPPED);
  assert.equal(dropRes.droppedLearnerId, 'A');
  assert.equal(dropRes.promotedLearnerId, 'C');

  const state = await service.getState();
  assert.deepEqual(state.enrolled, ['B', 'C']);
  assert.deepEqual(state.waitlist, ['D']);
  assert.equal(state.availableSeats, 0);
});

test('AC4a: Prerequisite failure rejects enrollment and does not waitlist the ineligible learner', async () => {
  const service = createSampleService({ capacity: 1, requiredPrerequisites: ['CS-101', 'MATH-101'] });

  const fail1 = await service.enroll('ineligible-1', ['CS-101']);
  assert.equal(fail1.ok, false);
  assert.equal(fail1.code, ErrorCode.PREREQUISITE_NOT_MET);
  assert.deepEqual(fail1.missingPrerequisites, ['MATH-101']);

  // Fill the course, then verify an ineligible learner still cannot join the waitlist
  await service.enroll('eligible-1', ['CS-101', 'MATH-101']);
  const fail2 = await service.enroll('ineligible-2', []);
  assert.equal(fail2.ok, false);
  assert.equal(fail2.code, ErrorCode.PREREQUISITE_NOT_MET);

  const state = await service.getState();
  assert.deepEqual(state.enrolled, ['eligible-1']);
  assert.deepEqual(state.waitlist, []);
});

test('AC4b: Skip-and-retain policy when a waitlisted learner becomes ineligible before reaching front of queue', async () => {
  const service = createSampleService({ capacity: 1 });

  await service.enroll('E1', ['CS-101']);
  await service.enroll('W1', ['CS-101']); // waitlist index 0
  await service.enroll('W2', ['CS-101']); // waitlist index 1

  // W1's prerequisite is revoked while waiting
  await service.updateLearnerPrerequisites('W1', []);

  // Dropping E1 must skip W1 (retaining W1 at front) and promote W2
  const drop1 = await service.drop('E1');
  assert.equal(drop1.ok, true);
  assert.equal(drop1.promotedLearnerId, 'W2');

  let state = await service.getState();
  assert.deepEqual(state.enrolled, ['W2']);
  assert.deepEqual(state.waitlist, ['W1']);

  // Dropping W2 while W1 is still ineligible leaves seat open and retains W1
  const drop2 = await service.drop('W2');
  assert.equal(drop2.ok, true);
  assert.equal(drop2.promotedLearnerId, null);

  state = await service.getState();
  assert.deepEqual(state.enrolled, []);
  assert.deepEqual(state.waitlist, ['W1']);
  assert.equal(state.availableSeats, 1);

  // If W1 regains prerequisite and another enrolled learner drops, W1 is promoted
  await service.enroll('E2', ['CS-101']);
  await service.updateLearnerPrerequisites('W1', ['CS-101']);
  const drop3 = await service.drop('E2');
  assert.equal(drop3.promotedLearnerId, 'W1');

  state = await service.getState();
  assert.deepEqual(state.enrolled, ['W1']);
  assert.deepEqual(state.waitlist, []);
});

test('AC5: Invalid requests and duplicate drops return clear results without corrupting state', async () => {
  const service = createSampleService({ capacity: 2 });
  await service.enroll('L1', ['CS-101']);

  // Invalid learnerId
  for (const badId of ['', '   ', null, 123, undefined]) {
    const enrollErr = await service.enroll(badId, ['CS-101']);
    assert.equal(enrollErr.ok, false);
    assert.equal(enrollErr.code, ErrorCode.INVALID_INPUT);

    const dropErr = await service.drop(badId);
    assert.equal(dropErr.ok, false);
    assert.equal(dropErr.code, ErrorCode.INVALID_INPUT);
  }

  // Invalid prerequisites shape
  const badPrereqs = await service.enroll('L2', 'CS-101');
  assert.equal(badPrereqs.ok, false);
  assert.equal(badPrereqs.code, ErrorCode.INVALID_INPUT);

  // First drop succeeds; duplicate drop returns NOT_ENROLLED without corrupting capacity
  const firstDrop = await service.drop('L1');
  assert.equal(firstDrop.ok, true);
  assert.equal(firstDrop.code, ResultCode.DROPPED);

  const dupDrop = await service.drop('L1');
  assert.equal(dupDrop.ok, false);
  assert.equal(dupDrop.code, ErrorCode.NOT_ENROLLED);

  const unknownDrop = await service.drop('never-enrolled');
  assert.equal(unknownDrop.ok, false);
  assert.equal(unknownDrop.code, ErrorCode.NOT_ENROLLED);

  const state = await service.getState();
  assert.equal(state.enrolledCount, 0);
  assert.equal(state.availableSeats, 2);
  assert.deepEqual(state.waitlist, []);

  // Constructor validation
  assert.throws(() => new CourseOfferingService({ courseId: '', capacity: 1 }), TypeError);
  assert.throws(() => new CourseOfferingService({ courseId: 'CS-1', capacity: -1 }), RangeError);
  assert.throws(
    () => new CourseOfferingService({ courseId: 'CS-1', capacity: 1, requiredPrerequisites: [''] }),
    TypeError
  );

  // Invalid prerequisite item inside array & updateLearnerPrerequisites validation
  const badPrereqItem = await service.enroll('L3', ['CS-101', '']);
  assert.equal(badPrereqItem.ok, false);
  assert.equal(badPrereqItem.code, ErrorCode.INVALID_INPUT);

  const nullPrereqs = await service.enroll('L3', null);
  assert.equal(nullPrereqs.ok, false);
  assert.equal(nullPrereqs.code, ErrorCode.PREREQUISITE_NOT_MET);

  const badUpdateId = await service.updateLearnerPrerequisites('', ['CS-101']);
  assert.equal(badUpdateId.ok, false);
  assert.equal(badUpdateId.code, ErrorCode.INVALID_INPUT);

  const badUpdatePrereqs = await service.updateLearnerPrerequisites('L1', 'CS-101');
  assert.equal(badUpdatePrereqs.ok, false);
  assert.equal(badUpdatePrereqs.code, ErrorCode.INVALID_INPUT);
});

test('AC6: Concurrent enroll and drop calls preserve capacity, uniqueness, and waitlist invariants', async () => {
  const capacity = 5;
  const service = createSampleService({ capacity });

  // Fire 20 concurrent enrollments
  const learnerIds = Array.from({ length: 20 }, (_, i) => `L-${i + 1}`);
  const enrollResults = await Promise.all(
    learnerIds.map((id) => service.enroll(id, ['CS-101']))
  );

  const enrolledCount = enrollResults.filter((r) => r.code === ResultCode.ENROLLED).length;
  const waitlistedCount = enrollResults.filter((r) => r.code === ResultCode.WAITLISTED).length;
  assert.equal(enrolledCount, capacity);
  assert.equal(waitlistedCount, 15);

  // Fire concurrent drops (including duplicate drops) and new enrollments simultaneously
  const mixedOps = [
    service.drop('L-1'),
    service.drop('L-1'), // duplicate drop in same burst
    service.drop('L-2'),
    service.enroll('L-21', ['CS-101']),
    service.enroll('L-3', ['CS-101']) // already enrolled
  ];
  await Promise.all(mixedOps);

  const state = await service.getState();
  assert.equal(state.enrolledCount, capacity);
  assert.equal(state.availableSeats, 0);

  // Verify disjointness and no duplicates
  const enrolledSet = new Set(state.enrolled);
  const waitlistSet = new Set(state.waitlist);
  assert.equal(enrolledSet.size, state.enrolled.length);
  assert.equal(waitlistSet.size, state.waitlist.length);
  for (const id of enrolledSet) {
    assert.equal(waitlistSet.has(id), false);
  }
});

test('HTTP server exposes /health, /offering, /enroll, /drop with latency header', async () => {
  const service = createSampleService({ capacity: 1 });
  const server = createServer(service);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.ok(healthRes.headers.get('x-response-time-ms'));

    const enrollRes = await fetch(`${baseUrl}/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ learnerId: 'http-1', completedPrerequisites: ['CS-101'] })
    });
    assert.equal(enrollRes.status, 200);
    const enrollBody = await enrollRes.json();
    assert.equal(enrollBody.code, ResultCode.ENROLLED);

    const prereqFailRes = await fetch(`${baseUrl}/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ learnerId: 'http-2', completedPrerequisites: [] })
    });
    assert.equal(prereqFailRes.status, 422);

    const dropRes = await fetch(`${baseUrl}/drop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ learnerId: 'http-1' })
    });
    assert.equal(dropRes.status, 200);

    const dupDropRes = await fetch(`${baseUrl}/drop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ learnerId: 'http-1' })
    });
    assert.equal(dupDropRes.status, 409);

    // GET /offering
    const offeringRes = await fetch(`${baseUrl}/offering`);
    assert.equal(offeringRes.status, 200);
    const offeringBody = await offeringRes.json();
    assert.equal(offeringBody.courseId, 'CS-201');

    // 400 Invalid JSON & non-object JSON
    const malformedRes = await fetch(`${baseUrl}/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json'
    });
    assert.equal(malformedRes.status, 400);

    const arrayJsonRes = await fetch(`${baseUrl}/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '[]'
    });
    assert.equal(arrayJsonRes.status, 400);

    // 400 INVALID_INPUT from service
    const invalidInputRes = await fetch(`${baseUrl}/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ learnerId: '' })
    });
    assert.equal(invalidInputRes.status, 400);

    // 404 Unknown route
    const notFoundRes = await fetch(`${baseUrl}/unknown`);
    assert.equal(notFoundRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Performance: 1,000 sequential enroll/drop operations complete with sub-millisecond average latency', async () => {
  const service = createSampleService({ capacity: 50 });
  const totalOps = 1000;
  const startNs = process.hrtime.bigint();

  for (let i = 0; i < totalOps / 2; i += 1) {
    await service.enroll(`perf-${i}`, ['CS-101']);
  }
  for (let i = 0; i < totalOps / 2; i += 1) {
    await service.drop(`perf-${i}`);
  }

  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;
  const avgMs = elapsedMs / totalOps;
  assert.ok(avgMs < 1.0, `Expected average op latency < 1ms, got ${avgMs.toFixed(4)}ms`);
});
