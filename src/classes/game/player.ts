import { Game } from ".";
import {
  captureLiveEngine,
  getEndData,
  restoreLiveEngine,
  strategies
} from "./utils";

import type { Engine } from "../../engine";
import type { Game as GameTypes } from "../../types";
import type { Events } from "../../types";
import type { Hook } from "../../utils";
import type { Client } from "../client";

import type { PlayerSnapshot, PlayerTracking } from "./types";

export enum SpectatingState {
  Inactive,
  Waiting,
  Active
}

/**
 * The spectating strategy to use when spectating a player.
 * - `smooth`: The engine will tick on a timer, ensuring smooth gameplay (similar to watching live games on TETR.IO). Data may not be as up-to-date.
 * - `instant`: The engine will tick as soon as data is received, ensuring the most up-to-date gameplay. Gameplay may appear choppy.
 */
export type SpectatingStrategy = "smooth" | "instant";

export class Player {
  name: string;
  gameid: number;
  userid: string;
  engine: Engine;
  /** Whether the player is currently receiving replay frames (actively spectated) */
  state: SpectatingState = SpectatingState.Inactive;

  #client: Client;
  #hook: Hook<Events.in.all>;
  #queue: GameTypes.Replay.Frame[] = [];
  #resolvers: [() => void, (error: string) => void][] = [];
  #frameWaiters = new Set<{ frame: number; resolve: () => void }>();
  #ended = false;
  #options: GameTypes.ReadyOptions;
  #tracking: PlayerTracking = {
    synced: false,
    provisioned: 0,
    kills: 0,
    strategy: strategies.even
  };

  #strategy: SpectatingStrategy;

  constructor(
    client: Client,
    strategy: SpectatingStrategy,
    data: GameTypes.Ready["players"][number],
    rawPlayers: GameTypes.Ready["players"]
  ) {
    this.name = data.options.username;
    this.gameid = data.gameid;
    this.userid = data.userid;
    this.#options = data.options;
    this.engine = Game.createEngine(data.options, data.gameid, rawPlayers);

    this.#client = client;
    this.#hook = client.hook();
    this.#strategy = strategy;

    this.#hook.on("game.replay.state", ({ gameid, data }) => {
      if (gameid !== this.gameid || !this.scoped) return;

      this.#resolvers.forEach(([r]) => r());
      this.#resolvers = [];
      this.state = SpectatingState.Active;
      this.#tracking.synced = data !== "wait";

      if (data === "early") {
        // todo: what to do here?
      } else if (data === "wait") {
        // todo: what to do here?
      } else {
        this.engine.fromSnapshot(
          Game.snapshotFromState(data.frame, this.engine.initializer, data.game)
        );
        this.#tracking.kills = data.game.stats.kills;
        this.#tracking.strategy = data.game.diyusi;
        this.#resolveFrameWaiters();
      }
    });

    this.#hook.on("game.replay", ({ gameid, frames, provisioned }) => {
      if (this.state !== SpectatingState.Active) return;
      if (gameid !== this.gameid) return;
      if (this.engine.toppedOut) return;

      this.#queue.push(...frames);
      this.#tracking.provisioned = provisioned;
    });

    this.#hook.on("game.replay.end", ({ gameid }) => {
      if (gameid !== this.gameid) return;
      this.#ended = true;
      this.#releaseFrameWaiters();
    });
  }

  /** Whether this player's replay frames are requested from the server. */
  get scoped() {
    return this.state !== SpectatingState.Inactive;
  }

  /**
   * Resolves once this player's engine reaches `frame`
   * or early if the player stops being spectated or ends
   * or early if the waiter is explicitly cancelled
   */
  awaitFrame(frame: number) {
    const waiter = { frame, resolve: () => {} };
    const cancel = () => {
      this.#frameWaiters.delete(waiter);
      waiter.resolve();
    };
    const promise = new Promise<void>((resolve) => {
      waiter.resolve = resolve;
      if (
        !this.scoped ||
        this.#ended ||
        this.engine.toppedOut ||
        this.engine.frame >= frame
      )
        resolve();
      else this.#frameWaiters.add(waiter);
    });
    return { promise, cancel };
  }

  #resolveFrameWaiters() {
    if (this.#ended || this.engine.toppedOut)
      return this.#releaseFrameWaiters();

    for (const waiter of this.#frameWaiters) {
      if (this.engine.frame < waiter.frame) continue;
      this.#frameWaiters.delete(waiter);
      waiter.resolve();
    }
  }

  #releaseFrameWaiters() {
    for (const waiter of this.#frameWaiters) {
      this.#frameWaiters.delete(waiter);
      waiter.resolve();
    }
  }

  spectate() {
    return new Promise<void>((resolve, reject) => {
      if (this.state === SpectatingState.Active) return resolve();
      if (this.state === SpectatingState.Waiting)
        return this.#resolvers.push([
          () => resolve(),
          (error) => reject(error)
        ]);
      this.state = SpectatingState.Waiting;

      this.#client.emit("game.scope.start", this.gameid);
      this.#resolvers.push([() => resolve(), (error) => reject(error)]);
    });
  }

  unspectate() {
    if (this.state === SpectatingState.Inactive) return;
    this.#client.emit("game.scope.end", this.gameid);
    this.state = SpectatingState.Inactive;
    this.#queue = [];
    this.#releaseFrameWaiters();
    this.#resolvers
      .splice(0)
      .forEach(([_, reject]) =>
        reject("Spectating stopped before it could begin")
      );
  }

  destroy() {
    this.#ended = true;
    this.#resolvers
      .splice(0)
      .forEach(([_, reject]) =>
        reject("Game ended before spectating could begin")
      );

    if (this.state !== SpectatingState.Inactive) this.unspectate();

    this.#resolvers = [];
    this.#hook.destroy();
    this.#queue = [];
    this.#releaseFrameWaiters();
    this.engine.events.removeAllListeners();
  }

  /** @internal */
  snapshot(): PlayerSnapshot {
    return structuredClone({
      engine: captureLiveEngine(this.engine),
      state: this.state,
      queue: this.#queue,
      ended: this.#ended,
      tracking: this.#tracking
    });
  }

  /** @internal */
  restore(snapshot: PlayerSnapshot) {
    const state = structuredClone(snapshot);
    restoreLiveEngine(this.engine, state.engine);
    this.state = state.state;
    this.#queue = state.queue;
    this.#ended = state.ended;
    if (state.tracking) this.#tracking = state.tracking;
  }

  /**
   * @internal
   * An `end` frame for the player's last known state, or null if they are not being spectated.
   */
  endFrame(reason: GameTypes.GameOverReason): GameTypes.Replay.EndFrame | null {
    const { synced, provisioned, kills, strategy } = this.#tracking;
    if (this.state !== SpectatingState.Active || !synced) return null;

    while (this.engine.frame < provisioned && !this.engine.toppedOut)
      this.#tickOnce();
    return {
      frame: this.engine.frame,
      type: "end",
      data: getEndData(this.engine.snapshot(), this.#options, {
        gameid: this.gameid,
        reason,
        kills,
        strategy
      })
    };
  }

  #track(frame: GameTypes.Replay.Frame) {
    if (frame.type === "strategy") this.#tracking.strategy = frame.data;
    else if (frame.type === "manual_target")
      this.#tracking.strategy = strategies.manual;
    else if (
      frame.type === "ige" &&
      frame.data.type === "kev" &&
      frame.data.data.killer.gameid === this.gameid
    )
      this.#tracking.kills++;
  }

  #tickOnce() {
    const frames: GameTypes.Replay.Frame[] = [];
    while (
      this.#queue.length > 0 &&
      this.#queue[0].frame <= this.engine.frame
    ) {
      frames.push(this.#queue.shift()!);
    }
    frames.forEach((frame) => this.#track(frame));
    this.engine.tick(frames);
    this.#resolveFrameWaiters();
  }

  /** @internal */
  _tick() {
    if (this.state !== SpectatingState.Active) return;

    if (this.#strategy === "instant") {
      while (this.#queue.some((f) => f.frame > this.engine.frame)) {
        this.#tickOnce();
      }
    } else if (this.#strategy === "smooth") {
      if (this.#queue.length === 0) return;

      const lastFrame = this.#queue[this.#queue.length - 1].frame;

      if (this.engine.frame < lastFrame - 20) {
        // if we're behind, skip ahead
        while (
          this.#queue.some((f) => f.frame > this.engine.frame) &&
          this.engine.frame < lastFrame - 20
        ) {
          this.#tickOnce();
        }
      }

      if (this.#queue.some((f) => f.frame > this.engine.frame)) {
        this.#tickOnce();
      }
    }
  }

  /** @internal */
  set _strategy(strategy: SpectatingStrategy) {
    this.#strategy = strategy;
  }

  /** @internal */
  get _strategy() {
    return this.#strategy;
  }
}
