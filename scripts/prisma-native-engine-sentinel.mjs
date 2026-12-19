#!/usr/bin/env node
// Guard for the offline Prisma wrapper. Native engines must never be executed
// in this project: prisma.config.ts selects the JavaScript schema engine and
// the generated client uses the pg driver adapter.
console.error('Native Prisma engine execution is forbidden. Check engine: "js" and the driver adapter configuration.');
process.exit(97);
