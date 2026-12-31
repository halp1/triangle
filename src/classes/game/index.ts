import {
  BoardConnections,
  deepCopy,
  Engine,
  Mino,
  type EngineInitializeParams,
  type EngineSnapshot,
  type IncomingGarbage,
  type IncreasableValue,
  type IncreaseTrackerSnapshot,
  type Rotation,
  type Tile,
  tetrominoes
} from "../../engine";
import { constants } from "../../engine/constants";
import { Logger } from "../../utils";
import { Client } from "../client";

import { Player, type SpectatingStrategy } from "./player";
import { Self } from "./self";

import type { Game as GameTypes } from "../../types";

import type { GameSnapshot } from "./types";

export const moveElementToFirst = <T>(arr: T[], n: number) => [
  arr[n],
  ...arr.slice(0, n),
  ...arr.slice(n + 1)
];

export class Game {
  static #logger = new Logger("Triangle.js");

  #client: Client;
  #strategy: SpectatingStrategy;
  #spectatingTimeout: NodeJS.Timeout | null = null;
  #spectateWarningCounter = 0;

  /** Data on all players in game, including the client. Note that the client's engine data is only the data acknowledged by the server, not the most recent gameplay information. */
  players: Player[] = [];

  /** The raw game config for all players, (possibly) including the client's own game config */
  rawPlayers: GameTypes.Ready["players"];

  /** The client's own game handler */
  self?: Self;

  get opponents() {
    return this.players.filter((p) => p.userid !== this.#client.user.id);
  }

  /** The Frames Per Second of the TETR.IO engine */
  static fps = 60;

  /** @hideconstructor */
  constructor(
    client: Client,
    players: GameTypes.Ready["players"],
    restored?: GameSnapshot
  ) {
    this.#client = client;
    this.#strategy = this.#client.spectatingStrategy;

    const self = players.find((p) => p.userid === client.user.id);

    if (self && (!restored || restored.self)) {
      this.self = new Self(client, players);
    }
    this.rawPlayers = players;

    this.#init(restored);
    if (restored) {
      this.players.forEach((player, index) =>
        player.restore(restored.players[index])
      );
      if (restored.self) this.self?.restore(restored.self);
    } else {
      this.#startSpectating();
    }
  }

  /**
   * @internal
   * Kill the game. This is called automatically by the Room class when a game ends/is aborted, you don't need to use this.
   */
  destroy(): undefined {
    this.self?.destroy();

    this.players.forEach((player) => player.destroy());

    this.#pauseSpectating();

    delete this.#client.game;
  }

  #init(restored?: GameSnapshot) {
    this.#client.ribbon.fasterPing = !!this.self && !restored?.self?.end;

    this.self?.init(restored?.self?.timing.phase);

    this.#client.ribbon.emitter.setMaxListeners(
      ["game.replay", "game.replay.state", "game.replay.end"],
      this.rawPlayers.length + 10
    );

    this.players = this.rawPlayers.map(
      (p) => new Player(this.#client, this.#strategy, p, this.rawPlayers)
    );
    this.self?._setPlayerLookup((gameid) =>
      this.players.find((p) => p.gameid === gameid)
    );
  }

  #startSpectating() {
    this.#spectatingTimeout = setTimeout(
      this.#tick.bind(this),
      1000 / Game.fps
    );
  }

  #pauseSpectating() {
    if (this.#spectatingTimeout) clearTimeout(this.#spectatingTimeout);
    this.#spectatingTimeout = null;
  }

  /**
   * Stops gameplay and spectating ticks, waiting for any tick in progress to finish.
   * Call this before `client.snapshot()`.
   */
  async pause() {
    await this.self?.pause();
    this.#pauseSpectating();
  }

  /** @internal */
  snapshot(): GameSnapshot {
    return {
      rawPlayers: structuredClone(this.rawPlayers),
      players: this.players.map((player) => player.snapshot()),
      self: this.self?.snapshot() ?? null
    };
  }

  /** @internal */
  static fromSnapshot(client: Client, snapshot: GameSnapshot) {
    return new Game(client, structuredClone(snapshot.rawPlayers), snapshot);
  }

  /** @internal */
  resume() {
    if (this.#client.game !== this || this.#spectatingTimeout) return;
    this.#startSpectating();
    this.self?.resume();
  }

  #tick() {
    const tickStart = performance.now();

    this.players.forEach((p) => p._tick());

    if (performance.now() - tickStart > 1000 / Game.fps - 1) {
      if (this.#spectateWarningCounter++ === 5) {
        Game.#logger.warn(
          "Spectating is falling behind! You are spectating too many players. Consider reducing the number of players you are spectating to improve performance."
        );
      }
    } else {
      this.#spectateWarningCounter = 0;
    }

    this.#spectatingTimeout = setTimeout(
      this.#tick.bind(this),
      Math.max(0, 1000 / Game.fps - (performance.now() - tickStart))
    );
  }

  #spectate(player: Game["players"][number] | number) {
    return (
      (typeof player === "number"
        ? this.players.find((p) => p.gameid === player)
        : player
      )?.spectate() ?? Promise.reject("invalid target:")
    );
  }

  #unspectate(player: Game["players"][number] | number) {
    const target =
      typeof player === "number"
        ? this.players.find((p) => p.gameid === player)
        : player;
    return target ? (target.unspectate(), true) : false;
  }

  /**
   * Spectate one or more players by their game ID or user ID, or spectate all players in the game.
   * The order of {@link PromiseSettledResult}s is guaranteed to match the order of the `players` property of the `Game`.
   * @param gameid - An array of game IDs to spectate.
   * @example
   * ```ts
   * // Spectate a player by game ID
   * client.game!.spectate([12344]);
   * ```
   */
  spectate(gameid: number[]): Promise<PromiseSettledResult<void>[]>;
  /**
   * Spectate one or more players by their game ID or user ID, or spectate all players in the game.
	 * The order of {@link PromiseSettledResult}s is guaranteed to match the order of the input array.
   * @param targets - The string "all" to spectate all players.

   * @example
   * ```ts
   * // Spectate all players in the game
   * client.game!.spectate("all");
   * ```
   */
  spectate(targets: "all"): Promise<PromiseSettledResult<void>[]>;
  /**
   * Spectate one or more players by their game ID or user ID, or spectate all players in the game.
   * The order of {@link PromiseSettledResult}s is guaranteed to match the order of the input array.
   * @param userid - An array of user IDs to spectate.
   * @example
   * ```ts
   * // Spectate a player by user ID
   * client.game!.spectate(["646f633d276f42a80ba44304"]);
   * ```
   */
  // eslint-disable-next-line @typescript-eslint/no-wrapper-object-types
  spectate(userid: String[]): Promise<PromiseSettledResult<void>[]>;
  // eslint-disable-next-line @typescript-eslint/no-wrapper-object-types
  spectate(targets: number[] | "all" | String[]) {
    let players: (Player | number)[] = [];
    if (targets === "all") {
      players = this.players;
    } else if (Array.isArray(targets)) {
      if (targets.length === 0) return;
      if (typeof targets[0] === "string") {
        const useridTargets = targets as string[];
        players = useridTargets.map(
          (uid) => this.players.find((p) => p.userid === uid) ?? -1
        );
      } else {
        const gameidTargets = targets as number[];
        players = gameidTargets.map(
          (gid) => this.players.find((p) => p.gameid === gid) ?? -1
        );
      }
    } else {
      return Promise.reject(
        'Invalid spectate targets: must be "all" | number[] | string[]'
      );
    }

    return Promise.allSettled(players.map((p) => this.#spectate(p)));
  }

  /**
   * Stop spectating one or more players by their game ID or user ID, or stop spectating all players in the game.
   * @param gameid - An array of game IDs to stop spectating.
   * @returns {boolean[]} An array representing whether or not each unspectate was successful
   * @example
   * ```ts
   * // Stop spectating a player by game ID
   * client.game!.unspectate([1234]);
   * ```
   */
  unspectate(gameid: number[]): boolean[];
  /**
   * Stop spectating one or more players by their game ID or user ID, or stop spectating all players in the game.
   * @param userid - The string "all" to stop spectating all players.
   * @returns {boolean[]} An array representing whether or not each unspectate was successful
   * @example
   * ```ts
   * // Stop spectating all players in the game
   * client.game!.unspectate("all");
   * ```
   */
  unspectate(userid: "all"): boolean[];
  /**
   * Stop spectating one or more players by their game ID or user ID, or stop spectating all players in the game.
   * @param userid - An array of user IDs to stop spectating.
   * @returns {boolean[]} An array representing whether or not each unspectate was successful
   * @example
   * ```ts
   * // Stop spectating a player by user ID
   * client.game!.unspectate(["646f633d276f42a80ba44304"]);
   * ```
   */
  // eslint-disable-next-line @typescript-eslint/no-wrapper-object-types
  unspectate(userid: String[]): boolean[];
  // eslint-disable-next-line @typescript-eslint/no-wrapper-object-types
  unspectate(targets: number[] | "all" | String[]) {
    let players: (Player | null)[] = [];
    if (targets === "all") {
      players = this.players;
    } else if (Array.isArray(targets)) {
      if (targets.length === 0) return;
      if (typeof targets[0] === "string") {
        const useridTargets = targets as string[];
        players = useridTargets.map(
          (uid) => this.players.find((p) => p.userid === uid) ?? null
        );
      } else {
        const gameidTargets = targets as number[];
        players = gameidTargets.map(
          (gid) => this.players.find((p) => p.gameid === gid) ?? null
        );
      }
    } else {
      throw new Error(
        'Invalid spectate targets: must be "all" | number[] | string[]'
      );
    }

    return players.map((p) => (p ? this.#unspectate(p) : false));
  }

  /** @internal */
  set _strategy(strategy: SpectatingStrategy) {
    this.#strategy = strategy;
    this.players.forEach((p) => (p._strategy = strategy));
  }

  /** @internal */
  get _strategy() {
    return this.#strategy;
  }

  /**
   * @internal
   */
  static createEngine(
    options: GameTypes.ReadyOptions,
    gameid: number,
    players: GameTypes.Ready["players"]
  ): Engine {
    return new Engine({
      multiplayer: {
        opponents: players.map((o) => o.gameid).filter((id) => id !== gameid),
        passthrough: options.passthrough
      },
      board: {
        width: options.boardwidth,
        height: options.boardheight,
        buffer: 20 // there is always a buffer of 20 over the visible board
      },
      kickTable: options.kickset as any,
      options: {
        comboTable: options.combotable as any,
        garbageBlocking: options.garbageblocking as any,
        clutch: options.clutch,
        garbageTargetBonus: options.garbagetargetbonus,
        spinBonuses: options.spinbonuses,
        stock: options.stock
      },
      queue: {
        minLength: 31,
        seed: options.seed,
        type: options.bagtype as any
      },

      garbage: {
        cap: {
          absolute: options.garbageabsolutecap,
          increase: options.garbagecapincrease,
          max: options.garbagecapmax,
          value: options.garbagecap,
          marginTime: options.garbagecapmargin
        },
        multiplier: {
          value: options.garbagemultiplier,
          increase: options.garbageincrease,
          marginTime: options.garbagemargin
        },
        boardWidth: options.boardwidth,
        garbage: {
          speed: options.garbagespeed,
          holeSize: options.garbageholesize
        },
        messiness: {
          change: options.messiness_change,
          nosame: options.messiness_nosame,
          timeout: options.messiness_timeout,
          within: options.messiness_inner,
          center: options.messiness_center ?? false
        },

        bombs: options.usebombs,

        seed: options.seed,
        rounding: options.roundmode,
        openerPhase: options.openerphase,
        specialBonus: options.garbagespecialbonus
      },
      pc: options.allclears
        ? {
            garbage: options.allclear_garbage,
            b2b: options.allclear_b2b,
            sends: options.allclear_b2b_sends,
            dupes: options.allclear_b2b_dupes
          }
        : false,
      b2b: {
        chaining: options.b2bchaining,
        charging: options.b2bcharging
          ? { at: options.b2bcharge_at, base: options.b2bcharge_base }
          : false
      },
      gravity: {
        value: options.g,
        increase: options.gincrease,
        marginTime: options.gmargin
      },
      misc: {
        movement: {
          infinite: options.infinite_movement,
          lockResets: options.lockresets,
          lockTime: options.locktime,
          may20G: options.gravitymay20g ?? false
        },
        allowed: {
          spin180: options.allow180,
          hardDrop: options.allow_harddrop,
          hold: options.display_hold,
          undo: options.can_undo,
          retry: options.can_retry
        },
        infiniteHold: options.infinite_hold,
        stride: options.stride,
        username: options.username,
        date: new Date()
      },
      handling: options.handling
    });
  }

  /**
   * @internal
   */
  static snapshotFromState(
    frame: number,
    config: EngineInitializeParams,
    state: GameTypes.State,
    undoRedoState = false
  ): EngineSnapshot {
    const queue = {
      bag: {
        extra: state.bagex,
        id: state.bagid,
        lastGenerated: state.lastGenerated,
        rng: state.rng
      },
      value: [...(state.bag || [])]
    };

    state.falling ??= {
      type: Mino.I,
      x: 0,
      y: 0,
      r: 0,
      hy: 0,
      irs: 0,
      kick: 0,
      keys: 0,
      flags: 0,
      safelock: 0,
      locking: 0,
      lockresets: 0,
      rotresets: 0,
      skip: []
    };

    const trackerSnapshot = (
      initial: IncreasableValue
    ): IncreaseTrackerSnapshot => ({
      value:
        initial.value +
        (Math.max(0, frame - Math.max(0, Math.floor(initial.marginTime))) *
          initial.increase) /
          60,
      frame
    });

    return {
      __meta: {
        isUndoRedo: undoRedoState
      },
      dynamic: {
        gravity: trackerSnapshot(config.gravity),
        garbageMultiplier: trackerSnapshot(config.garbage.multiplier),
        garbageCap: trackerSnapshot(config.garbage.cap)
      },
      // TODO: actual connected board
      board:
        state.board?.toReversed().map((row) =>
          row.map(
            (square): Tile =>
              square
                ? {
                    mino: square,
                    connections:
                      BoardConnections.TOP |
                      BoardConnections.RIGHT |
                      BoardConnections.BOTTOM |
                      BoardConnections.LEFT
                  }
                : null
          )
        ) ??
        Array.from({ length: config.board.height }, () =>
          Array.from({ length: config.board.width }, () => null)
        ),
      falling: {
        aox: 0,
        aoy: 0,
        fallingRotations: 0,
        totalRotations: state.totalRotations,
        highestY: config.board.height + 20 - state.falling.hy,
        irs: state.falling.irs,
        ihs: false,
        keys: state.falling.keys,
        // TETR.IO measures x from the piece's rotation center, the engine from its matrix corner
        location: [
          state.falling.x -
            (tetrominoes[state.falling.type.toLowerCase()]?.matrix.dx ?? 0),
          config.board.height + 20 - state.falling.y
        ],
        locking: state.falling.locking,
        lockResets: state.falling.lockresets,
        rotation: state.falling.r as Rotation,
        rotResets: state.falling.rotresets,
        safeLock: state.falling.safelock,
        symbol: state.falling.type
      },
      frame,
      garbage: {
        hasChangedColumn: state.haschangedcolumn,
        lastColumn: state.lastcolumn,
        lastReceivedCount: state.lastreceivedcount,
        lastTankTime: state.lasttanktime,
        queue: state.impendingdamage.map(
          (g): IncomingGarbage => ({
            amount: g.amt,
            cid: g.cid!,
            gameid: g.gameid!,
            size: g.size,
            confirmed: !!state.waitingframes.find(
              (wf) => wf.type === "incoming-attack-hit" && wf.data === g.id
            ),
            frame:
              state.waitingframes.find(
                (wf) => wf.type === "incoming-attack-hit" && wf.data === g.id
              )?.target ?? Infinity - config.garbage.garbage.speed
          })
        ),
        seed: state.rngex,
        sent: state.stats.garbage.sent
      },
      glock: state.glock,
      hold: state.hold,
      holdLocked: state.holdlocked,
      ige: {
        iid: state.interactionid,
        players: Object.fromEntries(
          [
            ...new Set([
              ...Object.keys(state.garbageacknowledgements.incoming),
              ...Object.keys(state.garbageacknowledgements.outgoing)
            ])
          ]
            .map((p) => parseInt(p))
            .map((p) => [
              p,
              {
                incoming: state.garbageacknowledgements.incoming[p] ?? 0,
                outgoing:
                  state.garbageacknowledgements.outgoing[p]?.map((o) => ({
                    iid: o.iid,
                    amount: o.amt
                  })) ?? []
              }
            ])
        )
      },
      input: {
        lShift: state.lShift,
        rShift: state.rShift,
        firstInputTime: state.firstInputTime,
        keys: {
          hold: state.inputHold,
          rotate180: state.inputRotate180,
          rotateCCW: state.inputRotateCCW,
          rotateCW: state.inputRotateCW,
          softDrop: state.inputSoftdrop
        },
        lastPieceTime: state.lastpiecetime,
        lastShift: state.lastshift,
        time: state.time
      },
      lastSpin:
        state.falling.flags & constants.flags.ROTATION_SPIN
          ? "normal"
          : !(
                ~state.falling.flags &
                (constants.flags.ROTATION_SPIN | constants.flags.ROTATION_MINI)
              )
            ? "mini"
            : "none",
      lastWasClear: state.lastwasclear,
      resCache: {
        pieces: 0,
        garbage: {
          sent: [],
          received: []
        },
        keys: [],
        lastLock: 0
      },
      spike: {
        count: state.spike.count,
        timer: state.spike.timer
      },
      state: state.falling.flags,
      stats: {
        garbage: {
          sent: state.stats.garbage.sent,
          attack: state.stats.garbage.attack,
          cleared: state.stats.garbage.cleared,
          receive: state.stats.garbage.received
        },
        // TETR.IO counts these from 0, the engine from -1
        b2b: state.stats.btb - 1,
        combo: state.stats.combo - 1,
        lines: state.stats.lines,
        pieces: state.stats.piecesplaced
      },
      replayStats: {
        inputs: state.stats.inputs,
        holds: state.stats.holds,
        score: state.stats.score,
        topcombo: state.stats.topcombo,
        combopower: state.stats.combopower,
        topbtb: state.stats.topbtb,
        btbpower: state.stats.btbpower,
        tspins: state.stats.tspins,
        clears: state.stats.clears,
        garbage: {
          sent_nomult: state.stats.garbage.sent_nomult,
          maxspike: state.stats.garbage.maxspike,
          maxspike_nomult: state.stats.garbage.maxspike_nomult,
          received: state.stats.garbage.received
        },
        finesse: state.stats.finesse,
        spikeNoMult: state.spike.count_nomult,
        kick: state.falling.kick,
        attacker: state.killer.gameid
      },
      stock: state.stock,
      subframe: state.subframe,
      targets: state.targets,
      queue,
      _queue: deepCopy(queue),
      practice: {
        ...(state.otherstates
          ? {
              undo: state.otherstates.undo.map((s) =>
                Game.snapshotFromState(frame, config, s, true)
              ),
              redo: state.otherstates.redo.map((s) =>
                Game.snapshotFromState(frame, config, s, true)
              ),
              lastPiece: state.otherstates.lastpiece
                ? Game.snapshotFromState(
                    frame,
                    config,
                    state.otherstates.lastpiece,
                    true
                  )
                : null
            }
          : {
              undo: [],
              redo: [],
              lastPiece: null
            }),
        retry: state.retry,
        retryIter: state.retryiter
      },
      time: {
        frameOffset: state.time.frameoffset
      }
    };
  }
}

export * from "./types";
export * from "./self";
export * from "./player";
