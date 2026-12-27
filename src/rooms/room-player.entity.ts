import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  type Relation,
} from 'typeorm';

import { User } from '../users/user.entity.js';
import { Room } from './room.entity.js';
import { TEAM_NUMBERS } from './rooms.constants.js';
import type { TeamNumber } from './rooms.types.js';

/**
 * A player in a room. The row goes when the player leaves; a user is in one
 * room at a time (the unique index on `userId`).
 */
@Entity('room_players')
@Index('roomPlayersUserUq', ['userId'], { unique: true })
@Check('roomPlayersTeamNoCheck', `"teamNo" IN (${TEAM_NUMBERS.join(', ')})`)
export class RoomPlayer {
  @PrimaryColumn({ name: 'roomId', type: 'uuid', primaryKeyConstraintName: 'roomPlayersPk' })
  roomId!: string;

  @PrimaryColumn({ name: 'userId', type: 'uuid', primaryKeyConstraintName: 'roomPlayersPk' })
  userId!: string;

  @ManyToOne(() => Room, (room) => room.players, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'roomId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'roomPlayersRoomFk',
  })
  room?: Relation<Room>;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'userId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'roomPlayersUserFk',
  })
  user?: Relation<User>;

  /** NULL until the player picks a team; a game starts only when everyone has. */
  @Column({ name: 'teamNo', type: 'smallint', nullable: true })
  teamNo!: TeamNumber | null;

  /** The host passes to the player who joined first. */
  @CreateDateColumn({ name: 'joinedAt', type: 'timestamptz' })
  joinedAt!: Date;
}
