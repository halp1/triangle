import { ch } from "../../src/channel";

import { liveTest } from "./harness";

import { expect, spyOn } from "bun:test";

liveTest(
  "channel endpoints return their documented shapes",
  {},
  async (ctx) => {
    const user = ctx.usernames.b.toLowerCase();
    const cases: [string, () => Promise<unknown>, (value: any) => void][] = [
      [
        "general.stats",
        () => ch.general.stats(),
        (v) => expect(v.usercount).toBeNumber()
      ],
      [
        "users.get",
        () => ch.users.get(user),
        (v) => expect(v._id).toBe(ctx.ids.b)
      ],
      [
        "users.get (object args)",
        () => ch.users.get({ user }),
        (v) => expect(v._id).toBe(ctx.ids.b)
      ],
      [
        "users.summaries.all",
        () => ch.users.summaries.all(user),
        (v) => expect(v).toContainKeys(["40l", "blitz", "league", "zen"])
      ],
      [
        "users.leaderboard",
        () => ch.users.leaderboard("xp", { limit: 1 }),
        (v) => expect(v).toHaveLength(1)
      ],
      [
        "users.leaderboard (object args)",
        () => ch.users.leaderboard({ leaderboard: "xp" }, { limit: 1 }),
        (v) => expect(v).toHaveLength(1)
      ],
      [
        "records.leaderboard",
        () => ch.records.leaderboard("40l_global", { limit: 1 }),
        (v) => expect(v[0].p.pri).toBeNumber()
      ],
      [
        "news.latest",
        () => ch.news.latest("global", { limit: 1 }),
        (v) => expect(v).toBeArray()
      ]
    ];

    for (const [name, call, check] of cases) {
      try {
        check(await call());
      } catch (error) {
        throw new Error(`${name}: ${(error as Error).message}`);
      }
    }
  }
);

liveTest("channel responses are cached until cleared", {}, async (ctx) => {
  const user = ctx.usernames.a.toLowerCase();
  const fetchSpy = spyOn(globalThis, "fetch");
  const calls = () =>
    fetchSpy.mock.calls.filter(([url]) =>
      String(url).startsWith(`${ch.getConfig().host}users/${user}`)
    ).length;
  try {
    ch.clearCache();
    await ch.users.get(user);
    const first = calls();
    await ch.users.get(user);
    expect(calls()).toBe(first);
    ch.clearCache();
    await ch.users.get(user);
    expect(calls()).toBe(first + 1);
  } finally {
    fetchSpy.mockRestore();
  }

  expect(ch.getConfig().sessionID).toHaveLength(20);
});
