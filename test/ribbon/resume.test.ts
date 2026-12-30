/**
 * The fake server follows how TETR.IO was observed to treat JSON clients: it only acknowledges
 * numbered messages, runs them in order, and closes the connection on stringified packets.
 */
import { Ribbon, type RibbonSnapshot } from "../../src/classes/ribbon";
import { pack } from "../../src/utils";

import { afterEach, expect, spyOn, test } from "bun:test";

const RealWebSocket = globalThis.WebSocket;
let restoreFetch = () => {};
afterEach(() => {
  globalThis.WebSocket = RealWebSocket;
  restoreFetch();
});

const session = { ribbonID: "0011223344556677", tokenID: "8899aabbccddeeff" };

const snapshot = {
  token: "token",
  handling: {},
  connection: { host: "tetr.io", secure: true },
  userAgent: "test",
  transport: "json",
  spool: { host: "", endpoint: "worker", token: "", signature: {} },
  api: { token: "token", userAgent: "test" },
  self: { role: "bot" },
  pinger: { heartbeat: 0, last: 0, time: 0 },
  session,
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
  options: { logging: "none", spooling: false, debug: false },
  emitter: { maxListeners: { default: 10, overrides: [] }, verbose: false }
} as unknown as RibbonSnapshot;

class FakeServer {
  received: number[] = [];
  lastID = 0;
  losing = false;
  socket: any;
  #early = new Map<number, any>();

  handle(message: any) {
    if (this.losing) return;
    if (message.command === "session")
      this.reply("session", {
        ribbonid: session.ribbonID,
        tokenid: session.tokenID
      });
    else if (message.command === "packets")
      for (const packet of message.data.packets) {
        if (typeof packet === "string") return this.socket.close();
        this.handle(packet);
      }
    else if (message.id > this.lastID) {
      this.#early.set(message.id, message);
      let next;
      while ((next = this.#early.get(this.lastID + 1))) {
        this.lastID++;
        this.received.push(next.data.provisioned);
      }
    }
  }

  reply(command: string, data: any) {
    this.socket.onmessage?.({ data: JSON.stringify({ command, data }) });
  }

  install() {
    const attach = (socket: unknown) => (this.socket = socket);
    const receive = (data: string) => this.handle(JSON.parse(data));
    globalThis.WebSocket = class {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 0;
      onopen?: () => void;
      onclose?: (event: { code: number }) => void;
      constructor() {
        attach(this);
        queueMicrotask(() => {
          this.readyState = 1;
          this.onopen?.();
        });
      }
      send(data: string) {
        receive(data);
      }
      close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        queueMicrotask(() => this.onclose?.({ code: 1006 }));
      }
    } as unknown as typeof WebSocket;

    const fetch = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(
          new Uint8Array(
            pack.pack({ success: true, endpoint: "/ribbon/x", spools: null })
          )
        )) as unknown as typeof globalThis.fetch
    );
    restoreFetch = () => fetch.mockRestore();
  }
}

test("json transport resends exactly what a dropped connection lost", async () => {
  const server = new FakeServer();
  server.install();
  const ribbon = await Ribbon.fromSnapshot(snapshot);
  const send = (provisioned: number) =>
    ribbon.emit("game.replay", { gameid: 1, provisioned, frames: [] });
  const reconnected = () =>
    new Promise<void>((resolve) =>
      ribbon.emitter.once("session", () => resolve())
    );

  await ribbon.resume();
  send(15);
  server.reply("ping", { recvid: server.lastID });

  server.losing = true;
  send(30);
  const back = reconnected();
  server.socket.close();
  await Promise.resolve();
  send(45);
  server.losing = false;
  await back;
  send(60);
  expect(server.received).toEqual([15, 30, 45, 60]);

  // Everything but the unacknowledged tail is dropped from the queue
  server.reply("ping", { recvid: server.lastID - 1 });
  expect(ribbon.snapshot().sentQueue.map(({ id }) => id)).toEqual([4]);

  ribbon.suspend();
});
