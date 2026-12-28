import { DEFAULT_ROOM_RULES } from '../rooms/rooms.constants.js';
import type { RoomRules } from '../rooms/rooms.types.js';
import type { RoundEvent, ScoreState } from './game.types.js';
import { applyRoundEvent, canSkip } from './scoring.js';

const rules: RoomRules = { ...DEFAULT_ROOM_RULES };
const fresh: ScoreState = { score: 0, streak: 0, streakBonusGiven: false };

/** Plays the events of one round from `start`, as the service would. */
function play(events: RoundEvent[], start: ScoreState = fresh, roomRules = rules) {
  let state = start;
  const changes = [];
  for (const event of events) {
    const outcome = applyRoundEvent(state, event, roomRules);
    changes.push(...outcome.changes);
    state = {
      score: outcome.score,
      streak: outcome.streak,
      streakBonusGiven: outcome.streakBonusGiven,
    };
  }
  return { ...state, changes };
}

describe('applyRoundEvent', () => {
  it('adds guessPoints for a guessed word and grows the streak', () => {
    expect(
      applyRoundEvent({ score: 4, streak: 2, streakBonusGiven: false }, 'guessed', rules),
    ).toEqual({
      score: 5,
      streak: 3,
      streakBonusGiven: false,
      changes: [{ reason: 'guessed', delta: 1 }],
    });
  });

  it.each([
    ['skip', 'skip'],
    ['penalty', 'penalty'],
  ] as const)('takes a point for a %s and starts the streak again', (event, reason) => {
    expect(applyRoundEvent({ score: 4, streak: 3, streakBonusGiven: false }, event, rules)).toEqual(
      {
        score: 3,
        streak: 0,
        streakBonusGiven: false,
        changes: [{ reason, delta: -1 }],
      },
    );
  });

  it.each(['skip', 'penalty'] as const)(
    'keeps the score at 0 on a %s, recording delta 0',
    (event) => {
      expect(applyRoundEvent(fresh, event, rules)).toEqual({
        ...fresh,
        changes: [{ reason: event, delta: 0 }],
      });
    },
  );

  it('records only what was taken when the penalty is larger than the score', () => {
    const outcome = applyRoundEvent({ score: 1, streak: 0, streakBonusGiven: false }, 'skip', {
      ...rules,
      skipPenalty: 3,
    });

    expect(outcome.score).toBe(0);
    expect(outcome.changes).toEqual([{ reason: 'skip', delta: -1 }]);
  });

  it('gives the bonus with the fifth word in a row', () => {
    const fourth = play(['guessed', 'guessed', 'guessed', 'guessed']);
    expect(fourth.changes.map(({ reason }) => reason)).not.toContain('streakBonus');

    const fifth = applyRoundEvent(fourth, 'guessed', rules);

    expect(fifth).toEqual({
      score: 6,
      streak: 5,
      streakBonusGiven: true,
      changes: [
        { reason: 'guessed', delta: 1 },
        { reason: 'streakBonus', delta: 1 },
      ],
    });
  });

  it('gives the bonus once per round', () => {
    const round = play([
      ...Array<RoundEvent>(5).fill('guessed'),
      'skip',
      ...Array<RoundEvent>(10).fill('guessed'),
    ]);

    expect(round.changes.filter(({ reason }) => reason === 'streakBonus')).toHaveLength(1);
    // 15 guessed, a bonus, a skip.
    expect(round.score).toBe(15);
  });

  it.each(['skip', 'penalty'] as const)('needs five words in a row after a %s', (event) => {
    const broken = play(['guessed', 'guessed', 'guessed', 'guessed', event, 'guessed', 'guessed']);
    expect(broken.streakBonusGiven).toBe(false);
    expect(broken.streak).toBe(2);

    const again = play(['guessed', 'guessed', 'guessed'], broken);
    expect(again.streakBonusGiven).toBe(true);
  });

  it("follows the room's rules, not the defaults", () => {
    const round = play(['guessed', 'guessed', 'skip', 'guessed', 'guessed'], fresh, {
      ...rules,
      guessPoints: 2,
      skipPenalty: 3,
      streakLength: 2,
      streakBonus: 5,
    });

    // 2 + 2 + 5 (bonus) - 3 + 2 + 2.
    expect(round.score).toBe(10);
    expect(round.changes.filter(({ reason }) => reason === 'streakBonus')).toHaveLength(1);
  });

  it('leaves the state it was given alone', () => {
    const state: ScoreState = { score: 2, streak: 4, streakBonusGiven: false };

    applyRoundEvent(state, 'guessed', rules);

    expect(state).toEqual({ score: 2, streak: 4, streakBonusGiven: false });
  });
});

describe('canSkip', () => {
  it.each([
    [0, true],
    [2, true],
    [3, false],
    [4, false],
  ])('with %i skips used of 3: %s', (skipsUsed, expected) => {
    expect(canSkip(skipsUsed, rules)).toBe(expected);
  });

  it("follows the room's limit", () => {
    expect(canSkip(3, { ...rules, skipLimit: 5 })).toBe(true);
    expect(canSkip(0, { ...rules, skipLimit: 0 })).toBe(false);
  });
});
