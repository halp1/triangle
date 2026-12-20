import { roomConfigPresets } from "../../src/classes/room/presets";

import { liveTest, sleep } from "./harness";

import type { Game } from "../../src/types";

import { expect } from "bun:test";

liveTest("creates and leaves a private room", { a: 1 }, async (ctx) => {
  const [a] = ctx.a;
  const room = await ctx.createRoom(a);

  expect(a.room).toBe(room);
  expect(room.isHost).toBe(true);
  expect(room.owner).toBe(ctx.ids.a);
  expect(room.creator).toBe(ctx.ids.a);
  expect(room.public).toBe(false);
  expect(room.state).toBe("lobby");
  expect(room.self?._id).toBe(ctx.ids.a);

  await room.leave();
  expect(a.room).toBeUndefined();
});

liveTest("joins by id and tracks players", { a: 1, b: 1 }, async (ctx) => {
  const [a] = ctx.a;
  const [b] = ctx.b;
  const room = await ctx.createRoom(a);

  const added = ctx.waitFor(a, "client.room.players", (players) =>
    players.some((p) => p._id === ctx.ids.b)
  );
  const joined = await b.rooms.join(room.id.toLowerCase());
  await added;
  expect(joined.id).toBe(room.id);
  expect(joined.players.map((p) => p._id)).toContain(ctx.ids.a);

  const removed = ctx.waitFor(
    a,
    "client.room.players",
    (players) => !players.some((p) => p._id === ctx.ids.b)
  );
  await joined.leave();
  await removed;
});

liveTest("fails to join a room that does not exist", { a: 1 }, async (ctx) => {
  const [a] = ctx.a;
  await expect(
    a.rooms.join(ctx.nonce("NX").toUpperCase().slice(0, 12))
  ).rejects.toThrow();
  expect(a.room).toBeUndefined();
});

liveTest("chats, pins and clears", { a: 1, b: 1 }, async (ctx) => {
  const [a] = ctx.a;
  const [b] = ctx.b;
  await ctx.room(a, [b]);

  const text = ctx.nonce("chat");
  const heard = ctx.waitFor(a, "room.chat", (c) => c.content === text);
  const own = await ctx.chat(b, text);
  expect(own.user._id).toBe(ctx.ids.b);
  expect((await heard).user._id).toBe(ctx.ids.b);
  expect(a.room!.chats.some((c) => c.content === text)).toBe(true);

  const pinned = ctx.nonce("pin");
  const seenPinned = ctx.waitFor(b, "room.chat", (c) => c.content === pinned);
  await ctx.chat(a, pinned, true);
  expect((await seenPinned).pinned).toBe(true);

  await expect(ctx.chat(b, ctx.nonce("nopin"), true)).rejects.toThrow();

  const cleared = ctx.waitFor(b, "room.chat.clear");
  await a.room!.clearChat();
  await cleared;
});

liveTest(
  "updates config and applies every preset",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const room = await ctx.room(a, [b]);
    const name = ctx.nonce("room");

    const mirrored = ctx.waitFor(b, "room.update", (u) => u.name === name);
    await room.update(
      { index: "name", value: name },
      { index: "options.g", value: 0.05 },
      { index: "options.allow180", value: false }
    );
    await mirrored;
    for (const view of [room, b.room!]) {
      expect(view.name).toBe(name);
      expect(view.options.g).toBe(0.05);
      expect(view.options.allow180).toBe(false);
    }

    await expect(
      b.room!.update({ index: "name", value: "nope" })
    ).rejects.toThrow();

    for (const preset of Object.keys(roomConfigPresets) as Game.Preset[]) {
      await room.usePreset(preset);
      await sleep(250);
    }
  }
);

liveTest("transfers and reclaims host", { a: 1, b: 1 }, async (ctx) => {
  const [a] = ctx.a;
  const [b] = ctx.b;
  const room = await ctx.room(a, [b]);

  const bSees = ctx.waitFor(b, "room.update.host", (id) => id === ctx.ids.b);
  await room.transferHost(ctx.ids.b);
  await bSees;
  expect(room.isHost).toBe(false);
  expect(b.room!.isHost).toBe(true);

  await room.takeHost();
  await ctx.until(() => b.room!.owner === ctx.ids.a, 5000, "host returned");
  expect(room.isHost).toBe(true);
});

liveTest(
  "hands host to the remaining player when the owner leaves",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const room = await ctx.room(a, [b]);

    const promoted = ctx.waitFor(
      b,
      "room.update.host",
      (id) => id === ctx.ids.b
    );
    await room.leave();
    await promoted;
    expect(b.room!.isHost).toBe(true);
  }
);

liveTest("switches and moves brackets", { a: 1, b: 1 }, async (ctx) => {
  const [a] = ctx.a;
  const [b] = ctx.b;
  const room = await ctx.room(a, [b]);
  const bracketOf = (id: string) =>
    room.players.find((p) => p._id === id)?.bracket;

  expect(bracketOf(ctx.ids.b)).toBe("spectator");

  const seen = ctx.waitFor(
    a,
    "room.update.bracket",
    (u) => u.uid === ctx.ids.b
  );
  await b.room!.switch("player");
  await seen;
  expect(bracketOf(ctx.ids.b)).toBe("player");

  const sends = ctx.collect(
    b,
    "client.ribbon.send",
    (p) => p.command === "room.bracket.switch"
  );
  await b.room!.switch("player");
  expect(sends).toHaveLength(0);

  await room.move(ctx.ids.b, "spectator");
  expect(bracketOf(ctx.ids.b)).toBe("spectator");
  await room.switch("player");
  expect(bracketOf(ctx.ids.a)).toBe("player");

  await expect(
    room.move("000000000000000000000000", "player")
  ).rejects.toThrow();
});

liveTest("kicks, bans and unbans", { a: 1, b: 1 }, async (ctx) => {
  const [a] = ctx.a;
  const [b] = ctx.b;
  const room = await ctx.room(a, [b]);

  await expect(b.room!.kick(ctx.ids.a)).rejects.toThrow();

  const banned = ctx.waitFor(b, "room.kick");
  await room.ban(ctx.ids.b);
  expect(await banned).toBe("hostban");
  await ctx.until(() => !b.room, 5000, "banned client left room");
  await expect(b.rooms.join(room.id)).rejects.toThrow();

  room.unban(ctx.usernames.b);
  await sleep(500);
  await b.rooms.join(room.id);
  await ctx.until(
    () => room.players.some((p) => p._id === ctx.ids.b),
    5000,
    "rejoin"
  );

  const kicked = ctx.waitFor(b, "room.kick");
  await room.kick(ctx.ids.b, 1);
  expect(await kicked).toBe("hostkick");
});

liveTest(
  "invites a friend who joins through the invite",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const room = await ctx.createRoom(a);

    const first = ctx.waitFor(b, "social.invite", (i) => i.roomid === room.id);
    await a.social.invite(ctx.ids.b);
    const invite = await first;
    expect(invite.sender).toBe(ctx.ids.a);

    // TETR.IO allows one invite per 30s, so the second one is rejected
    await expect(a.social.get(ctx.ids.b)!.invite()).rejects.toContain(
      "30 seconds"
    );

    await b.rooms.join(invite.roomid);
    expect(b.room?.id).toBe(room.id);
  }
);

liveTest(
  "sets a custom room id when supported",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const room = await ctx.createRoom(a);
    const id = ctx.nonce("T").toUpperCase().slice(0, 12);

    const me = await ctx.api("a").users.me();
    if (!me.supporter) {
      await expect(room.setID(id)).rejects.toThrow();
      return;
    }
    await room.setID(id);
    expect(room.id).toBe(id);
    await b.rooms.join(id);
    expect(b.room?.id).toBe(id);
  }
);

liveTest(
  "lists a public room while it is open",
  { a: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const room = await a.rooms.create("public");
    expect(room.public).toBe(true);

    const listed = async () =>
      (await ctx.api("a").rooms.list()).some((r) => r.id === room.id);
    const deadline = Date.now() + 10_000;
    while (!(await listed())) {
      if (Date.now() > deadline) throw new Error("public room never listed");
      await sleep(1000);
    }

    await room.leave();
    await sleep(2000);
    expect(await listed()).toBe(false);
  },
  { skip: (config) => !config.public && "set LIVE_PUBLIC=1" }
);
