import { Injectable } from '@nestjs/common';

import { DataSource } from 'typeorm';

import {
  foreignKeyViolationConstraint,
  uniqueViolationConstraint,
  ValidationErrorCode,
  validationFailed,
  type FieldValidationError,
  type Locale,
} from '../common/index.js';
import { checkWordText } from './word-text.js';
import type { Word } from './word.entity.js';
import { themeNotFound, wordExists, wordNotFound, wordRetired } from './words.errors.js';
import { WordsRepository } from './words.repository.js';
import type { AddedWords, NewWords, WordChanges, WordFilter, WordPage } from './words.types.js';

/**
 * Words of the dictionary, for the admin routes. A word is never edited or
 * deleted, since rooms play the dictionary of their creation time: a change
 * retires it and adds a new row, a delete retires it.
 */
@Injectable()
export class WordsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly words: WordsRepository,
  ) {}

  async list(filter: WordFilter): Promise<WordPage<Word>> {
    const rows = await this.words.findPage(filter);
    const items = rows.slice(0, filter.limit);
    return {
      items,
      nextCursor: rows.length > filter.limit ? items[items.length - 1]!.id : null,
    };
  }

  /** Adds the words the theme does not have yet; all are checked first. */
  async add({ themeId, language, texts }: NewWords): Promise<AddedWords<Word>> {
    const problems: FieldValidationError[] = [];
    const checked = texts.map((text, index) => {
      const result = checkWordText(text, language);
      if ('code' in result) problems.push({ field: `texts.${index}`, code: result.code });
      return 'text' in result ? result.text : '';
    });
    if (problems.length > 0) throw validationFailed(problems);

    const unique = new Map<string, string>();
    for (const text of checked) {
      if (!unique.has(text.toLowerCase())) unique.set(text.toLowerCase(), text);
    }
    let added: Word[];
    try {
      added = await this.words.insertMissing(
        [...unique.values()].map((text) => ({ themeId, language, text })),
      );
    } catch (error) {
      if (foreignKeyViolationConstraint(error) === 'wordsThemeFk') throw themeNotFound();
      throw error;
    }

    // In the order of the request; a word is added once, its repeats are skipped.
    const byNorm = new Map(added.map((word) => [word.textNorm, word]));
    const ordered = [...unique.keys()].flatMap((norm) => byNorm.get(norm) ?? []);
    const pending = new Set(byNorm.keys());
    const skipped = checked.filter((text) => !pending.delete(text.toLowerCase()));
    return { added: ordered, skipped };
  }

  /** Retires the word and adds the new spelling or theme; returns the new row. */
  async update(id: number, changes: WordChanges): Promise<Word> {
    if (changes.text === undefined && changes.themeId === undefined) {
      throw validationFailed([{ field: '', code: ValidationErrorCode.NOTHING_TO_UPDATE }]);
    }

    try {
      return await this.dataSource.transaction(async (manager) => {
        // Locked: of two concurrent changes, the second finds the word retired.
        const word = await this.words.findForUpdate(manager, id);
        if (!word) throw wordNotFound();
        if (word.retiredAt) throw wordRetired();

        const text =
          changes.text === undefined ? word.text : this.text(changes.text, word.language);
        const themeId = changes.themeId ?? word.themeId;
        if (text === word.text && themeId === word.themeId) return word;

        await this.words.retire(id, manager);
        return await this.words.insert(manager, { themeId, language: word.language, text });
      });
    } catch (error) {
      if (uniqueViolationConstraint(error) === 'wordsLiveTextUq') throw wordExists();
      if (foreignKeyViolationConstraint(error) === 'wordsThemeFk') throw themeNotFound();
      throw error;
    }
  }

  /** Retires the word; rooms created before keep it. A retired word stays as it is. */
  async retire(id: number): Promise<void> {
    if (!(await this.words.retire(id)) && !(await this.words.exists(id))) throw wordNotFound();
  }

  private text(text: string, language: Locale): string {
    const result = checkWordText(text, language);
    if ('code' in result) throw validationFailed([{ field: 'text', code: result.code }]);
    return result.text;
  }
}
