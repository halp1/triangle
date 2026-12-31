import { Game } from "../../src/classes/game";
import { Self } from "../../src/classes/game/self";
import { Engine } from "../../src/engine";
import { generateCase } from "../engine/fuzz";

/**
 * TETR.IO kicks clients that flood it with replay messages, so a stalled game must not send
 * its whole backlog in small messages once it recovers.
 */
import type { Client } from "../../src/classes/client";
import type { Game as GameTypes } from "../../src/types";

import { afterEach, expect, mock, spyOn, test } from "bun:test";

afterEach(() => mock.restore());

const STALL_FRAME = 5;

/** Plays for `frames` on a fake clock, which jumps by `stall` ms during one tick. */
const play = async (latencymode: string, frames: number, stall = 0) => {
  const { config } = generateCase(3, 1);
  spyOn(Game, "createEngine").mockImplementation(() => new Engine(config));

  let clock = 0;
  spyOn(performance, "now").mockImplementation(() => clock);
  spyOn(globalThis, "setTimeout").mockImplementation(((
    callback: () => void,
    ms = 0
  ) => {
    clock += ms;
    setImmediate(callback);
  }) as unknown as typeof setTimeout);

  const sent: { frame: number; at: number }[] = [];
  const { promise: done, resolve } = Promise.withResolvers<void>();
  let start = () => {};

  const tick: GameTypes.Tick.Func = async ({ frame }) => {
    if (frame === STALL_FRAME) clock += stall;
    if (frame === frames) resolve();
    return {};
  };

  const client = {
    user: { id: "bot" },
    ribbon: {},
    hook: () => ({
      once: (_: string, callback: () => void) => (start = callback),
      on: () => {},
      destroy: () => {}
    }),
    emit: (event: string, data: any) => {
      if (event === "game.replay")
        sent.push({ frame: data.provisioned, at: clock });
      if (event === "client.game.round.start") data[0](tick);
    }
  } as unknown as Client;

  const options = {
    latencymode,
    countdown_count: 0,
    countdown_interval: 0,
    precountdown: 0,
    prestart: 0,
    boardwidth: 10,
    boardheight: 20,
    bagtype: "7-bag",
    seed: 1
  } as GameTypes.ReadyOptions;

  const self = new Self(client, [
    { userid: "bot", gameid: 1, options }
  ] as GameTypes.Ready["players"]);
  self.init();
  start();
  await done;
  self.destroy();

  return sent;
};

test.each([
  ["low", [14, 29, 44]],
  ["medium", [49, 99]]
])("%s latency rooms use TETR.IO's message rate", async (mode, expected) => {
  const sent = await play(mode, expected.at(-1)! + 2);
  expect(sent.map(({ frame }) => frame)).toEqual(expected);
});

test("a long stall is caught up in large messages and capped at 5 seconds", async () => {
  const sent = await play("low", 360, 20_000);

  const burst = sent.filter(({ at }) => at === sent[0].at);
  expect(burst.map(({ frame }) => frame)).toEqual([49, 99, 149, 199, 249, 299]);

  const [resumed, ...rest] = sent.slice(burst.length);
  expect(resumed.frame).toBeLessThanOrEqual(STALL_FRAME + 5 * 60 + 15);
  expect(rest.length).toBeGreaterThan(0);
  rest.forEach(({ frame }, i) =>
    expect(frame - (rest[i - 1] ?? resumed).frame).toBe(15)
  );
});
