/** Lee una imagen elegida por el usuario y la devuelve como data URL JPEG comprimido, listo para subir. */
export interface ImageOpts {
  /** Lado mayor máximo en píxeles (se reduce proporcionalmente). */
  maxSide: number;
  /** Si se indica, recorta al centro con esta proporción ancho/alto (p. ej. 3/4 para foto carnet). */
  aspect?: number;
  quality?: number;
}

/** Tope del data URL resultante (el servidor admite hasta 3 MB; dejamos margen). */
export const MAX_UPLOAD_CHARS = 2_500_000;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('No se pudo leer la imagen. Use una foto JPG o PNG.')); };
    img.src = url;
  });
}

export async function compressImage(file: File, o: ImageOpts): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('El archivo debe ser una imagen (JPG, PNG o WEBP).');
  const img = await loadImage(file);
  let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
  if (o.aspect) {
    if (sw / sh > o.aspect) { const w = Math.round(sh * o.aspect); sx = Math.round((sw - w) / 2); sw = w; }
    else { const h = Math.round(sw / o.aspect); sy = Math.round((sh - h) / 2); sh = h; }
  }
  const scale = Math.min(1, o.maxSide / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const g = canvas.getContext('2d');
  if (!g) throw new Error('El navegador no permite procesar imágenes.');
  g.fillStyle = '#fff'; // fondo blanco para PNG con transparencia
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  let q = o.quality ?? 0.85;
  let out = canvas.toDataURL('image/jpeg', q);
  while (out.length > MAX_UPLOAD_CHARS && q > 0.4) {
    q -= 0.15;
    out = canvas.toDataURL('image/jpeg', q);
  }
  if (out.length > MAX_UPLOAD_CHARS) throw new Error('La imagen es demasiado grande incluso comprimida. Tome la foto con menor resolución.');
  return out;
}
