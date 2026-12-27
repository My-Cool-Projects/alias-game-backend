import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import { EntityManager, IsNull, Repository } from 'typeorm';

import { Word } from './word.entity.js';
import type { NewWord, PoolSource, PoolWord, WordFilter } from './words.types.js';

/** LIKE treats these as wildcards; a search matches them as typed. */
const LIKE_SPECIAL = /[\\%_]/g;

/**
 * Queries on words. Words are never edited or deleted: a change retires the
 * row and adds another. Methods that take an EntityManager run in the
 * caller's transaction.
 */
@Injectable()
export class WordsRepository {
  constructor(@InjectRepository(Word) private readonly words: Repository<Word>) {}

  /** Words by id after the cursor, one more than the limit (to tell whether a next page exists). */
  async findPage(filter: WordFilter): Promise<Word[]> {
    const query = this.words
      .createQueryBuilder('word')
      .orderBy('word.id', 'ASC')
      .limit(filter.limit + 1);
    if (filter.language) query.andWhere('word.language = :language', filter);
    if (filter.themeId !== undefined) query.andWhere('word.themeId = :themeId', filter);
    if (filter.status === 'live') query.andWhere('word.retiredAt IS NULL');
    if (filter.status === 'retired') query.andWhere('word.retiredAt IS NOT NULL');
    if (filter.after !== undefined) query.andWhere('word.id > :after', filter);
    if (filter.search) {
      const pattern = `%${filter.search.toLowerCase().replaceAll(LIKE_SPECIAL, '\\$&')}%`;
      query.andWhere('word.textNorm LIKE :pattern', { pattern });
    }
    return await query.getMany();
  }

  /**
   * The words of a theme and language in the dictionary as it was at `asOf`:
   * added by then and not retired by then.
   */
  async findInVersion({ language, themeId, asOf }: PoolSource): Promise<PoolWord[]> {
    return await this.words
      .createQueryBuilder('word')
      .select(['word.id', 'word.text', 'word.textNorm'])
      .where('word.language = :language AND word.themeId = :themeId', { language, themeId })
      .andWhere('word.addedAt <= :asOf', { asOf })
      .andWhere('(word.retiredAt IS NULL OR word.retiredAt > :asOf)', { asOf })
      .orderBy('word.id', 'ASC')
      .getMany();
  }

  async exists(id: number): Promise<boolean> {
    return await this.words.existsBy({ id });
  }

  /** The word, locked until the transaction ends. */
  async findForUpdate(manager: EntityManager, id: number): Promise<Word | null> {
    return await manager
      .getRepository(Word)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  /**
   * Inserts the words a theme does not have live yet (regardless of case) and
   * returns them; the others are left out, also when a concurrent request
   * adds them first. An unknown theme fails with a foreign key violation.
   */
  async insertMissing(words: NewWord[]): Promise<Word[]> {
    const result = await this.words
      .createQueryBuilder()
      .insert()
      .into(Word)
      .values(words.map((word) => ({ ...word, textNorm: word.text.toLowerCase() })))
      .orIgnore()
      .returning('*')
      .execute();
    return result.raw as Word[];
  }

  /** Inserts the word; a live one with the same text fails with a unique violation. */
  async insert(manager: EntityManager, word: NewWord): Promise<Word> {
    const result = await manager
      .createQueryBuilder()
      .insert()
      .into(Word)
      .values({ ...word, textNorm: word.text.toLowerCase() })
      .returning('*')
      .execute();
    return (result.raw as Word[])[0]!;
  }

  /**
   * Retires a live word at the database's time, the clock of `addedAt`; false
   * when there is no live word with this id.
   */
  async retire(id: number, manager: EntityManager = this.words.manager): Promise<boolean> {
    const { affected } = await manager
      .getRepository(Word)
      .update({ id, retiredAt: IsNull() }, { retiredAt: () => 'now()' });
    return affected === 1;
  }
}
