import { Client, type ClientOptions } from "../../src/classes/client";

import type { Social } from "../../src/classes/social";
import type { Game } from "../../src/types";

import type { LiveConfig } from "./env";

export type Account = "a" | "b";
export const accounts = ["a", "b"] as const;

export interface Needs {
  a?: number;
  b?: number;
  freshA?: number;
  freshB?: number;
  /** No other lease may be active at the same time */
  exclusive?: boolean;
}

export const defaultHandling: Game.Handling = {
  arr: 0,
  cancel: false,
  das: 5,
  dcd: 0,
  safelock: false,
  may20g: true,
  sdf: 41,
  irs: "tap",
  ihs: "tap"
};

const defaultSocial = (): Social["config"] => ({
  suppressDMErrors: false,
  autoLoadDMs: true,
  autoProcessNotifications: true
});

const INVALID_PACKET = "Invalid packet received";

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export const withTimeout = <T>(promise: Promise<T>, ms: number, what: string) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out after ${ms}ms: ${what}`)),
      ms
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });

/** Serializes calls and keeps at least `gap` ms between their starts */
export const limiter = (gap: number) => {
  let next = 0;
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(async () => {
      const wait = next - Date.now();
      if (wait > 0) await sleep(wait);
      next = Date.now() + gap;
      return fn();
    });
    chain = run.catch(() => {});
    return run;
  };
};

interface Request {
  needs: Required<Omit<Needs, "exclusive">>;
  exclusive: boolean;
  grant: (lease: Lease) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface AccountState {
  idle: Client[];
  leased: number;
  fresh: number;
}

export class Lease {
  readonly a: Client[] = [];
  readonly b: Client[] = [];
  readonly exclusive: boolean;
  /** @internal */
  readonly reserved: Record<Account, { pooled: number; fresh: number }>;
  timedOut = false;
  readonly #pool: ClientPool;
  readonly #freshLeft: Record<Account, number>;
  readonly #owned: Client[] = [];
  readonly #freshClients = new Set<Client>();
  readonly #burned = new Set<Client>();
  readonly #errors: string[] = [];
  readonly #unwatch: (() => void)[] = [];

  constructor(pool: ClientPool, request: Request) {
    this.#pool = pool;
    this.exclusive = request.exclusive;
    this.reserved = {
      a: { pooled: request.needs.a, fresh: request.needs.freshA },
      b: { pooled: request.needs.b, fresh: request.needs.freshB }
    };
    this.#freshLeft = { a: request.needs.freshA, b: request.needs.freshB };
  }

  /** Creates a dedicated client from this lease's fresh reservation. It is destroyed on release. */
  async fresh(account: Account, options: Partial<ClientOptions> = {}) {
    if (this.#freshLeft[account] <= 0)
      throw new Error(
        `Lease has no fresh ${account.toUpperCase()} reservation left`
      );
    this.#freshLeft[account]--;
    let client: Client;
    try {
      client = await this.#pool.create(account, options);
    } catch (error) {
      this.#freshLeft[account]++;
      throw error;
    }
    this.#freshClients.add(client);
    this.adopt(client);
    return client;
  }

  /** Destroys this client on release. Use for clients built outside the pool, such as `Client.fromSnapshot` */
  adopt(client: Client) {
    this.#owned.push(client);
    this.watch(client);
  }

  /** Destroys an owned client now and returns its fresh reservation to this lease */
  async dispose(client: Client) {
    const index = this.#owned.indexOf(client);
    if (index < 0)
      throw new Error("Only fresh or adopted clients can be disposed");
    this.#owned.splice(index, 1);
    await withTimeout(client.destroy(), 3000, "destroy").catch(() => {});
    if (this.#freshClients.delete(client))
      this.#freshLeft[client.user.id === this.#pool.ids.a ? "a" : "b"]++;
  }

  /** Destroys this pooled client on release instead of returning it */
  burn(client: Client) {
    this.#burned.add(client);
  }

  /** @internal */
  watch(client: Client) {
    const listener = (msg: string) => {
      if (msg.startsWith(INVALID_PACKET)) this.#errors.push(msg);
    };
    const emitter = client.ribbon.emitter;
    emitter.on("client.ribbon.error", listener);
    this.#unwatch.push(() => emitter.off("client.ribbon.error", listener));
  }

  /** Protocol validation failures seen by any client in this lease */
  get errors(): readonly string[] {
    return this.#errors;
  }

  /** @internal */
  async release() {
    this.#unwatch.splice(0).forEach((off) => off());
    await Promise.allSettled(
      accounts.flatMap((account) =>
        this[account].map((client) =>
          this.#pool.giveBack(
            account,
            client,
            this.timedOut || this.#burned.has(client)
          )
        )
      )
    );
    await Promise.allSettled(
      this.#owned.map((client) =>
        withTimeout(client.destroy(), 3000, "destroy")
      )
    );
    this.#pool.finish(this);
  }
}

export class ClientPool {
  readonly config: LiveConfig;
  readonly ids: Record<Account, string>;
  readonly usernames: Record<Account, string>;
  readonly #state: Record<Account, AccountState> = {
    a: { idle: [], leased: 0, fresh: 0 },
    b: { idle: [], leased: 0, fresh: 0 }
  };
  readonly #queue: Request[] = [];
  readonly #connect: ReturnType<typeof limiter>;
  #active = 0;
  #exclusiveActive = false;
  #draining = false;

  constructor(
    config: LiveConfig,
    ids: Record<Account, string>,
    usernames: Record<Account, string>
  ) {
    this.config = config;
    this.ids = ids;
    this.usernames = usernames;
    this.#connect = limiter(config.connectStaggerMs);
  }

  options(account: Account): ClientOptions {
    return {
      token: this.config.tokens[account],
      game: { handling: { ...defaultHandling }, spectatingStrategy: "instant" },
      ribbon: {
        transport: this.config.transport,
        spooling: true,
        debug: this.config.validate,
        logging: this.config.logging
      },
      social: defaultSocial(),
      connection: { host: this.config.host, secure: true }
    };
  }

  /** Creates a client that is not tracked by the pool's slot accounting */
  create(account: Account, overrides: Partial<ClientOptions> = {}) {
    const base = this.options(account);
    const options = {
      ...base,
      ...overrides,
      game: { ...base.game, ...overrides.game },
      ribbon: { ...base.ribbon, ...overrides.ribbon },
      social: { ...base.social, ...overrides.social }
    } as ClientOptions;

    return this.#connect(async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await Client.create(options);
        } catch (error) {
          const message = String(error);
          const transient =
            message.includes("429") ||
            message.includes("timeout") ||
            message.includes("no response");
          if (!transient || attempt >= 3) throw error;
          await sleep(2000 * attempt);
        }
      }
    });
  }

  acquire(needs: Needs): Promise<Lease> {
    if (this.#draining) return Promise.reject(new Error("Pool is draining"));
    const full = {
      a: needs.a ?? 0,
      b: needs.b ?? 0,
      freshA: needs.freshA ?? 0,
      freshB: needs.freshB ?? 0
    };
    for (const account of accounts) {
      const total = full[account] + full[account === "a" ? "freshA" : "freshB"];
      if (total > this.config.poolSize)
        return Promise.reject(
          new Error(
            `Lease needs ${total} ${account.toUpperCase()} sessions but LIVE_POOL_SIZE is ${this.config.poolSize}`
          )
        );
    }

    return new Promise<Lease>((resolve, reject) => {
      const request: Request = {
        needs: full,
        exclusive: needs.exclusive ?? false,
        grant: resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.#queue.indexOf(request);
          if (index < 0) return;
          this.#queue.splice(index, 1);
          reject(
            new Error(
              `Timed out after ${this.config.acquireTimeoutMs}ms waiting for clients`
            )
          );
          this.#pump();
        }, this.config.acquireTimeoutMs)
      };
      this.#queue.push(request);
      this.#pump();
    });
  }

  #fits(request: Request) {
    if (request.exclusive && this.#active > 0) return false;
    return accounts.every((account) => {
      const state = this.#state[account];
      const want =
        request.needs[account] +
        request.needs[account === "a" ? "freshA" : "freshB"];
      return want <= this.config.poolSize - state.leased - state.fresh;
    });
  }

  #pump() {
    while (this.#queue.length > 0 && !this.#exclusiveActive) {
      const head = this.#queue[0];
      if (!this.#fits(head)) return;
      this.#queue.shift();
      clearTimeout(head.timer);
      void this.#grant(head);
    }
  }

  async #grant(request: Request) {
    this.#active++;
    if (request.exclusive) this.#exclusiveActive = true;

    const lease = new Lease(this, request);
    for (const account of accounts) {
      const state = this.#state[account];
      state.leased += lease.reserved[account].pooled;
      state.fresh += lease.reserved[account].fresh;
      while (
        (request.exclusive ||
          state.idle.length + state.leased + state.fresh >
            this.config.poolSize) &&
        state.idle.length > 0
      ) {
        void state.idle
          .pop()!
          .destroy()
          .catch(() => {});
      }
    }

    try {
      for (const account of accounts) {
        const state = this.#state[account];
        for (let i = 0; i < lease.reserved[account].pooled; i++) {
          let client = state.idle.shift();
          while (client?.disconnected) {
            void client.destroy().catch(() => {});
            client = state.idle.shift();
          }
          client ??= await this.create(account);
          lease[account].push(client);
          lease.watch(client);
        }
      }
    } catch (error) {
      await lease.release();
      request.reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    request.grant(lease);
  }

  /** @internal */
  async giveBack(account: Account, client: Client, burn: boolean) {
    const state = this.#state[account];
    let keep = !burn && !client.disconnected && !this.#draining;
    if (keep && client.room) {
      try {
        await withTimeout(client.room.leave(), 5000, "room.leave");
      } catch {
        keep = false;
      }
    }
    if (keep) {
      try {
        const handling = client.handling;
        if (
          (Object.keys(defaultHandling) as (keyof Game.Handling)[]).some(
            (key) => handling[key] !== defaultHandling[key]
          )
        )
          client.handling = { ...defaultHandling };
        client.spectatingStrategy = "instant";
        client.social.config = defaultSocial();
      } catch {
        keep = false;
      }
    }

    if (keep) state.idle.push(client);
    else await withTimeout(client.destroy(), 3000, "destroy").catch(() => {});
  }

  /** @internal */
  finish(lease: Lease) {
    for (const account of accounts) {
      this.#state[account].leased -= lease.reserved[account].pooled;
      this.#state[account].fresh -= lease.reserved[account].fresh;
    }
    this.#active--;
    if (lease.exclusive) this.#exclusiveActive = false;
    this.#pump();
  }

  async drain() {
    this.#draining = true;
    for (const request of this.#queue.splice(0)) {
      clearTimeout(request.timer);
      request.reject(new Error("Pool drained"));
    }
    const idle = accounts.flatMap((account) =>
      this.#state[account].idle.splice(0)
    );
    await Promise.allSettled(
      idle.map((client) => withTimeout(client.destroy(), 3000, "destroy"))
    );
  }
}

declare global {
  var __trianglePool: ClientPool | undefined;
}

export const getPool = () => {
  const pool = globalThis.__trianglePool;
  if (!pool)
    throw new Error(
      "The live client pool is not initialized. Run live tests with `bun run test:live`."
    );
  return pool;
};
