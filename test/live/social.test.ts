import { restoreSocialBaseline } from "./baseline";
import { liveTest, sleep } from "./harness";

import { expect } from "bun:test";

liveTest(
  "looks up the other account every supported way",
  { a: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const byId = a.social.get(ctx.ids.b);
    expect(byId?.username).toBe(ctx.usernames.b);
    for (const found of [
      a.social.get(ctx.usernames.b),
      a.social.get({ id: ctx.ids.b }),
      a.social.get({ username: ctx.usernames.b })
    ])
      expect(found).toBe(byId);
    expect(a.social.get("000000000000000000000000")).toBeNull();

    expect(await a.social.resolve(ctx.usernames.b)).toBe(ctx.ids.b);
    expect((await a.social.who(ctx.ids.b)).username).toBe(ctx.usernames.b);
  }
);

liveTest(
  "presence changes reach friends",
  { a: 1, b: 1, exclusive: true },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    for (const status of ["busy", "online"] as const) {
      const seen = ctx.waitFor(
        b,
        "social.presence",
        (p) => p.user === ctx.ids.a && p.presence.status === status
      );
      a.social.status(status, status === "busy" ? "custom" : "menus");
      expect((await seen).presence.status).toBe(status);
    }
  }
);

liveTest(
  "unfriends and refriends with notifications",
  { a: 1, b: 1, freshB: 1, exclusive: true },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    ctx.burn(a);
    try {
      expect(await a.social.unfriend(ctx.ids.b)).toBe(true);
      expect(a.social.friends.some((f) => f.id === ctx.ids.b)).toBe(false);
      expect(await a.social.unfriend(ctx.ids.b)).toBe(false);
      expect(
        (await ctx.api("b").users.get({ id: ctx.ids.a })).friendedYou
      ).toBe(false);

      const friended = ctx.waitFor(
        b,
        "client.friended",
        (f) => f.id === ctx.ids.a
      );
      expect(await a.social.friend(ctx.ids.b)).toBe(true);
      expect((await friended).name).toBe(ctx.usernames.a);
      expect(await a.social.friend(ctx.ids.b)).toBe(false);

      ctx.burn(b);
      await b.destroy();
      await a.social.unfriend(ctx.ids.b);
      await a.social.friend(ctx.ids.b);
      const raw = await ctx.fresh("b", {
        social: { autoProcessNotifications: false }
      });
      const unseen = raw.social.notifications.filter(
        (n) => !n.seen && n.type === "friend"
      );
      expect(unseen.length).toBeGreaterThan(0);
      raw.social.markNotificationsAsRead();
      expect(raw.social.notifications.every((n) => n.seen)).toBe(true);
      await sleep(1000);
      await ctx.dispose(raw);

      const after = await ctx.fresh("b", {
        social: { autoProcessNotifications: false }
      });
      expect(
        after.social.notifications.filter((n) => !n.seen && n.type === "friend")
      ).toHaveLength(0);
    } finally {
      await restoreSocialBaseline(ctx.config, ctx.ids);
    }
  }
);

liveTest.each([true, false])(
  (suppress) => `blocks and unblocks with suppressDMErrors ${suppress}`,
  { a: 1, b: 1, exclusive: true },
  async (ctx, suppress) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    b.social.config.suppressDMErrors = suppress;
    ctx.burn(a);
    try {
      expect(await a.social.block(ctx.ids.b)).toBe(true);
      expect(a.social.blocked.map((u) => u.id)).toEqual([ctx.ids.b]);
      expect(a.social.friends.some((f) => f.id === ctx.ids.b)).toBe(false);
      expect(await a.social.block(ctx.ids.b)).toBe(false);

      const send = ctx.dm(b, ctx.ids.a, ctx.nonce("blocked"));
      if (suppress) expect(await send).toBeString();
      else await expect(send).rejects.toThrow();

      expect(await a.social.unblock(ctx.ids.b)).toBe(true);
      expect(a.social.blocked).toHaveLength(0);
      expect(await a.social.unblock(ctx.ids.b)).toBe(false);
    } finally {
      await ctx
        .api("a")
        .social.unblock(ctx.ids.b)
        .catch(() => {});
      await restoreSocialBaseline(ctx.config, ctx.ids);
    }
  }
);
