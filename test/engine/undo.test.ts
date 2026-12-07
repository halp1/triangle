import { Engine } from "../../src/engine";

import { generateCase } from "./fuzz";

import type { Game } from "../../src/types";

import { expect, test } from "bun:test";

const state = (engine: Engine) =>
  JSON.stringify({
    stats: engine.stats,
    board: engine.board.state,
    queue: engine.queue.raw(),
    falling: engine.falling.symbol,
    held: engine.held,
    spike: engine.spike,
    lastSpin: engine.lastSpin
  });

test("undo and redo restore stats that match the restored board", () => {
  const { config } = generateCase(1, 0);
  config.board.width = config.garbage.boardWidth = 4;
  config.misc.allowed.undo = true;
  const engine = new Engine(config);

  const history = [state(engine)];
  for (let i = 0; i < 6; i++) {
    if (i === 2) engine.hold();
    engine.hardDrop();
    history.push(state(engine));
  }
  expect(engine.stats.lines).toBeGreaterThan(0);

  for (let i = history.length - 2; i >= 0; i--) {
    engine.undo();
    expect(state(engine)).toBe(history[i]);
  }
  for (let i = 1; i < history.length; i++) {
    engine.redo();
    expect(state(engine)).toBe(history[i]);
  }
});

test("a tick that undoes reports no locks and keeps the restored piece time", () => {
  const { config } = generateCase(1, 0);
  config.misc.allowed.undo = true;
  const engine = new Engine(config);
  const press = (key: Game.Key) =>
    [
      { frame: engine.frame, type: "keydown", data: { key, subframe: 0 } },
      { frame: engine.frame, type: "keyup", data: { key, subframe: 0.1 } }
    ] as Game.Replay.Frame[];
  const idle = (n: number) => {
    for (let i = 0; i < n; i++) engine.tick([]);
  };

  idle(3);
  expect(engine.tick(press("hardDrop")).pieces).toBe(1);
  idle(6);
  engine.tick(press("hardDrop"));
  idle(9);

  const res = engine.tick(press("undo"));
  expect(res.pieces).toBe(0);
  expect(res.keys).toEqual(["undo"]);
  expect(res.lastLock).toBe(3);
  expect(engine.stats.pieces).toBe(1);
});
