// Diff two texts faster — entry driver.
//
// The harness runs `node main.ts` (node22) with /input/cases.json present and
// /output writable. It answers every case with run() from solve.js and writes
// /output/answers.json: one answer per case, in the cases' order.
//
// V8's incremental marking is switched off before solve.js is imported, so
// all of its work runs under that setting (the house baseline is timed the
// same way). The answer file is left readable by everyone (mode 0644): the
// grader collects it as another user. Nothing here touches /output itself —
// it is a mount point in the grader — and nothing is read from anywhere but
// the repository and /input.

import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

setFlagsFromString('--no-incremental-marking');

/** solve.js, imported by its URL (a .js module carries no types) and typed by its contract. */
const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as { run: (input: unknown) => unknown };

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(INPUT_DIR, 'cases.json'), 'utf8')) as { id: string; input: unknown }[];
const answers: unknown[] = [];
for (const c of cases) answers.push(run(c.input));
const outPath = join(OUTPUT_DIR, 'answers.json');
writeFileSync(outPath, JSON.stringify(answers));
chmodSync(outPath, 0o644);
