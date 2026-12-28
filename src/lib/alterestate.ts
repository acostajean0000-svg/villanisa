/**
 * Cliente de la API de AlterEstate.
 *
 * La API identifica a la empresa mediante la cabecera `domain`; no requiere
 * token para lectura. El envío de leads sí usa una API key privada que vive
 * únicamente en variables de entorno del servidor (nunca en el cliente).
 *
 * Docs: https://dev.alterestate.com
 */

import { corregir } from './correcciones';
import { env } from './auth';

const API = 'https://secure.alterestate.com/api/v1';
const DOMAIN = import.meta.env.ALTERESTATE_DOMAIN || 'villanisainmobiliaria.com';
const COUNTRY_RD = 149;

/* ------------------------------------------------------------------ tipos */

export interface PropertyListItem {
  cid: number;
  uid: string;
  slug: string;
  name: string;
  short_description?: string;
  featured_image?: string;
  category?: { id: number; name: string; name_en?: string };
  listing_type?: Array<{ id: number; listing: string }>;
  sale_price?: number | null;
  rent_price?: number | null;
  currency_sale?: string;
  currency_rent?: string;
  city?: string;
  sector?: string;
  province?: string;
  room?: number | null;
  bathroom?: number | null;
  half_bathrooms?: number | null;
  parkinglot?: number | null;
  property_area?: number | null;
  condition?: string | number | null;
}

export interface PropertyDetail extends PropertyListItem {
  description?: string;
  gallery_image?: Array<{ image?: string; url?: string } | string>;
  amenities?: Array<{ name?: string } | string>;
  tags?: Array<{ name?: string } | string>;
  agents?: Agent[];
  lat_long?: string | null;
  mapiframe?: string | null;
  virtual_tour?: string | null;
  youtubeiframe?: string | null;
  terrain_area?: number | null;
  floor_level?: number | null;
  total_floors?: number | null;
  year_construction?: number | null;
  furnished?: boolean;
  forSale?: boolean;
  forRent?: boolean;
  show_on_website?: boolean;
}

export interface Agent {
  id?: number;
  uid?: string;
  slug?: string;
  full_name?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  phone?: string;
  avatar?: string;
  bio?: string;
  position?: string;
  instagram_username?: string;
  facebook_username?: string;
}

/* ------------------------------------------------------------- utilidades */

/**
 * Desde la v1.2 de la API (noviembre de 2026) la lectura exige el token
 * público en `aetoken`; sin él responde 404, no 401. Se sigue mandando
 * `domain` por si alguna ruta aún lo usa.
 * El token está en AlterEstate → Ajustes → Public API Token.
 */
const TOKEN = (env('ALTERESTATE_PUBLIC_TOKEN') ?? '').trim();
if (!TOKEN) console.warn('[alterestate] falta ALTERESTATE_PUBLIC_TOKEN: la API responderá 404');
const headers: Record<string, string> = {
  domain: DOMAIN,
  Accept: 'application/json',
  ...(TOKEN ? { aetoken: TOKEN } : {}),
};

/** GET con reintentos: un build no debe caerse por un fallo transitorio de red. */
async function get<T>(path: string, tries = 3): Promise<T | null> {
  const url = path.startsWith('http') ? path : `${API}${path}`;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers });
      if (res.ok) return (await res.json()) as T;
      // 404 es una respuesta legítima (recurso inexistente), no reintentar
      if (res.status === 404) return null;
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (i === tries - 1) {
        console.warn(`[alterestate] falló ${url}: ${(err as Error).message}`);
        return null;
      }
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }
  return null;
}

/* Caché en memoria: durante un build, cada página no debe repedir lo mismo. */
const cache = new Map<string, unknown>();
async function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (cache.has(key)) return cache.get(key) as T;
  const value = await fn();
  cache.set(key, value);
  return value;
}

/* ------------------------------------------------------- limpieza de origen */

/** Campos donde un número negativo solo puede ser un error de carga. */
const CANTIDADES = [
  'room', 'bathroom', 'half_bathrooms', 'parkinglot', 'property_area', 'terrain_area',
  'floor_level', 'total_floors', 'year_construction', 'sale_price', 'rent_price',
] as const;

/**
 * Sanea una propiedad al entrar, no en cada plantilla.
 *
 * El sitio publicó tarjetas con "-3 hab · -2 baños · -89 m²". Filtrarlo solo
 * en la tarjeta dejaba el error en la ficha, el título y el schema. Aquí
 * queda en null y el resto del código ya sabe tratar un dato ausente.
 */
export function sanear<T extends PropertyListItem>(p: T): T {
  const out = { ...p } as Record<string, unknown>;
  for (const k of CANTIDADES) if (Number(out[k]) < 0) out[k] = null;
  for (const k of ['name', 'sector', 'city']) out[k] = corregir(out[k] as string | null);
  return out as T;
}

/**
 * ¿Esta persona vende? Recepción y asistencia tienen usuario en el CRM pero
 * no son asesores: no van en el directorio ni en el conteo de la portada.
 */
export function esAsesor(a: Agent): boolean {
  if (/recepci[oó]n|recepcionista|asistente|asistencia/i.test(a.position ?? '')) return false;
  return !/^villanisa( group)?$/i.test((a.full_name ?? '').trim());
}

/** Enlaces que sí pueden aparecer en la biografía de un asesor. */
const ENLACE_PROPIO =
  /^https?:\/\/([\w-]+\.)*(villanisa\.com\.do|villanisainmobiliaria\.com|instagram\.com|facebook\.com|linkedin\.com|wa\.me)([/?#]|$)/i;

function sanearAgente(a: Agent): Agent {
  const bio = corregir(a.bio);
  // Una biografía que enlaza a un sitio ajeno es un texto copiado de ese sitio.
  const ajena = (bio?.match(/https?:\/\/[^\s"'<>]+/gi) ?? []).some((u) => !ENLACE_PROPIO.test(u));
  return {
    ...a,
    bio: ajena ? undefined : bio,
    // "gmail.com.do" no existe: mejor sin botón que un correo que rebota.
    email: /@(gmail|hotmail|outlook|yahoo)\.com\.do$/i.test(a.email ?? '') ? undefined : a.email,
  };
}

/* ------------------------------------------------------------- consultas */

interface Paged<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

/**
 * Descarga TODO el inventario recorriendo la paginación.
 * Tope de seguridad para que un `next` mal formado no genere un bucle infinito.
 */
export async function getAllProperties(): Promise<PropertyListItem[]> {
  return cached('all-properties', async () => {
    const all: PropertyListItem[] = [];
    const seen = new Set<string>();
    let url: string | null = `${API}/properties/filter/?country=${COUNTRY_RD}&page=1`;
    let guard = 0;

    while (url && guard++ < 50) {
      const page: Paged<PropertyListItem> | null = await get(url);
      if (!page) break;
      for (const p of page.results ?? []) {
        if (p?.uid && !seen.has(p.uid)) {
          seen.add(p.uid);
          all.push(sanear(p));
        }
      }
      url = page.next;
    }

    console.log(`[alterestate] ${all.length} propiedades cargadas`);

    /**
     * Un build sin inventario NO se publica.
     *
     * Si la API está caída, `get()` devuelve null tras sus reintentos, el
     * bucle sale en la primera vuelta y esto devolvía [] sin más: el build
     * terminaba en verde y publicaba un sitio con 0 propiedades, sitemap de 3
     * URLs y ~180 páginas desindexadas. Y como el panel dispara el despliegue
     * al guardar un texto, bastaba con guardar durante una caída de
     * AlterEstate para tumbar el sitio entero sin que nadie lo provocara
     * a propósito.
     *
     * Fallar el build deja publicada la versión anterior, que es lo correcto:
     * un sitio de ayer sirve; un sitio vacío, no.
     */
    if (all.length === 0) {
      throw new Error(
        (TOKEN ? '' : 'Falta la variable ALTERESTATE_PUBLIC_TOKEN en Vercel. ') +
        'AlterEstate no devolvió ninguna propiedad. Se aborta el build para no publicar un sitio vacío.'
      );
    }

    return all;
  });
}

export async function getProperty(slug: string): Promise<PropertyDetail | null> {
  return cached(`prop:${slug}`, async () => {
    const p = await get<PropertyDetail>(`/properties/view/${encodeURIComponent(slug)}/`);
    return p && sanear(p);
  });
}

export async function getAgents(): Promise<Agent[]> {
  return cached('agents', async () => {
    const data = await get<Agent[] | Paged<Agent>>('/agents/');
    if (!data) return [];
    const todos = Array.isArray(data) ? data : (data.results ?? []);
    return todos.filter(esAsesor).map(sanearAgente);
  });
}

/* ------------------------------------------------ normalización y helpers */

export const slugify = (s: string): string =>
  (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/* ------------------------------------------------------------ monedas */

/**
 * Más de la mitad del inventario se publica en pesos dominicanos. Comparar,
 * ordenar o promediar precios sin normalizar produce disparates: RD$11,000,000
 * es un número mayor que US$300,000 pero vale bastante menos.
 *
 * Cada propiedad se SIGUE MOSTRANDO en su moneda original; la conversión es
 * solo para ordenar, filtrar y calcular estadísticas.
 */
const DOP_POR_USD_RESPALDO = 58;
let tasaCache: number | null = null;

export async function getTasaDOP(): Promise<number> {
  if (tasaCache) return tasaCache;
  try {
    const r = await fetch('https://open.er-api.com/v6/latest/USD');
    const j = await r.json();
    const t = j?.rates?.DOP;
    // Rango de cordura: si la API devuelve algo absurdo, mejor el respaldo
    tasaCache = typeof t === 'number' && t > 20 && t < 200 ? t : DOP_POR_USD_RESPALDO;
  } catch {
    tasaCache = DOP_POR_USD_RESPALDO;
  }
  console.log(`[alterestate] tasa DOP/USD = ${tasaCache}`);
  return tasaCache;
}

export function toUSD(amount: number, currency: string, tasa: number): number {
  return currency === 'DOP' ? amount / tasa : amount;
}

/** Precio de la propiedad normalizado a dólares, para comparar manzanas con manzanas. */
export function usdOf(p: PropertyListItem, tasa: number): number | null {
  const { amount, currency } = priceOf(p);
  return amount ? toUSD(amount, currency, tasa) : null;
}

/**
 * Un precio se considera un error de carga, no una propiedad de lujo.
 *
 * Aparecieron fichas a RD$8,500,000,000 (unos US$146 millones) — ceros de más
 * tecleados en el CRM. Como el listado ordena por precio, esos errores se
 * quedaban con el primer lugar de la página. El tope es deliberadamente alto:
 * en RD existen propiedades de varios millones de dólares, pero no de cien.
 */
export const TOPE_PRECIO_USD = 10_000_000;

/**
 * Y el suelo, que faltaba. El tope evitaba los RD$8,500,000,000, pero por
 * abajo se colaban rentas mensuales y precios por metro cuadrado cargados en
 * el campo de venta: la página de zona llegó a anunciar "apartamentos desde
 * US$119". En RD no existe vivienda en venta por menos de US$10.000.
 */
export const SUELO_PRECIO_USD = 10_000;

export function precioPlausible(p: PropertyListItem, tasa: number): boolean {
  const usd = usdOf(p, tasa);
  return usd === null || (usd >= SUELO_PRECIO_USD && usd <= TOPE_PRECIO_USD);
}

/**
 * Un precio sirve para calcular estadísticas de zona solo si es de venta y es
 * creíble. `precioPlausible` acepta null (una ficha sin precio es válida y se
 * muestra); una estadística, no.
 */
export function precioParaEstadistica(p: PropertyListItem, tasa: number): number | null {
  if (!isForSale(p)) return null;
  const usd = usdOf(p, tasa);
  if (usd === null || usd < SUELO_PRECIO_USD || usd > TOPE_PRECIO_USD) return null;
  return usd;
}

/**
 * El CRM guarda el código de moneda sin normalizar: en el inventario conviven
 * `USD` (117), `DOP` (53) y `US` (4) en venta, y `DOP` (108), `USD` (6) y
 * `RD` (10) en alquiler. El resto del código compara contra 'DOP', así que un
 * `RD` se tomaba por dólares: el mismo número, multiplicado por 58.
 */
export function normalizarMoneda(c: string | null | undefined): string {
  const s = (c ?? '').trim().toUpperCase();
  if (s === 'RD' || s === 'RD$' || s === 'DOP') return 'DOP';
  if (s === 'US' || s === 'US$' || s === 'USD') return 'USD';
  return s || 'USD';
}

export function priceOf(p: PropertyListItem): { amount: number | null; currency: string } {
  const amount = p.sale_price || p.rent_price || null;
  const bruta = p.sale_price ? p.currency_sale : p.currency_rent;
  return { amount, currency: normalizarMoneda(bruta) };
}

export function formatPrice(amount: number | null, currency = 'USD'): string {
  if (!amount) return 'Precio a consultar';
  const symbol = currency === 'DOP' ? 'RD$' : 'US$';
  return `${symbol}${amount.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

/**
 * Precio para mostrar al público.
 *
 * Hay once fichas con precios de venta imposibles: apartamentos a US$119,
 * un terreno a US$145, varias a US$950. Son rentas mensuales o precios por
 * metro cuadrado tecleados en el campo de venta del CRM.
 *
 * El filtro ya los excluía de las estadísticas de zona y del orden de la
 * portada, pero seguían visibles en su propia ficha y en las tarjetas. Un
 * apartamento anunciado en US$119 no genera una consulta: genera desconfianza
 * sobre las otras 173. Se muestran como "Precio a consultar" —que es la
 * verdad, el precio real no se sabe— y el panel los reporta para que se
 * corrijan en AlterEstate, que es donde se arreglan de raíz.
 */
export function precioPublico(p: PropertyListItem, tasa: number): string {
  const monto = precioMostrable(p, tasa);
  if (monto === null) return 'Precio a consultar';
  const { currency } = priceOf(p);
  const base = formatPrice(monto, currency);
  return isForSale(p) ? base : `${base}/mes`;
}

/**
 * El importe que se puede publicar, o null si no es creíble.
 *
 * El suelo de US$10.000 es para VENTAS: "en RD no existe vivienda en venta por
 * menos de eso". Aplicarlo a un alquiler ocultaba el precio de casi todo el
 * inventario de renta —una renta de RD$45.000 al mes es perfectamente normal—
 * y dejaba las fichas de alquiler en blanco. Cada operación tiene su rango.
 */
export function precioMostrable(p: PropertyListItem, tasa: number): number | null {
  const { amount, currency } = priceOf(p);
  if (!amount) return null;
  const usd = toUSD(amount, currency, tasa);
  const [suelo, tope] = isForSale(p)
    ? [SUELO_PRECIO_USD, TOPE_PRECIO_USD]
    : [SUELO_ALQUILER_USD, TOPE_ALQUILER_USD];
  return usd >= suelo && usd <= tope ? amount : null;
}

/**
 * El mismo precio en la otra moneda, para poder comparar fichas en RD$ con
 * fichas en US$. Redondeado: es una referencia a la tasa del día del build.
 */
export function precioEquivalente(p: PropertyListItem, tasa: number): string | null {
  const monto = precioMostrable(p, tasa);
  if (monto === null) return null;
  const enPesos = priceOf(p).currency === 'DOP';
  const otro = enPesos ? monto / tasa : monto * tasa;
  const paso = otro >= 100_000 ? 1_000 : otro >= 10_000 ? 100 : 10;
  const base = formatPrice(Math.round(otro / paso) * paso, enPesos ? 'USD' : 'DOP');
  return isForSale(p) ? base : `${base}/mes`;
}

/** Rango creíble para una renta mensual en RD. */
export const SUELO_ALQUILER_USD = 100;
export const TOPE_ALQUILER_USD = 50_000;

/** Imagen destacada con respaldo a la primera de la galería. */
export function imageOf(p: PropertyDetail | PropertyListItem): string | null {
  if (p.featured_image) return p.featured_image;
  const gallery = (p as PropertyDetail).gallery_image;
  if (Array.isArray(gallery) && gallery.length) {
    const first = gallery[0];
    return typeof first === 'string' ? first : (first.image ?? first.url ?? null);
  }
  return null;
}

/** Normaliza la galería, que la API devuelve con formas distintas. */
export function galleryOf(p: PropertyDetail): string[] {
  const raw = p.gallery_image;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((g) => (typeof g === 'string' ? g : (g.image ?? g.url ?? null)))
    .filter((x): x is string => Boolean(x));
}

/* ------------------------------------------------- imágenes de alta calidad */

/**
 * El CDN de AlterEstate es un AWS Serverless Image Handler: la ruta de la URL
 * es un JSON en base64 con las transformaciones a aplicar. Por defecto la API
 * entrega 350x250 en JPEG calidad 70 — insuficiente para pantallas Retina,
 * donde una tarjeta necesita ~900px reales.
 *
 * Reescribimos ese payload para pedir el tamaño y formato que nos convenga.
 * El original completo vive en S3, así que no estamos ampliando una miniatura:
 * estamos pidiendo un recorte nuevo desde la fuente.
 */
/** Host del image handler. Es el único que sabe transformar. */
const CDN_TRANSFORMA = 'https://d2kflbb1pmooh4.cloudfront.net';

/**
 * AlterEstate entrega las fotos en DOS formatos distintos según de dónde vengan:
 *
 *   galería  → https://d2kflbb1pmooh4…/<payload base64>   (image handler)
 *   portada  → https://d2p0bx8wfdkjkb…/static/properties/…/IMG_1982.jpeg
 *
 * Durante semanas el código solo entendió el primero: con el segundo, atob()
 * lanzaba excepción, el catch devolvía la URL intacta y el srcset acababa
 * repitiendo tres veces el original de cámara (2665x4000). Es decir, la foto
 * principal de cada ficha y las 174 tarjetas del listado se servían sin tocar.
 *
 * Esta función normaliza ambas formas al par {bucket, key} que necesita el
 * image handler. La ruta estática ES la key del bucket, así que basta con
 * envolverla.
 */
/**
 * base64 sobre bytes UTF-8, no sobre code points.
 *
 * `btoa` trata cada carácter como un byte Latin-1. Con una foto llamada
 * "Habitación 2.jpg" —normal cuando las sube un asesor— el payload viaja con
 * el byte E1 donde S3 tiene C3 A1: el CDN busca una key que no existe y la
 * imagen sale ROTA, no degradada. Y con un carácter fuera de Latin-1 (una
 * raya larga, una comilla tipográfica) `btoa` directamente lanza, el catch
 * devuelve la URL cruda y volvemos a servir el original de cámara.
 *
 * Hoy ninguna de las 173 portadas tiene acentos en el nombre del fichero, así
 * que esto no se ve. Se arregla ahora porque la primera foto que alguien suba
 * como "Baño principal.jpg" fallaría sin que nadie entienda por qué.
 */
const aBase64 = (texto: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(texto)));

const deBase64 = (b64: string): string =>
  new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));

function fuenteDe(url: string): { bucket: string; key: string } | null {
  const m = url.match(/^https?:\/\/[^/]+\/(.+)$/);
  if (!m) return null;
  const resto = m[1];

  try {
    const payload = JSON.parse(deBase64(resto));
    if (payload?.bucket && payload?.key) return { bucket: payload.bucket, key: payload.key };
  } catch {
    /* no es un payload base64: probamos la otra forma */
  }

  const ruta = decodeURIComponent(resto.split('?')[0]);
  if (ruta.startsWith('static/')) return { bucket: 'alterestate', key: ruta };

  return null;
}

/**
 * Identidad de una foto, independiente del CDN por el que llegue.
 * La misma imagen puede venir como URL cruda (portada) y como payload
 * (galería): comparar cadenas no las une, comparar keys sí.
 */
export function claveImagen(url: string | null | undefined): string {
  if (!url) return '';
  return fuenteDe(url)?.key ?? url;
}

export function aeImage(
  url: string | null | undefined,
  width: number,
  opts: {
    height?: number;
    quality?: number;
    format?: 'webp' | 'jpeg';
    /** 'cover' recorta en el CDN (útil cuando el CSS ya recorta igual);
     *  'inside' conserva la foto completa dentro del cuadro. */
    fit?: 'cover' | 'inside';
  } = {}
): string {
  if (!url) return '';
  const { height, quality = 82, format = 'webp', fit = 'inside' } = opts;

  const fuente = fuenteDe(url);
  if (!fuente) return url;

  try {
    const next = {
      bucket: fuente.bucket,
      key: fuente.key,
      edits: {
        resize: {
          width,
          ...(height ? { height } : {}),
          fit,
          // Parte del inventario tiene originales de ~700px (fincas, fichas
          // viejas). Sin esto el CDN los ampliaría: más bytes y peor nitidez.
          withoutEnlargement: true,
        },
        toFormat: format,
        [format]: { quality },
      },
    };

    return `${CDN_TRANSFORMA}/${aBase64(JSON.stringify(next))}`;
  } catch {
    // Cualquier cosa inesperada: preferimos servir el original a romper la página
    return url;
  }
}

/** srcset por anchos reales, para que cada pantalla descargue solo lo suyo. */
export function aeSrcSet(
  url: string | null | undefined,
  widths: number[],
  ratio?: number,
  fit: 'cover' | 'inside' = 'inside'
): string {
  if (!url) return '';
  return widths
    .map((w) => {
      const h = ratio ? Math.round(w / ratio) : undefined;
      return `${aeImage(url, w, { height: h, fit })} ${w}w`;
    })
    .join(', ');
}

export function namesOf(list: Array<{ name?: string } | string> | undefined): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((x) => (typeof x === 'string' ? x : x.name))
    .filter((x): x is string => Boolean(x));
}

export const isForSale = (p: PropertyListItem): boolean =>
  Boolean(p.sale_price) || (p.listing_type ?? []).some((l) => l.id === 1);

/**
 * Rutas de zona que el sitio publica de verdad.
 *
 * Debe replicar exactamente las reglas de getStaticPaths en [tipo]/[sector]:
 * solo venta, sector siempre, ciudad solo si no coincide con el sector, y un
 * mínimo de dos propiedades. Cualquier página que enlace a una zona tiene que
 * consultarlo antes, o publica enlaces a un 404.
 */
export interface ZonaPublicada {
  href: string;
  tipo: string;
  zona: string;
  ciudad?: string;
  esCiudad: boolean;
  n: number;
}

let zonasCache: ZonaPublicada[] | null = null;

/**
 * Las zonas que el sitio publica, con su conteo. UNA sola fuente.
 *
 * Antes esto se recalculaba a mano en la portada, en el listado y en el bloque
 * de "otras zonas" de cada página de zona, cada uno con reglas ligeramente
 * distintas: unos filtraban alquileres y otros no, unos comparaban ciudades
 * con slugify y otros con !==. El resultado era visible en producción — la
 * misma zona anunciada con 5 propiedades en la portada y con 4 en el listado —
 * y peor: un enlace podía apuntar a una página que nunca se generó.
 */
export async function getZonasConDatos(): Promise<ZonaPublicada[]> {
  if (zonasCache) return zonasCache;

  const m = new Map<string, ZonaPublicada>();
  const sumar = (tipo: string, zona: string, ciudad: string | undefined, esCiudad: boolean) => {
    const href = `/${slugify(tipo)}-en-venta/${slugify(zona)}/`;
    if (!m.has(href)) m.set(href, { href, tipo, zona, ciudad, esCiudad, n: 0 });
    m.get(href)!.n++;
  };

  for (const p of await getAllProperties()) {
    const tipo = p.category?.name;
    if (!tipo || !isForSale(p)) continue;
    if (p.sector) sumar(tipo, p.sector, p.city ?? undefined, false);
    if (p.city && slugify(p.city) !== slugify(p.sector ?? '')) sumar(tipo, p.city, undefined, true);
  }

  // Menos de 2 es una página delgada: no se genera, luego no se enlaza.
  zonasCache = [...m.values()].filter((z) => z.n >= 2).sort((a, b) => b.n - a.n);
  return zonasCache;
}

export async function getZonasPublicadas(): Promise<Set<string>> {
  return new Set((await getZonasConDatos()).map((z) => z.href));
}

/*
 * Aquí vivían `SectorGroup` y `groupBySector`, del esquema retirado
 * /comprar/{ciudad}/{sector}/. Llevaban semanas exportados sin que nadie los
 * llamara. Se borran: código muerto que parece vivo es una trampa para el
 * siguiente que lea esto — igual que `isForSale`, que estuvo escrito y sin
 * conectar mientras los alquileres se publicaban como ventas.
 * La agrupación real vive en getZonasConDatos().
 */

/* ====================================================================== *
 * Títulos de ficha
 *
 * Medido sobre las 222 páginas publicadas: la mediana del <title> era de 83
 * caracteres y el más largo llegaba a 103, cuando Google corta cerca de 60.
 * El patrón anterior —"Apartamento en venta en Prolongación Av. 27 De
 * Febrero, Santo Domingo Oeste — 3 hab, 123 m² | Villanisa"— se mostraba
 * cortado justo antes de los metros y de la marca: el usuario nunca llegaba a
 * ver el dato que decide el clic.
 *
 * Y diez títulos estaban repetidos entre 23 páginas —cuatro fichas distintas
 * compartían uno exacto—, así que competían entre ellas por la misma consulta.
 * ====================================================================== */

/**
 * "Prolongación Av. 27 De Febrero" son 30 caracteres, la mitad del espacio
 * útil de un título. Abreviarlo es lo que hace que quepan los metros.
 */
export function sectorCorto(s: string): string {
  return (s || '')
    .replace(/^Prolongaci[oó]n\s+(Av\.?|Avenida)?\s*/i, 'Prol. ')
    .replace(/^Autopista\s+/i, 'Aut. ')
    .replace(/^Avenida\s+/i, 'Av. ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * El título antes de resolver repeticiones.
 *
 * Se quita la ciudad: el sector ya la implica para quien busca, y eran ~20
 * caracteres. Y se quita "en venta", que es el caso por defecto de casi todo
 * el inventario; el alquiler, que sí es la excepción, se marca delante para
 * que se vea aunque el título se corte.
 */
export function tituloBase(p: PropertyListItem): string {
  const tipo = (p.category?.name ?? 'Propiedad').replace(/s$/, '');
  const zona = sectorCorto(p.sector || p.city || '');
  let t = tipo;
  if (p.room) t += ` ${p.room} hab`;
  if (zona) t += ` en ${zona}`;
  if (p.property_area && p.property_area > 0) t += ` — ${Math.round(p.property_area)} m²`;
  return isForSale(p) ? t : `Alquiler: ${t}`;
}

/**
 * Títulos únicos para todo el inventario, calculados una sola vez.
 *
 * Una ficha no puede saber por sí sola si su título choca con el de otra, así
 * que la unicidad se resuelve aquí, con la lista completa delante. A los
 * grupos que colisionan se les añade el primer dato que los separe: parqueos,
 * luego baños, luego precio.
 *
 * Si dos fichas coinciden hasta en el precio, se dejan iguales a propósito:
 * a esas alturas no son dos propiedades parecidas, son la misma cargada dos
 * veces, y eso se arregla en el CRM y no inventando una diferencia aquí.
 */
let titulosCache: Map<string, string> | null = null;

export async function getTitulos(): Promise<Map<string, string>> {
  if (titulosCache) return titulosCache;

  const props = await getAllProperties();
  const porBase = new Map<string, PropertyListItem[]>();
  for (const p of props) {
    const b = tituloBase(p);
    if (!porBase.has(b)) porBase.set(b, []);
    porBase.get(b)!.push(p);
  }

  const desempates: Array<(p: PropertyListItem) => string> = [
    (p) => (p.parkinglot ? `${p.parkinglot} parqueo${p.parkinglot > 1 ? 's' : ''}` : ''),
    (p) => (p.bathroom ? `${p.bathroom} baño${p.bathroom > 1 ? 's' : ''}` : ''),
    (p) => {
      const { amount, currency } = priceOf(p);
      return amount ? formatPrice(amount, currency) : '';
    },
  ];

  const out = new Map<string, string>();
  for (const [base, grupo] of porBase) {
    if (grupo.length === 1) {
      out.set(grupo[0].uid, base);
      continue;
    }
    let actual = grupo.map((p) => ({ p, t: base }));
    for (const dato of desempates) {
      if (new Set(actual.map((x) => x.t)).size === actual.length) break;
      actual = actual.map((x) => {
        const s = dato(x.p);
        return { p: x.p, t: s ? `${x.t}, ${s}` : x.t };
      });
    }
    for (const x of actual) out.set(x.p.uid, x.t);
  }

  titulosCache = out;
  return out;
}

/**
 * Bandas de precio del buscador, en USD y en un solo lugar.
 *
 * Las leen la portada y /propiedades/. Si vivieran en cada página, el día que
 * alguien ajuste una la otra seguiría mandando valores que ya nadie entiende.
 */
export const BANDAS_PRECIO_USD: Array<{ v: number; l: string }> = [
  { v: 50_000, l: 'US$50k' },
  { v: 100_000, l: 'US$100k' },
  { v: 150_000, l: 'US$150k' },
  { v: 200_000, l: 'US$200k' },
  { v: 300_000, l: 'US$300k' },
  { v: 400_000, l: 'US$400k' },
  { v: 600_000, l: 'US$600k' },
  { v: 800_000, l: 'US$800k' },
  { v: 1_000_000, l: 'US$1M' },
  { v: 2_000_000, l: 'US$2M' },
];
