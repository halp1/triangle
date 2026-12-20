import { SpectatingState } from "../../src/classes/game";

import { dropper, greedy, recorded, recorder } from "./bots";
import { type LiveContext, liveTest, sleep } from "./harness";

import type { Client } from "../../src/classes/client";

import { expect } from "bun:test";

/** A plays alone while B watches from the spectator bracket */
const soloGame = async (
  ctx: LiveContext,
  a: Client,
  b: Client,
  spectatorFirst = true
) => {
  const room = await ctx.room(a, [b]);
  if (spectatorFirst) await b.room!.switch("spectator");
  const rec = recorder();
  const bot = ctx.play(a, recorded(greedy(2), rec));
  const round = ctx.waitFor(a, "client.game.round.start");
  await room.start();
  await round;
  return { room, rec, bot };
};

const compareFrames = async (
  ctx: LiveContext,
  b: Client,
  rec: ReturnType<typeof recorder>,
  count = 3
) => {
  const player = b.game!.players.find((p) => p.userid === ctx.ids.a)!;
  for (let i = 0; i < count; i++) {
    const target = player.engine.frame + 60;
    await player.awaitFrame(target).promise;
    const frame = player.engine.frame;
    await ctx.until(
      () => rec.frames.has(frame),
      10_000,
      `A to record frame ${frame}`
    );
    expect(player.engine.text).toBe(rec.frames.get(frame)!);
  }
};

liveTest.each(["instant", "smooth"] as const)(
  (strategy) => `spectates a game in progress with ${strategy} strategy`,
  { a: 1, b: 1 },
  async (ctx, strategy) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    b.spectatingStrategy = strategy;
    const room = await ctx.createRoom(a);
    const rec = recorder();
    ctx.play(a, recorded(greedy(2), rec));
    const round = ctx.waitFor(a, "client.game.round.start");
    await room.start();
    await round;
    await ctx.reachFrame(a, 120);

    await b.rooms.join(room.id);
    const data = await b.room!.spectate();
    if (!data) throw new Error("spectate returned no data");
    expect(data.players.map((p) => p.userID)).toContain(ctx.ids.a);

    const results = await b.game!.spectate("all");
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    await compareFrames(ctx, b, rec);
    await room.abort();
  }
);

liveTest(
  "spectates from the spectator bracket by user and game id",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const ready = ctx.waitFor(b, "game.ready");
    const { room, rec } = await soloGame(ctx, a, b);
    await ready;
    await ctx.until(() => !!b.game, 5000, "spectator game");
    expect(b.game!.self).toBeUndefined();

    const player = b.game!.players.find((p) => p.userid === ctx.ids.a)!;
    const byUser = await b.game!.spectate([ctx.ids.a]);
    expect(byUser[0].status).toBe("fulfilled");
    const byGame = await b.game!.spectate([player.gameid]);
    expect(byGame[0].status).toBe("fulfilled");
    expect(player.state).toBe(SpectatingState.Active);

    await compareFrames(ctx, b, rec, 2);
    await room.abort();
  }
);

liveTest(
  "stops receiving frames after unspectating",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const { room } = await soloGame(ctx, a, b);
    await ctx.until(() => !!b.game, 5000, "spectator game");
    await b.game!.spectate("all");
    const player = b.game!.players[0];
    await player.awaitFrame(player.engine.frame + 30).promise;

    expect(b.game!.unspectate("all")).toEqual([true]);
    expect(player.state).toBe(SpectatingState.Inactive);
    await sleep(300);
    const frozen = player.engine.frame;
    await sleep(1000);
    expect(player.engine.frame).toBe(frozen);

    await b.room!.unspectate();
    expect(b.game).toBeUndefined();
    await room.abort();
  }
);

liveTest(
  "cleans up a spectated game when it ends",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const { bot } = await soloGame(ctx, a, b);
    await ctx.until(() => !!b.game, 5000, "spectator game");
    await b.game!.spectate("all");

    const ended = ctx.waitFor(b, "client.game.end", undefined, 60_000);
    bot.tick = dropper();
    await ended;
    await ctx.until(() => !b.game, 5000, "spectator game cleaned up");
  }
);
