import http from 'node:http';
import { CourseOfferingService } from './courseOfferingService.js';
import { ErrorCode, fail } from './errors.js';

/**
 * Creates a minimal HTTP server wrapping CourseOfferingService.
 * Endpoints:
 *   GET  /health   - Liveness check
 *   GET  /offering - Current offering state snapshot
 *   POST /enroll   - Body: { learnerId, completedPrerequisites? }
 *   POST /drop     - Body: { learnerId }
 *
 * @param {CourseOfferingService} service
 */
export function createServer(service) {
  return http.createServer(async (req, res) => {
    const startNs = process.hrtime.bigint();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    const sendJson = (statusCode, payload) => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Response-Time-Ms': durationMs.toFixed(3)
      });
      res.end(JSON.stringify(payload));
    };

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(200, { status: 'ok' });
      }

      if (req.method === 'GET' && url.pathname === '/offering') {
        const state = await service.getState();
        return sendJson(200, state);
      }

      if (req.method === 'POST' && (url.pathname === '/enroll' || url.pathname === '/drop')) {
        const body = await readJsonBody(req);
        if (!body.ok) {
          return sendJson(400, fail(ErrorCode.INVALID_INPUT, body.error));
        }

        const result =
          url.pathname === '/enroll'
            ? await service.enroll(body.data.learnerId, body.data.completedPrerequisites)
            : await service.drop(body.data.learnerId);

        const statusCode = result.ok ? 200 : mapErrorToHttpStatus(result.code);
        return sendJson(statusCode, result);
      }

      return sendJson(404, fail('NOT_FOUND', `Route ${req.method} ${url.pathname} not found.`));
    } catch (err) {
      return sendJson(500, fail('INTERNAL_ERROR', err.message));
    }
  });
}

function mapErrorToHttpStatus(code) {
  switch (code) {
    case ErrorCode.INVALID_INPUT:
      return 400;
    case ErrorCode.PREREQUISITE_NOT_MET:
      return 422;
    case ErrorCode.ALREADY_ENROLLED:
    case ErrorCode.ALREADY_WAITLISTED:
    case ErrorCode.NOT_ENROLLED:
      return 409;
    default:
      return 400;
  }
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        resolve({ ok: false, error: 'Request body too large.' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = raw ? JSON.parse(raw) : {};
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          resolve({ ok: false, error: 'JSON body must be an object.' });
          return;
        }
        resolve({ ok: true, data: parsed });
      } catch {
        resolve({ ok: false, error: 'Invalid JSON payload.' });
      }
    });

    req.on('error', () => {
      resolve({ ok: false, error: 'Failed to read request body.' });
    });
  });
}

// Start server only when executed directly.
if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('server.js')) {
  const port = Number.parseInt(process.env.PORT ?? '3000', 10);
  const service = new CourseOfferingService({
    courseId: process.env.COURSE_ID ?? 'CS-201',
    capacity: Number.parseInt(process.env.COURSE_CAPACITY ?? '2', 10),
    requiredPrerequisites: (process.env.COURSE_PREREQS ?? 'CS-101')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  });

  const server = createServer(service);
  server.listen(port, () => {
    console.log(`Course Waitlist HTTP server listening on http://localhost:${port}`);
  });
}
