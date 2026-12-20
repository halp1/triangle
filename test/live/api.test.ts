import { liveTest } from "./harness";

import { expect } from "bun:test";

liveTest(
  "server endpoints describe the environment and ribbon",
  {},
  async (ctx) => {
    const api = ctx.api("a");

    const environment = await api.server.environment();
    expect(environment.signature.version).toBeString();
    expect(environment.stats.users).toBeGreaterThan(0);

    for (const spooling of [true, false]) {
      const spool = await api.server.spool(spooling);
      expect(spool.endpoint).not.toBe("");
      expect(spool.endpoint).not.toContain("/ribbon/");
      expect(spool.host).not.toBe("");
    }
  }
);

liveTest(
  "user endpoints resolve and describe both accounts",
  {},
  async (ctx) => {
    const api = ctx.api("a");
    const missing = `zz${ctx.nonce("x")}`.slice(0, 16);

    expect((await api.users.me())._id).toBe(ctx.ids.a);
    expect(await api.users.exists(ctx.usernames.b)).toBe(true);
    expect(await api.users.exists(missing)).toBe(false);
    expect(await api.users.resolve(ctx.usernames.b)).toBe(ctx.ids.b);
    await expect(api.users.resolve(missing)).rejects.toThrow();

    const byId = await api.users.get({ id: ctx.ids.b });
    const byName = await api.users.get({ username: ctx.usernames.b });
    expect(byId._id).toBe(ctx.ids.b);
    expect(byName._id).toBe(ctx.ids.b);
    expect(byId.friendedYou).toBe(true);
  }
);

liveTest("room, dm and replay endpoints", {}, async (ctx) => {
  const api = ctx.api("a");

  expect(await api.rooms.list()).toBeArray();
  expect((await api.rooms.menu()).roomcount).toBeNumber();
  expect(await api.social.dms(ctx.ids.b)).toBeArray();
  await expect(
    api.channel.replay("000000000000000000000000")
  ).rejects.toThrow();
});
