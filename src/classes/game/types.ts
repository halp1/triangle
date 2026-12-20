import type { Engine, EngineSnapshot } from "../../engine";
import type { Game } from "../../types";

import type { SpectatingState } from "./player";

export interface LiveEngineSnapshot {
  state: EngineSnapshot;
  handling: Engine["handling"];
  b2b: Engine["b2b"];
  gameOptions: Engine["gameOptions"];
  garbageOptions: Engine["garbageQueue"]["options"];
  misc: Omit<Engine["misc"], "date"> & { date?: number };
  pc: Engine["pc"];
}

export interface SelfSnapshot {
  engine: LiveEngineSnapshot;
  frameQueue: Game.Replay.Frame[];
  incomingGarbage: (Game.Replay.Frames.IGEFrame & { frame: number })[];
  messageQueue: Game.Client.Events[];
  keyQueue: NonNullable<Game.Tick.Out["keys"]>;
  igeQueue: Game.IGE[];
  deferredIGEs: { ige: Game.IGE; remaining: number }[];
  releasedIGEIndexes: number[];
  target: Game.Target;
  serverTargets: number[];
  enemies: number[];
  canTarget: boolean;
  pauseIGEs: boolean;
  forcePauseIGEs: boolean;
  timing:
    | { phase: "waiting" }
    | {
        phase: "countdown";
        /** `Date.now()` timestamp */
        startsAt: number;
      }
    | { phase: "playing"; elapsed: number };
  lastIGEFlushAgo: number;
}

export interface PlayerSnapshot {
  engine: LiveEngineSnapshot;
  state: SpectatingState;
  queue: Game.Replay.Frame[];
  ended: boolean;
}

export interface GameSnapshot {
  rawPlayers: Game.Ready["players"];
  players: PlayerSnapshot[];
  self: SelfSnapshot | null;
}
