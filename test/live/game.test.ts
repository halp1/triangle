import { dropper, greedy, idle } from "./bots";
import { liveTest, sleep } from "./harness";
import { defaultHandling } from "./pool";

import { expect } from "bun:test";

liveTest("plays a single round to the end", { a: 1, b: 1 }, async (ctx) => {
  const [a] = ctx.a;
  const [b] = ctx.b;
  const room = await ctx.gameRoom(a, [a, b]);
  ctx.play(a, dropper(6));
  ctx.play(b, idle);

  const starts = [a, b].map((c) => ctx.waitFor(c, "client.game.start"));
  const rounds = [a, b].map((c) =>
    ctx.waitFor(c, "client.game.round.start", undefined, 30_000)
  );
  const over = ctx.waitFor(a, "client.game.over", undefined, 60_000);
  const roundEnds = [a, b].map((c) =>
    ctx.waitFor(c, "client.game.round.end", undefined, 60_000)
  );
  const ends = [a, b].map((c) =>
    ctx.waitFor(c, "client.game.end", undefined, 60_000)
  );

  await room.start();

  for (const start of await Promise.all(starts)) {
    expect(start.multi).toBe(false);
    expect(start.players.map((p) => p.id).sort()).toEqual(
      [ctx.ids.a, ctx.ids.b].sort()
    );
  }
  for (const [, engine] of await Promise.all(rounds))
    expect(engine.board.width).toBe(room.options.boardwidth ?? 10);
  expect(a.game?.opponents.map((p) => p.userid)).toEqual([ctx.ids.b]);

  expect((await over).reason).toBe("finish");
  for (const winner of await Promise.all(roundEnds))
    expect(winner).toBe(ctx.ids.b);
  for (const end of await Promise.all(ends)) {
    expect(end.source).toBe("scoreboard");
    expect(end.players.find((p) => p.won)?.id).toBe(ctx.ids.b);
  }

  await ctx.until(() => !a.game && !b.game, 10_000, "games cleaned up");
  const replay = room.replay!.export();
  expect(replay.replay.rounds).toHaveLength(1);
  expect(replay.replay.rounds[0].map((r) => r.id).sort()).toEqual(
    [ctx.ids.a, ctx.ids.b].sort()
  );
  await ctx.until(() => room.state === "lobby", 10_000, "room back in lobby");
});

liveTest(
  "plays a first-to-two match across rounds",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const room = await ctx.gameRoom(
      a,
      [a, b],
      [],
      [{ index: "match.ft", value: 2 }]
    );
    ctx.play(a, dropper());
    ctx.play(b, idle);

    const start = ctx.waitFor(b, "client.game.start");
    const rounds = ctx.collect(b, "client.game.round.start");
    const end = ctx.waitFor(b, "client.game.end", undefined, 150_000);

    await room.start();
    expect((await start).multi).toBe(true);

    const result = await end;
    expect(rounds.length).toBeGreaterThanOrEqual(2);
    expect(result.source).toBe("leaderboard");
    const winner = result.players.find((p) => p.won)!;
    expect(winner.id).toBe(ctx.ids.b);
    expect(winner.points).toBe(2);
  },
  { timeout: 180_000 }
);

liveTest("aborts a running game", { a: 1, b: 1 }, async (ctx) => {
  const [a] = ctx.a;
  const [b] = ctx.b;
  const room = await ctx.gameRoom(a, [a, b]);
  ctx.play(a, idle);
  ctx.play(b, idle);
  await ctx.startGame(room, [a, b]);

  await expect(b.room!.abort()).rejects.toThrow();

  const aborts = [a, b].map((c) => ctx.waitFor(c, "client.game.abort"));
  const overs = [a, b].map((c) => ctx.waitFor(c, "client.game.over"));
  await room.abort();
  await Promise.all(aborts);
  for (const over of await Promise.all(overs))
    expect(over.reason).toBe("abort");
  expect(a.game).toBeUndefined();
});

liveTest(
  "leaving mid-game ends the leaver's game",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const room = await ctx.gameRoom(a, [a, b]);
    ctx.play(a, idle);
    ctx.play(b, idle);
    await ctx.startGame(room, [a, b]);

    const left = ctx.waitFor(b, "client.game.over");
    const aEnds = ctx.waitFor(a, "client.game.end", undefined, 30_000);
    await b.room!.leave();
    expect((await left).reason).toBe("leave");
    expect(b.game).toBeUndefined();
    expect((await aEnds).players.find((p) => p.won)?.id).toBe(ctx.ids.a);
  }
);

liveTest("applies handling set outside a room", { a: 1, b: 1 }, async (ctx) => {
  const [a] = ctx.a;
  const [b] = ctx.b;
  const handling = { ...defaultHandling, das: 7, dcd: 1 };
  a.handling = handling;

  const room = await ctx.gameRoom(a, [a, b]);
  expect(() => (a.handling = defaultHandling)).toThrow();
  ctx.play(a, idle);
  ctx.play(b, idle);

  const ready = ctx.waitFor(b, "game.ready");
  await ctx.startGame(room, [a, b]);
  const self = (await ready).players.find((p) => p.userid === ctx.ids.a)!;
  expect(self.options.handling).toMatchObject({ das: 7, dcd: 1 });
  expect(a.game!.self!.engine.handling).toMatchObject({ das: 7, dcd: 1 });
  await room.abort();
});

liveTest(
  "sends garbage that the opponent receives after pausing IGEs",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const room = await ctx.gameRoom(a, [a, b]);
    const protocol = [a, b].flatMap((c) => [
      ctx.collect(c, "kick"),
      ctx.collect(c, "nope")
    ]);

    ctx.play(a, greedy(3));
    const garbageEvents: unknown[] = [];
    const beforeInput: number[] = [];
    // garbage only tanks, and shows up as a tick event, when B locks a piece
    const drop = dropper(120);
    const bTick = ctx.play(b, async (data) => {
      garbageEvents.push(...data.events.filter((e) => e.type === "garbage"));
      return {
        ...(await drop(data)),
        beforeInput: (iges) => void beforeInput.push(iges.length)
      };
    });

    await ctx.startGame(room, [a, b]);
    b.game!.self!.forcePauseIGEs = true;

    await ctx.until(
      () => (a.game?.self?.engine.stats.garbage.sent ?? 0) > 0,
      60_000,
      "A to send garbage"
    );
    await sleep(2000);
    expect(garbageEvents).toHaveLength(0);
    expect(b.game!.self!.igesPaused).toBe(true);

    b.game!.self!.forcePauseIGEs = false;
    await ctx.until(
      () => beforeInput.length > 0,
      5000,
      "beforeInput after unpause"
    );
    await ctx.until(
      () => garbageEvents.length > 0,
      30_000,
      "garbage tick event"
    );

    const aEngine = a.game!.self!.engine;
    bTick.tick = dropper();
    const result = await ctx.waitFor(a, "client.game.end", undefined, 60_000);
    if (result.source !== "scoreboard") throw new Error("expected scoreboard");
    const aStats = result.players.find((p) => p.id === ctx.ids.a)!.raw.stats;
    expect(aStats.garbagesent).toBeGreaterThan(0);
    expect(aStats.garbagesent).toBeLessThanOrEqual(aEngine.stats.garbage.sent);

    for (const events of protocol) expect(events).toHaveLength(0);
  },
  { timeout: 150_000 }
);
