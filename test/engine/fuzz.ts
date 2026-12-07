import { Engine, Mino, Queue, legal } from "../../src/engine";

import type {
  BagType,
  EngineInitializeParams,
  KickTable,
  LockRes
} from "../../src/engine";
import type { Game } from "../../src/types";

export type Rand = () => number;

export const mulberry32 = (seed: number): Rand => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const int = (r: Rand, min: number, max: number) =>
  min + Math.floor(r() * (max - min + 1));
const pick = <T>(r: Rand, items: readonly T[]): T =>
  items[Math.floor(r() * items.length)];
const chance = (r: Rand, p: number) => r() < p;

export const OPPONENT = 2;

export type FuzzEvent =
  | {
      frame: number;
      kind: "key";
      type: "keydown" | "keyup";
      key: Game.Key;
      subframe: number;
      hoisted?: boolean;
    }
  | {
      frame: number;
      kind: "garbage";
      iid: number;
      ackiid: number;
      amt: number;
      size: number;
    }
  | { frame: number; kind: "confirm"; iid: number }
  | { frame: number; kind: "target"; targets: number[] };

export type ApiStep =
  | { kind: "press"; key: Game.Key | "dasLeft" | "dasRight" }
  | { kind: "tick" }
  | { kind: "garbage"; amount: number; size: number; frame: number };

export interface FuzzCase {
  seed: number;
  config: EngineInitializeParams;
  events: FuzzEvent[];
  frames: number;
  snapshotAt: number;
  /** when present the engine is driven through its public methods instead */
  api?: ApiStep[];
}

const kickTables: KickTable[] = [
  "SRS",
  "SRS+",
  "SRS-X",
  "TETRA-X",
  "NRS",
  "ARS",
  "ASC",
  "none"
];
const bagTypes: BagType[] = [
  "7-bag",
  "14-bag",
  "classic",
  "pairs",
  "total mayhem",
  "7+1-bag",
  "7+2-bag",
  "7+x-bag"
];
const spinBonuses: Game.SpinBonuses[] = [
  "T-spins",
  "T-spins+",
  "all",
  "all+",
  "all-mini",
  "all-mini+",
  "mini-only",
  "handheld",
  "stupid",
  "none"
];

export interface CaseOptions {
  /** practice rules with frequent undo, redo, retry, hold and garbage */
  undo?: boolean;
}

export const randomConfig = (
  r: Rand,
  opts: CaseOptions = {}
): EngineInitializeParams => {
  // most cases use the TETRA LEAGUE ruleset that the replay suite covers
  const league = chance(r, 0.4);
  const seed = int(r, 1, 2147483646);
  const width = league ? 10 : pick(r, [10, 10, 10, 4, 6, 8, 12]);
  const height = league ? 20 : pick(r, [20, 20, 10, 30]);
  const holeSize = league ? 1 : pick(r, [1, 1, 1, 2, 3]);
  const b2bCharging = league || chance(r, 0.5);
  // garbage before 2025-05-06 goes through LegacyGarbageQueue
  const legacy = chance(r, 0.15);
  const practice = opts.undo || (!league && chance(r, 0.2));

  return {
    board: { width, height, buffer: 20 },
    kickTable: league ? "SRS+" : pick(r, kickTables),
    options: {
      comboTable: league
        ? "multiplier"
        : pick(r, [
            "multiplier",
            "none",
            "classic guideline",
            "modern guideline"
          ] as const),
      garbageBlocking: "combo blocking",
      clutch: league || chance(r, 0.5),
      garbageTargetBonus: "none",
      spinBonuses: league ? "all-mini+" : pick(r, spinBonuses),
      stock: 0
    },
    queue: {
      minLength: 10,
      seed,
      type: league ? "7-bag" : pick(r, bagTypes)
    },
    garbage: {
      bombs: !league && chance(r, 0.2),
      cap: {
        absolute: chance(r, 0.15) ? int(r, 5, 30) : 0,
        // LegacyGarbageQueue leaves fractional lines queued under a
        // fractional cap, see the night report before enabling this
        increase: league || legacy ? 0 : pick(r, [0, 0.1]),
        max: 40,
        value: league ? 8 : pick(r, [4, 8, 12, 20]),
        marginTime: 0
      },
      boardWidth: width,
      garbage: {
        speed: league ? 20 : pick(r, [0, 1, 20, 60]),
        holeSize
      },
      messiness: {
        change: league ? 1 : pick(r, [0, 0.3, 1]),
        nosame: !league && chance(r, 0.3),
        timeout: league ? 0 : pick(r, [0, 0, 30]),
        within: league ? 0 : pick(r, [0, 0.1, 0.5]),
        center: !league && chance(r, 0.2)
      },
      multiplier: {
        value: league ? 1 : pick(r, [0.5, 1, 1.5]),
        increase: 0.008,
        marginTime: league ? 10800 : pick(r, [0, 600, 10800])
      },
      specialBonus: league || chance(r, 0.5),
      openerPhase: league ? 14 : pick(r, [0, 14]),
      seed,
      rounding: league ? "down" : pick(r, ["down", "rng"] as const)
    },
    gravity: {
      value: league ? 0.02 : pick(r, [0, 0.02, 0.1, 1, 25]),
      increase: league ? 0 : pick(r, [0, 0.0035]),
      marginTime: 0
    },
    handling: {
      arr: pick(r, [0, 0, 0.2, 1, 2]),
      das: pick(r, [1, 4.5, 6, 10]),
      dcd: pick(r, [0, 0, 1, 2.5]),
      sdf: pick(r, [41, 41, 5, 20, 40]),
      safelock: chance(r, 0.5),
      cancel: chance(r, 0.3),
      may20g: chance(r, 0.8),
      irs: pick(r, ["tap", "tap", "hold", "off"] as const),
      ihs: pick(r, ["tap", "tap", "hold", "off"] as const)
    },
    b2b: {
      chaining: !b2bCharging,
      charging: b2bCharging ? { at: 4, base: 3 } : false
    },
    pc: league
      ? { b2b: 1, garbage: 5 }
      : pick(r, [false, { b2b: 2, garbage: 10 }]),
    misc: {
      allowed: {
        hardDrop: true,
        spin180: !chance(r, 0.1),
        hold: !chance(r, 0.1),
        retry: practice,
        undo: practice
      },
      infiniteHold: !league && chance(r, 0.1),
      movement: {
        infinite: !league && chance(r, 0.1),
        lockResets: league ? 15 : pick(r, [5, 15, 30]),
        lockTime: league ? 30 : pick(r, [10, 30, 60]),
        may20G: true
      },
      stride: practice && chance(r, 0.5),
      date: legacy
        ? new Date("2025-03-01T00:00:00Z")
        : new Date("2026-01-01T00:00:00Z")
    },
    multiplayer: {
      opponents: [OPPONENT],
      passthrough: pick(r, ["zero", "consistent", "limited", "full"] as const)
    }
  };
};

export const toFrames = (events: FuzzEvent[], frames: number) => {
  const out: Game.Replay.Frame[][] = Array.from({ length: frames }, () => []);
  for (const e of events) {
    if (e.frame >= frames) continue;
    const bucket = out[e.frame];
    switch (e.kind) {
      case "key":
        bucket.push({
          frame: e.frame,
          type: e.type,
          data: {
            key: e.key,
            subframe: e.subframe,
            ...(e.hoisted ? { hoisted: true } : {})
          }
        });
        break;
      case "garbage":
        bucket.push({
          frame: e.frame,
          type: "ige",
          data: {
            id: e.iid,
            frame: e.frame,
            type: "interaction",
            data: {
              type: "garbage",
              frame: e.frame,
              gameid: OPPONENT,
              iid: e.iid,
              cid: e.iid,
              ackiid: e.ackiid,
              amt: e.amt,
              x: 0,
              y: 0,
              size: e.size
            }
          }
        });
        break;
      case "confirm":
        bucket.push({
          frame: e.frame,
          type: "ige",
          data: {
            id: e.iid,
            frame: e.frame,
            type: "interaction_confirm",
            data: {
              type: "garbage",
              frame: e.frame,
              gameid: OPPONENT,
              iid: e.iid,
              cid: e.iid,
              ackiid: 0,
              amt: 0,
              x: 0,
              y: 0,
              size: 1
            }
          }
        });
        break;
      case "target":
        bucket.push({
          frame: e.frame,
          type: "ige",
          data: {
            id: 0,
            frame: e.frame,
            type: "target",
            data: { targets: e.targets }
          }
        });
        break;
    }
  }
  return out;
};

/** Picks a low, hole-free resting spot for the falling piece, ignoring kicks. */
const choosePlacement = (engine: Engine, r: Rand) => {
  const board = engine.board.state;
  const falling = engine.falling;
  let best: { rotation: number; x: number; score: number } = {
    rotation: falling.rotation,
    x: falling.location[0],
    score: -1e9
  };
  for (let rotation = 0; rotation < 4; rotation++) {
    for (let x = -3; x < engine.board.width + 3; x++) {
      let y = Math.floor(falling.location[1]);
      if (!legal(falling.absoluteAt({ x, y, rotation }), board)) continue;
      while (legal(falling.absoluteAt({ x, y: y - 1, rotation }), board)) y--;
      const cells = falling.absoluteAt({ x, y, rotation });
      const filled = (cx: number, cy: number) =>
        board[cy][cx] !== null ||
        cells.some(([ox, oy]) => ox === cx && oy === cy);
      let score = 0;
      const rows = new Set<number>();
      for (const [cx, cy] of cells) {
        score -= cy;
        rows.add(cy);
        if (cy > 0 && !filled(cx, cy - 1)) score -= 15;
      }
      for (const row of rows) {
        let full = true;
        for (let cx = 0; cx < board[row].length && full; cx++)
          full = filled(cx, row);
        if (full) score += 12;
      }
      score += r() * 2;
      if (score > best.score) best = { rotation, x, score };
    }
  }
  return best;
};

type PlannedPress =
  | { key: Game.Key; delay: number; hold: number; hoisted?: boolean }
  | { key: "align"; x: number; das: boolean };

/**
 * Plays a random game online so that inputs react to the board (aiming for
 * low columns makes line clears and spins far more common than blind input),
 * recording every input so the run can be replayed offline.
 */
export const generateCase = (
  seed: number,
  frames: number,
  opts: CaseOptions = {}
): FuzzCase => {
  const r = mulberry32(seed);
  const config = randomConfig(r, opts);
  const engine = new Engine(config);
  const events: FuzzEvent[] = [];
  const frameData = Array.from(
    { length: frames },
    () => [] as Game.Replay.Frame[]
  );

  const plan: PlannedPress[] = [];
  const releases: { frame: number; key: Game.Key }[] = [];
  const held = new Set<Game.Key>();
  let nextAction = 0;
  let iid = 0;
  let sentSeen = 0;

  let lockedOut = false;
  engine.events.on("falling.lock", (res) => {
    sentSeen += res.garbage.length;
    lockedOut ||= res.topout;
  });

  const add = (e: FuzzEvent) => {
    if (e.frame >= frames) return;
    events.push(e);
    frameData[e.frame].push(...toFrames([e], e.frame + 1)[e.frame]);
  };

  const planPiece = () => {
    if (config.misc.allowed.undo && chance(r, opts.undo ? 0.3 : 0.15)) {
      const burst = opts.undo ? int(r, 1, 4) : 1;
      for (let i = 0; i < burst; i++)
        plan.push({
          key: pick(r, ["undo", "undo", "redo", "retry"] as const),
          delay: int(r, 0, 3),
          hold: int(r, 0, 20)
        });
    }
    if (chance(r, opts.undo ? 0.25 : 0.08))
      plan.push({ key: "hold", delay: int(r, 0, 3), hold: int(r, 0, 3) });

    const target = chance(r, 0.85)
      ? choosePlacement(engine, r)
      : {
          rotation: int(r, 0, 3),
          x: int(r, 0, engine.board.width - 1)
        };
    const turns = (target.rotation - engine.falling.rotation + 4) % 4;
    if (turns === 2 && config.misc.allowed.spin180 && chance(r, 0.7))
      plan.push({ key: "rotate180", delay: int(r, 0, 2), hold: int(r, 0, 1) });
    else if (turns === 3 || (turns === 2 && chance(r, 0.5)))
      for (let i = 0; i < (turns === 3 ? 1 : 2); i++)
        plan.push({
          key: "rotateCCW",
          delay: int(r, 0, 2),
          hold: int(r, 0, 1)
        });
    else
      for (let i = 0; i < turns; i++)
        plan.push({ key: "rotateCW", delay: int(r, 0, 2), hold: int(r, 0, 1) });

    plan.push({ key: "align", x: target.x, das: chance(r, 0.15) });
    if (chance(r, 0.25))
      plan.push({ key: "softDrop", delay: int(r, 0, 3), hold: int(r, 1, 20) });
    // late tucks and twists after a soft drop produce spins
    if (chance(r, 0.2))
      plan.push({
        key: pick(r, [
          "rotateCW",
          "rotateCCW",
          "rotate180",
          "moveLeft",
          "moveRight"
        ] as const),
        delay: int(r, 0, 3),
        hold: int(r, 0, 2)
      });
    plan.push({
      key: "hardDrop",
      delay: chance(r, 0.08) ? int(r, 20, 60) : int(r, 0, 4),
      hold: int(r, 0, 2)
    });
  };

  const garbageRate = pick(
    r,
    opts.undo ? [0.006, 0.012, 0.02, 0.03] : [0, 0.003, 0.006, 0.012]
  );

  add({ frame: 0, kind: "target", targets: chance(r, 0.9) ? [OPPONENT] : [] });

  const pendingConfirms: { frame: number; iid: number }[] = [];

  for (let frame = 0; frame < frames; frame++) {
    let subframe = 0;
    const nextSub = () => {
      subframe = Math.min(0.9, subframe + pick(r, [0, 0.1, 0.1, 0.2, 0.3]));
      return Math.round(subframe * 10) / 10;
    };

    for (let i = releases.length - 1; i >= 0; i--) {
      if (releases[i].frame !== frame) continue;
      add({
        frame,
        kind: "key",
        type: "keyup",
        key: releases[i].key,
        subframe: nextSub()
      });
      held.delete(releases[i].key);
      releases.splice(i, 1);
    }

    if (chance(r, garbageRate)) {
      iid++;
      add({
        frame,
        kind: "garbage",
        iid,
        ackiid: int(r, 0, sentSeen),
        amt: pick(r, [1, 1, 2, 2, 3, 4, 6, 10]),
        size: config.garbage.garbage.holeSize
      });
      if (chance(r, 0.9))
        pendingConfirms.push({ frame: frame + int(r, 0, 40), iid });
    }
    for (let i = pendingConfirms.length - 1; i >= 0; i--) {
      if (pendingConfirms[i].frame !== frame) continue;
      add({ frame, kind: "confirm", iid: pendingConfirms[i].iid });
      pendingConfirms.splice(i, 1);
    }

    if (frame >= nextAction) {
      if (plan.length === 0) planPiece();
      let press = plan.shift()!;
      if (press.key === "align") {
        const dx = press.x - engine.falling.location[0];
        const key = dx < 0 ? "moveLeft" : "moveRight";
        const steps: PlannedPress[] = press.das
          ? [{ key, delay: 0, hold: int(r, 8, 20), hoisted: chance(r, 0.2) }]
          : Array.from({ length: Math.abs(dx) }, () => ({
              key,
              delay: int(r, 0, 2),
              hold: int(r, 0, 1)
            }));
        plan.unshift(...steps);
        press = plan.shift() ?? { key: "softDrop", delay: 0, hold: 0 };
      }
      if (press.key === "align") throw new Error("unreachable");
      nextAction = frame + Math.max(press.delay, press.hold);
      if (!held.has(press.key)) {
        add({
          frame,
          kind: "key",
          type: "keydown",
          key: press.key,
          subframe: nextSub(),
          ...(press.hoisted ? { hoisted: true } : {})
        });
        held.add(press.key);
        if (press.hold === 0) {
          add({
            frame,
            kind: "key",
            type: "keyup",
            key: press.key,
            subframe: nextSub()
          });
          held.delete(press.key);
        } else releases.push({ frame: frame + press.hold, key: press.key });
      }
    }

    engine.tick(frameData[frame]);
    if (engine.toppedOut || lockedOut) {
      frames = frame + 1;
      break;
    }
  }

  return {
    seed,
    config,
    events,
    frames,
    snapshotAt: int(r, 0, Math.max(0, frames - 1))
  };
};

const validMinos = new Set<string>(Object.values(Mino));

/** Full observable state, independent of Engine.snapshot() */
export const signature = (engine: Engine) =>
  JSON.stringify({
    board: engine.board.state,
    falling: engine.falling.snapshot(),
    held: engine.held,
    holdLocked: engine.holdLocked,
    queue: engine.queue.snapshot(),
    garbage: engine.garbageQueue.snapshot(),
    stats: engine.stats,
    frame: engine.frame,
    subframe: engine.subframe,
    input: engine.input,
    state: engine.state,
    glock: engine.glock,
    ige: engine.igeHandler.snapshot(),
    gravity: engine.dynamic.gravity.snapshot(),
    multiplier: engine.dynamic.garbageMultiplier.snapshot(),
    cap: engine.dynamic.garbageCap.snapshot(),
    lastSpin: engine.lastSpin,
    lastWasClear: engine.lastWasClear,
    spike: engine.spike,
    targets: engine.multiplayer?.targets
  });

const piecesPerBag: Partial<Record<BagType, number>> = {
  "7-bag": 7,
  "14-bag": 14
};

const countCells = (engine: Engine) => {
  let n = 0;
  for (const row of engine.board.state)
    for (const tile of row) if (tile !== null) n++;
  return n;
};

/** State that undo and redo must bring back, apart from pending garbage */
const pieceState = (engine: Engine) => ({
  exact: JSON.stringify({
    board: engine.board.state,
    falling: engine.falling.snapshot(),
    held: engine.held,
    holdLocked: engine.holdLocked,
    queue: engine.queue.raw(),
    stats: engine.stats,
    spike: engine.spike,
    lastSpin: engine.lastSpin,
    lastWasClear: engine.lastWasClear,
    state: engine.state,
    glock: engine.glock,
    ige: engine.igeHandler.snapshot()
  }),
  garbage: engine.garbageQueue.snapshot().queue.map((g) => JSON.stringify(g))
});
type PieceState = ReturnType<typeof pieceState>;

/**
 * Mirrors the undo and redo stacks: every lock and retry saves the state the
 * player was in, and undo or redo must return to exactly that state. Pending
 * garbage may only shrink, and only by entries that were still in flight.
 */
class UndoModel {
  undo: PieceState[] = [];
  redo: PieceState[] = [];
  current: PieceState;
  error: string | null = null;

  constructor(readonly engine: Engine) {
    this.current = pieceState(engine);
    engine.events.on("falling.lock", () => this.#save(pieceState(engine)));

    const { undo, redo, retry } = engine;
    engine.undo = () => {
      const before = pieceState(engine).exact;
      const res = undo();
      this.#travel(this.undo, this.redo, "undo", before);
      return res;
    };
    engine.redo = () => {
      const before = pieceState(engine).exact;
      const res = redo();
      this.#travel(this.redo, this.undo, "redo", before);
      return res;
    };
    engine.retry = () => {
      retry();
      this.#save(pieceState(engine));
      if (engine.stats.pieces !== 0 || countCells(engine) !== 0)
        this.error ??= `retry left ${engine.stats.pieces} pieces and ${countCells(engine)} cells`;
    };
  }

  #save(next: PieceState) {
    this.undo.push(this.current);
    if (this.undo.length > 100) this.undo.shift();
    this.redo.length = 0;
    this.current = next;
  }

  #travel(from: PieceState[], to: PieceState[], kind: string, before: string) {
    const now = pieceState(this.engine);
    const target = from.pop();
    if (!target) {
      if (now.exact !== before)
        this.error ??= `${kind} with an empty stack changed the game`;
      return;
    }
    to.push(this.current);
    this.current = target;

    if (now.exact !== target.exact) {
      const a = JSON.parse(now.exact);
      const b = JSON.parse(target.exact);
      const diff = Object.keys(b).filter(
        (k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])
      );
      this.error ??= `${kind} restored a different ${diff.join(", ")}`;
      return;
    }

    let i = 0;
    for (const g of now.garbage) {
      while (i < target.garbage.length && target.garbage[i] !== g) i++;
      if (i === target.garbage.length) {
        this.error ??= `${kind} restored garbage ${g} that was not pending`;
        return;
      }
      i++;
    }
    // the restored snapshot keeps the queue it had, so later garbage is gone
    target.garbage = now.garbage;
  }
}

/** Tracks event-derived totals and checks them against engine state. */
class Auditor {
  locks: LockRes[] = [];
  lockCount = 0;
  over = false;
  received = 0;
  tanked = 0;
  cancelled = 0;
  lines = 0;
  attack = 0;
  sent = 0;
  reference: Mino[];
  cells: number;
  error: string | null = null;
  undoModel: UndoModel | null;

  constructor(
    readonly engine: Engine,
    readonly config: EngineInitializeParams,
    readonly direct = false
  ) {
    this.undoModel = config.misc.allowed.undo ? new UndoModel(engine) : null;
    this.ref = new Queue({ ...config.queue, minLength: 0 });
    this.reference = this.ref.raw();
    this.grow(64);
    this.cells = countCells(engine);

    engine.events.on("falling.lock", (res) => {
      this.locks.push(res);
      this.lines += res.lines;
      for (const g of res.rawGarbage) this.attack += g;
      for (const g of res.garbage) this.sent += g;
    });
    engine.events.on("garbage.receive", ({ amount }) => {
      this.received += amount;
    });
    engine.events.on("garbage.tank", ({ amount }) => {
      this.tanked += amount;
    });
    engine.events.on("garbage.cancel", ({ amount }) => {
      this.cancelled += amount;
    });
  }

  ref: Queue;
  grow(n: number) {
    while (this.reference.length < n)
      this.reference.push(...this.ref.repopulateOnce());
  }

  check(capBefore: number): string | null {
    const e = this.engine;
    const { width, fullHeight } = e.board;
    const state = e.board.state;

    if (state.length !== fullHeight)
      return `board has ${state.length} rows, expected ${fullHeight}`;
    for (let y = 0; y < state.length; y++) {
      if (state[y].length !== width)
        return `row ${y} has ${state[y].length} cells, expected ${width}`;
      let full = true;
      let bomb = false;
      for (let x = 0; x < width; x++) {
        const tile = state[y][x];
        if (tile === undefined) return `hole in row array at (${x}, ${y})`;
        if (tile === null) {
          full = false;
          continue;
        }
        if (!validMinos.has(tile.mino))
          return `invalid mino ${tile.mino} at (${x}, ${y})`;
        if (
          !Number.isInteger(tile.connections) ||
          tile.connections < 0 ||
          tile.connections > 0b1_1111
        )
          return `invalid connections ${tile.connections} at (${x}, ${y})`;
        if (tile.mino === Mino.BOMB) bomb = true;
      }
      if (full && !bomb) return `uncleared full row ${y}`;
    }

    const f = e.falling;
    if (![0, 1, 2, 3].includes(f.rotation))
      return `invalid rotation ${f.rotation}`;
    if (!Number.isFinite(f.location[0]) || !Number.isFinite(f.location[1]))
      return `non-finite falling location ${f.location}`;
    if (!e.toppedOut && !legal(f.absoluteBlocks, state))
      return `falling piece overlaps the board or leaves bounds`;

    if (this.undoModel) return this.undoModel.error;

    const locks = this.locks.splice(0);
    // a piece that spawns into the stack is game over, later locks may overlap
    if (locks.some((res) => res.topout)) {
      this.over = true;
      return null;
    }
    let expectedCells = this.cells;
    let overflow = false;
    for (const res of locks) {
      expectedCells += 4 - res.lines * width;
      if (res.lines < res.garbageCleared)
        return `cleared ${res.garbageCleared} garbage lines in a ${res.lines} line clear`;
      if (res.garbageAdded) {
        if (res.garbageAdded.length > Math.ceil(capBefore))
          return `tanked ${res.garbageAdded.length} rows with cap ${capBefore}`;
        for (const g of res.garbageAdded)
          expectedCells += this.config.garbage.bombs ? width : width - g.size;
        overflow ||= res.garbageAdded.length > 0;
      }
    }
    const cells = countCells(e);
    if (!overflow && cells !== expectedCells)
      return `cell count ${cells}, expected ${expectedCells} after ${locks.length} locks`;
    this.cells = cells;

    if (e.stats.lines !== this.lines)
      return `stats.lines ${e.stats.lines} but lock events cleared ${this.lines}`;
    this.lockCount += locks.length;
    if (e.stats.pieces !== this.lockCount)
      return `stats.pieces ${e.stats.pieces} but ${this.lockCount} locks fired`;
    if (e.stats.garbage.attack !== this.attack)
      return `stats.garbage.attack ${e.stats.garbage.attack}, events sum ${this.attack}`;
    if (e.stats.garbage.sent !== this.sent)
      return `stats.garbage.sent ${e.stats.garbage.sent}, events sum ${this.sent}`;
    if (e.stats.garbage.receive !== this.received)
      return `stats.garbage.receive ${e.stats.garbage.receive}, events sum ${this.received}`;
    if (e.stats.garbage.cleared > e.stats.lines)
      return `more garbage lines cleared than lines`;
    if (e.stats.b2b < -1 || e.stats.combo < -1)
      return `b2b ${e.stats.b2b} or combo ${e.stats.combo} below -1`;
    if (
      !this.direct &&
      !this.config.garbage.cap.absolute &&
      this.received !== e.garbageQueue.size + this.tanked + this.cancelled
    )
      return `garbage not conserved: received ${this.received}, queued ${e.garbageQueue.size}, tanked ${this.tanked}, cancelled ${this.cancelled}`;

    if (e.queue.length < this.config.queue.minLength - 1)
      return `queue shrank to ${e.queue.length}`;
    const consumed = 1 + e.stats.pieces + (e.held !== null ? 1 : 0);
    this.grow(consumed + e.queue.length);
    const expected = this.reference.slice(consumed, consumed + e.queue.length);
    if (expected.join("") !== e.queue.raw().join(""))
      return `queue ${e.queue.raw().join("")} diverged from bag sequence ${expected.join("")} after ${consumed} pieces`;
    const bag = piecesPerBag[this.config.queue.type];
    if (bag) {
      for (let i = 0; i + bag <= this.reference.length; i += bag) {
        const counts = new Map<Mino, number>();
        for (const p of this.reference.slice(i, i + bag))
          counts.set(p, (counts.get(p) ?? 0) + 1);
        if (
          counts.size !== 7 ||
          [...counts.values()].some((c) => c !== bag / 7)
        )
          return `bag at ${i} is not a permutation: ${this.reference.slice(i, i + bag).join("")}`;
      }
    }
    return null;
  }
}

export interface RunResult {
  failure: string | null;
  frame: number;
}

/**
 * Runs a case and checks invariants every tick, determinism of a second run,
 * and that an engine restored from a snapshot taken at `snapshotAt` (both a
 * fresh engine and the original rewound) behaves identically afterwards.
 */
const driver = (c: FuzzCase) => {
  if (!c.api) {
    const frames = toFrames(c.events, c.frames);
    return {
      length: frames.length,
      apply: (engine: Engine, i: number) => void engine.tick(frames[i])
    };
  }
  const steps = c.api;
  return {
    length: steps.length,
    apply: (engine: Engine, i: number) => {
      const step = steps[i];
      switch (step.kind) {
        case "press":
          engine.press(step.key);
          break;
        case "tick":
          engine.tick([]);
          break;
        case "garbage":
          engine.receiveGarbage({
            frame: step.frame,
            amount: step.amount,
            size: step.size,
            cid: i,
            gameid: OPPONENT,
            confirmed: true
          });
          break;
      }
    }
  };
};

export const runCase = (c: FuzzCase): RunResult => {
  const { length, apply } = driver(c);
  const engine = new Engine(c.config);
  const audit = new Auditor(engine, c.config, !!c.api);
  const trace: string[] = [];
  let snap: ReturnType<Engine["snapshot"]> | null = null;
  let snapJSON = "";

  const fail = (failure: string, frame: number): RunResult => ({
    failure,
    frame
  });

  let last = 0;
  try {
    for (let i = 0; i < length; i++) {
      last = i;
      if (i === c.snapshotAt) {
        snap = engine.snapshot();
        snapJSON = JSON.stringify(snap);
      }
      const cap = engine.dynamic.garbageCap.get();
      apply(engine, i);
      trace.push(signature(engine));
      const err = audit.check(cap);
      if (err) return fail(`invariant: ${err}`, i);
      if (engine.toppedOut || audit.over) break;
    }
  } catch (err) {
    return fail(`threw: ${(err as Error).stack ?? err}`, last);
  }
  const end = trace.length;

  const replay = new Engine(c.config);
  try {
    for (let i = 0; i < end; i++) {
      apply(replay, i);
      if (signature(replay) !== trace[i])
        return fail(`determinism: second run diverged`, i);
    }
  } catch (err) {
    return fail(`determinism: second run threw ${err}`, end);
  }

  if (!snap) return { failure: null, frame: end };

  if (JSON.stringify(snap) !== snapJSON)
    return fail(
      `snapshot: snapshot was mutated by the engine after it was taken`,
      c.snapshotAt
    );

  const restored = new Engine(c.config);
  try {
    restored.fromSnapshot(snap);
    for (let i = c.snapshotAt; i < end; i++) {
      apply(restored, i);
      if (signature(restored) !== trace[i])
        return fail(
          `snapshot: fresh engine restored from snapshot diverged`,
          i
        );
    }
  } catch (err) {
    return fail(`snapshot: restored engine threw ${err}`, c.snapshotAt);
  }

  if (JSON.stringify(snap) !== snapJSON)
    return fail(
      `snapshot: restoring mutated the snapshot it was given`,
      c.snapshotAt
    );

  try {
    engine.fromSnapshot(snap);
    for (let i = c.snapshotAt; i < end; i++) {
      apply(engine, i);
      if (signature(engine) !== trace[i])
        return fail(`snapshot: rewound engine diverged`, i);
    }
  } catch (err) {
    return fail(`snapshot: rewound engine threw ${err}`, c.snapshotAt);
  }

  return { failure: null, frame: end };
};

/**
 * Drives the engine the way bots do: direct method calls between ticks, with
 * garbage pushed straight into the queue.
 */
export const generateApiCase = (
  seed: number,
  steps: number,
  opts: CaseOptions = {}
): FuzzCase => {
  const r = mulberry32(seed);
  const config = randomConfig(r, opts);
  const keys = [
    "moveLeft",
    "moveRight",
    "dasLeft",
    "dasRight",
    "rotateCW",
    "rotateCCW",
    "rotate180",
    "softDrop",
    "hold",
    "hardDrop",
    "hardDrop",
    ...(config.misc.allowed.undo ? (["undo", "redo"] as const) : []),
    ...(opts.undo ? (["undo", "redo", "hold"] as const) : [])
  ] as const;
  const api: ApiStep[] = [];
  let frame = 0;
  for (let i = 0; i < steps; i++) {
    const roll = r();
    if (roll < 0.3) {
      api.push({ kind: "tick" });
      frame++;
    } else if (roll < (opts.undo ? 0.4 : 0.33))
      api.push({
        kind: "garbage",
        amount: pick(r, [1, 2, 4, 8]),
        size: config.garbage.garbage.holeSize,
        frame: frame - int(r, 0, 40)
      });
    else api.push({ kind: "press", key: pick(r, keys) });
  }
  return {
    seed,
    config,
    events: [],
    frames: 0,
    snapshotAt: int(r, 0, steps - 1),
    api
  };
};

const kindOf = (failure: string) => failure.split(":")[0];

/**
 * Greedy delta debugging over the input events. Keeps a candidate only if it
 * fails with the same kind of failure, then trims trailing frames.
 */
export const shrink = (c: FuzzCase, budget = 3000): FuzzCase => {
  const original = runCase(c).failure;
  if (!original) return c;
  const kind = kindOf(original);
  let runs = 0;
  const fails = (candidate: FuzzCase) => {
    runs++;
    const res = runCase(candidate).failure;
    return res !== null && kindOf(res) === kind;
  };

  let best = c;
  const firstFailure = runCase(c).frame;
  const trimmed = c.api
    ? { ...best, api: c.api.slice(0, firstFailure + 1) }
    : {
        ...best,
        frames: firstFailure + 1,
        events: best.events.filter((e) => e.frame <= firstFailure)
      };
  if (fails(trimmed)) best = trimmed;

  const items = (x: FuzzCase): unknown[] => x.api ?? x.events;
  const withItems = (x: FuzzCase, list: unknown[]): FuzzCase =>
    x.api
      ? {
          ...x,
          api: list as ApiStep[],
          snapshotAt: Math.min(x.snapshotAt, Math.max(0, list.length - 1))
        }
      : { ...x, events: list as FuzzEvent[] };

  let chunk = Math.max(1, Math.floor(items(best).length / 2));
  while (chunk >= 1 && runs < budget) {
    let removed = false;
    for (let i = 0; i < items(best).length && runs < budget; ) {
      const list = items(best);
      const candidate = withItems(best, [
        ...list.slice(0, i),
        ...list.slice(i + chunk)
      ]);
      if (fails(candidate)) {
        best = candidate;
        removed = true;
      } else i += chunk;
    }
    if (!removed) chunk = Math.floor(chunk / 2);
  }

  const res = runCase(best);
  if (res.failure && !best.api) {
    const end = Math.min(best.frames, res.frame + 1);
    const candidate = {
      ...best,
      frames: end,
      snapshotAt: Math.min(best.snapshotAt, end - 1)
    };
    if (fails(candidate)) best = candidate;
  }
  return best;
};

export const describe = (c: FuzzCase) =>
  JSON.stringify(
    {
      seed: c.seed,
      frames: c.frames,
      snapshotAt: c.snapshotAt,
      config: c.config,
      ...(c.api ? { api: c.api } : { events: c.events })
    },
    null,
    1
  );
