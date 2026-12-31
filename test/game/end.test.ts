import { Game } from "../../src/classes/game";
import { Self } from "../../src/classes/game/self";

import type { Client } from "../../src/classes/client";
import type { Game as GameTypes } from "../../src/types";

import { afterEach, expect, mock, spyOn, test } from "bun:test";

afterEach(() => mock.restore());

const options = {
  countdown: false,
  countdown_count: 3,
  countdown_interval: 1000,
  precountdown: 1000,
  prestart: 0,
  stride: false,
  mission: "",
  latencymode: "low",
  fulloffset: 20,
  fullinterval: 30,
  boardwidth: 10,
  boardheight: 20,
  bagtype: "7-bag",
  kickset: "SRS+",
  seed: 1,
  g: 0.02,
  gincrease: 0,
  gmargin: 0,
  garbagemultiplier: 1,
  garbageincrease: 0,
  garbagemargin: 0,
  garbagecap: 8,
  garbagecapincrease: 0,
  garbagecapmargin: 0,
  garbagecapmax: 40,
  garbagespeed: 20,
  garbageholesize: 1,
  garbageblocking: "combo blocking",
  garbagetargetbonus: "none",
  roundmode: "down",
  passthrough: "zero",
  combotable: "multiplier",
  spinbonuses: "all-mini+",
  clutch: true,
  stock: 0,
  locktime: 30,
  lockresets: 15,
  allow_harddrop: true,
  allow180: true,
  display_hold: true,
  handling: {
    arr: 0,
    das: 6,
    dcd: 0,
    sdf: 41,
    safelock: false,
    cancel: false,
    may20g: true,
    irs: "tap",
    ihs: "tap"
  }
} as unknown as GameTypes.ReadyOptions;

const setup = (
  overrides: Partial<GameTypes.ReadyOptions>,
  tick: GameTypes.Tick.Func
) => {
  let start = () => {};
  const delays: number[] = [];
  let clock = 0;
  spyOn(performance, "now").mockImplementation(() => clock);
  spyOn(Date, "now").mockImplementation(() => clock);
  spyOn(globalThis, "setTimeout").mockImplementation(((
    callback: () => void,
    ms = 0
  ) => {
    delays.push(ms);
    clock += ms;
    setImmediate(callback);
  }) as unknown as typeof setTimeout);

  const sent: { provisioned: number; frames: GameTypes.Replay.Frame[] }[] = [];
  const ribbon = { fasterPing: true };
  const client = {
    user: { id: "bot" },
    ribbon,
    hook: () => ({
      once: (_: string, callback: () => void) => (start = callback),
      on: () => {},
      destroy: () => {}
    }),
    emit: (event: string, data: any) => {
      if (event === "game.replay") sent.push(data);
      if (event === "client.game.round.start") data[0](tick);
    }
  } as unknown as Client;
  const self = new Self(client, [
    { userid: "bot", gameid: 7, options: { ...options, ...overrides } }
  ] as GameTypes.Ready["players"]);
  self.init();
  start();
  return { self, sent, ribbon, delays };
};

test("topping out sends one final end frame and stops the game", async () => {
  let ticks = 0;
  const { self, sent, ribbon } = setup({}, ({ frame }) => {
    ticks++;
    return {
      keys: (["keydown", "keyup"] as const).map((type) => ({
        type,
        frame,
        data: { key: "hardDrop" as const, subframe: 0 }
      }))
    };
  });
  while (ribbon.fasterPing) await new Promise((r) => setImmediate(r));
  const ticksAtDeath = ticks;
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  self.end("winner");
  expect(ticks).toBe(ticksAtDeath);

  const frames = sent.flatMap((message) => message.frames);
  const end = frames.at(-1)!;
  expect(frames.filter(({ type }) => type === "end")).toEqual([end]);
  expect(end.frame).toBe(ticksAtDeath - 1);
  expect(sent.at(-1)!.provisioned).toBe(end.frame);
  // the piece that failed to spawn never received its keyup
  expect(frames.at(-2)).toMatchObject({ type: "keydown", frame: end.frame });

  const { data } = end as GameTypes.Replay.Frames.End;
  expect(data).toMatchObject({
    gameoverreason: "topout",
    options: { gameid: 7, survivalmode: "none" },
    game: { playing: false },
    stats: { piecesplaced: ticksAtDeath, inputs: ticksAtDeath }
  });
  self.destroy();
});

test("full frames follow fulloffset and fullinterval, and a win ends the replay", async () => {
  const { promise: done, resolve } = Promise.withResolvers<void>();
  const { self, sent, ribbon } = setup({}, ({ frame }) => {
    if (frame === 85) resolve();
    return {};
  });
  await done;
  self.end("winner");
  self.destroy();

  const frames = sent.flatMap((message) => message.frames);
  expect(
    frames.filter(({ type }) => type === "full").map(({ frame }) => frame)
  ).toEqual([0, 20, 50, 80]);
  expect(frames.at(-1)).toMatchObject({
    type: "end",
    frame: 85,
    data: { gameoverreason: "winner" }
  });
  for (const { provisioned, frames } of sent)
    for (const { frame } of frames)
      expect(frame).toBeLessThanOrEqual(provisioned);
  expect(ribbon.fasterPing).toBe(false);
});

test.each([
  [{ countdown: false, prestart: 50 }, 50],
  [{ countdown: true, prestart: 50 }, 4050],
  [{ countdown: true, stride: true }, 1000],
  [{ countdown: true, stride: true, mission: "GO" }, 1500]
])("countdown for %j lasts %i ms", (overrides, expected) => {
  const { self, delays } = setup(overrides, () => ({}));
  expect(delays[0]).toBe(expected);
  self.destroy();
});

test("only the client's own games use faster pings", () => {
  const ribbon = {
    fasterPing: false,
    emitter: { setMaxListeners: () => {} }
  };
  const client = {
    user: { id: "bot" },
    spectatingStrategy: "instant",
    ribbon,
    hook: () => ({ once: () => {}, on: () => {}, destroy: () => {} }),
    emit: () => {}
  } as unknown as Client;
  const player = (userid: string, gameid: number) => ({
    userid,
    gameid,
    options
  });

  const spectating = new Game(client, [player("other", 1)] as any);
  expect(ribbon.fasterPing).toBe(false);
  spectating.destroy();

  const playing = new Game(client, [
    player("bot", 1),
    player("other", 2)
  ] as any);
  expect(ribbon.fasterPing).toBe(true);
  playing.self!.destroy();
  expect(ribbon.fasterPing).toBe(false);
  playing.destroy();
});
