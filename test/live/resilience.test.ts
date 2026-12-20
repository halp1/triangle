import { Client } from "../../src/classes/client";

import { greedy, idle } from "./bots";
import { liveTest, sleep } from "./harness";

import { expect } from "bun:test";

liveTest(
  "recovers from a dropped socket without losing messages",
  { freshA: 1, b: 1 },
  async (ctx) => {
    const a = await ctx.fresh("a");
    const [b] = ctx.b;
    await ctx.room(b, [a]);
    const dead = ctx.collect(a, "client.dead");

    const text = ctx.nonce("drop");
    const heard = ctx.collect(b, "room.chat", (c) => c.content === text);
    a.ribbon.disconnect();
    a.emit("room.chat.send", { content: text, pinned: false });

    await ctx.until(
      () => heard.length > 0,
      15_000,
      "chat sent across the reconnect"
    );
    await sleep(1500);
    expect(heard).toHaveLength(1);
    expect(dead).toHaveLength(0);
    expect(a.disconnected).toBe(false);
  }
);

liveTest(
  "resumes a suspended session and replays missed packets",
  { freshA: 1, b: 1 },
  async (ctx) => {
    const a = await ctx.fresh("a");
    const [b] = ctx.b;
    await ctx.room(b, [a]);

    const texts = [0, 1, 2].map(() => ctx.nonce("missed"));
    const seen = ctx.collect(a, "room.chat", (c) => texts.includes(c.content));

    a.ribbon.suspend();
    for (const text of texts) await ctx.chat(b, text);
    await a.resume();

    await ctx.until(() => seen.length >= texts.length, 15_000, "missed chats");
    await sleep(1000);
    expect(seen.map((c) => c.content)).toEqual(texts);
  }
);

liveTest(
  "restores a client from a snapshot in a lobby",
  { freshA: 1, b: 1 },
  async (ctx) => {
    const a = await ctx.fresh("a");
    const [b] = ctx.b;
    const room = await ctx.room(b, [a]);
    const before = ctx.nonce("before");
    const heard = ctx.waitFor(a, "room.chat", (c) => c.content === before);
    await ctx.chat(b, before);
    await heard;

    a.ribbon.suspend();
    const snapshot = structuredClone(a.snapshot());
    const restored = await Client.fromSnapshot(snapshot);
    ctx.adopt(restored);
    await ctx.dispose(a);
    await restored.resume();

    expect(restored.room?.id).toBe(room.id);
    expect(restored.room?.chats.some((c) => c.content === before)).toBe(true);
    expect(restored.social.get(ctx.ids.b)).not.toBeNull();

    const after = ctx.nonce("after");
    const heardAfter = ctx.waitFor(b, "room.chat", (c) => c.content === after);
    await ctx.chat(restored, after);
    await heardAfter;
  }
);

liveTest(
  "restores a client from a snapshot mid-game",
  { freshA: 1, b: 1 },
  async (ctx) => {
    const a = await ctx.fresh("a");
    const [b] = ctx.b;
    const room = await ctx.gameRoom(a, [a, b]);
    const protocol = [ctx.collect(b, "kick"), ctx.collect(b, "nope")];

    ctx.play(a, greedy(2));
    ctx.play(b, idle);
    await ctx.startGame(room, [a, b]);
    await ctx.reachFrame(a, 120);
    const gameid = a.game!.self!.gameid;
    await b.game!.spectate([gameid]);
    const watched = b.game!.players.find((p) => p.gameid === gameid)!;

    await a.game!.pause();
    a.ribbon.suspend();
    const snapshot = structuredClone(a.snapshot());
    const restored = await Client.fromSnapshot(snapshot);
    ctx.adopt(restored);
    const dead = ctx.collect(restored, "client.dead");
    await ctx.dispose(a);
    await restored.resume();

    const self = restored.game!.self!;
    const frame = self.engine.frame;
    expect(frame).toBe(snapshot.game!.self!.engine.state.frame);
    self.tick = greedy(2);
    await sleep(5000);
    expect(self.engine.frame).toBeGreaterThan(frame + 120);
    await watched.awaitFrame(frame + 60).promise;
    expect(watched.engine.frame).toBeGreaterThanOrEqual(frame + 60);

    await restored.room!.abort();
    expect(dead).toHaveLength(0);
    for (const events of protocol) expect(events).toHaveLength(0);
  },
  { timeout: 120_000 }
);

liveTest("reconnects a dead client", { freshA: 1, b: 1 }, async (ctx) => {
  const a = await ctx.fresh("a");
  const [b] = ctx.b;
  await ctx.room(b, [a]);

  a.ribbon.emitter.emit("client.dead", "test");
  expect(a.disconnected).toBe(true);
  await a.reconnect();
  expect(a.disconnected).toBe(false);
  expect(a.room).toBeUndefined();
  expect(a.social.get(ctx.ids.b)).not.toBeNull();

  const text = ctx.nonce("again");
  const dms = ctx.collect(a, "client.dm", (dm) => dm.content === text);
  await ctx.dm(b, ctx.ids.a, text);
  await ctx.until(() => dms.length > 0, 10_000, "dm after reconnect");
  await sleep(1000);
  expect(dms).toHaveLength(1);
});
