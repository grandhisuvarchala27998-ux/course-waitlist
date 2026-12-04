import readline from 'node:readline';
import { CourseOfferingService } from './courseOfferingService.js';

const courseId = process.env.COURSE_ID ?? 'CS-201';
const capacity = Number.parseInt(process.env.COURSE_CAPACITY ?? '2', 10);
const requiredPrerequisites = (process.env.COURSE_PREREQS ?? 'CS-101')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const service = new CourseOfferingService({
  courseId,
  capacity,
  requiredPrerequisites
});

function printHelp() {
  console.log(`
Course Waitlist CLI (${courseId}, capacity=${capacity}, prerequisites=[${requiredPrerequisites.join(', ')}])
Commands:
  enroll <learnerId> [prereq1,prereq2,...]   Enroll learner (or join waitlist if full)
  drop <learnerId>                          Drop enrolled learner and promote next eligible
  prereqs <learnerId> [prereq1,prereq2,...] Update recorded prerequisites for a learner
  state                                     Show current offering state
  help                                      Show this help message
  exit                                      Quit CLI
`);
}

async function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;

  const [command, learnerId, rawPrereqs] = trimmed.split(/\s+/);
  const prereqs = rawPrereqs
    ? rawPrereqs.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  switch (command.toLowerCase()) {
    case 'enroll': {
      const res = await service.enroll(learnerId, prereqs);
      console.log(JSON.stringify(res, null, 2));
      return true;
    }
    case 'drop': {
      const res = await service.drop(learnerId);
      console.log(JSON.stringify(res, null, 2));
      return true;
    }
    case 'prereqs': {
      const res = await service.updateLearnerPrerequisites(learnerId, prereqs);
      console.log(JSON.stringify(res, null, 2));
      return true;
    }
    case 'state': {
      const state = await service.getState();
      console.log(JSON.stringify(state, null, 2));
      return true;
    }
    case 'help': {
      printHelp();
      return true;
    }
    case 'exit':
    case 'quit': {
      return false;
    }
    default: {
      console.log(`Unknown command "${command}". Type "help" for available commands.`);
      return true;
    }
  }
}

printHelp();
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: 'waitlist> '
});

rl.prompt();
rl.on('line', async (line) => {
  const shouldContinue = await handleLine(line);
  if (!shouldContinue) {
    rl.close();
    return;
  }
  rl.prompt();
});

rl.on('close', () => {
  process.exit(0);
});
