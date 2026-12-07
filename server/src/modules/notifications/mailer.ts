// Sending email. The rest of the code only knows the small `Mailer` interface, so tests can use a
// fake one and production could swap SMTP for an email API (SES, Postmark, ...) in one place.
import nodemailer from 'nodemailer';
import type { EmailContent } from './order-confirmation.js';

export interface EmailMessage extends EmailContent {
  to: string;
  /**
   * Stable id for this logical email. If we crash after sending but before recording "sent", the
   * retry sends the same Message-ID, so mail systems (and support staff) can see it is a repeat.
   */
  messageId: string;
}

export interface Mailer {
  send(message: EmailMessage): Promise<void>;
}

export function createSmtpMailer(opts: { host: string; port: number; from: string }): Mailer {
  const transport = nodemailer.createTransport({
    host: opts.host,
    port: opts.port,
    secure: false, // Mailpit locally; production would use TLS and credentials
    // Fail instead of hanging when the SMTP server is unreachable or stuck: the job is retried.
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    socketTimeout: 10_000,
  });
  return {
    async send(message) {
      await transport.sendMail({
        from: opts.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        messageId: message.messageId,
      });
    },
  };
}

/**
 * Demo only: makes a share of sends fail (EMAIL_FAILURE_RATE), to show retries in Bull Board and
 * on the order timeline without breaking a real mail server.
 */
export function withSimulatedFailures(
  mailer: Mailer,
  failureRate: number,
  random: () => number = Math.random,
): Mailer {
  if (failureRate <= 0) return mailer;
  return {
    async send(message) {
      if (random() < failureRate) {
        throw new Error(`Simulated email provider failure (EMAIL_FAILURE_RATE=${failureRate})`);
      }
      await mailer.send(message);
    },
  };
}
