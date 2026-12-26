import { Injectable } from '@nestjs/common';
import type { Mailable, MailRenderContext } from '@nestjs/mail';

import { DEFAULT_LOCALE, type Locale } from '../../common/index.js';
import { QueuedMail } from '../../email/email.registry.js';
import type { EmailChangedMailData } from '../auth.types.js';

const SUBJECTS: Record<Locale, string> = {
  en: 'Your Alias Online email has been changed',
  ru: 'Email аккаунта Alias Online изменён',
  uk: 'Email акаунта Alias Online змінено',
};

/** Sent to the old address once the change is confirmed: the owner learns of a takeover. */
@QueuedMail('email-changed')
@Injectable()
export class EmailChangedMail implements Mailable<EmailChangedMailData> {
  render(data: EmailChangedMailData, { locale }: MailRenderContext) {
    return {
      subject: SUBJECTS[(locale as Locale | undefined) ?? DEFAULT_LOCALE] ?? SUBJECTS.en,
      template: 'email-changed',
      context: data,
    };
  }
}
