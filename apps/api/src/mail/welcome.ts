import { randomInt } from 'node:crypto';
import type { MailMessage } from './mailer.js';

/** Una cuenta que el correo de bienvenida presenta: para qué sirve, el usuario y la contraseña temporal. */
export interface WelcomeAccount {
  /** «Cuenta de trabajo» o «Su cuenta de socio». */
  title: string;
  /** Perfil o alcance, por ejemplo «Administrador de aportaciones y Administrador Cuenta General». */
  profile: string;
  /** Qué puede hacer con ella, en una frase. */
  purpose: string;
  username: string;
  password: string;
}

export interface WelcomeInput {
  to: string;
  name: string;
  coop: string;
  /** Dirección del sitio; sin ella el correo no lleva botón. */
  appUrl: string | null;
  accounts: WelcomeAccount[];
  /** `reset`: la administración le asignó una contraseña temporal nueva a una cuenta que ya existía. */
  kind?: 'welcome' | 'reset';
}

/** Sin letras ni números que se confundan al copiarlos a mano (0/O, 1/l/I). */
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
const pick = (set: string, n: number): string => Array.from({ length: n }, () => set[randomInt(set.length)]).join('');

/** Contraseña temporal fácil de copiar y que cumple la política (≥ 10, letras y números): «Kq7m-Xa4t-9Hpw». */
export function temporaryPassword(): string {
  const block = () => {
    const chars = [...pick(LETTERS, 3), pick(DIGITS, 1)];
    // El dígito en una posición al azar del bloque.
    for (let i = chars.length - 1; i > 0; i -= 1) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j] as string, chars[i] as string]; }
    return chars.join('');
  };
  return `${block()}-${block()}-${block()}`;
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** Colores de la marca (apps/web/src/styles.css). */
const C = { navy: '#16264f', blue: '#1f3f8f', yellow: '#f4b91a', green: '#2e9a48', orange: '#ef7f22', red: '#d7262e', ink: '#1c2333', muted: '#5a6172', line: '#e2e2dc', paper: '#f4f4f1', soft: '#eceef4' };

/**
 * Correo de apertura de la cuenta en línea. HTML con tablas y estilos en línea (Outlook y Gmail ignoran las hojas de estilo);
 * el logo es una imagen del propio sitio y, si el lector la bloquea, el membrete se lee igual.
 * Lleva la contraseña temporal: el sistema obliga a cambiarla al entrar por primera vez.
 */
export function welcomeMessage(w: WelcomeInput): MailMessage {
  const many = w.accounts.length > 1;
  const reset = w.kind === 'reset';
  const subject = reset ? `${w.coop}: su contraseña temporal nueva` : `Bienvenida a ${w.coop}: ${many ? 'sus cuentas' : 'su cuenta'} en línea`;
  const intro = reset
    ? `La administración de ${w.coop} le asignó una contraseña temporal nueva. La anterior ya no sirve.`
    : many
      ? `Le abrimos dos cuentas en el sistema en línea de ${w.coop}. Cada una tiene su propio usuario y su propia contraseña temporal.`
      : `Le abrimos una cuenta en el sistema en línea de ${w.coop}.`;
  const kicker = reset ? 'Contraseña temporal nueva' : 'Apertura de cuenta en línea';
  const heading = reset ? `Buen día, ${w.name}` : `Le damos la bienvenida, ${w.name}`;
  const steps = [
    w.appUrl ? `Entre a ${w.appUrl}` : 'Entre al sistema en línea de la cooperativa',
    'Escriba su usuario y la contraseña temporal tal como aparecen aquí.',
    'El sistema le pedirá una contraseña nueva, que solo usted conozca: al menos 10 caracteres, con letras y números.'];
  const care = 'Nadie de la cooperativa le pedirá su contraseña por teléfono, por mensaje ni por correo. Si usted no esperaba este correo, avísenos y no use estos datos.';

  const text = [
    `Buen día, ${w.name}:`, '', intro, '',
    ...w.accounts.flatMap((a) => [`${a.title}: ${a.profile}`, a.purpose, `  Usuario: ${a.username}`, `  Contraseña temporal: ${a.password}`, '']),
    'Para entrar:', ...steps.map((s, i) => `${i + 1}. ${s}`), '',
    care, '', 'Atentamente,', w.coop, '',
    'Este es un mensaje automático; por favor no responda a este correo.'].join('\r\n');

  const logo = w.appUrl ? `<img src="${esc(w.appUrl)}/android-chrome-192x192.png" width="56" height="56" alt="" style="display:block;border:0;border-radius:10px;background:#ffffff">` : '';
  const stripe = [[C.blue, 25], [C.yellow, 25], [C.green, 25], [C.orange, 15], [C.red, 10]]
    .map(([color, w]) => `<td width="${w}%" style="height:6px;line-height:6px;font-size:0;background:${color}">&nbsp;</td>`).join('');
  const account = (a: WelcomeAccount) => `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;margin:0 0 16px;border:1px solid ${C.line};border-left:4px solid ${C.green};border-radius:8px">
<tr><td style="padding:16px 18px">
<p style="margin:0 0 2px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:${C.muted}">${esc(a.title)}</p>
<p style="margin:0 0 6px;font-size:17px;font-weight:bold;color:${C.navy}">${esc(a.profile)}</p>
<p style="margin:0 0 14px;font-size:14px;color:${C.muted}">${esc(a.purpose)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:15px">
<tr><td style="padding:8px 0;border-top:1px solid #eeeeea;color:${C.muted};width:42%">Usuario</td><td style="padding:8px 0;border-top:1px solid #eeeeea;text-align:right;font-family:Consolas,Menlo,monospace;font-size:16px"><strong>${esc(a.username)}</strong></td></tr>
<tr><td style="padding:8px 0;border-top:1px solid #eeeeea;color:${C.muted}">Contraseña temporal</td><td style="padding:8px 0;border-top:1px solid #eeeeea;text-align:right"><span style="display:inline-block;padding:4px 10px;background:${C.soft};border-radius:6px;font-family:Consolas,Menlo,monospace;font-size:17px;letter-spacing:.04em;color:${C.navy}"><strong>${esc(a.password)}</strong></span></td></tr>
</table>
</td></tr></table>`;
  const button = w.appUrl ? `
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 22px"><tr><td style="border-radius:8px;background:${C.navy}">
<a href="${esc(w.appUrl)}" style="display:inline-block;padding:13px 26px;font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:8px">Entrar a mi cuenta</a>
</td></tr></table>` : '';

  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.paper};font-family:Arial,Helvetica,sans-serif;color:${C.ink}">
<span style="display:none;max-height:0;overflow:hidden">Su usuario y su contraseña temporal para entrar a ${esc(w.coop)}.</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.paper}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid ${C.line};border-radius:10px;overflow:hidden">
<tr><td style="background:${C.navy};padding:22px 26px">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
${logo ? `<td style="padding-right:14px;vertical-align:middle">${logo}</td>` : ''}
<td style="vertical-align:middle">
<p style="margin:0;font-size:24px;font-weight:bold;letter-spacing:.08em;color:#ffffff">coopasaportes</p>
${w.coop.trim().toUpperCase() === 'coopasaportes' ? '' : `<p style="margin:2px 0 0;font-size:13px;color:#c9d1e6">${esc(w.coop)}</p>`}
</td></tr></table>
</td></tr>
<tr><td style="padding:0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>${stripe}</tr></table></td></tr>
<tr><td style="padding:28px 26px 8px">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:${C.green}"><strong>${esc(kicker)}</strong></p>
<p style="margin:0 0 14px;font-size:22px;font-weight:bold;color:${C.navy}">${esc(heading)}</p>
<p style="margin:0 0 20px;font-size:16px;line-height:1.5">${esc(intro)}</p>
${w.accounts.map(account).join('\n')}
${button}
<p style="margin:0 0 8px;font-size:15px"><strong>Para entrar</strong></p>
<ol style="margin:0 0 20px;padding-left:22px;font-size:15px;line-height:1.6">${steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px"><tr><td style="padding:12px 14px;background:#fff6dd;border-radius:6px;font-size:14px;line-height:1.5;color:#5b4300">${esc(care)}</td></tr></table>
<p style="margin:0 0 26px;font-size:15px">Atentamente,<br><strong>${esc(w.coop)}</strong></p>
</td></tr>
<tr><td style="padding:14px 26px;background:${C.soft};font-size:12px;color:${C.muted};text-align:center">Este es un mensaje automático; por favor no responda a este correo.</td></tr>
</table>
</td></tr></table>
</body></html>`;
  return { to: w.to, subject, text, html };
}
