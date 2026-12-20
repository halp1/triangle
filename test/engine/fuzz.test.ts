import {
  type FuzzCase,
  describe as describeCase,
  generateApiCase,
  generateCase,
  runCase,
  shrink
} from "./fuzz";

import { expect, test } from "bun:test";

// FUZZ_CASES=5000 bun test test/engine/fuzz.test.ts for a long run,
// FUZZ_SEED=<n> to start somewhere else or reproduce a reported seed
const cases = Number(process.env.FUZZ_CASES ?? 150);
const start = Number(process.env.FUZZ_SEED ?? 1);
const frames = Number(process.env.FUZZ_FRAMES ?? 3600);

const run = (generate: (seed: number) => FuzzCase) => {
  for (let seed = start; seed < start + cases; seed++) {
    const c = generate(seed);
    if (!runCase(c).failure) continue;

    const minimal = shrink(c);
    const shrunk = runCase(minimal);
    throw new Error(
      `seed ${seed} failed at step ${shrunk.frame}: ${shrunk.failure}\n` +
        `minimal case:\n${describeCase(minimal)}`
    );
  }
  expect(cases).toBeGreaterThan(0);
};

const timeout = Math.max(60_000, cases * 2_000);

test(
  "Engine fuzz invariants with replay inputs",
  () => run((seed) => generateCase(seed, frames)),
  { timeout }
);

test(
  "Engine fuzz invariants with direct method calls",
  () => run((seed) => generateApiCase(seed, frames / 6)),
  { timeout }
);

test(
  "Engine fuzz undo and redo with garbage and hold",
  () => run((seed) => generateCase(seed, frames, { undo: true })),
  { timeout }
);

test(
  "Engine fuzz undo and redo through direct method calls",
  () => run((seed) => generateApiCase(seed, frames / 6, { undo: true })),
  { timeout }
);
