import nodemailer from 'nodemailer';

export interface MailConfig {
  host: string;
  port: number;
  /** true = TLS desde el inicio (puerto 465); false = STARTTLS (puerto 587). */
  secure: boolean;
  user: string | null;
  pass: string | null;
  /** Remitente visible, por ejemplo «coopasaportes <avisos@coopasaportes.hn>». */
  from: string;
}

export interface MailMessage { to: string; subject: string; text: string; html: string }

export interface Mailer {
  readonly from: string;
  readonly host: string;
  send(m: MailMessage): Promise<void>;
  /** Comprueba la conexión y el usuario con el servidor SMTP sin enviar nada. */
  verify(): Promise<void>;
}

/** Lee SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS y SMTP_FROM. Sin SMTP_HOST no hay correo. */
export function mailConfigFrom(env: NodeJS.ProcessEnv): MailConfig | null {
  const host = env.SMTP_HOST?.trim();
  if (!host) return null;
  const port = Number(env.SMTP_PORT || 587);
  const user = env.SMTP_USER?.trim() || null;
  const from = env.SMTP_FROM?.trim() || user;
  if (!from) throw new Error('SMTP_FROM (o SMTP_USER) es obligatorio cuando se define SMTP_HOST');
  return {
    host, port,
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465,
    user, pass: env.SMTP_PASS ?? null, from};
}

export function createMailer(c: MailConfig): Mailer {
  const transport = nodemailer.createTransport({
    host: c.host, port: c.port, secure: c.secure,
    ...(c.user ? { auth: { user: c.user, pass: c.pass ?? '' } } : {}),
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000});
  return {
    from: c.from, host: c.host,
    async send(m) { await transport.sendMail({ from: c.from, to: m.to, subject: m.subject, text: m.text, html: m.html }); },
    async verify() { await transport.verify(); }};
}

export const looksLikeEmail = (s: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
