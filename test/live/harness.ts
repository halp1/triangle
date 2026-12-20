import { API } from "../../src/utils";

import {
  type Account,
  type Lease,
  type Needs,
  getPool,
  limiter,
  sleep,
  withTimeout
} from "./pool";

import type { Client, ClientOptions } from "../../src/classes/client";
import type { Room } from "../../src/classes/room";
import type { Events, Game, Room as RoomTypes } from "../../src/types";

import type { LiveConfig } from "./env";

import { test } from "bun:test";

type In = Events.in.all;

declare global {
  var __triangleLiveConfig: LiveConfig | undefined;
}

const config = () => {
  const value = globalThis.__triangleLiveConfig;
  if (!value)
    throw new Error(
      "Live tests must be run with the live preload. Use `bun run test:live`."
    );
  return value;
};

const chatLimit = limiter(250);
const roomLimit = limiter(1000);
const dmLimits: Record<Account, ReturnType<typeof limiter>> = {
  a: limiter(500),
  b: limiter(500)
};

let nonceCounter = 0;

export class LiveContext {
  readonly #lease: Lease;
  readonly #hooks: { off: () => void }[] = [];
  readonly #timers: ReturnType<typeof setTimeout>[] = [];

  constructor(lease: Lease) {
    this.#lease = lease;
  }

  get a() {
    return this.#lease.a;
  }

  get b() {
    return this.#lease.b;
  }

  get ids() {
    return getPool().ids;
  }

  get usernames() {
    return getPool().usernames;
  }

  get config() {
    return getPool().config;
  }

  /** A fresh client from this test's reservation, destroyed when the test ends */
  fresh(account: Account, options: Partial<ClientOptions> = {}) {
    return this.#lease.fresh(account, options);
  }

  /** Destroys a fresh client early so its reservation can be reused */
  dispose(client: Client) {
    return this.#lease.dispose(client);
  }

  adopt(client: Client) {
    this.#lease.adopt(client);
  }

  burn(client: Client) {
    this.#lease.burn(client);
  }

  /** A REST client for an account that does not open a ribbon */
  api(account: Account) {
    return new API({
      token: getPool().config.tokens[account],
      endpoint: `https://${getPool().config.host}/api/`
    });
  }

  nonce(label = "t") {
    return `${label}${Date.now().toString(36)}${(nonceCounter++).toString(36)}${Math.floor(
      Math.random() * 1296
    ).toString(36)}`;
  }

  on<K extends keyof In>(client: Client, event: K, cb: (data: In[K]) => void) {
    const emitter = client.ribbon.emitter;
    emitter.on(event, cb);
    const hook = { off: () => emitter.off(event, cb) };
    this.#hooks.push(hook);
    return hook.off;
  }

  /** Collects every matching event until the test ends */
  collect<K extends keyof In>(
    client: Client,
    event: K,
    predicate: (data: In[K]) => boolean = () => true
  ) {
    const items: In[K][] = [];
    this.on(client, event, (data) => {
      if (predicate(data)) items.push(data);
    });
    return items;
  }

  waitFor<K extends keyof In>(
    client: Client,
    event: K,
    predicate: (data: In[K]) => boolean = () => true,
    ms = 15_000
  ) {
    const promise = new Promise<In[K]>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(
          new Error(
            `${client.user.username} did not receive "${String(event)}" within ${ms}ms`
          )
        );
      }, ms);
      this.#timers.push(timer);
      const off = this.on(client, event, (data) => {
        if (!predicate(data)) return;
        clearTimeout(timer);
        off();
        resolve(data);
      });
    });
    // a test that fails before awaiting this should not also report an unhandled rejection
    promise.catch(() => {});
    return promise;
  }

  /** Resolves only if no matching event arrives within `ms` */
  async expectNone<K extends keyof In>(
    client: Client,
    event: K,
    predicate: (data: In[K]) => boolean = () => true,
    ms = 2000
  ) {
    const seen = this.collect(client, event, predicate);
    await sleep(ms);
    if (seen.length > 0)
      throw new Error(
        `${client.user.username} unexpectedly received "${String(event)}": ${JSON.stringify(seen[0]).slice(0, 300)}`
      );
  }

  async until(check: () => boolean, ms = 15_000, what = "condition") {
    const deadline = Date.now() + ms;
    while (!check()) {
      if (Date.now() > deadline)
        throw new Error(`Timed out waiting for ${what}`);
      await sleep(50);
    }
  }

  /**
   * Creates a room with `players` in the player bracket and `spectators` in the spectator bracket.
   * TETR.IO puts new members in the spectator bracket and needs two players to start a game.
   */
  async gameRoom(
    host: Client,
    players: Client[],
    spectators: Client[] = [],
    config: RoomTypes.SetConfigItem[] = []
  ) {
    const room = await this.room(
      host,
      [...players, ...spectators].filter((c) => c !== host),
      config
    );
    for (const client of players) await room.move(client.user.id, "player");
    for (const client of spectators)
      await room.move(client.user.id, "spectator");
    return room;
  }

  /** Starts the room's game and waits until `clients` are past the countdown (about 10s) */
  async startGame(room: Room, clients: Client[]) {
    const rounds = clients.map((client) =>
      this.waitFor(client, "client.game.round.start", undefined, 30_000)
    );
    await room.start();
    return Promise.all(rounds);
  }

  /** Installs `tick` on every round this client plays. Reassign `.tick` to change behavior mid-game. */
  play(client: Client, tick: Game.Tick.Func) {
    const state = { tick };
    this.on(client, "client.game.round.start", ([set]) =>
      set((data) => state.tick(data))
    );
    return state;
  }

  /** Waits for `client`'s own engine to reach `frame` */
  async reachFrame(client: Client, frame: number, ms = 30_000) {
    await this.until(
      () => (client.game?.self?.engine.frame ?? -1) >= frame,
      ms,
      `${client.user.username} to reach frame ${frame}`
    );
  }

  dm(from: Client, to: string, text: string) {
    const account: Account = from.user.id === this.ids.a ? "a" : "b";
    return dmLimits[account](() => from.social.dm(to, text));
  }

  chat(client: Client, text: string, pinned = false) {
    return chatLimit(() => client.room!.chat(text, pinned));
  }

  createRoom(host: Client) {
    return roomLimit(() => host.rooms.create("private"));
  }

  /** Creates a private room on `host`, joins `guests`, and applies `config` */
  async room(
    host: Client,
    guests: Client[] = [],
    config: RoomTypes.SetConfigItem[] = []
  ): Promise<Room> {
    const room = await this.createRoom(host);
    for (const guest of guests) await guest.rooms.join(room.id);
    const expected = [host, ...guests].map((c) => c.user.id);
    await this.until(
      () =>
        expected.every((id) => host.room?.players.some((p) => p._id === id)),
      10_000,
      "all players in room"
    );
    if (config.length > 0) await room.update(...config);
    return room;
  }

  /** @internal */
  cleanup() {
    this.#timers.splice(0).forEach((timer) => clearTimeout(timer));
    this.#hooks.splice(0).forEach((hook) => hook.off());
  }
}

export interface LiveTestOptions {
  /** Registers the test as skipped when this returns a reason */
  skip?: (config: LiveConfig) => string | false;
  /** Overrides LIVE_TEST_TIMEOUT_MS for this test */
  timeout?: number;
}

const register = (
  name: string,
  needs: Needs,
  fn: (ctx: LiveContext) => Promise<void>,
  options: LiveTestOptions = {}
) => {
  const cfg = config();
  for (const account of ["a", "b"] as const) {
    const total =
      (needs[account] ?? 0) +
      (needs[account === "a" ? "freshA" : "freshB"] ?? 0);
    if (total > cfg.poolSize) {
      test.skip(`${name} (needs ${total} ${account.toUpperCase()} sessions, LIVE_POOL_SIZE=${cfg.poolSize})`, () => {});
      return;
    }
  }
  const reason = options.skip?.(cfg);
  if (reason) {
    test.skip(`${name} (${reason})`, () => {});
    return;
  }

  const active = options.timeout ?? cfg.testTimeoutMs;
  test.concurrent(
    name,
    async () => {
      const lease = await getPool().acquire(needs);
      const ctx = new LiveContext(lease);
      const died = new Promise<never>((_, reject) => {
        for (const client of [...lease.a, ...lease.b])
          ctx.on(client, "client.dead", (reason) =>
            reject(
              new Error(
                `${client.user.username}'s connection died mid-test: ${reason}`
              )
            )
          );
      });
      died.catch(() => {});
      try {
        await withTimeout(Promise.race([fn(ctx), died]), active, name).catch(
          (error) => {
            if (String(error).includes(`Timed out after ${active}ms: ${name}`))
              lease.timedOut = true;
            throw error;
          }
        );
        if (lease.errors.length > 0)
          throw new Error(
            `Protocol validation failed:\n${lease.errors.join("\n\n")}`
          );
      } finally {
        ctx.cleanup();
        await lease.release();
      }
    },
    cfg.acquireTimeoutMs + active + 30_000
  );
};

export const liveTest = Object.assign(register, {
  each:
    <T>(cases: readonly T[]) =>
    (
      name: (item: T) => string,
      needs: Needs | ((item: T) => Needs),
      fn: (ctx: LiveContext, item: T) => Promise<void>,
      options?: LiveTestOptions
    ) =>
      cases.forEach((item) =>
        register(
          name(item),
          typeof needs === "function" ? needs(item) : needs,
          (ctx) => fn(ctx, item),
          options
        )
      )
});

export { sleep, withTimeout };
