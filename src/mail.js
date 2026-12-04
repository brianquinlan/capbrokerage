// Email: trade confirmations sent when a kid buys or sells, BCC'd to the
// parents (MAIL_BCC, or ADMIN_EMAILS if that isn't set).
//
// Sent over SMTP (see README: Gmail with an app password works). Best-effort:
// a trade never waits for or fails because of an email.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';
import { config } from './config.js';
import { tradeConfirmation, LOGO_CID } from './confirmation.js';
import { DUST_SHARES } from './util.js';

const logo = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'cap-logo.png'));

export class SmtpMailer {
  constructor({ host, port, user, pass }) {
    this.transport = nodemailer.createTransport({ host, port, secure: port === 465, auth: user ? { user, pass } : undefined });
  }
  async send(message) {
    return this.transport.sendMail(message);
  }
}

// Keeps messages instead of sending them: for `npm run dev` (see /dev/email) and tests.
export class MemoryMailer {
  constructor() {
    this.sent = [];
  }
  async send(message) {
    this.sent.push(message);
    return { messageId: `memory-${this.sent.length}` };
  }
}

export function createMailer({ demo }) {
  if (config.smtp.host) return new SmtpMailer(config.smtp);
  return demo ? new MemoryMailer() : null;
}

function fromAddress() {
  const from = config.mailFrom || config.smtp.user;
  return from.includes('<') ? from : { name: 'CAP Brokerage', address: from };
}

export function confirmationMessage({ user, account, tx, quote, snapshot, appUrl }) {
  const held = snapshot?.positions?.find((p) => p.symbol === tx.symbol)?.shares || 0;
  const { subject, html, text } = tradeConfirmation({
    tx,
    account,
    name: user.name,
    quote,
    cash: snapshot?.cash ?? 0,
    sharesHeld: held >= DUST_SHARES ? held : 0,
    appUrl,
    timezone: config.timezone,
  });
  const bcc = config.mailBcc.filter((e) => e !== user.email);
  return {
    from: fromAddress(),
    to: user.email,
    ...(bcc.length ? { bcc } : {}),
    subject,
    html,
    text,
    attachments: [{ filename: 'cap-brokerage.png', content: logo, contentType: 'image/png', cid: LOGO_CID }],
  };
}

// Fire and forget: logs instead of throwing.
export function sendTradeConfirmation(mailer, details) {
  if (!mailer) return;
  const { tx, user } = details;
  Promise.resolve()
    .then(() => mailer.send(confirmationMessage(details)))
    .then(() => console.log(`Emailed trade confirmation ${tx.id} to ${user.email}`))
    .catch((err) => console.error(`Trade confirmation email for ${tx.id} failed:`, err.message));
}
