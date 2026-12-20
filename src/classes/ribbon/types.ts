import { Ribbon, type LoggingLevel, type Spool, type Transport } from ".";

import type { Events, Game, Social } from "../../types";
import type { APIDefaults, APITypes } from "../../utils";

export namespace RibbonEvents {
  export type Raw<T> = {
    [P in keyof T]: T[P] extends void
      ? { command: P }
      : { command: P; data: T[P] };
  }[keyof T];
}

export interface RibbonParams {
  token: string;
  userAgent: string;
  handling: Game.Handling;
}

export interface RibbonOptions {
  /**
   * The type of websocket transport to use. `binary` is recommended and significantly faster.
   * @default "binary"
   */
  transport: Transport;
  /**
   * The target level of Ribbon terminal log output.
   * `none` = no logs
   * `error` = only errors
   * `all` = all logs
   */
  logging: LoggingLevel;
  /**
   * Whether or not connect to a spool (when off, the client will connect directly to tetr.io).
   * It is highly recommended to leave this on.
   * @default true
   */
  spooling: boolean;
  /**
   * Enables debug mode, which logs any mismatches between received packets and expected packet types.
   * May cause a performance decrease.
   * @default false
   */
  debug: boolean;
  /**
   * @deprecated - use `logging`
   * Enables logging
   * @default false
   */
  verbose: boolean;
}

export interface RibbonSnapshot {
  token: string;
  handling: Game.Handling;
  connection: {
    host: string;
    secure: boolean;
  };
  userAgent: string;
  transport: Transport;
  spool: Spool;
  api: APIDefaults;
  self: APITypes.Users.Me;

  pinger: {
    heartbeat: number;
    last: number;
    time: number;
  };

  session: {
    tokenID: string | null;
    ribbonID: string | null;
  };

  sentID: number;
  receivedID: number;
  flags: number;
  lastDisconnectReason: Ribbon["lastDisconnectReason"];
  sentQueue: { id: number; packet: Uint8Array | string }[];
  receivedQueue: { command: string; data?: any; id?: any }[];
  lastReconnect: number;
  reconnectCount: number;
  reconnectPenalty: number;
  status: Social.Status;

  options: {
    logging: LoggingLevel;
    spooling: boolean;
    debug: boolean;
  };

  emitter: {
    maxListeners: {
      default: number;
      overrides: [keyof Events.in.all, number][];
    };
    verbose: boolean;
  };
}
