import {
  type Engine,
  type EngineSnapshot,
  Mino,
  Queue,
  type Topout,
  createReplayStats,
  tetrominoes
} from "../../engine";
import { constants } from "../../engine/constants";

import type { Game } from "../../types";

import type { LiveEngineSnapshot } from "./types";

/** When TETR.IO's workshop crafting event ends (2027-01-02T19:00:00Z) */
const EVENT_END = 1798916400000;

/** Stats that only exist while an event is running */
export const getEventStats = () =>
  Date.now() < EVENT_END ? { toys_built: 0 } : {};

/** Stats from leveling and Quick Play, which the engine does not simulate */
const getFixedStats = () => ({
  level_lines: 0,
  level_lines_needed: 1,
  level: 1,
  zenlevel: 1,
  zenprogress: 0,
  zenith: {
    altitude: 0,
    rank: 1,
    peakrank: 1,
    avgrankpts: 0,
    floor: 0,
    targetingfactor: 3,
    targetinggrace: 0,
    totalbonus: 0,
    revives: 0,
    revivesTotal: 0,
    revivesMaxOfBoth: 0,
    speedrun: false,
    speedrun_seen: false,
    splits: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    ...getEventStats()
  }
});

export const getFullFrame = (
  options: Game.ReadyOptions
): Game.Replay.Frames.Full & { frame: number } => ({
  type: "full",
  frame: 0,
  data: {
    game: {
      board: Array.from({ length: options.boardheight + 20 }, () =>
        Array.from({ length: options.boardwidth }, () => null)
      ),
      bag: new Queue({
        type: options.bagtype,
        minLength: 7,
        seed: options.seed
      }).raw(),
      hold: {
        piece: null,
        locked: false
      },
      g: options.g,
      controlling: {
        lShift: {
          held: false,
          arr: 0,
          das: 0,
          dir: -1
        },
        rShift: {
          held: false,
          arr: 0,
          das: 0,
          dir: 1
        },
        lastshift: -1,
        inputSoftdrop: false
      },
      falling: {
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
      },
      handling: options.handling,
      playing: true
    },
    stats: {
      ...getFixedStats(),
      lines: 0,
      inputs: 0,
      holds: 0,
      score: 0,
      combo: 0,
      topcombo: 0,
      combopower: 0,
      btb: 0,
      topbtb: 0,
      btbpower: 0,
      tspins: 0,
      piecesplaced: 0,
      clears: {
        singles: 0,
        doubles: 0,
        triples: 0,
        quads: 0,
        pentas: 0,
        realtspins: 0,
        minitspins: 0,
        minitspinsingles: 0,
        tspinsingles: 0,
        minitspindoubles: 0,
        tspindoubles: 0,
        minitspintriples: 0,
        tspintriples: 0,
        minitspinquads: 0,
        tspinquads: 0,
        tspinpentas: 0,
        allclear: 0
      },
      garbage: {
        sent: 0,
        sent_nomult: 0,
        maxspike: 0,
        maxspike_nomult: 0,
        received: 0,
        attack: 0,
        cleared: 0
      },
      kills: 0,
      finesse: {
        combo: 0,
        faults: 0,
        perfectpieces: 0
      }
    },
    diyusi: 0
  }
});

/** TETR.IO's ids for targeting strategies */
export const strategies = {
  even: 0,
  elims: 1,
  random: 2,
  payback: 3,
  manual: 4
} as const;

/** Converts live engine state to what TETR.IO sends in `full` frames */
export const getReplayState = (
  state: EngineSnapshot,
  options: Game.ReadyOptions,
  { kills, strategy }: { kills: number; strategy: number }
): Game.Replay.Frames.Full["data"] => {
  const replayStats = state.replayStats ?? createReplayStats();
  const { falling, input, stats } = state;
  const height = state.board.length;

  return {
    game: {
      board: state.board
        .toReversed()
        .map((row) => row.map((tile) => tile?.mino ?? null)),
      bag: state._queue.value,
      hold: { piece: state.hold, locked: state.holdLocked },
      g: state.dynamic.gravity.value,
      controlling: {
        lShift: input.lShift,
        rShift: input.rShift,
        lastshift: input.lastShift as 1 | -1,
        inputSoftdrop: input.keys.softDrop
      },
      falling: {
        type: falling.symbol,
        // TETR.IO measures x from the piece's rotation center, and y from the top
        x:
          falling.location[0] +
          (tetrominoes[falling.symbol.toLowerCase()]?.matrix.dx ?? 0),
        y: Math.round(1e6 * (height - falling.location[1])) / 1e6,
        r: falling.rotation,
        hy: height - falling.highestY,
        irs: falling.irs,
        kick: replayStats.kick,
        keys: falling.keys,
        flags: state.state,
        safelock: falling.safeLock,
        locking: falling.locking,
        lockresets: falling.lockResets,
        rotresets: falling.rotResets,
        skip: []
      },
      handling: options.handling,
      playing: true
    },
    stats: {
      ...getFixedStats(),
      lines: stats.lines,
      inputs: replayStats.inputs,
      holds: replayStats.holds,
      score: replayStats.score,
      combo: stats.combo + 1,
      topcombo: replayStats.topcombo,
      combopower: replayStats.combopower,
      btb: stats.b2b + 1,
      topbtb: replayStats.topbtb,
      btbpower: replayStats.btbpower,
      tspins: replayStats.tspins,
      piecesplaced: stats.pieces,
      clears: replayStats.clears,
      garbage: {
        ...replayStats.garbage,
        sent: stats.garbage.sent,
        attack: stats.garbage.attack,
        cleared: stats.garbage.cleared
      },
      kills,
      finesse: replayStats.finesse
    },
    diyusi: strategy
  };
};

type OptionalKeys<T> = {
  [K in keyof T]-?: undefined extends T[K] ? K : never;
}[keyof T];

/** TETR.IO's defaults for the options that servers leave out */
const defaultOptions: Required<
  Pick<
    Game.ReadyOptions,
    Exclude<OptionalKeys<Game.ReadyOptions>, "gameid" | "zenith_invisible">
  >
> = {
  gravitymay20g: true,
  shielded: 0,
  score: 0,
  garbagefavor: 0,
  receivemultiplier: 1,
  garbageattackcap: 0,
  garbagearebump: 12,
  messiness_center: false,
  no_szo: false,
  cancelmultiplier: 1,
  invisible: false,
  master_invisible: false,
  void_holes: 0,
  void_holes_hungryness: 12,
  tutorial: false,
  boardbuffer: 20,
  infinite_stock: false,
  inverted: false,
  no_mission_sound: false,
  objective_count: 0,
  objective_time: 0,
  objective_result: "",
  pro: false,
  pro_alert: false,
  pro_retry: false,
  absolute_lines: false,
  display_zen: false,
  display_replay: false,
  levels: false,
  masterlevels: false,
  startinglevel: 1,
  levelspeed: 1,
  levelstatic: false,
  levelstaticspeed: 10,
  levelgbase: 0.8,
  levelgspeed: 0.007,
  minoskin: {
    z: "tetrio",
    l: "tetrio",
    o: "tetrio",
    s: "tetrio",
    i: "tetrio",
    j: "tetrio",
    t: "tetrio",
    other: "tetrio",
    ghost: "tetrio"
  },
  boardskin: "generic",
  noreplay: false,
  nosound: false,
  survivalmode: "none",
  survival_messiness: 0,
  survival_layer_amt: 10,
  survival_layer_non: false,
  survival_layer_min: 0,
  survival_timer_itv: 1,
  survival_cap: 0,
  usezenconfig: false,
  zenlevels: false,
  zenlevel: 1,
  zenprogress: 0,
  nosiren: false,
  anchorseed: false,
  latencymode: "medium",
  fromretry: false,
  topoutisclear: false,
  zenith: false,
  zenith_expert: false,
  zenith_doublehole: false,
  zenith_volatile: false,
  zenith_gravity: false,
  zenith_messy: false,
  zenith_allspin: false,
  zenith_duo: false,
  zenith_mods: [],
  zenith_ally: [],
  zenith_allyexpert: false,
  zenith_isshadowedside: false,
  zenith_elf: false,
  TEMP_zenith_rng: false,
  TEMP_zenith_grace: ""
};

/** Builds the data of the `end` frame that TETR.IO clients finish a game with */
export const getEndData = (
  state: EngineSnapshot,
  options: Game.ReadyOptions,
  {
    gameid,
    reason,
    topout,
    ...player
  }: {
    gameid: number;
    reason: Game.GameOverReason;
    topout?: Topout;
    kills: number;
    strategy: number;
  }
) => {
  const { game, stats, diyusi } = getReplayState(state, options, player);
  const attacker = state.replayStats?.attacker ?? 0;
  const { attack, cleared } = stats.garbage;

  return {
    successful: false,
    gameoverreason: reason,
    options: {
      ...defaultOptions,
      ...options,
      gameid,
      garbagemultiplier: state.dynamic.garbageMultiplier.value,
      garbagecap: state.dynamic.garbageCap.value
    },
    killer: { gameid: attacker, type: "sizzle" as const, username: null },
    aggregatestats: {
      apm: attack / (state.frame / 3600 || 1),
      pps: stats.piecesplaced / (state.frame / 60 || 1),
      vsscore:
        (((attack + cleared) / Math.max(1, stats.piecesplaced)) *
          stats.piecesplaced *
          100) /
        Math.max(1, state.frame / 60)
    },
    game: {
      ...game,
      hold: topout ? { piece: topout.hold, locked: false } : game.hold,
      falling: {
        ...game.falling,
        irs: topout?.irs ?? game.falling.irs,
        flags:
          (topout?.flags ?? game.falling.flags) | constants.flags.STATE_SLEEP
      },
      playing: false
    },
    stats: {
      ...stats,
      finaltime: ((state.frame + state.subframe) * 1000) / 60
    },
    diyusi
  };
};

/** round frame */
export const rf = (frame: number) => Math.round(frame * 10) / 10;
/** split frame */
export const sf = (frame: number) => [
  Math.floor(frame),
  Math.round((frame % 1) * 10) / 10
];

export function captureLiveEngine(engine: Engine): LiveEngineSnapshot {
  return {
    state: engine.snapshot(),
    handling: engine.handling,
    b2b: engine.b2b,
    gameOptions: engine.gameOptions,
    garbageOptions: engine.garbageQueue.options,
    misc: { ...engine.misc, date: engine.misc.date?.getTime() },
    pc: engine.pc
  };
}

export function restoreLiveEngine(
  engine: Engine,
  snapshot: LiveEngineSnapshot
) {
  engine.fromSnapshot(snapshot.state);
  engine.handling = snapshot.handling;
  engine.b2b = snapshot.b2b;
  engine.gameOptions = snapshot.gameOptions;
  engine.garbageQueue.options = snapshot.garbageOptions;
  engine.misc = {
    ...snapshot.misc,
    date:
      snapshot.misc.date === undefined
        ? undefined
        : new Date(snapshot.misc.date)
  };
  engine.pc = snapshot.pc;
}
