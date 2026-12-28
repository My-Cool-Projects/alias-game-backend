import { decideAfterRound, decideWithoutWords } from './game-end.js';

const TARGET = 30;

describe('decideAfterRound', () => {
  it.each([
    // [scores, turns, expected]
    ['no team at the target', [12, 29], [4, 4], { over: false }],
    ['the first team reached it, the second has not played', [31, 20], [5, 4], { over: false }],
    ['team 1 leads at the end of the circle', [31, 20], [5, 5], { over: true, winnerTeam: 1 }],
    ['team 2 leads at the end of the circle', [28, 30], [5, 5], { over: true, winnerTeam: 2 }],
    ['both reached it, the higher wins', [33, 35], [6, 6], { over: true, winnerTeam: 2 }],
    ['exactly the target is enough', [30, 0], [3, 3], { over: true, winnerTeam: 1 }],
    ['a tie at the target goes on', [30, 30], [5, 5], { over: false }],
    ['a tie above the target goes on', [34, 34], [7, 7], { over: false }],
    ['the extra circle breaks the tie', [36, 35], [8, 8], { over: true, winnerTeam: 1 }],
    ['the extra circle is not over yet', [36, 34], [8, 7], { over: false }],
    ['the start of a game', [0, 0], [0, 0], { over: false }],
  ] as const)('%s', (_, [score1, score2], [turns1, turns2], expected) => {
    expect(decideAfterRound({ 1: score1, 2: score2 }, { 1: turns1, 2: turns2 }, TARGET)).toEqual(
      expected,
    );
  });

  it("follows the room's target score", () => {
    expect(decideAfterRound({ 1: 10, 2: 3 }, { 1: 2, 2: 2 }, 10)).toEqual({
      over: true,
      winnerTeam: 1,
    });
    expect(decideAfterRound({ 1: 31, 2: 3 }, { 1: 2, 2: 2 }, 100)).toEqual({ over: false });
  });
});

describe('decideWithoutWords', () => {
  it.each([
    [[5, 3], 1],
    [[2, 9], 2],
    [[4, 4], null],
    [[0, 0], null],
  ] as const)('scores %j: winner %s, at once', ([score1, score2], winnerTeam) => {
    expect(decideWithoutWords({ 1: score1, 2: score2 })).toEqual({ over: true, winnerTeam });
  });
});
