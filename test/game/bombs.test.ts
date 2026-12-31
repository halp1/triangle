import { Game } from "../../src/classes/game";
import { Engine } from "../../src/engine";
import { generateCase } from "../engine/fuzz";

import type { Game as GameTypes } from "../../src/types";

import { expect, test } from "bun:test";

test("bombs in a spectated board do not count as filled cells", () => {
  const { config } = generateCase(3, 1);
  config.board = { width: 10, height: 20, buffer: 20 };
  const engine = new Engine(config);
  const { queue, input } = engine.snapshot();

  const board = Array.from({ length: 40 }, () => new Array(10).fill(null));
  board[39] = ["gbd", ...new Array(9).fill("gb")];

  engine.fromSnapshot(
    Game.snapshotFromState(0, engine.initializer, {
      board,
      bag: queue.value,
      bagex: [],
      bagid: queue.bag.id,
      rng: queue.bag.rng,
      rngex: 1,
      lShift: input.lShift,
      rShift: input.rShift,
      time: { ...input.time, frameoffset: 0 },
      spike: { count: 0, count_nomult: 0, timer: 0 },
      stats: { garbage: {} },
      killer: { gameid: 0, type: "sizzle" },
      garbageacknowledgements: { incoming: {}, outgoing: {} },
      impendingdamage: [],
      waitingframes: [],
      targets: []
    } as unknown as GameTypes.State)
  );

  expect(() => engine.text).not.toThrow();
  expect(engine.board.clearLines().lines).toBe(0);
});
