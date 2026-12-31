import type { Mino } from "../../queue/types";
import type { SpinType } from "../../types";

/** Stats TETR.IO reports in replays that gameplay itself does not depend on */
export interface ReplayStats {
  inputs: number;
  holds: number;
  score: number;
  topcombo: number;
  combopower: number;
  topbtb: number;
  btbpower: number;
  tspins: number;
  clears: Record<ClearName, number>;
  garbage: {
    sent_nomult: number;
    maxspike: number;
    maxspike_nomult: number;
    /** Unlike `engine.stats.garbage.receive`, only counts garbage once it is confirmed */
    received: number;
  };
  finesse: { combo: number; faults: number; perfectpieces: number };
  /** The current spike, without the garbage multiplier or surge */
  spikeNoMult: number;
  /** Index of the kick used by the last rotation */
  kick: number;
  /** gameid of the last player whose garbage was confirmed */
  attacker: number;
}

export const clearNames = [
  ["", "minitspins", "realtspins"],
  ["singles", "minitspinsingles", "tspinsingles"],
  ["doubles", "minitspindoubles", "tspindoubles"],
  ["triples", "minitspintriples", "tspintriples"],
  ["quads", "minitspinquads", "tspinquads"],
  ["pentas", "tspinpentas", "tspinpentas"]
] as const;
export type ClearName =
  | Exclude<(typeof clearNames)[number][number], "">
  | "allclear";

const clearScores = [
  [0, 100, 400],
  [100, 200, 800],
  [300, 400, 1200],
  [500, 800, 1600],
  [800, 1600, 2600],
  [1200, 3200, 3200]
];

const symmetricFinesse = [
  [9, 9, 1, 2, 1, 0, 1, 2, 2, 1, 9],
  [9, 2, 2, 2, 1, 1, 2, 3, 2, 2, 9],
  [9, 9, 1, 2, 1, 0, 1, 2, 2, 1, 9],
  [9, 9, 2, 2, 2, 1, 1, 2, 3, 2, 2]
];
const asymmetricFinesse = [
  [9, 9, 1, 2, 1, 0, 1, 2, 2, 1, 9],
  [9, 2, 2, 3, 2, 1, 2, 3, 3, 2, 9],
  [9, 9, 3, 4, 3, 2, 3, 4, 4, 3, 9],
  [9, 9, 2, 3, 2, 1, 2, 3, 3, 2, 2]
];
/** Fewest keys needed per rotation and column, where the first column is x = -1 */
const finesse: Partial<Record<Mino, number[][]>> = {
  z: symmetricFinesse,
  s: symmetricFinesse,
  l: asymmetricFinesse,
  j: asymmetricFinesse,
  t: asymmetricFinesse,
  o: new Array(4).fill([9, 1, 2, 2, 1, 0, 1, 2, 2, 1, 9]),
  i: [
    [9, 9, 1, 2, 1, 0, 1, 2, 1, 9, 9],
    [2, 2, 2, 2, 1, 1, 2, 2, 2, 2, 9],
    [9, 9, 1, 2, 1, 0, 1, 2, 1, 9, 9],
    [9, 2, 2, 2, 2, 1, 1, 2, 2, 2, 2]
  ]
};

export const createReplayStats = (): ReplayStats => ({
  inputs: 0,
  holds: 0,
  score: 0,
  topcombo: 0,
  combopower: 0,
  topbtb: 0,
  btbpower: 0,
  tspins: 0,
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
  garbage: { sent_nomult: 0, maxspike: 0, maxspike_nomult: 0, received: 0 },
  finesse: { combo: 0, faults: 0, perfectpieces: 0 },
  spikeNoMult: 0,
  kick: 0,
  attacker: 0
});

export interface ReplayStatsLock {
  piece: Mino;
  /** Column of the piece's rotation center */
  x: number;
  rotation: number;
  keys: number;
  softDropped: boolean;
  lines: number;
  spin: SpinType;
  allClear: boolean;
  /** 1 on the first clear, like TETR.IO */
  combo: number;
  /** 1 on the first difficult clear, like TETR.IO */
  btb: number;
  /** Whether B2B counts towards the value of this clear */
  sendsB2B: boolean;
  chaining: boolean;
  /** Attack from the clear itself, excluding surge and all clears */
  attack: number;
}

export const trackLock = (stats: ReplayStats, lock: ReplayStatsLock) => {
  const { lines, combo, btb } = lock;
  const spin = lock.spin === "normal" ? 2 : lock.spin === "mini" ? 1 : 0;

  if (spin) stats.tspins++;
  const name = clearNames[lines]?.[spin];
  if (name) stats.clears[name]++;

  stats.topcombo = Math.max(stats.topcombo, combo);
  stats.topbtb = Math.max(stats.topbtb, btb);
  if (!lines) stats.combopower = 0;

  const extraLines = Math.max(0, lines - 5);
  let score =
    clearScores[Math.min(lines, 5)][spin] + extraLines * (spin ? 600 : 400);
  if (lines) {
    if (btb <= 1) stats.btbpower = 0;
    else {
      if (lock.sendsB2B) score *= 1.5;
      if (lock.chaining) {
        const log = Math.log1p((btb - 1) * 0.8);
        const bonus =
          Math.floor(1 + log) + (btb === 2 ? 0 : (1 + (log % 1)) / 3);
        stats.btbpower = Math.min(
          255,
          Math.max(stats.btbpower, Math.floor(bonus))
        );
      }
    }
  }
  if (combo > 1) score += 50 * (combo - 1);
  if (combo > 2)
    stats.combopower = Math.min(7, Math.max(stats.combopower, lock.attack));
  stats.score += score;

  if (lock.allClear) {
    stats.clears.allclear++;
    stats.score += 3500;
  }

  const needed = finesse[lock.piece]?.[lock.rotation][lock.x + 1] ?? 0;
  const faults =
    lock.softDropped || !finesse[lock.piece]
      ? 0
      : Math.max(0, lock.keys - needed);
  stats.finesse.faults += faults;
  if (faults) stats.finesse.combo = 0;
  else {
    stats.finesse.combo++;
    stats.finesse.perfectpieces++;
  }
};

export const trackSent = (
  stats: ReplayStats,
  {
    sent,
    surge,
    spike,
    multiplier
  }: { sent: number[]; surge: number; spike: number; multiplier: number }
) => {
  let total = 0;
  for (const amount of sent) {
    total += amount;
    stats.garbage.sent_nomult += Math.floor(amount / multiplier);
  }
  if (!total) return;
  stats.spikeNoMult += Math.floor((total - surge) / multiplier);
  stats.garbage.maxspike = Math.max(stats.garbage.maxspike, spike);
  stats.garbage.maxspike_nomult = Math.max(
    stats.garbage.maxspike_nomult,
    stats.spikeNoMult
  );
};
