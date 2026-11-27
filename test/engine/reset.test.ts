import { Engine } from "../../src/engine";

import { generateCase, signature, toFrames } from "./fuzz";

import { expect, test } from "bun:test";

test.each([3, 221])(
  "reset() after play matches a new engine (fuzz seed %i)",
  (seed) => {
    const c = generateCase(seed, 1200);
    const frames = toFrames(c.events, c.frames);

    const engine = new Engine(c.config);
    for (let i = 0; i < Math.floor(c.frames * 0.7); i++) engine.tick(frames[i]);
    engine.reset();

    const fresh = new Engine(c.config);
    expect(engine.resCache).toEqual(fresh.resCache);
    for (const frame of frames) {
      engine.tick(frame);
      fresh.tick(frame);
      expect(signature(engine)).toBe(signature(fresh));
    }
  }
);
