import { Ribbon, type RibbonSnapshot } from "../../src/classes/ribbon";
import { pack } from "../../src/utils";

import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import fs from "node:fs/promises";

const RealWebSocket = globalThis.WebSocket;
const SPOOLED = "wss://old.test/ribbon/worker";
const RESPOOLED = "wss://new.test/ribbon/worker";
const DIRECT = "wss://tetr.io/ribbon/worker";

const snapshot = {
  token: "token",
  handling: {},
  connection: { host: "tetr.io", secure: true },
  userAgent: "test",
  transport: "json",
  spool: {
    host: "old.test",
    endpoint: "worker",
    token: "old-token",
    fallback: true,
    signature: {}
  },
  api: { token: "token", userAgent: "test" },
  self: { role: "bot" },
  pinger: { heartbeat: 0, last: 0, time: 0 },
  session: { ribbonID: "0011223344556677", tokenID: "8899aabbccddeeff" },
  sentID: 0,
  receivedID: 0,
  flags: 0,
  lastDisconnectReason: "ribbon lost",
  sentQueue: [],
  receivedQueue: [],
  lastReconnect: 0,
  reconnectCount: 0,
  reconnectPenalty: 0,
  status: "online",
  options: { logging: "none", spooling: true, debug: false },
  emitter: { maxListeners: { default: 10, overrides: [] }, verbose: false }
} as unknown as RibbonSnapshot;

let connections: { url: string; token?: string }[];
let reachable: (url: string) => boolean;
let api: () => Promise<Response>;
let apiCalls: number;
let socket: { close(): void };
let fetchMock: { mockRestore(): void };
let readdirMock: { mockRestore(): void };

const respond = (body: object) =>
  Promise.resolve(new Response(new Uint8Array(pack.pack(body))));
const withSpools = () =>
  respond({
    success: true,
    endpoint: "/ribbon/other-worker",
    fallback_available: true,
    spools: { token: "new-token", spools: [{ host: "new.test" }] }
  });

/** Moves the fake clock in small steps so that promises settle in between */
const advance = async (ms: number) => {
  for (let passed = 0; passed < ms; passed += 50) {
    jest.advanceTimersByTime(50);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  }
};

beforeEach(() => {
  jest.useFakeTimers();
  connections = [];
  apiCalls = 0;
  reachable = () => true;
  api = withSpools;

  // the API client reads its error folder before each request
  readdirMock = spyOn(fs, "readdir").mockResolvedValue([]);
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(((
    url: string | URL
  ) => {
    if (String(url).includes("/spool?"))
      return Promise.resolve(
        new Response(new Uint8Array([1, 128, 0, 0, 0, 1]))
      );
    apiCalls++;
    return api();
  }) as unknown as typeof fetch);

  globalThis.WebSocket = class {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;
    onopen?: () => void;
    onclose?: (event: { code: number }) => void;
    onmessage?: (event: { data: string }) => void;
    constructor(url: string, token?: string) {
      connections.push({ url, token });
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      socket = this;
      queueMicrotask(() => {
        if (!reachable(url)) return this.close();
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(data: string) {
      const { command } = JSON.parse(data);
      if (command === "ping")
        this.onmessage?.({
          data: JSON.stringify({ command: "ping", data: { recvid: 0 } })
        });
      if (command !== "session") return;
      const { ribbonID, tokenID } = snapshot.session;
      this.onmessage?.({
        data: JSON.stringify({
          command: "session",
          data: { ribbonid: ribbonID, tokenid: tokenID }
        })
      });
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      queueMicrotask(() => this.onclose?.({ code: 1006 }));
    }
  } as unknown as typeof WebSocket;
});

afterEach(() => {
  globalThis.WebSocket = RealWebSocket;
  fetchMock.mockRestore();
  readdirMock.mockRestore();
  jest.useRealTimers();
});

const connect = async () => {
  const ribbon = await Ribbon.fromSnapshot(snapshot);
  await ribbon.resume();
  return ribbon;
};

test("resuming and short drops reuse the current spool", async () => {
  const ribbon = await connect();
  socket.close();
  await advance(3000);
  expect(connections).toEqual([
    { url: SPOOLED, token: "old-token" },
    { url: SPOOLED, token: "old-token" }
  ]);
  expect(apiCalls).toBe(0);
  ribbon.suspend();
});

test("a spool that stays down is replaced after 2 seconds", async () => {
  const ribbon = await connect();
  reachable = (url) => url !== SPOOLED;
  socket.close();
  await advance(1900);
  expect(apiCalls).toBe(0);
  await advance(400);
  expect(apiCalls).toBe(1);
  expect(connections.at(-1)).toEqual({ url: RESPOOLED, token: "new-token" });

  const count = connections.length;
  await advance(8000);
  expect(connections.length).toBe(count);
  ribbon.suspend();
});

test("failed picks are retried until the 7 second direct fallback", async () => {
  const ribbon = await connect();
  reachable = (url) => url === DIRECT;
  api = () => Promise.reject(new Error("offline"));
  socket.close();
  await advance(6900);
  expect(apiCalls).toBe(3);
  expect(connections.some(({ url }) => url === DIRECT)).toBe(false);
  await advance(300);
  expect(connections.at(-1)).toEqual({ url: DIRECT, token: undefined });

  await advance(5000);
  expect(apiCalls).toBe(3);
  ribbon.suspend();
});

test("the spool token is refreshed without reconnecting", async () => {
  const random = spyOn(Math, "random").mockReturnValue(0);
  const ribbon = await connect();
  await advance(249_000);
  expect(apiCalls).toBe(0);
  await advance(2000);
  random.mockRestore();
  expect(apiCalls).toBe(1);
  expect(connections).toEqual([{ url: SPOOLED, token: "old-token" }]);

  socket.close();
  await advance(200);
  expect(connections.at(-1)).toEqual({ url: SPOOLED, token: "new-token" });
  ribbon.suspend();
});
