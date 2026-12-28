import { randomInt } from 'node:crypto';

import { TEAM_NUMBERS } from '../rooms/rooms.constants.js';
import type { TeamNumber } from '../rooms/rooms.types.js';
import type { ExplainerCandidate } from './game.types.js';

/** The team of a game's first round, at random (decision of 28.12.2026). */
export function pickFirstTeam(): TeamNumber {
  return TEAM_NUMBERS[randomInt(TEAM_NUMBERS.length)]!;
}

/** The team that plays after this one: teams take turns. */
export function otherTeam(team: TeamNumber): TeamNumber {
  return team === 1 ? 2 : 1;
}

/**
 * The explainer of the team's next round (game rules, section 5): at random
 * among the candidates who explained the fewest rounds, so nobody explains
 * twice before every player has explained once. Every round counts, an
 * aborted one too (decision of 28.12.2026). Null when there is no candidate.
 *
 * @param candidates the team's players who can explain now, with their rounds
 *   as explainer in this game.
 */
export function pickExplainer(candidates: readonly ExplainerCandidate[]): string | null {
  if (candidates.length === 0) {
    return null;
  }
  const fewest = Math.min(...candidates.map(({ turns }) => turns));
  const due = candidates.filter(({ turns }) => turns === fewest);
  return due[randomInt(due.length)]!.userId;
}
