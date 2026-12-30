import { server } from "../../src/utils/api/server";

import { afterEach, expect, mock, spyOn, test } from "bun:test";

afterEach(() => mock.restore());

const ONLINE = 0b10000000;
const HIGH_LOAD = 0b01000000;

/** Counts how often each host is picked over evenly spread random rolls */
const pick = async (
  spools: Record<string, { flags: number; load?: number }>
) => {
  spyOn(console, "log").mockImplementation(() => {});
  spyOn(performance, "now").mockReturnValue(0);
  spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
    const { flags, load = 0 } = spools[new URL(url).host];
    return new Response(new Uint8Array([1, flags, load, load, load, 10]));
  }) as unknown as typeof fetch);
  const api = server(
    (async () => ({
      success: true,
      endpoint: "/ribbon/worker",
      spools: {
        token: "spool-token",
        spools: Object.keys(spools).map((host) => ({ host }))
      }
    })) as any,
    (() => {}) as any,
    { token: "", userAgent: "test", turnstile: null, endpoint: "" }
  );

  const random = spyOn(Math, "random");
  const picks: Record<string, number> = {};
  for (let i = 0; i < 100; i++) {
    random.mockReturnValue(i / 100);
    const { host, token } = await api.spool(true);
    expect(token).toBe(host === "tetr.io" ? "" : "spool-token");
    picks[host] = (picks[host] ?? 0) + 1;
  }
  return picks;
};

test("offline spools are never picked and loaded ones are unlikely", async () => {
  const picks = await pick({
    "offline.test": { flags: 0 },
    "busy.test": { flags: ONLINE | HIGH_LOAD },
    "good.test": { flags: ONLINE }
  });
  expect(Object.keys(picks).sort()).toEqual(["busy.test", "good.test"]);
  expect(picks["good.test"]).toBeGreaterThan(85);
});

test("a loaded spool beats the root host, which is used once all are offline", async () => {
  expect(
    await pick({
      "offline.test": { flags: 0 },
      "busy.test": { flags: ONLINE | HIGH_LOAD, load: 255 }
    })
  ).toEqual({ "busy.test": 100 });
  mock.restore();
  expect(await pick({ "offline.test": { flags: 0 } })).toEqual({
    "tetr.io": 100
  });
});
