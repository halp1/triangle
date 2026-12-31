import { type BotWrapper, type Hook, Logger } from "../../utils";

import { Game, moveElementToFirst } from ".";
import {
  captureLiveEngine,
  getEndData,
  getFullFrame,
  getReplayState,
  restoreLiveEngine,
  strategies
} from "./utils";

import type { Engine, EngineSnapshot, Topout } from "../../engine";
import type { Game as GameTypes } from "../../types";
import type { Events } from "../../types";
import type { Client } from "../client";

import type { Player } from "./player";
import type { SelfSnapshot } from "./types";

export class Self {
  static #logger = new Logger("Triangle.js");

  static unsafe__skipEngineMutationProtection = false;

  #client: Client;
  #hook: Hook<Events.in.all>;
  #frameQueue: GameTypes.Replay.Frame[] = [];
  #incomingGarbage: (GameTypes.Replay.Frames.IGEFrame & { frame: number })[] =
    [];
  #timeout: NodeJS.Timeout | null = null;
  #countdownDeadline: number | null = null;
  #immediate?: ReturnType<typeof setImmediate>;
  #messageQueue: GameTypes.Client.Events[] = [];
  #target: GameTypes.Target = { strategy: "even" };
  #pauseIGEs = false;
  #forcePauseIGEs = false;
  #igeQueue: GameTypes.IGE[] = [];
  #deferredIGEs = new Map<
    () => boolean,
    { ige: GameTypes.IGE; deadline: number }
  >();
  #releasedIGEs = new Set<GameTypes.IGE>();
  #findPlayer: (gameid: number) => Player | undefined = () => undefined;
  #slowTickWarning = false;
  #lastFlushFrame = 0;
  #players: GameTypes.Ready["players"];
  // @ts-expect-error
  // eslint-disable-next-line no-unused-private-class-members
  #isPractice = false;
  #over = false;
  /** The `end` frame, once sent. The server still has to confirm it. */
  #end: GameTypes.Replay.EndFrame | null = null;
  #kills = 0;
  /** The engine's state from before the `tick` function that is currently running */
  #beforeTick: EngineSnapshot | null = null;
  #pausedAt: number | null = null;

  get #paused() {
    return this.#pausedAt !== null;
  }
  #activeTick?: Promise<void>;
  #pendingIGEs: SelfSnapshot["deferredIGEs"] = [];

  /** The client's engine */
  engine!: Engine;
  /** The client's `gameid` set by the server */
  gameid: number;
  /** The raw game config sent by TETR.IO */
  options: GameTypes.ReadyOptions;
  /** The targets set by the server */
  serverTargets: number[] = [];
  /** The gameids of the users targeting the client */
  enemies: number[] = [];
  /** The keys the client has queued to press (allows for pressing keys in the future) */
  keyQueue: NonNullable<GameTypes.Tick.Out["keys"]> = [];
  /** Whether or not targeting is allowed (changed by server). Setting target while this is `false` will throw an error. */
  canTarget = true;
  /** The BotWrapper in use. When a BotWrapper is set, `tick` will not be called. */
  botWrapper?: BotWrapper;
  /** The performance.now() timestamp when the gameplay started */
  startTime: number | null = null;
  /** The last time IGEs were flushed */
  lastIGEFlush: number = performance.now();
  /** The tick function called every game tick */
  tick?: GameTypes.Tick.Func;

  /** The maximum amount of time before all IGEs are force-flushed */
  static maxIGETimeout = 30000;
  /**
   * Defer interaction_confirm events that start timer for garbage in garbage queue
   * until the corresponding send from the opponent is seen
   */
  static deferSpectatedIGEs = true;
  static #deferrableIGEs = new Set(["interaction_confirm", "kev", "targeted"]);
  static #maxDeferFrameGap = 200;
  static #maxDeferTime = 4000;
  /** Frames per message while catching up, and in rooms with `medium` latency or higher */
  static #slowFlushInterval = 50;
  /** Frames per message in rooms with `zero` or `low` latency */
  static #fastFlushInterval = 15;
  /** The most lag (ms) that will be caught up on. TETR.IO drops anything past this too. */
  static #maxCatchUp = 5000;

  constructor(client: Client, players: GameTypes.Ready["players"]) {
    this.#client = client;
    this.#hook = client.hook();
    this.#players = players;

    const self = players.find((p) => p.userid === this.#client.user.id);

    if (!self) throw new Error("Could not find self in game players list");

    this.gameid = self.gameid;
    this.options = self.options;

    try {
      this.engine = Game.createEngine(this.options, this.gameid, this.#players);
    } catch (e) {
      console.error(e);
      throw e;
    }
  }

  /**
   * @internal
   * Stops the client's gameplay, when it dies. Does not destroy the game. You don't need to call this manually.
   */
  destroy() {
    this.#over = true;
    this.#client.ribbon.fasterPing = false;
    this.#hook.destroy();

    this.#cancelTick();

    this.#deferredIGEs.forEach((_, cancel) => cancel());
    this.#deferredIGEs.clear();
    this.#releasedIGEs.clear();
    this.#igeQueue = [];
    this.#findPlayer = () => undefined;

    this.engine.events.removeAllListeners();

    delete this.#client.game?.self;
  }

  /** Initialize the client's game. You don't need to call this manually. */
  init(phase: SelfSnapshot["timing"]["phase"] = "waiting") {
    if (phase === "waiting") {
      this.#hook.once("game.start", () => {
        this.#countdownDeadline = Date.now() + this.#countdownLength;
        this.#scheduleCountdown();
      });
    }
    this.#hook.on("game.replay.ige", (data) => this.#handleIGE(data));
  }

  get #countdownLength() {
    const { options } = this;
    if (!options.countdown) return options.prestart;
    return (
      options.prestart +
      (options.stride
        ? (options.mission ? 500 : 0) + 1000
        : options.precountdown +
          options.countdown_count * options.countdown_interval)
    );
  }

  #scheduleCountdown() {
    if (this.#paused || this.#over || this.#countdownDeadline === null) return;
    this.#timeout = setTimeout(
      () => {
        this.#countdownDeadline = null;
        this.#start();
      },
      Math.max(0, this.#countdownDeadline - Date.now())
    );
  }

  #start() {
    this.#pipe(
      {
        type: "start",
        frame: 0,
        data: {}
      },
      getFullFrame(this.options)
    );

    this.startTime = performance.now();
    try {
      // sends the targeting message
      // eslint-disable-next-line no-self-assign
      this.target = this.target;
    } catch {
      /* empty */
    }

    this.#client.emit("client.game.round.start", [
      (f) => {
        this.tick = f;
      },
      this.engine
    ]);

    this.#timeout = setTimeout(this.#runTick, 0);
  }

  get #flushInterval() {
    return ["zero", "low"].includes(this.options.latencymode ?? "medium")
      ? Self.#fastFlushInterval
      : Self.#slowFlushInterval;
  }

  /** Time (ms) until the next frame is due. Negative when running behind. */
  #timeToNextFrame() {
    const now = this.#pausedAt ?? performance.now();
    return this.startTime! + ((this.engine.frame + 1) * 1000) / Game.fps - now;
  }

  #flushFrames(provisioned: number) {
    let returnFrames = this.#frameQueue.filter((f) => f.frame <= provisioned);
    this.#frameQueue = this.#frameQueue.filter((f) => f.frame > provisioned);
    if (!this.canTarget)
      returnFrames = returnFrames.filter(
        (f) => f.type !== "strategy" && f.type !== "manual_target"
      );
    if (!this.options.manual_allowed)
      returnFrames = returnFrames.filter((f) => f.type !== "manual_target");

    // move the initial full frame to the front as a precaution
    const fullFrameIndex = returnFrames.findIndex(
      (frame) => frame.type === "full" && frame.frame === 0
    );
    if (fullFrameIndex >= 0) {
      returnFrames = moveElementToFirst(returnFrames, fullFrameIndex);
    }

    // move start frame to front (start -> full at the end)
    const startFrameIndex = returnFrames.findIndex(
      (frame) => frame.type === "start"
    );
    if (startFrameIndex >= 0) {
      returnFrames = moveElementToFirst(returnFrames, startFrameIndex);
    }
    return returnFrames;
  }

  #sendFrames(provisioned: number) {
    this.#lastFlushFrame = this.engine.frame;
    const frames = this.#flushFrames(provisioned);
    this.#client.emit("game.replay", {
      gameid: this.gameid,
      provisioned,
      frames
    });
    this.#messageQueue.push({ type: "frameset", provisioned, frames });
  }

  get #replayInfo() {
    return {
      kills: this.#kills,
      strategy: strategies[this.#target.strategy]
    };
  }

  #createEnd(
    frame: number,
    state: EngineSnapshot,
    reason: GameTypes.GameOverReason,
    topout?: Topout
  ): GameTypes.Replay.EndFrame {
    return {
      frame,
      type: "end",
      data: getEndData(state, this.options, {
        gameid: this.gameid,
        reason,
        topout,
        ...this.#replayInfo
      })
    };
  }

  /**
   * @internal
   * The `end` frame that was sent, or one for the current state if the game is still running.
   */
  endFrame(reason: GameTypes.GameOverReason) {
    if (this.#end) return this.#end;
    if (this.#over || this.startTime === null) return null;
    const state = this.#beforeTick ?? this.engine.snapshot();
    return this.#createEnd(state.frame, state, reason);
  }

  #sendEnd(end: GameTypes.Replay.EndFrame) {
    this.#end = end;
    this.#cancelTick();
    this.#pipe(end);
    this.#sendFrames(end.frame);
    this.#client.ribbon.fasterPing = false;
  }

  /**
   * @internal
   * Tells the server that the game is over, unless the client already topped out.
   */
  end(reason: GameTypes.GameOverReason) {
    if (this.#end) return;
    const end = this.endFrame(reason);
    if (end) this.#sendEnd(end);
  }

  #cancelTick() {
    if (this.#timeout) clearTimeout(this.#timeout);
    if (this.#immediate) clearImmediate(this.#immediate);
    this.#timeout = null;
    this.#immediate = undefined;
  }

  #runTick = () => {
    if (this.#over || this.#end || this.#paused) return;
    this.#activeTick = Promise.resolve()
      .then(() => this.#tickGame())
      .finally(() => {
        this.#activeTick = undefined;
      });
  };

  /** @internal */
  async pause() {
    this.#pausedAt ??= performance.now();
    this.#cancelTick();
    await this.#activeTick;
  }

  /** @internal */
  snapshot(): SelfSnapshot {
    if (this.#activeTick || this.#over) {
      throw new Error("Wait for game.pause() before taking a snapshot");
    }
    const now = this.#pausedAt ?? performance.now();
    const timing: SelfSnapshot["timing"] =
      this.startTime !== null
        ? { phase: "playing", elapsed: now - this.startTime }
        : this.#countdownDeadline !== null
          ? { phase: "countdown", startsAt: this.#countdownDeadline }
          : { phase: "waiting" };
    return structuredClone({
      engine: captureLiveEngine(this.engine),
      frameQueue: this.#frameQueue,
      incomingGarbage: this.#incomingGarbage,
      messageQueue: this.#messageQueue,
      keyQueue: this.keyQueue,
      igeQueue: this.#igeQueue,
      deferredIGEs: [
        ...this.#pendingIGEs,
        ...Array.from(this.#deferredIGEs.values(), ({ ige, deadline }) => ({
          ige,
          remaining: Math.max(0, deadline - performance.now())
        }))
      ],
      releasedIGEIndexes: this.#igeQueue.flatMap((ige, index) =>
        this.#releasedIGEs.has(ige) ? [index] : []
      ),
      target: this.#target,
      serverTargets: this.serverTargets,
      enemies: this.enemies,
      canTarget: this.canTarget,
      pauseIGEs: this.#pauseIGEs,
      forcePauseIGEs: this.#forcePauseIGEs,
      timing,
      lastIGEFlushAgo: now - this.lastIGEFlush,
      kills: this.#kills,
      end: this.#end
    });
  }

  /** @internal */
  restore(snapshot: SelfSnapshot) {
    const state = structuredClone(snapshot);
    this.#pausedAt ??= performance.now();
    restoreLiveEngine(this.engine, state.engine);
    this.#frameQueue = state.frameQueue;
    this.#incomingGarbage = state.incomingGarbage;
    this.#messageQueue = state.messageQueue;
    this.keyQueue = state.keyQueue;
    this.#igeQueue = state.igeQueue;
    this.#releasedIGEs = new Set(
      state.releasedIGEIndexes.map((index) => this.#igeQueue[index])
    );
    this.#pendingIGEs = state.deferredIGEs;
    this.#target = state.target;
    this.serverTargets = state.serverTargets;
    this.enemies = state.enemies;
    this.canTarget = state.canTarget;
    this.#pauseIGEs = state.pauseIGEs;
    this.#forcePauseIGEs = state.forcePauseIGEs;
    const { timing } = state;
    this.startTime =
      timing.phase === "playing" ? this.#pausedAt - timing.elapsed : null;
    this.#countdownDeadline =
      timing.phase === "countdown" ? timing.startsAt : null;
    this.lastIGEFlush = this.#pausedAt - state.lastIGEFlushAgo;
    this.#kills = state.kills ?? 0;
    this.#end = state.end ?? null;
  }

  /** @internal */
  resume() {
    if (this.#over || this.#pausedAt === null) return;
    const pausedFor = performance.now() - this.#pausedAt;
    this.#pausedAt = null;
    this.lastIGEFlush += pausedFor;
    for (const { ige, remaining } of this.#pendingIGEs.splice(0)) {
      const source = this.#deferralSource(ige);
      if (source) this.#defer(ige, source.player, source.frame, remaining);
      else {
        this.#releasedIGEs.add(ige);
        this.#igeQueue.push(ige);
      }
    }
    if (this.startTime === null) {
      this.#scheduleCountdown();
      return;
    }
    this.startTime += pausedFor;
    if (this.#end) return;
    const nextFrame =
      this.startTime + ((this.engine.frame + 1) * 1000) / Game.fps;
    this.#timeout = setTimeout(
      this.#runTick,
      Math.max(0, nextFrame - performance.now())
    );
  }

  async #tickGame(): Promise<void> {
    if (this.#over || this.#end || this.#paused) return;
    const runAfter: GameTypes.Tick.Out["runAfter"] = [];
    let beforeInput: GameTypes.Tick.Out["beforeInput"];
    if (this.tick) {
      try {
        const snapshot = Self.unsafe__skipEngineMutationProtection
          ? null
          : this.engine.snapshot();
        this.#beforeTick = snapshot;

        const res = await this.tick({
          gameid: this.gameid,
          frame: this.engine.frame,
          events: this.#messageQueue.splice(0, this.#messageQueue.length),
          engine: this.engine!
        });

        // ensure the engine is in the same state as before tick is called
        // in case user mutates engine
        if (snapshot) this.engine.fromSnapshot(snapshot);

        const isValidObject = (obj: any) =>
          typeof obj === "object" && obj !== null;
        if (res.keys)
          this.keyQueue.push(
            ...res.keys.filter((k, idx) => {
              if (
                !isValidObject(k) ||
                !(k.type === "keydown" || k.type === "keyup") ||
                typeof k.frame !== "number" ||
                isNaN(k.frame) ||
                k.frame < this.engine.frame ||
                !isValidObject(k.data) ||
                !(
                  [
                    "moveLeft",
                    "moveRight",
                    "hardDrop",
                    "hold",
                    "softDrop",
                    "rotateCW",
                    "rotate180",
                    "rotateCCW",
                    "undo",
                    "redo",
                    "retry"
                  ] satisfies GameTypes.Tick.Keypress["data"]["key"][]
                ).includes(k.data.key) ||
                typeof k.data.subframe !== "number" ||
                isNaN(k.data.subframe) ||
                k.data.subframe < 0
              ) {
                Self.#logger.error(
                  `Invalid key event at index ${idx} passed on frame ${this.engine.frame}:\n${JSON.stringify(k, null, 2)}`
                );
                return false;
              }
              return true;
            })
          );
        beforeInput = res.beforeInput;
        if (res.runAfter)
          runAfter.push(
            ...res.runAfter.filter((ra, idx) => {
              if (typeof ra !== "function") {
                Self.#logger.warn(
                  `Invalid runAfter callback at index ${idx} passed on frame ${this.engine.frame}.`
                );
                return false;
              }
              return true;
            })
          );
      } catch (e) {
        if (this.#over || this.#end) return;
        throw e;
      } finally {
        this.#beforeTick = null;
      }
    }
    if (this.#over || this.#end) return;

    // ideally, iges get flushed here
    this.#flushIGEs();
    if (this.#incomingGarbage.length && typeof beforeInput === "function")
      beforeInput(this.#incomingGarbage);

    const keys: typeof this.keyQueue = [];

    for (let i = this.keyQueue.length - 1; i >= 0; i--) {
      const key = this.keyQueue[i];
      if (Math.floor(key.frame) === this.engine.frame) {
        keys.push(key);
        this.keyQueue.splice(i, 1);
      }
    }

    keys.splice(0, keys.length, ...keys.reverse());

    try {
      const incoming = this.#incomingGarbage.splice(0);
      const deaths: { topout: Topout; state: EngineSnapshot }[] = [];
      const onTopout = (topout: Topout) =>
        deaths.push({ topout, state: this.engine.snapshot() });

      const frame = this.engine.frame;
      this.engine.events.on("falling.topout", onTopout);
      const { garbage } = this.engine.tick([...incoming, ...keys]);
      this.engine.events.off("falling.topout", onTopout);

      if (
        deaths.length &&
        !this.options.stock &&
        !this.options.infinite_stock &&
        !this.options.zenith_duo
      ) {
        const [{ topout, state }] = deaths;
        this.#pipe(...keys.slice(0, topout.applied - incoming.length));
        this.#sendEnd(
          this.#createEnd(
            frame,
            state,
            this.options.topoutisclear ? "topout_clear" : topout.reason,
            topout
          )
        );
        return;
      }

      this.#messageQueue.push(
        ...garbage.received.map((g) => ({
          type: "garbage" as const,
          ...g
        }))
      );

      this.#pipe(...keys);

      const flushInterval =
        this.#timeToNextFrame() <= 0
          ? Self.#slowFlushInterval
          : this.#flushInterval;
      if (this.engine.frame - this.#lastFlushFrame >= flushInterval)
        this.#sendFrames(frame);

      const { fulloffset = 300, fullinterval = 300 } = this.options;
      const sinceOffset = this.engine.frame - fulloffset;
      if (sinceOffset === 0 || sinceOffset % fullinterval === 0)
        this.#pipe({
          frame: this.engine.frame,
          type: "full",
          data: getReplayState(
            this.engine.snapshot(),
            this.options,
            this.#replayInfo
          )
        });

      runAfter.forEach((f) => f());

      // flush at the time `keyQueue` is most likely to be empty (so that continuous playing doesn't cause an ige backup). Garbage might be a frame late.
      this.#flushIGEs();

      const target = this.#timeToNextFrame();

      if (target <= -2000 && !this.#slowTickWarning) {
        Self.#logger.warn(
          `Triangle.js is lagging behind by more than 2 seconds! Your \`tick\` function is likely taking too long to execute.`
        );
        this.#slowTickWarning = true;
      }

      if (target < -Self.#maxCatchUp)
        this.startTime! -= target + Self.#maxCatchUp;

      if (this.#paused) return;
      if (target <= 0) {
        this.#immediate = setImmediate(this.#runTick);
        return;
      }

      this.#timeout = setTimeout(this.#runTick, Math.max(0, target));
    } catch (e) {
      console.error(e);
      throw e;
    }
  }

  #pipe(...frames: GameTypes.Replay.Frame[]) {
    this.#frameQueue.push(...frames);
  }

  #handleIGE(data: Events.in.Game["game.replay.ige"]) {
    this.#igeQueue.push(...data.iges);
    this.#flushIGEs();
  }

  #flushIGEs() {
    if (this.#over || this.#paused) return;
    if (
      this.igesPaused &&
      this.lastIGEFlush + Self.maxIGETimeout > performance.now()
    )
      return;
    this.#igeQueue
      .splice(0, this.#igeQueue.length)
      .forEach((ige) => this.#__internal_handleIGE(ige));
    this.lastIGEFlush = performance.now();
  }

  /** @internal */
  _setPlayerLookup(findPlayer: (gameid: number) => Player | undefined) {
    this.#findPlayer = findPlayer;
  }

  #deferralSource(ige: GameTypes.IGE) {
    if (!Self.deferSpectatedIGEs) return null;
    if (!Self.#deferrableIGEs.has(ige.type)) return null;

    const { gameid, frame } = ige.data as { gameid?: number; frame?: number };
    if (gameid == null || frame == null) return null;

    const player = this.#findPlayer(gameid);
    if (!player?.scoped || player.engine.frame >= frame) return null;

    const gap = this.engine.frame - player.engine.frame;
    if (!gap || gap > Self.#maxDeferFrameGap) return null;

    return { player, frame };
  }

  #defer(
    ige: GameTypes.IGE,
    player: Player,
    frame: number,
    remaining = Self.#maxDeferTime
  ) {
    const wait = player.awaitFrame(frame);
    const cancel = () => {
      if (!this.#deferredIGEs.delete(cancel)) return false;
      clearTimeout(timeout);
      wait.cancel();
      return true;
    };
    const release = () => {
      if (!cancel() || this.#over) return;

      this.#releasedIGEs.add(ige);
      this.#igeQueue.push(ige);
      this.#flushIGEs();
    };
    const timeout = setTimeout(release, remaining);

    this.#deferredIGEs.set(cancel, {
      ige,
      deadline: performance.now() + remaining
    });
    wait.promise.then(release);
  }

  #__internal_handleIGE(ige: GameTypes.IGE) {
    if (!this.#releasedIGEs.delete(ige)) {
      const source = this.#deferralSource(ige);
      if (source) return this.#defer(ige, source.player, source.frame);
    }

    const frame: GameTypes.Replay.Frame = {
      frame: this.engine.frame,
      type: "ige",
      data: ige
    };

    this.#pipe(frame);
    this.#incomingGarbage.push({ ...frame });

    if (ige.type === "interaction_confirm") {
      if (ige.data.type === "targeted") {
        // TODO: implement
      }
    } else if (ige.type === "target") {
      this.serverTargets = ige.data.targets;
    } else if (ige.type === "allow_targeting") {
      this.canTarget = ige.data.value;
    } else if (ige.type === "kev" && ige.data.killer.gameid === this.gameid) {
      this.#kills++;
    }
  }

  /** Pauses accepting IGEs (garbage events) when the `keyQueue` has items, when `pauseIGEs` is set to true. */
  get pauseIGEs() {
    return this.#pauseIGEs;
  }

  set pauseIGEs(value: boolean) {
    this.#pauseIGEs = value;
    this.#flushIGEs();
  }

  /** Force stops the processing of all IGEs (garbage, etc). If left `true` for too long (~30s), IGEs will be automatically flushed to avoid a forced disconnect. Use sparingly. */
  get forcePauseIGEs() {
    return this.#forcePauseIGEs;
  }

  set forcePauseIGEs(value: boolean) {
    this.#forcePauseIGEs = value;
    this.#flushIGEs();
  }

  /** Whether or not the `Game` is currently allowed to process IGEs. */
  get igesPaused() {
    return (
      this.#forcePauseIGEs || (this.#pauseIGEs && this.keyQueue.length > 0)
    );
  }

  /**
   * The current targeting strategy. Setting a targeting strategy throws error if targeting is not allowed.
   */
  get target() {
    return this.#target;
  }

  set target(t: GameTypes.Target) {
    if (!this.canTarget) throw new Error("Targeting not allowed.");
    const frame = this.engine.frame;
    if (t.strategy === "manual") {
      this.#pipe({
        frame,
        type: "manual_target",
        data: t.target
      });
    } else {
      this.#pipe({
        frame,
        type: "strategy",
        data: strategies[t.strategy]
      });
    }

    this.#target = t;
  }
}
