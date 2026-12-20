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

test("undo drops garbage that had not landed when the piece spawned", () => {
  const { config } = generateCase(1, 0);
  config.misc.allowed.undo = true;
  config.gravity = { value: 0, increase: 0, marginTime: 0 };
  config.garbage.garbage.speed = 20;
  config.garbage.cap = { ...config.garbage.cap, value: 1, increase: 0 };
  const engine = new Engine(config);

  const garbage = (iid: number, amt: number) =>
    ({
      frame: engine.frame,
      type: "ige",
      data: {
        id: iid,
        frame: engine.frame,
        type: "interaction",
        data: {
          type: "garbage",
          frame: engine.frame,
          gameid: 2,
          iid,
          cid: iid,
          ackiid: 0,
          amt,
          x: 0,
          y: 0,
          size: 1
        }
      }
    }) as Game.Replay.Frame;
  const confirm = (iid: number) =>
    ({
      frame: engine.frame,
      type: "ige",
      data: {
        id: iid,
        frame: engine.frame,
        type: "interaction_confirm",
        data: {
          type: "garbage",
          frame: engine.frame,
          gameid: 2,
          iid,
          cid: iid,
          ackiid: 0,
          amt: 0,
          x: 0,
          y: 0,
          size: 1
        }
      }
    }) as Game.Replay.Frame;
  const hardDrop = () =>
    [
      {
        frame: engine.frame,
        type: "keydown",
        data: { key: "hardDrop", subframe: 0 }
      },
      {
        frame: engine.frame,
        type: "keyup",
        data: { key: "hardDrop", subframe: 0.1 }
      }
    ] as Game.Replay.Frame[];

  engine.tick([garbage(1, 4), confirm(1)]);
  for (let i = 0; i < 30; i++) engine.tick([]);
  engine.tick([garbage(2, 3)]);
  engine.tick([confirm(2)]);
  // tanks one row of garbage 1, garbage 2 is still travelling
  engine.tick(hardDrop());
  expect(engine.garbageQueue.size).toBe(6);
  for (let i = 0; i < 30; i++) engine.tick([]);
  engine.tick(hardDrop());

  engine.undo();
  expect(engine.garbageQueue.queue.map((g) => [g.cid, g.amount])).toEqual([
    [1, 3]
  ]);
});
