import { Injectable } from '@nestjs/common';
import type { Mailable, MailRenderContext } from '@nestjs/mail';

import { DEFAULT_LOCALE, type Locale } from '../../common/index.js';
import { QueuedMail } from '../../email/email.registry.js';
import type { EmailChangeMailData } from '../auth.types.js';

const SUBJECTS: Record<Locale, string> = {
  en: 'Confirm your new Alias Online email',
  ru: 'Подтвердите новый email Alias Online',
  uk: 'Підтвердіть новий email Alias Online',
};

/** Sent to the new address: the link that moves the account to it. */
@QueuedMail('email-change')
@Injectable()
export class EmailChangeMail implements Mailable<EmailChangeMailData> {
  render(data: EmailChangeMailData, { locale }: MailRenderContext) {
    return {
      subject: SUBJECTS[(locale as Locale | undefined) ?? DEFAULT_LOCALE] ?? SUBJECTS.en,
      template: 'email-change',
      context: data,
    };
  }
}
