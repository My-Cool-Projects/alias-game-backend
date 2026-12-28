import { ApiProperty } from '@nestjs/swagger';

import { LOCALES, type Locale } from '../../common/index.js';
import { ThemeTitlesDto } from '../../words/dto/theme-titles.dto.js';
import { ROOM_STATUSES, ROUND_SECONDS, TEAM_NUMBERS } from '../rooms.constants.js';
import type { RoomStatus, RoomView, RoundSeconds, TeamNumber } from '../rooms.types.js';

/** The scoring rules of a room, copied from the defaults when it was created. */
export class RoomRulesDto {
  /** Which fields to expect; 1 for now. */
  @ApiProperty({ type: 'integer', enum: [1] })
  schemaVersion!: 1;

  /** Points for a guessed word. */
  @ApiProperty({ type: 'integer', example: 1 })
  guessPoints!: number;

  /** Points taken for a skipped word. */
  @ApiProperty({ type: 'integer', example: 1 })
  skipPenalty!: number;

  /** Points taken for an explainer violation. */
  @ApiProperty({ type: 'integer', example: 1 })
  violationPenalty!: number;

  /** Skips an explainer has per round. */
  @ApiProperty({ type: 'integer', example: 3 })
  skipLimit!: number;

  /** Guessed words in a row, without a skip, for the streak bonus. */
  @ApiProperty({ type: 'integer', example: 5 })
  streakLength!: number;

  /** Points of the streak bonus, given once per round. */
  @ApiProperty({ type: 'integer', example: 1 })
  streakBonus!: number;
}

export class RoomThemeDto {
  @ApiProperty({ type: 'integer', example: 1 })
  id!: number;

  @ApiProperty({ example: 'animals' })
  code!: string;

  /** In every interface language: the frontend shows the user's. */
  titles!: ThemeTitlesDto;
}

export class RoomPlayerDto {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ example: 'Player_1' })
  nickname!: string;

  /** null until the player picks a team. */
  @ApiProperty({ type: 'integer', enum: TEAM_NUMBERS, nullable: true, example: null })
  teamNo!: TeamNumber | null;

  joinedAt!: Date;
}

/** A room as its players and those about to join see it. */
export class RoomDto {
  /** What players type or follow a link with. */
  @ApiProperty({ example: 'K7P2QX9M' })
  code!: string;

  /** The game language. */
  @ApiProperty({ enum: LOCALES, example: 'ru' })
  language!: Locale;

  theme!: RoomThemeDto;

  @ApiProperty({ type: 'integer', enum: ROUND_SECONDS, example: 60 })
  roundSeconds!: RoundSeconds;

  /** The score that wins. */
  @ApiProperty({ type: 'integer', example: 30 })
  targetScore!: number;

  rules!: RoomRulesDto;

  /** lobby: players gather and pick teams; playing: a game is running. */
  @ApiProperty({ enum: ROOM_STATUSES.filter((status) => status !== 'closed'), example: 'lobby' })
  status!: RoomStatus;

  /** The user id of the host: who may change the settings, remove players and start the game. */
  @ApiProperty({ format: 'uuid' })
  hostId!: string;

  createdAt!: Date;

  /**
   * Goes up with every change of the players, their teams, the host or the
   * settings; the same number as in the socket's `room:state`.
   */
  @ApiProperty({ type: 'integer', minimum: 0, example: 3 })
  version!: number;

  /** In the order they joined: when the host leaves, the first one becomes the host. */
  players!: RoomPlayerDto[];

  static of(room: RoomView): RoomDto {
    return {
      code: room.code,
      language: room.language,
      theme: { id: room.theme.id, code: room.theme.code, titles: { ...room.theme.titles } },
      roundSeconds: room.roundSeconds,
      targetScore: room.targetScore,
      rules: { ...room.rules },
      status: room.status,
      hostId: room.hostId,
      createdAt: room.createdAt,
      version: room.version,
      players: room.players.map((player) => ({ ...player })),
    };
  }
}
