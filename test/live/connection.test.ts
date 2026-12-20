import { Client } from "../../src/classes/client";
import { transports } from "../../src/classes/ribbon";

import { liveTest } from "./harness";
import { sleep, withTimeout } from "./pool";

import { expect } from "bun:test";

liveTest.each(
  transports.flatMap((transport) =>
    [true, false].map((spooling) => ({ transport, spooling }))
  )
)(
  ({ transport, spooling }) =>
    `connects over ${transport} transport with spooling ${spooling ? "on" : "off"}`,
  { freshA: 1 },
  async (ctx, { transport, spooling }) => {
    const client = await ctx.fresh("a", { ribbon: { transport, spooling } });

    expect(client.user.id).toBe(ctx.ids.a);
    expect(client.user.username).toBe(ctx.usernames.a);
    expect(client.user.role).toBe("bot");
    expect(client.user.sessionID).toStartWith("SESS-");
    expect(client.ribbon.spool.host).not.toBe("");
    if (!spooling) expect(client.ribbon.spool.host).toBe(ctx.config.host);
    expect(client.social.online).toBeGreaterThan(0);
    expect(client.social.friends.map((f) => f.id)).toContain(ctx.ids.b);

    await ctx.until(() => client.ribbon.ping > 0, 8000, "first ping");

    await ctx.dispose(client);
  }
);

liveTest.each([
  { label: "malformed token", token: "not-a-jwt" },
  {
    label: "well-formed but invalid token",
    token: [
      btoa(JSON.stringify({ alg: "HS256", typ: "JWT" })),
      btoa(JSON.stringify({ sub: "000000000000000000000000", iat: 0 })),
      "invalidsignature"
    ].join(".")
  }
])(
  ({ label }) => `rejects a ${label}`,
  {},
  async (_ctx, { token }) => {
    await expect(
      withTimeout(Client.create({ token }), 15_000, "Client.create")
    ).rejects.toBeDefined();
  }
);

liveTest(
  "sessions of one account stay independent",
  { a: 2, b: 1 },
  async (ctx) => {
    const [first, second] = ctx.a;
    const [b] = ctx.b;
    const text = ctx.nonce("multi");

    const bothGet = Promise.all(
      [first, second].map((client) =>
        ctx.waitFor(client, "social.dm", (dm) => dm.data.content === text)
      )
    );
    await ctx.dm(b, ctx.ids.a, text);
    await bothGet;

    await ctx.room(b, [second]);
    ctx.burn(first);
    await first.destroy();

    const after = ctx.nonce("after");
    const heard = ctx.waitFor(second, "room.chat", (c) => c.content === after);
    await ctx.chat(b, after);
    await heard;
    expect(second.disconnected).toBe(false);
  }
);

liveTest(
  "announces the configured presence status",
  { freshA: 1, b: 1, exclusive: true },
  async (ctx) => {
    const [b] = ctx.b;
    const busy = ctx.waitFor(
      b,
      "social.presence",
      (p) => p.user === ctx.ids.a && p.presence.status === "busy"
    );
    const client = await ctx.fresh("a", { status: "busy" });
    await busy;

    const online = ctx.waitFor(
      b,
      "social.presence",
      (p) => p.user === ctx.ids.a && p.presence.status === "online"
    );
    client.social.status("online");
    await online;
    await sleep(250);
  }
);
