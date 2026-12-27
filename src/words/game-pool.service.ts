import { Inject, Injectable } from '@nestjs/common';

import type { Redis } from 'ioredis';

import { shuffle } from '../common/index.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { gamePoolKey } from './words.constants.js';
import { WordsRepository } from './words.repository.js';
import type { PoolSource, PoolWord } from './words.types.js';

/** Words per RPUSH: keeps each command small for large themes. */
const PUSH_CHUNK = 1000;

/**
 * The words of a game, shuffled, as a Redis list: the game takes the next one
 * from the front, and puts a skipped or unfinished word back at the end. A
 * word therefore comes back only after every other word, and a guessed word
 * never: no repeats within a game. In Redis, so every app instance and a
 * restarted one see the same pool.
 *
 * The game loop calls these under its room lock; each call is one atomic
 * Redis command or transaction.
 */
@Injectable()
export class GamePoolService {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly words: WordsRepository,
  ) {}

  /**
   * Fills the pool of a new game, replacing an earlier game's, and returns
   * how many words it holds (0: the theme has none in this version).
   */
  async fill(roomId: string, source: PoolSource): Promise<number> {
    const key = gamePoolKey(roomId);
    const words = shuffle(await this.words.findInVersion(source)).map((word) => encode(word));
    const transaction = this.redis.multi().del(key);
    for (let start = 0; start < words.length; start += PUSH_CHUNK) {
      transaction.rpush(key, ...words.slice(start, start + PUSH_CHUNK));
    }
    await transaction.exec();
    return words.length;
  }

  /** The next word, taken out of the pool; null when no word is left. */
  async draw(roomId: string): Promise<PoolWord | null> {
    const value = await this.redis.lpop(gamePoolKey(roomId));
    return value === null ? null : decode(value);
  }

  /** Puts a drawn word back at the end: skipped, or not guessed when the round ended. */
  async putBack(roomId: string, word: PoolWord): Promise<void> {
    await this.redis.rpush(gamePoolKey(roomId), encode(word));
  }

  async size(roomId: string): Promise<number> {
    return await this.redis.llen(gamePoolKey(roomId));
  }

  /** Drops the pool when the game ends. */
  async clear(roomId: string): Promise<void> {
    await this.redis.del(gamePoolKey(roomId));
  }
}

function encode({ id, text, textNorm }: PoolWord): string {
  return JSON.stringify({ id, text, textNorm });
}

function decode(value: string): PoolWord {
  return JSON.parse(value) as PoolWord;
}
