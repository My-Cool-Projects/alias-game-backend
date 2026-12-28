import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';

import { sqlStringList } from '../common/index.js';
import { ANSWER_MAX_LENGTH } from '../game/game.constants.js';
import { Round } from '../game/round.entity.js';
import { Room } from '../rooms/room.entity.js';
import { User } from '../users/user.entity.js';
import { MESSAGE_KINDS, MESSAGE_MAX_LENGTH } from './chat.constants.js';
import type { MessageKind } from './chat.types.js';

/**
 * A chat message delivered to a room; kept after the game (security rules),
 * with no way to read old games' chats. A client sends each message with its
 * own id: sent again, it is the same message.
 */
@Entity('messages')
@Index('messagesRoomIdx', ['roomId', 'id'])
@Index('messagesRoundIdx', ['roundId'])
@Index('messagesClientUq', ['userId', 'clientId'], { unique: true })
@Check('messagesKindCheck', `"kind" IN (${sqlStringList(MESSAGE_KINDS)})`)
@Check(
  'messagesAnswerLengthCheck',
  `"kind" <> 'answer' OR char_length("body") <= ${ANSWER_MAX_LENGTH}`,
)
export class Message {
  /** bigint: arrives as a string from the driver. */
  @PrimaryGeneratedColumn('identity', {
    name: 'id',
    type: 'bigint',
    generatedIdentity: 'ALWAYS',
    primaryKeyConstraintName: 'messagesPk',
  })
  id!: string;

  @Column({ name: 'roomId', type: 'uuid' })
  roomId!: string;

  @ManyToOne(() => Room, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'roomId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'messagesRoomFk',
  })
  room?: Relation<Room>;

  /** The round it was written in: hints and answers; NULL for a plain message. */
  @Column({ name: 'roundId', type: 'uuid', nullable: true })
  roundId!: string | null;

  @ManyToOne(() => Round, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'roundId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'messagesRoundFk',
  })
  round?: Relation<Round>;

  @Column({ name: 'userId', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User)
  @JoinColumn({
    name: 'userId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'messagesUserFk',
  })
  user?: Relation<User>;

  /** The sender's id of the message: a repeated send is the same message. */
  @Column({ name: 'clientId', type: 'uuid' })
  clientId!: string;

  @Column({ name: 'kind', type: 'varchar', length: 12 })
  kind!: MessageKind;

  @Column({ name: 'body', type: 'varchar', length: MESSAGE_MAX_LENGTH })
  body!: string;

  @CreateDateColumn({ name: 'createdAt', type: 'timestamptz' })
  createdAt!: Date;
}
