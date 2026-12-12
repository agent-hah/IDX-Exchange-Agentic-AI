import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import nodemailer from "nodemailer";
import { config, emailPassword } from "../../config.ts";
import { redactSecrets } from "./guard.ts";
import type { EmailDraft } from "./types.ts";

/**
 * Week 11 — how an approved email leaves the machine.
 *
 *   gmail   nodemailer over Gmail SMTP, with EMAIL_USER and a Gmail App Password
 *   outbox  nothing is sent: the email is written to outbox/<time>-<id>.eml,
 *           which opens in Mail/Outlook exactly as the recipient would see it
 *
 * EMAIL_TRANSPORT=auto (the default) uses Gmail when both credentials are set,
 * otherwise the outbox. Errors are passed through redactSecrets() so an SMTP
 * failure can't put the password into a log or a chat reply.
 */

export interface SendResult {
  transport: "gmail" | "outbox";
  messageId: string;
  location?: string; // outbox file path
}

export interface EmailTransport {
  name: "gmail" | "outbox";
  send(d: EmailDraft): Promise<SendResult>;
}

function message(d: EmailDraft) {
  return {
    from: config.email.from,
    to: d.to,
    subject: d.subject,
    html: d.html,
    text: d.text,
    headers: { "X-IDX-Draft-Id": d.id, "X-IDX-Email-Kind": d.kind },
  };
}

export function gmailTransport(user: string, password: string): EmailTransport {
  const transporter = nodemailer.createTransport({ service: "gmail", auth: { user, pass: password } });
  return {
    name: "gmail",
    async send(d) {
      try {
        const info = await transporter.sendMail(message(d));
        return { transport: "gmail", messageId: String(info.messageId ?? "") };
      } catch (err) {
        throw new Error(redactSecrets(`Gmail refused the email: ${(err as Error).message}`, [password]));
      }
    },
  };
}

export function outboxTransport(dir = config.email.outboxDir): EmailTransport {
  const transporter = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  return {
    name: "outbox",
    async send(d) {
      const info = await transporter.sendMail(message(d));
      await mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const location = join(dir, `${stamp}-${d.id}.eml`);
      await writeFile(location, info.message as Buffer);
      return { transport: "outbox", messageId: String(info.messageId ?? ""), location };
    },
  };
}

/** The transport EMAIL_TRANSPORT selects. Never logs credentials. */
export function getTransport(): EmailTransport {
  const { transport, user } = config.email;
  const password = emailPassword();
  if (transport === "outbox") return outboxTransport();
  if (user && password) return gmailTransport(user, password);
  if (transport === "gmail") {
    throw new Error("EMAIL_TRANSPORT=gmail needs EMAIL_USER and EMAIL_PASSWORD (a Gmail App Password) in .env");
  }
  return outboxTransport();
}

/** For status messages: "Gmail (as jo•••@gmail.com)" or "the local outbox". */
export function describeTransport(t: EmailTransport): string {
  return t.name === "gmail" ? "Gmail" : "the local outbox (no Gmail App Password set, so nothing left this computer)";
}
