import type { RoomRules } from '../rooms/rooms.types.js';
import type {
  RoundEvent,
  ScoreChange,
  ScoreOutcome,
  ScoreReason,
  ScoreState,
} from './game.types.js';

/**
 * Applies one event of a round to its team's score (game rules, section 11),
 * with the room's rules:
 *
 * - guessed: + guessPoints, and the streak grows; when it reaches
 *   streakLength, + streakBonus, once per round;
 * - skip: - skipPenalty, the streak starts again;
 * - penalty (explainer violation): - violationPenalty, the streak starts
 *   again, as after a skip (decision of 28.12.2026).
 *
 * The score never falls below 0: each change records the actual delta, so a
 * skip at 0 is recorded with delta 0 and the deltas always add up to the score.
 */
export function applyRoundEvent(
  state: ScoreState,
  event: RoundEvent,
  rules: RoomRules,
): ScoreOutcome {
  const changes: ScoreChange[] = [];
  let { score, streak, streakBonusGiven } = state;
  const change = (reason: ScoreReason, points: number) => {
    const next = Math.max(0, score + points);
    changes.push({ reason, delta: next - score });
    score = next;
  };

  switch (event) {
    case 'guessed':
      change('guessed', rules.guessPoints);
      streak += 1;
      if (!streakBonusGiven && streak >= rules.streakLength) {
        change('streakBonus', rules.streakBonus);
        streakBonusGiven = true;
      }
      break;
    case 'skip':
      change('skip', -rules.skipPenalty);
      streak = 0;
      break;
    case 'penalty':
      change('penalty', -rules.violationPenalty);
      streak = 0;
      break;
  }

  return { score, streak, streakBonusGiven, changes };
}

/** Whether the explainer may still skip a word in this round (game rules, section 9). */
export function canSkip(skipsUsed: number, rules: RoomRules): boolean {
  return skipsUsed < rules.skipLimit;
}
