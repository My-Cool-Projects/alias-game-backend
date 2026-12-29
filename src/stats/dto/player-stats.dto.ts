import { ApiProperty } from '@nestjs/swagger';

import type { PlayerStats } from '../stats.types.js';

/**
 * The signed-in player's own statistics, as GET /me/stats returns them. A
 * game counts once it ended with a result (by score or with no word left),
 * for the players still in it then; games ended without one (abandoned,
 * interrupted) never count. The words count in every game with a result.
 */
export class PlayerStatsDto implements PlayerStats {
  @ApiProperty({ minimum: 0, description: 'Games played to their end: wins + draws + losses.' })
  games!: number;

  @ApiProperty({ minimum: 0 })
  wins!: number;

  @ApiProperty({ minimum: 0 })
  draws!: number;

  @ApiProperty({ minimum: 0 })
  losses!: number;

  @ApiProperty({ minimum: 0, description: 'Words the player guessed.' })
  wordsGuessed!: number;

  @ApiProperty({ minimum: 0, description: 'Words guessed while the player explained.' })
  wordsExplained!: number;

  @ApiProperty({ minimum: 0, description: 'Words the player skipped as the explainer.' })
  wordsSkipped!: number;
}
