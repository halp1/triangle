import { Game } from "../../src/classes/game";
import { Player } from "../../src/classes/game/player";
import { getFullFrame } from "../../src/classes/game/utils";
import { ReplayManager } from "../../src/classes/room/replayManager";
import { Engine } from "../../src/engine";
import { generateCase } from "../engine/fuzz";

import type { Client } from "../../src/classes/client";
import type { Game as GameTypes } from "../../src/types";

import { afterEach, expect, mock, spyOn, test } from "bun:test";

afterEach(() => mock.restore());

/** A spectated winner, whose relayed frames stop before the round ends */
const setup = () => {
  const { config } = generateCase(3, 1);
  config.board = { width: 10, height: 20, buffer: 20 };
  config.misc.allowed.hardDrop = true;
  config.handling.safelock = false;
  spyOn(Game, "createEngine").mockImplementation(() => new Engine(config));

  const ready = [
    {
      userid: "winner",
      gameid: 7,
      naturalorder: 0,
      alive: true,
      options: { username: "winner", handling: config.handling }
    }
  ] as unknown as GameTypes.Ready["players"];

  const handlers: Record<string, (data: any) => void> = {};
  const client = {
    hook: () => ({
      on: (event: string, callback: (data: any) => void) =>
        (handlers[event] = callback),
      destroy: () => {}
    }),
    emit: () => {}
  } as unknown as Client;
  const player = new Player(client, "instant", ready[0], ready);
  const manager = new ReplayManager(ready, []);
  manager.addRound(ready);

  const relay = (frames: GameTypes.Replay.Frame[], provisioned: number) => {
    manager.pipe({ gameid: 7, frames });
    handlers["game.replay"]({ gameid: 7, frames, provisioned });
  };
  const finish = () => {
    manager.endRound({ game: { players: [player] } as unknown as Game });
    const { replay, stats } = manager.export().replay.rounds[0][0];
    return {
      replay,
      stats,
      ends: replay.events.filter((f) => f.type === "end")
    };
  };
  const spectate = (data: unknown = "early") => {
    void player.spectate();
    handlers["game.replay.state"]({ gameid: 7, data });
  };
  return { config, relay, finish, spectate };
};

const drops = [10, 20, 30].flatMap((frame) =>
  (["keydown", "keyup"] as const).map((type) => ({
    type,
    frame,
    data: { key: "hardDrop" as const, subframe: 0 }
  }))
);

test("a spectated winner's end is built from every frame the server relayed", () => {
  const { config, relay, finish, spectate } = setup();
  spectate();
  relay(drops, 50);

  const real = new Engine(config);
  while (real.frame < 50)
    real.tick(drops.filter(({ frame }) => frame === real.frame));

  const { replay, stats, ends } = finish();
  expect(ends).toHaveLength(1);
  expect(ends[0]).toMatchObject({
    frame: 50,
    data: {
      gameoverreason: "winner",
      options: { gameid: 7 },
      stats: { piecesplaced: 3, inputs: 3, score: real.replayStats.score },
      game: { falling: { type: real.falling.symbol } }
    }
  });
  expect(replay.frames).toBe(50);
  expect(replay.results.stats.piecesplaced).toBe(3);
  expect(stats.pps).toBeCloseTo(3 / (50 / 60));
});

test("stats from before spectating began are kept", () => {
  const { config, finish, spectate } = setup();
  const { queue, input } = new Engine(config).snapshot();
  const { stats } = getFullFrame({
    boardwidth: 10,
    boardheight: 20,
    bagtype: "7-bag",
    seed: 1
  } as GameTypes.ReadyOptions).data;
  Object.assign(stats, { btb: 3, topbtb: 5, combo: 2, topcombo: 4 });
  Object.assign(stats, { score: 1234, inputs: 90, piecesplaced: 30, kills: 1 });

  spectate({
    frame: 600,
    game: {
      stats,
      board: Array.from({ length: 40 }, () => new Array(10).fill(null)),
      bag: queue.value,
      bagex: [],
      bagid: queue.bag.id,
      rng: queue.bag.rng,
      rngex: 1,
      lShift: input.lShift,
      rShift: input.rShift,
      time: { ...input.time, frameoffset: 0 },
      spike: { count: 0, count_nomult: 0, timer: 0 },
      garbageacknowledgements: { incoming: {}, outgoing: {} },
      impendingdamage: [],
      waitingframes: [],
      targets: [],
      killer: { gameid: 9, type: "sizzle" },
      diyusi: 3
    }
  });

  expect(finish().ends[0]).toMatchObject({
    frame: 600,
    data: { stats, killer: { gameid: 9 }, diyusi: 3 }
  });
});

test("an unwatched winner only gets a placeholder end", () => {
  const { finish } = setup();
  const { ends, replay } = finish();
  expect(ends).toEqual([{ type: "end", frame: 0, data: {} }]);
  expect(replay.results.stats.piecesplaced).toBe(0);
});
