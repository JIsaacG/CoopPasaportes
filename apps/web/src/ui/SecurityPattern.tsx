import { useId, useMemo } from 'react';
import simbolo from '../assets/brand/coopasaportes-simbolo.svg';

/*
 * Patrón de seguridad coopasaportes para documentos de préstamo.
 *
 * Todo sale de la semilla del sello (HMAC que firma el servidor con su clave secreta): los parámetros de los
 * espirógrafos del fondo, las ondas del marco, la roseta y la huella de barras. Dos préstamos nunca tienen el
 * mismo patrón, y sin la clave del servidor no se puede producir el patrón que corresponde a un código válido.
 * Es determinista: el mismo préstamo en la misma etapa siempre se dibuja igual, así se puede comparar con el sistema.
 */

const C = { blue: '#1F3F8F', navy: '#16264F', green: '#2E9A48', orange: '#EF7F22', red: '#D7262E' };

/** Generador pseudoaleatorio determinista (sfc32) alimentado con los 128 primeros bits de la semilla. */
export function seededRandom(seedHex: string): () => number {
  const w = (i: number) => parseInt(seedHex.slice(i * 8, i * 8 + 8).padEnd(8, '0'), 16) >>> 0;
  let a = w(0), b = w(1), c = w(2), d = w(3);
  const next = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 24; i++) next();
  return next;
}

const fx = (n: number) => n.toFixed(2);
const toPath = (pts: [number, number][], close = true) => `M${pts.map(([x, y]) => `${fx(x)} ${fx(y)}`).join('L')}${close ? 'Z' : ''}`;
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
const between = (rnd: () => number, lo: number, hi: number) => lo + (hi - lo) * rnd();
const int = (rnd: () => number, lo: number, hi: number) => Math.floor(between(rnd, lo, hi + 1));

/** Hipotrocoide (espirógrafo) normalizada al radio `scale`, centrada en (cx, cy). */
function spiro(rnd: () => number, cx: number, cy: number, scale: number): string {
  let R = 0, r = 0, turns = 99;
  while (turns > 7) { R = int(rnd, 7, 15); r = int(rnd, 2, R - 2); turns = r / gcd(R, r); }
  const dd = r * between(rnd, 0.55, 1.45), k = (R - r) / r, max = R - r + dd, rot = between(rnd, 0, Math.PI * 2);
  const steps = Math.min(2600, 200 * turns), T = 2 * Math.PI * turns;
  const pts: [number, number][] = [];
  for (let i = 0; i < steps; i++) {
    const t = (T * i) / steps;
    const x = ((R - r) * Math.cos(t) + dd * Math.cos(k * t)) / max, y = ((R - r) * Math.sin(t) - dd * Math.sin(k * t)) / max;
    pts.push([cx + scale * (x * Math.cos(rot) - y * Math.sin(rot)), cy + scale * (x * Math.sin(rot) + y * Math.cos(rot))]);
  }
  return toPath(pts);
}

/** Anillo ondulado (rosa polar): radio base ± amplitud con `n` lóbulos. */
function wavyRing(cx: number, cy: number, base: number, amp: number, n: number, phase: number, m = 0): string {
  const pts: [number, number][] = [];
  for (let i = 0; i < 720; i++) {
    const t = (Math.PI * 2 * i) / 720;
    const rr = base + amp * Math.sin(n * t + phase) * (m ? Math.cos(m * t) : 1);
    pts.push([cx + rr * Math.cos(t), cy + rr * Math.sin(t)]);
  }
  return toPath(pts);
}

const safeId = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, '');

/** Fondo guilloché del documento: una tesela única por préstamo, repetida en toda la hoja. */
export function SecurityBackground({ seed }: { seed: string }) {
  const id = safeId(useId());
  const tile = useMemo(() => {
    const rnd = seededRandom(seed);
    const S = int(rnd, 150, 190), h = S / 2;
    const corner = spiro(rnd, 0, 0, S * 0.3);
    return {
      S, ox: int(rnd, 0, S), oy: int(rnd, 0, S),
      a: spiro(rnd, h, h, S * 0.46), b: spiro(rnd, h, h, S * 0.34), corner,
      rings: [0, 1, 2].map((i) => wavyRing(h, h, S * (0.14 + i * 0.05), S * 0.025, int(rnd, 9, 17), between(rnd, 0, 6.28)))};
  }, [seed]);
  return (
    <svg className="ld-bg" aria-hidden="true" focusable="false">
      <defs>
        <pattern id={`g${id}`} width={tile.S} height={tile.S} patternUnits="userSpaceOnUse" patternTransform={`translate(${tile.ox} ${tile.oy})`}>
          <g fill="none" strokeWidth="0.45">
            <path d={tile.a} stroke={C.blue} strokeOpacity="0.2" />
            <path d={tile.b} stroke={C.green} strokeOpacity="0.2" />
            {[[0, 0], [tile.S, 0], [0, tile.S], [tile.S, tile.S]].map(([x, y]) => (
              <path key={`${x}-${y}`} d={tile.corner} transform={`translate(${x} ${y})`} stroke={C.orange} strokeOpacity="0.16" />
            ))}
            {tile.rings.map((d, i) => <path key={i} d={d} stroke={C.navy} strokeOpacity="0.12" />)}
          </g>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#g${id})`} />
    </svg>
  );
}

/** Tesela de ondas de interferencia para el marco (`vertical` gira la tesela). */
function waveTile(rnd: () => number, vertical: boolean) {
  const L = int(rnd, 24, 40), H = 16, lines: string[] = [];
  const n = int(rnd, 5, 7);
  for (let i = 0; i < n; i++) {
    const amp = (H / 2 - 1) * between(rnd, 0.45, 1), ph = (i * Math.PI * 2) / n + between(rnd, 0, 0.5), harm = rnd() < 0.35 ? 2 : 1;
    const pts: [number, number][] = [];
    for (let s = 0; s <= 48; s++) {
      const x = (L * s) / 48, y = H / 2 + amp * Math.sin((2 * Math.PI * harm * x) / L + ph);
      pts.push(vertical ? [y, x] : [x, y]);
    }
    lines.push(toPath(pts, false));
  }
  return { L, H, lines };
}

/** Marco guilloché alrededor de la hoja. */
export function SecurityFrame({ seed }: { seed: string }) {
  const id = safeId(useId());
  const { h, v } = useMemo(() => {
    const rnd = seededRandom(seed.slice(32) + seed.slice(0, 32));
    return { h: waveTile(rnd, false), v: waveTile(rnd, true) };
  }, [seed]);
  const strip = (pid: string, t: { L: number; H: number; lines: string[] }, vertical: boolean) => (
    <pattern id={pid} width={vertical ? t.H : t.L} height={vertical ? t.L : t.H} patternUnits="userSpaceOnUse">
      <g fill="none" strokeWidth="0.6">
        {t.lines.map((d, i) => <path key={i} d={d} stroke={i % 2 ? C.green : C.blue} strokeOpacity="0.75" />)}
      </g>
    </pattern>
  );
  return (
    <div className="ld-frame" aria-hidden="true">
      {(['top', 'bottom'] as const).map((side) => (
        <svg key={side} className={`ld-strip ${side}`} focusable="false">
          <defs>{strip(`h${side}${id}`, h, false)}</defs>
          <rect width="100%" height="100%" fill={`url(#h${side}${id})`} />
        </svg>
      ))}
      {(['left', 'right'] as const).map((side) => (
        <svg key={side} className={`ld-strip ${side}`} focusable="false">
          <defs>{strip(`v${side}${id}`, v, true)}</defs>
          <rect width="100%" height="100%" fill={`url(#v${side}${id})`} />
        </svg>
      ))}
    </div>
  );
}

/** Roseta-sello: guilloché circular, razón social en círculo y el símbolo de coopasaportes al centro. */
export function Rosette({ seed, number }: { seed: string; number: string }) {
  const id = safeId(useId());
  const rings = useMemo(() => {
    const rnd = seededRandom(seed.slice(16) + seed.slice(0, 16));
    const n = int(rnd, 14, 24), m = int(rnd, 2, 5), out: { d: string; c: string }[] = [];
    for (let i = 0; i < 7; i++) out.push({ d: wavyRing(0, 0, 45, 13, n, (i * Math.PI) / 7 + between(rnd, 0, 0.3), m), c: i % 2 ? C.green : C.blue });
    for (let i = 0; i < 3; i++) out.push({ d: wavyRing(0, 0, 33, 3, n * 2, between(rnd, 0, 6.28)), c: C.navy });
    return out;
  }, [seed]);
  const ring = `COOPERATIVA MIXTA DE UNIVERSITARIO PARA EL DESARROLLO DE HONDURAS · coopasaportes · ${number} · `;
  return (
    <svg className="ld-rosette" viewBox="-80 -80 160 160" role="img" aria-label="Sello de seguridad coopasaportes">
      <defs><path id={`r${id}`} d="M -67 0 A 67 67 0 1 1 67 0 A 67 67 0 1 1 -67 0" /></defs>
      <circle r="78" fill="#fff" stroke={C.navy} strokeWidth="1.4" />
      <circle r="74.5" fill="none" stroke={C.navy} strokeWidth="0.5" />
      <text fontSize="6.6" fontWeight="700" letterSpacing="0.35" fill={C.navy} fontFamily="Arial, Helvetica, sans-serif">
        <textPath href={`#r${id}`} textLength={2 * Math.PI * 67 - 4} lengthAdjust="spacingAndGlyphs">{ring}</textPath>
      </text>
      <circle r="61" fill="none" stroke={C.navy} strokeWidth="0.6" />
      <g fill="none" strokeWidth="0.55">{rings.map((r, i) => <path key={i} d={r.d} stroke={r.c} strokeOpacity="0.85" />)}</g>
      <circle r="27" fill="#fff" stroke={C.navy} strokeWidth="0.8" />
      <image href={simbolo} x="-23" y="-18.5" width="46" height="37" />
    </svg>
  );
}

/** Línea de microtexto: a simple vista es una raya; con lupa se lee. Una fotocopia la vuelve una raya continua. */
export function Microtext({ text }: { text: string }) {
  const line = `${text} · `.repeat(60);
  return (
    <svg className="ld-micro" aria-hidden="true" focusable="false">
      <text x="0" y="4.2" fontSize="3.4" letterSpacing="0.15" fill={C.navy} fontFamily="Arial, Helvetica, sans-serif">{line}</text>
    </svg>
  );
}

/** Huella de barras: 64 barras cuyo ancho y altura salen de la semilla del sello. */
export function SealBars({ seed }: { seed: string }) {
  const bars = useMemo(() => {
    let x = 0;
    return seed.slice(0, 64).split('').map((ch) => {
      const v = parseInt(ch, 16), w = 0.8 + (v % 3) * 0.7, h = 14 + (v >> 2) * 2.5, bar = { x, w, h };
      x += w + 1.1;
      return bar;
    });
  }, [seed]);
  const width = bars.length ? bars[bars.length - 1]!.x + bars[bars.length - 1]!.w : 0;
  return (
    <svg className="ld-bars" viewBox={`0 0 ${fx(width)} 22`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {bars.map((b, i) => <rect key={i} x={b.x} y={22 - b.h} width={b.w} height={b.h} fill={i % 8 === 7 ? C.red : C.navy} />)}
    </svg>
  );
}
