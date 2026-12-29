/** The data of a `record-game` job. */
export interface RecordGameJob {
  gameId: string;
}

/** A player's own statistics, all zero before their first finished game. */
export interface PlayerStats {
  games: number;
  wins: number;
  draws: number;
  losses: number;
  wordsGuessed: number;
  wordsExplained: number;
  wordsSkipped: number;
}
