import { Board, Mino } from "../../src/engine";

import { expect, test } from "bun:test";

test.each([1, 2, 8, 15])(
  "insertGarbage(%i) lifts every row and drops only the top rows",
  (amount) => {
    const board = new Board({ width: 10, height: 20, buffer: 20 });
    for (let y = 0; y < board.fullHeight; y++)
      board.state[y][0] = { mino: Mino.T, connections: y };

    board.insertGarbage({
      amount,
      size: 1,
      column: 9,
      bombs: false,
      isBeginning: true,
      isEnd: true
    });

    expect(board.state).toHaveLength(board.fullHeight);
    const lifted = board.state.slice(amount).map((row) => row[0]?.connections);
    expect(lifted).toEqual(
      Array.from({ length: board.fullHeight - amount }, (_, y) => y)
    );
    for (const row of board.state.slice(0, amount))
      expect(row[0]?.mino).toBe(Mino.GARBAGE);
  }
);
