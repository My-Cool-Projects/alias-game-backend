import { otherTeam, pickExplainer, pickFirstTeam } from './turns.js';

const RUNS = 1000;

describe('pickFirstTeam', () => {
  it('picks both teams', () => {
    const seen = new Set(Array.from({ length: RUNS }, () => pickFirstTeam()));

    expect(seen).toEqual(new Set([1, 2]));
  });
});

describe('otherTeam', () => {
  it('alternates the teams', () => {
    expect(otherTeam(1)).toBe(2);
    expect(otherTeam(2)).toBe(1);
  });
});

describe('pickExplainer', () => {
  it('picks only among the players who explained least, each of them', () => {
    const candidates = [
      { userId: 'a', turns: 1 },
      { userId: 'b', turns: 0 },
      { userId: 'c', turns: 2 },
      { userId: 'd', turns: 0 },
    ];

    const seen = new Set(Array.from({ length: RUNS }, () => pickExplainer(candidates)));

    expect(seen).toEqual(new Set(['b', 'd']));
  });

  it('picks everyone when they explained as often', () => {
    const candidates = ['a', 'b', 'c'].map((userId) => ({ userId, turns: 3 }));

    const seen = new Set(Array.from({ length: RUNS }, () => pickExplainer(candidates)));

    expect(seen).toEqual(new Set(['a', 'b', 'c']));
  });

  it('lets every player explain once before anyone explains again', () => {
    const turns = new Map(['a', 'b', 'c', 'd', 'e'].map((userId) => [userId, 0]));

    for (let circle = 1; circle <= 3; circle++) {
      const explainers = new Set<string>();
      for (let round = 0; round < turns.size; round++) {
        const userId = pickExplainer(
          [...turns].map(([id, count]) => ({ userId: id, turns: count })),
        )!;
        explainers.add(userId);
        turns.set(userId, turns.get(userId)! + 1);
      }
      expect(explainers.size).toBe(turns.size);
    }
  });

  it('returns the only candidate, and null without one', () => {
    expect(pickExplainer([{ userId: 'a', turns: 7 }])).toBe('a');
    expect(pickExplainer([])).toBeNull();
  });
});
