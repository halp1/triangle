import { SpectatingState } from "../../src/classes/game";

import { dropper, greedy, idle } from "./bots";
import { type LiveContext, liveTest, sleep } from "./harness";

import type { Client } from "../../src/classes/client";

import { expect } from "bun:test";

/**
 * A plays B, who idles and watches A. Each account may hold only one session per room
 * and a client outside the room cannot spectate, so with two accounts the observer is
 * always the opponent.
 */
const watchedGame = async (ctx: LiveContext) => {
  const [a] = ctx.a;
  const [b] = ctx.b;
  const room = await ctx.gameRoom(a, [a, b]);
  const bot = ctx.play(a, greedy(2));
  ctx.play(b, idle);
  await ctx.startGame(room, [a, b]);
  return { a, b, room, bot };
};

/** Checks that the spectated mirror of A[0] locks the same boards as A[0] itself */
const compareBoards = async (ctx: LiveContext, b: Client, count = 3) => {
  const a = ctx.a[0];
  const self = a.game!.self!.engine;
  const mirror = b.game!.players.find(
    (p) => p.gameid === a.game!.self!.gameid
  )!.engine;

  const own = new Map<number, string>();
  const seen = new Map<number, string>();
  const onOwn = () => void own.set(self.stats.pieces, self.text);
  const onMirror = () => void seen.set(mirror.stats.pieces, mirror.text);
  self.events.on("falling.lock", onOwn);
  mirror.events.on("falling.lock", onMirror);
  try {
    await ctx.until(
      () => [...seen.keys()].filter((n) => own.has(n)).length >= count,
      30_000,
      `${count} matching piece locks`
    );
  } finally {
    self.events.off("falling.lock", onOwn);
    mirror.events.off("falling.lock", onMirror);
  }
  for (const [pieces, text] of seen)
    if (own.has(pieces)) expect(text).toBe(own.get(pieces)!);
};

liveTest.each(["instant", "smooth"] as const)(
  (strategy) => `mirrors an opponent with ${strategy} strategy`,
  { a: 1, b: 1 },
  async (ctx, strategy) => {
    const { a, b, room } = await watchedGame(ctx);
    b.spectatingStrategy = strategy;
    await ctx.reachFrame(a, 120);

    const results = await b.game!.spectate("all");
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    await compareBoards(ctx, b);
    await room.abort();
  }
);

liveTest("spectates by user and game id", { a: 1, b: 1 }, async (ctx) => {
  const { a, b, room } = await watchedGame(ctx);
  const gameid = a.game!.self!.gameid;
  const player = b.game!.players.find((p) => p.gameid === gameid)!;
  expect(player.state).toBe(SpectatingState.Inactive);

  const byUser = await b.game!.spectate([ctx.ids.a]);
  expect(byUser.every((r) => r.status === "fulfilled")).toBe(true);
  const byGame = await b.game!.spectate([gameid]);
  expect(byGame[0].status).toBe("fulfilled");
  expect(player.state).toBe(SpectatingState.Active);

  const unknown = await b.game!.spectate([-1]);
  expect(unknown[0].status).toBe("rejected");

  await compareBoards(ctx, b, 2);
  await room.abort();
});

liveTest(
  "stops receiving frames after unspectating",
  { a: 1, b: 1 },
  async (ctx) => {
    const { a, b, room } = await watchedGame(ctx);
    const gameid = a.game!.self!.gameid;
    await b.game!.spectate([gameid]);
    const player = b.game!.players.find((p) => p.gameid === gameid)!;
    await player.awaitFrame(player.engine.frame + 30).promise;

    expect(b.game!.unspectate([gameid])).toEqual([true]);
    expect(player.state).toBe(SpectatingState.Inactive);
    await sleep(300);
    const frozen = player.engine.frame;
    await sleep(1000);
    expect(player.engine.frame).toBe(frozen);
    await room.abort();
  }
);

liveTest(
  "cleans up a spectated game when it ends",
  { a: 1, b: 1 },
  async (ctx) => {
    const { b, bot } = await watchedGame(ctx);
    await b.game!.spectate("all");

    const ended = ctx.waitFor(b, "client.game.end", undefined, 60_000);
    bot.tick = dropper();
    const result = await ended;
    expect(result.players.find((p) => p.won)?.id).toBe(ctx.ids.b);
    await ctx.until(() => !b.game, 5000, "spectated game cleaned up");
  }
);
