import { BotWrapper } from "../../src/utils";

import type { Engine } from "../../src/engine";
import type { Game } from "../../src/types";

type Key = Game.Key | "dasLeft" | "dasRight";
type Tick = Game.Tick.Func;

export const idle: Tick = () => ({});

const press = (frame: number, key: Game.Key): Game.Tick.Keypress[] => [
  { frame, type: "keydown", data: { key, subframe: 0 } },
  { frame, type: "keyup", data: { key, subframe: 0 } }
];

/** Hard drops every `every` frames, topping out quickly */
export const dropper =
  (every = 1): Tick =>
  ({ frame }) =>
    frame % every === 0 ? { keys: press(frame, "hardDrop") } : {};

const evaluate = (engine: Engine, lines: number) => {
  const { width } = engine.board;
  const state = engine.board.state;
  const heights = new Array<number>(width).fill(0);
  let holes = 0;
  for (let x = 0; x < width; x++) {
    let top = -1;
    for (let y = state.length - 1; y >= 0; y--) {
      if (state[y][x]) {
        top = y;
        break;
      }
    }
    heights[x] = top + 1;
    for (let y = 0; y < top; y++) if (!state[y][x]) holes++;
  }
  const aggregate = heights.reduce((a, b) => a + b, 0);
  let bumpiness = 0;
  for (let x = 1; x < width; x++)
    bumpiness += Math.abs(heights[x] - heights[x - 1]);
  return lines * 8 - holes * 7 - aggregate * 0.5 - bumpiness * 0.35;
};

/** Finds the best rotation and column for the current piece by brute force on a copy of the engine */
export const bestMove = (engine: Engine): Key[] => {
  const base = engine.snapshot();
  const sim = engine.clone();
  let best: { keys: Key[]; score: number } = { keys: [], score: -Infinity };

  for (let rotations = 0; rotations < 4; rotations++) {
    for (const direction of ["moveLeft", "moveRight"] as const) {
      for (let taps = direction === "moveLeft" ? 0 : 1; taps <= 6; taps++) {
        sim.fromSnapshot(base);
        const keys: Key[] = [];
        for (let r = 0; r < rotations; r++) {
          sim.rotateCW();
          keys.push("rotateCW");
        }
        let moved = true;
        for (let t = 0; t < taps && moved; t++) {
          moved = direction === "moveLeft" ? sim.moveLeft() : sim.moveRight();
          if (moved) keys.push(direction);
        }
        if (!moved) continue;
        const res = sim.hardDrop();
        if (sim.toppedOut) continue;
        const score = evaluate(sim, res.lines);
        if (score > best.score) best = { keys, score };
      }
    }
  }
  return [...best.keys, "hardDrop"];
};

/** Places pieces with `bestMove` at `pps` pieces per second. It survives indefinitely and sends some garbage through combos. */
export const greedy = (pps = 2): Tick => {
  let next = 0;
  return ({ frame, engine }) => {
    if (frame < next) return {};
    next = frame + Math.ceil(60 / pps);
    return { keys: BotWrapper.frames(engine, bestMove(engine)) };
  };
};

/** Records `engine.text` per frame, for comparing a spectated board against the player's own */
export const recorder = (limit = 1800) => {
  const frames = new Map<number, string>();
  const record = (engine: Engine) => {
    frames.set(engine.frame, engine.text);
    if (frames.size > limit) frames.delete(frames.keys().next().value!);
  };
  return { frames, record };
};

/** Runs `tick` and records the board after every frame */
export const recorded =
  (tick: Tick, rec: ReturnType<typeof recorder>): Tick =>
  async (data) => {
    const out = await tick(data);
    return {
      ...out,
      runAfter: [...(out.runAfter ?? []), () => rec.record(data.engine)]
    };
  };
