import {
  describe as describeCase,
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

test(
  "Engine fuzz invariants",
  () => {
    for (let seed = start; seed < start + cases; seed++) {
      const c = generateCase(seed, frames);
      const { failure } = runCase(c);
      if (!failure) continue;

      const minimal = shrink(c);
      const shrunk = runCase(minimal);
      throw new Error(
        `seed ${seed} failed at frame ${shrunk.frame}: ${shrunk.failure}\n` +
          `minimal case (${minimal.events.length} of ${c.events.length} events):\n` +
          describeCase(minimal)
      );
    }
    expect(cases).toBeGreaterThan(0);
  },
  { timeout: Math.max(60_000, cases * 2_000) }
);
