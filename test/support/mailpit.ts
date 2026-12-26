import { inject } from 'vitest';

/** An email as Mailpit stores it (the fields the tests read). */
export interface MailpitMessage {
  ID: string;
  Subject: string;
  From: { Name: string; Address: string };
  To: { Name: string; Address: string }[];
  HTML: string;
  Text: string;
}

interface MailpitSearch {
  messages: { ID: string }[];
}

/**
 * The Mailpit container of the e2e run (test/setup/containers.global-setup.ts),
 * through its REST API: the mail goes over real SMTP, as in production.
 */
export class Mailpit {
  private readonly baseUrl = inject('mailpitUrl');

  /** Removes every stored email. */
  async clear(): Promise<void> {
    await this.call('/api/v1/messages', { method: 'DELETE' });
  }

  /** Waits for the email to `to` (the queue sends it after the response) and returns it whole. */
  async waitForMessageTo(to: string): Promise<MailpitMessage> {
    const query = new URLSearchParams({ query: `to:"${to}"` });
    const id = await vi.waitFor(
      async () => {
        const { messages } = (await this.call(`/api/v1/search?${query}`)) as MailpitSearch;
        if (messages.length !== 1) throw new Error(`${messages.length} emails to ${to}`);
        return messages[0]!.ID;
      },
      { timeout: 10_000, interval: 100 },
    );
    return (await this.call(`/api/v1/message/${id}`)) as MailpitMessage;
  }

  private async call(path: string, init?: RequestInit): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${path}`, init);
    if (!response.ok) throw new Error(`Mailpit ${path}: ${response.status}`);
    const type = response.headers.get('content-type') ?? '';
    return type.includes('application/json') ? await response.json() : undefined;
  }
}

/** The link of an email's HTML that starts with `prefix`, e.g. http://localhost:5173/activate. */
export function linkIn(message: MailpitMessage, prefix: string): URL {
  for (const [, href] of message.HTML.matchAll(/href="([^"]+)"/g)) {
    const url = new URL(href!.replaceAll('&amp;', '&'));
    if (`${url.origin}${url.pathname}` === prefix) return url;
  }
  throw new Error(`No ${prefix} link in "${message.Subject}"`);
}
