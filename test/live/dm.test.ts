import { liveTest } from "./harness";

import { expect } from "bun:test";

liveTest(
  "sends, receives and replies to direct messages",
  { a: 1, b: 1 },
  async (ctx) => {
    const [a] = ctx.a;
    const [b] = ctx.b;
    const text = ctx.nonce("dm");
    const echoes = ctx.collect(a, "client.dm", (dm) => dm.content === text);

    const received = ctx.waitFor(b, "client.dm", (dm) => dm.content === text);
    const sent = await ctx.dm(a, ctx.ids.b, text);
    if (!(typeof sent === "object" && sent && "data" in sent))
      throw new Error(`dm failed: ${String(sent)}`);
    expect(sent.data.content).toBe(text);
    expect(sent.ts).toBeInstanceOf(Date);

    const event = await received;
    expect(event.relationship.id).toBe(ctx.ids.a);
    expect(event.raw.ts).toBeInstanceOf(Date);

    const reply = ctx.nonce("reply");
    const replied = ctx.waitFor(a, "client.dm", (dm) => dm.content === reply);
    await event.reply(reply);
    expect((await replied).relationship.id).toBe(ctx.ids.b);

    expect(echoes).toHaveLength(0);
  }
);

liveTest.each([true, false])(
  (autoLoad) => `keeps dm history with autoLoadDMs ${autoLoad}`,
  { a: 1, freshB: 1 },
  async (ctx, autoLoadDMs) => {
    const [a] = ctx.a;
    const b = await ctx.fresh("b", { social: { autoLoadDMs } });
    const text = ctx.nonce("hist");

    const received = ctx.waitFor(b, "client.dm", (dm) => dm.content === text);
    await ctx.dm(a, ctx.ids.b, text);
    const { relationship } = await received;

    if (autoLoadDMs) {
      expect(relationship.dmsLoaded).toBe(true);
      expect(relationship.dms.some((dm) => dm.data.content === text)).toBe(
        true
      );
    }
    const loaded = await relationship.loadDms();
    expect(relationship.dmsLoaded).toBe(true);
    expect(loaded.at(-1)?.data.content).toBe(text);
    relationship.markAsRead();
  }
);

liveTest("refuses to dm itself without sending", { a: 1 }, async (ctx) => {
  const [a] = ctx.a;
  const sends = ctx.collect(
    a,
    "client.ribbon.send",
    (p) => p.command === "social.dm"
  );
  await expect(a.social.dm(ctx.ids.a, "self")).rejects.toThrow();
  expect(sends).toHaveLength(0);
});
