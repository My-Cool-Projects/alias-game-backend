import type { TeamNumber } from '../rooms/rooms.types.js';
import type { GameEnd, TeamValues } from './game.types.js';

const GOES_ON: GameEnd = Object.freeze({ over: false });

/**
 * Whether the game ends after a round (game rules, section 12). It ends only
 * when the circle is complete (both teams played as many rounds, aborted ones
 * included) and a team has reached the target score. The higher score wins; on
 * a tie the teams play one more full circle, and again, until the scores
 * differ (decision of 28.12.2026).
 *
 * @param scores the teams' scores after the round.
 * @param turns the rounds each team played, this one included.
 */
export function decideAfterRound(
  scores: TeamValues,
  turns: TeamValues,
  targetScore: number,
): GameEnd {
  if (turns[1] !== turns[2]) {
    return GOES_ON;
  }
  if (Math.max(scores[1], scores[2]) < targetScore || scores[1] === scores[2]) {
    return GOES_ON;
  }
  return { over: true, winnerTeam: leaderOf(scores) };
}

/**
 * The end of a game whose words ran out: at once, whatever the circle, by
 * score; equal scores are a draw (decision of 27.12.2026).
 */
export function decideWithoutWords(scores: TeamValues): GameEnd {
  return { over: true, winnerTeam: scores[1] === scores[2] ? null : leaderOf(scores) };
}

function leaderOf(scores: TeamValues): TeamNumber {
  return scores[1] > scores[2] ? 1 : 2;
}
