#!/usr/bin/env node
/**
 * sync_web_catalog.mjs
 * Sincroniza el archivo vivo de Whimsy POV (YouTube @whimsyPOV + La minuta W en Substack)
 * en web/content.json, preservando curaduría, series y notas de Trastienda.
 *
 * Modos:
 *   node scripts/sync_web_catalog.mjs --seed-from-inventory   (siembra los 91 videos y 19 minutas locales)
 *   node scripts/sync_web_catalog.mjs                         (sincronización diaria vía RSS en GitHub Actions)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(WEB_DIR, '..');

const CONTENT_PATH = path.join(WEB_DIR, 'content.json');
const INVENTORY_PATH = path.join(REPO_ROOT, '01_BIBLIA_Y_EQUIPO', 'INVENTARIO_VIVO_YOUTUBE_Y_SUBSTACK.json');
const SUBSTACK_FEED_URL = 'https://arianawajntraub.substack.com/feed';
const YOUTUBE_HANDLE_URL = 'https://www.youtube.com/@whimsyPOV';

const ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  laquo: '«',
  raquo: '»',
  iquest: '¿',
  iexcl: '¡',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”'
};

function decodeEntities(str = '') {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&([a-zA-Z]+);/g, (m, name) => ENTITY_MAP[name] ?? m)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatDurationLabel(sec, url = '', fallback = '') {
  if (fallback && /^\d{1,2}:\d{2}/.test(fallback)) return fallback.replace(/^0/, '');
  if ((url || '').includes('/shorts/')) return 'Short';
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return 'Video';
  if (n <= 65) return `${n} s`;
  const mins = Math.round(n / 60);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h} h ${m} min`;
  }
  return `${mins} min`;
}

function classifyAspect(item) {
  const url = item.url || '';
  const dur = Number(item.duration_sec ?? item.duration ?? 0);
  if (url.includes('/shorts/')) return '9:16';
  if (dur > 0 && dur <= 65) return '9:16';
  return '16:9';
}

function classifySeries(item, aspect, curatedCategory = '') {
  const t = (item.title || '').toLowerCase();
  if (/(árbol|arbol|cartas a theo|van gogh|s0\d+e\d+)/i.test(t)) return 'arboles';
  if (/(teloleo|siete días|la cábala|oráculo barroco|gracián|antihappening|hoja 3|hoja 4|inventory of oblivion|storni|arlt|capusotto|el silencio como creación)/i.test(t) &&
      /(siete días|oráculo|antihappening|hoja 3|hoja 4|inventory|teloleo)/i.test(t)) {
    return 'teloleo';
  }
  if (curatedCategory === 'teloleo' || curatedCategory === 'arboles') return curatedCategory;
  if (aspect === '9:16') return 'shorts';
  if (curatedCategory === 'artistas' || /(artistas whimsy|cardozo|xul solar|mondongo|fonseca|liliana porter|alma thomas|vollaro|ruscha|carrington|fontana|ai weiwei|wilfredo lam|seguí)/i.test(t)) {
    return 'episodios';
  }
  return 'episodios';
}

const CURATED_TRASTIENDA = {
  nVfw1EuRiDA: [
    { label: 'Short vinculado · Gisèle Pelicot: Que la vergüenza cambie de bando', note: 'Corte en 9:16', videoId: 'GJFgdiQouQ8' },
    { label: 'Short vinculado · El peso del día después', note: 'Corte en 9:16', videoId: 'ljktVhgB8BE' },
    { label: 'Archivo de referencia · Juicio de Aviñón y la esfera pública', note: 'Contexto documental del episodio' }
  ],
  FzLAdzANaU0: [
    { label: 'Manifiesto Blanco (1946), Lucio Fontana — Altamira, Buenos Aires', note: 'Documento fundacional escrito antes del primer tajo' },
    { label: 'Versión en inglés · The cut that broke art', note: 'Edición bilingüe 16:9', videoId: 'xxQ9v2ToHvg' },
    { label: 'La minuta W #04 · El vértigo del borde', note: 'Correlato escrito en Substack', url: 'https://arianawajntraub.substack.com/p/el-vertigo-del-borde-el-poder-oculto' }
  ],
  '4X0jPKLfQFc': [
    { label: 'Turandot de Ai Weiwei en el Festival ARCA · MACA Punta del Este', note: 'Proyección de cierre en Manantiales' },
    { label: 'Short vinculado · Lego le dijo que no', note: 'La restricción como motor de obra', videoId: 'nta-62xcLRQ' },
    { label: 'Short vinculado · También es el hombre de los 33 millones', note: 'Cifras detrás de la muestra', videoId: 'XEYnqLjaRQU' }
  ],
  MZyZn5u_6Jo: [
    { label: 'Libro fuente · Catching the Big Fish (Atrapar el pez dorado), David Lynch', note: 'Sobre ideas, intuición y aguas profundas' },
    { label: 'Libro fuente · Donde mejor canta un pájaro / ArtSinFin, Alejandro Jodorowsky', note: 'Taschen · Los barriletes y el asombro' },
    { label: 'Short vinculado · Los barriletes de Jodorowsky', note: 'Corte vertical 9:16', videoId: 'jo8-mvKmNtc' }
  ],
  QRFZ5S1iM_M: [
    { label: 'Libro fuente · Memorias de abajo, Leonora Carrington', note: 'Santander 1940 -> Ciudad de México' },
    { label: 'Short vinculado · El Manicomio 1940', note: 'Corte vertical 9:16', videoId: 'aSQU-XwvslI' },
    { label: 'Short vinculado · Soy Nightmare (con Borges)', note: 'Cruce literario en 9:16', videoId: 'QqFiTpnzw70' }
  ],
  MoP3aXEyVao: [
    { label: 'Libro fuente · Siete noches (La Cábala), Jorge Luis Borges', note: 'Lectura completa en 6 fragmentos y episodio íntegro' },
    { label: 'Fragmento 1 · Inicio de La Cábala', note: 'Lectura TeLoLeo en aire', videoId: 'UHWJiocPKX0' },
    { label: 'Referencia · Las grandes tendencias de la mística judía, Gershom Scholem', note: 'El palimpsesto como lectura activa' }
  ],
  '0dM2Y205VjU': [
    { label: 'Libro fuente · Oráculo manual y arte de prudencia (1647), Baltasar Gracián', note: '300 aforismos leídos frente a la prisa contemporánea' },
    { label: 'Short vinculado · 1647 o 2026: manual para sobrevivir al caos', note: 'Corte vertical 9:16', videoId: 'RIx9KM1NE7A' }
  ],
  A4p5DVe8jWk: [
    { label: 'Obra de referencia · Eva Hesse, escultura contra la permanencia', note: 'Látex, cuerda, fibra de vidrio y envejecimiento visible' },
    { label: 'La minuta W #04 · El vértigo del borde', note: 'Texto hermano en Substack', url: 'https://arianawajntraub.substack.com/p/el-vertigo-del-borde-el-poder-oculto' },
    { label: 'Short vinculado · Escultura contra la permanencia', note: 'Corte 9:16', videoId: 'mskhOBVCHCU' }
  ],
  b59saZfCvv8: [
    { label: 'Edición en inglés · Secret Geometry: Chance and Cobwebs', note: 'Versión bilingüe 16:9', videoId: 'DrUgUaW250s' },
    { label: 'La minuta W #03 · Instrucciones para perderme', note: 'Texto hermano en Substack', url: 'https://arianawajntraub.substack.com/p/instrucciones-para-perderme' }
  ],
  Ri3XW_9KyaA: [],
  '3fepA1d9jyc': [
    { label: 'Obra de referencia · 4′33″ (1952), John Cage en Woodstock', note: 'Cámara anecoica de Harvard y escucha del entorno' },
    { label: 'Obra pictórica · Agnes Martin en Nuevo México', note: 'Retículas casi imperceptibles y tiempo contenido' },
    { label: 'La minuta W #02 · El silencio como creación', note: 'Versión escrita en Substack', url: 'https://arianawajntraub.substack.com/p/el-silencio-como-creacion' }
  ]
};
CURATED_TRASTIENDA['Ri3XW-9KyaA'] = [
  { label: 'Voces citadas · Clarice Lispector, Isabel Allende, Anne Lamott y Matsuo Bashō', note: 'El instante previo al primer trazo sobre la página' },
  { label: 'La minuta W #01 · Escribir para ver mejor', note: 'Primera entrega en Substack', url: 'https://arianawajntraub.substack.com/p/escribir-para-ver-mejor' }
];

const CURATED_SUMMARIES = {
  JnatPpu9Kp0: 'Edición en inglés del Episodio 5: Isabel Allende, Anne Lamott, Clarice Lispector y Matsuo Bashō frente al instante previo al primer trazo.',
  DrUgUaW250s: 'Edición en inglés del Episodio 6: la geometría oculta entre una caja de canicas, una canción inesperada y los desvíos del azar.',
  A4p5DVe8jWk: 'Edición en inglés del Episodio 7: Eva Hesse, la escultura contra la permanencia y la física del borde.',
  xxQ9v2ToHvg: 'Edición en inglés: un bisturí sobre el lienzo tensado y el Manifiesto Blanco de Lucio Fontana nacido en Buenos Aires en 1946.',
  BEUmAMjtUJc: 'Homenaje a David Lynch sobre las ideas que nadan en aguas profundas y el oficio de atraparlas.',
  _PBy7Dw8INg: 'Pasaje de Atrapar el pez dorado de David Lynch sobre el deseo como motor de la atención.',
  kyDjpp4MRGk: 'Los pronósticos del tiempo y la música cotidiana en el universo sonoro de David Lynch.',
  '0-lpJ48B8mM': 'Segunda cápsula sobre Atrapar el pez dorado: de dónde vienen las ideas y cómo se sostienen.',
  'J-5A5Beau5I': 'Un recorrido por ArtSinFin de Alejandro Jodorowsky (Taschen) y la poética del gesto.',
  dJIv3MpbQKM: 'Fragmento de Donde mejor canta un pájaro sobre soltar el hilo cuando el viento exige altura.',
  '69HegCxtBbs': 'Archivo histórico de Montevideo en 1815: lo que sobrevive en un inventario de pulpería entre el olvido y la vida diaria.',
  bJ0nL6ahX4k: 'Pieza vertical con música bajo licencia sin fines de lucro de mobygratis.',
  I2uKKyzJtaw: 'Tableros de trabajo y mapas caprichosos de referencias antes de entrar al estudio.'
};

function formatSpanishDate(dateInput) {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('es-UY', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  });
}

function isoDateOnly(dateInput) {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function parseXmlTag(block, tag) {
  const escaped = tag.replace(/[:]/g, '\\:');
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
  const m = block.match(re);
  return m ? m[1] : '';
}

function parseRssItems(xml, tagName = 'item') {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(xml)) !== null) out.push(m[1]);
  return out;
}

async function resolveYoutubeChannelId(existingId) {
  if (existingId && /^UC[A-Za-z0-9_-]{20,}$/.test(existingId)) return existingId;
  try {
    const res = await fetch(YOUTUBE_HANDLE_URL, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WhimsyCatalogSync/1.0)' }
    });
    if (!res.ok) return existingId || '';
    const html = await res.text();
    const m = html.match(/"externalId":"(UC[A-Za-z0-9_-]{20,})"/) ||
              html.match(/channel_id=(UC[A-Za-z0-9_-]{20,})/) ||
              html.match(/"channelId":"(UC[A-Za-z0-9_-]{20,})"/);
    return m ? m[1] : (existingId || '');
  } catch {
    return existingId || '';
  }
}

function readExistingContent() {
  if (!fs.existsSync(CONTENT_PATH)) {
    return { updated_at: isoDateOnly(new Date()), stats: {}, about: {}, contact: {}, videos: [], minutas: [] };
  }
  return JSON.parse(fs.readFileSync(CONTENT_PATH, 'utf8'));
}

function recomputeStats(data) {
  const videos = Array.isArray(data.videos) ? data.videos : [];
  const minutas = Array.isArray(data.minutas) ? data.minutas : [];
  const horizontal = videos.filter(v => v.aspect === '16:9').length;
  const vertical = videos.filter(v => v.aspect === '9:16').length;
  return {
    youtube_total_published: videos.length,
    youtube_horizontal: horizontal,
    youtube_vertical: vertical,
    substack_total_published: minutas.length
  };
}

function seedFromInventory() {
  if (!fs.existsSync(INVENTORY_PATH)) {
    throw new Error(`No se encontró inventario local: ${INVENTORY_PATH}`);
  }
  const existing = readExistingContent();
  const inv = JSON.parse(fs.readFileSync(INVENTORY_PATH, 'utf8'));

  // Mapear curaduría previa de audiovisual (los 24 videos curados) por YouTube ID
  const prevByYtId = new Map();
  const prevOrder = new Map();
  const legacyList = Array.isArray(existing.audiovisual) ? existing.audiovisual : (existing.videos || []);
  legacyList.forEach((v, idx) => {
    const m = String(v.url || v.embed_url || '').match(/(?:watch\?v=|shorts\/|embed\/)([A-Za-z0-9_-]{6,})/);
    const ytId = m ? m[1] : v.id;
    if (ytId) {
      prevByYtId.set(ytId, v);
      prevOrder.set(ytId, idx);
    }
  });

  const rawYt = Array.isArray(inv.youtube_published_videos_and_shorts)
    ? inv.youtube_published_videos_and_shorts
    : [];

  const seenIds = new Set();
  const mergedVideos = [];
  for (const item of rawYt) {
    const id = String(item.id || '').trim();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    const prev = prevByYtId.get(id);
    const aspect = prev?.aspect || classifyAspect(item);
    const series = prev?.series || classifySeries(item, aspect, prev?.category || '');
    const title = decodeEntities(prev?.title || item.title || 'Sin título');
    const url = prev?.url || item.url || `https://www.youtube.com/watch?v=${id}`;
    const durationSec = Number(item.duration ?? prev?.duration_sec ?? 0) || null;
    const durationLabel = formatDurationLabel(durationSec, url, prev?.duration || '');
    const summary = decodeEntities(prev?.summary || CURATED_SUMMARIES[id] || decodeEntities(item.description || ''));
    const trastienda = Array.isArray(prev?.trastienda) ? prev.trastienda : (CURATED_TRASTIENDA[id] || []);

    mergedVideos.push({
      id,
      title,
      url,
      embed_url: `https://www.youtube-nocookie.com/embed/${id}`,
      aspect,
      series,
      duration_sec: durationSec,
      duration_label: durationLabel,
      published_at: prev?.published_at || '',
      featured: Boolean(prev?.featured || id === 'nVfw1EuRiDA'),
      hero_priority: prevOrder.has(id) ? prevOrder.get(id) : 999,
      summary,
      trastienda
    });
  }

  // Ordenar poniendo primero los episodios curados principales (À Gisèle #1), luego el resto del inventario real
  mergedVideos.sort((a, b) => {
    if (a.id === 'nVfw1EuRiDA') return -1;
    if (b.id === 'nVfw1EuRiDA') return 1;
    if (a.hero_priority !== b.hero_priority) return a.hero_priority - b.hero_priority;
    if (a.aspect !== b.aspect) return a.aspect === '16:9' ? -1 : 1;
    return (b.duration_sec || 0) - (a.duration_sec || 0);
  });
  mergedVideos.forEach(v => delete v.hero_priority);

  // Mapear 19 Minutas W preservando diálogos/resúmenes curados y limpiando entidades HTML
  const prevMinByUrl = new Map();
  for (const m of (existing.minutas || [])) {
    if (m.url) prevMinByUrl.set(m.url, m);
  }
  const rawSubs = Array.isArray(inv.substack_published_posts) ? inv.substack_published_posts : [];
  const totalSubs = rawSubs.length;
  const mergedMinutas = rawSubs.map((post, idx) => {
    const prev = prevMinByUrl.get(post.url) || {};
    const num = prev.number ?? (totalSubs - idx);
    const pubIso = prev.published_at || isoDateOnly(post.pubDate);
    return {
      id: prev.id || `mw-${String(num).padStart(3, '0')}`,
      number: num,
      title: decodeEntities(prev.title || post.title),
      platform: 'substack',
      url: post.url,
      published_at: pubIso,
      date_label: prev.date_label || formatSpanishDate(post.pubDate),
      dialogue: decodeEntities(prev.dialogue || post.subtitle || ''),
      summary: decodeEntities(prev.summary || ''),
      featured: Boolean(prev.featured || idx < 6)
    };
  });

  const result = {
    updated_at: isoDateOnly(new Date()),
    youtube_channel_id: existing.youtube_channel_id || '',
    stats: {},
    about: {
      title: 'Sobre Whimsy',
      definition: 'Whimsy POV es un paréntesis para la curiosidad y el pensar. Con un punto de partida mínimo, abre conexiones, desvíos y preguntas nuevas para mentes curiosas, observadoras y hartas.',
      paragraphs: [
        'Toma un hecho mínimo, un libro, un recorte de archivo o una obra como punto de partida para abrir conexiones desde distintos puntos de vista y perseguir nuevas conversaciones.',
        'Entre ensayos en video, lecturas en voz alta, La minuta W en Substack y encuentros presenciales Mesa Chica W, Whimsy abre una pausa sin explicar de más ni cerrar rápido lo que todavía merece pensarse.'
      ],
      links: {
        youtube: 'https://www.youtube.com/@whimsyPOV',
        instagram: 'https://www.instagram.com/whimsypov/',
        tiktok: 'https://www.tiktok.com/@whimsypov',
        substack: 'https://arianawajntraub.substack.com'
      }
    },
    contact: {
      email: 'whimsypov@gmail.com',
      whatsapp: 'https://wa.me/5491154687647?text=Hola%20Ariana,%20te%20escribo%20desde%20Whimsy%20POV.',
      label: 'whimsypov@gmail.com'
    },
    videos: mergedVideos,
    minutas: mergedMinutas
  };
  result.stats = recomputeStats(result);

  fs.writeFileSync(CONTENT_PATH, JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(`Sembrado ok: ${result.stats.youtube_total_published} videos (${result.stats.youtube_horizontal} 16:9 + ${result.stats.youtube_vertical} 9:16), ${result.stats.substack_total_published} minutas.`);
}

async function syncFromRss() {
  const data = readExistingContent();
  data.videos = Array.isArray(data.videos) ? data.videos : [];
  data.minutas = Array.isArray(data.minutas) ? data.minutas : [];

  let changed = false;

  // 1. Substack RSS
  try {
    const res = await fetch(SUBSTACK_FEED_URL, {
      headers: { 'User-Agent': 'WhimsyPOV-CatalogSync/1.0' }
    });
    if (res.ok) {
      const xml = await res.text();
      const items = parseRssItems(xml, 'item');
      const existingUrls = new Set(data.minutas.map(m => m.url));
      let nextNum = data.minutas.reduce((mx, m) => Math.max(mx, Number(m.number) || 0), 0);
      const added = [];
      for (const block of items) {
        const url = decodeEntities(parseXmlTag(block, 'link')).split('?')[0];
        if (!url || existingUrls.has(url)) continue;
        existingUrls.add(url);
        nextNum += 1;
        const title = decodeEntities(parseXmlTag(block, 'title'));
        const subtitle = decodeEntities(parseXmlTag(block, 'description'));
        const pubDate = parseXmlTag(block, 'pubDate');
        added.push({
          id: `mw-${String(nextNum).padStart(3, '0')}`,
          number: nextNum,
          title,
          platform: 'substack',
          url,
          published_at: isoDateOnly(pubDate),
          date_label: formatSpanishDate(pubDate),
          dialogue: subtitle,
          summary: '',
          featured: true
        });
      }
      if (added.length) {
        data.minutas = [...added, ...data.minutas];
        changed = true;
        console.log(`Substack RSS: +${added.length} nuevas entregas.`);
      }
    }
  } catch (err) {
    console.warn('Substack RSS skip:', err.message);
  }

  // 2. YouTube RSS
  const channelId = await resolveYoutubeChannelId(data.youtube_channel_id);
  if (channelId && channelId !== data.youtube_channel_id) {
    data.youtube_channel_id = channelId;
    changed = true;
  }
  if (channelId) {
    try {
      const ytFeed = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
      const res = await fetch(ytFeed, {
        headers: { 'User-Agent': 'WhimsyPOV-CatalogSync/1.0' }
      });
      if (res.ok) {
        const xml = await res.text();
        const entries = parseRssItems(xml, 'entry');
        const byId = new Map(data.videos.map(v => [v.id, v]));
        const newEntries = [];
        for (const entry of entries) {
          const ytId = decodeEntities(parseXmlTag(entry, 'yt:videoId'));
          if (!ytId) continue;
          const pubIso = isoDateOnly(parseXmlTag(entry, 'published'));
          const linkMatch = entry.match(/<link[^>]+href="([^"]+)"/i);
          const url = linkMatch ? linkMatch[1] : `https://www.youtube.com/watch?v=${ytId}`;
          if (byId.has(ytId)) {
            const cur = byId.get(ytId);
            if (!cur.published_at && pubIso) {
              cur.published_at = pubIso;
              changed = true;
            }
            continue;
          }
          const title = decodeEntities(parseXmlTag(entry, 'title'));
          const desc = decodeEntities(parseXmlTag(entry, 'media:description'));
          const aspect = url.includes('/shorts/') ? '9:16' : '16:9';
          const series = classifySeries({ title, url }, aspect);
          newEntries.push({
            id: ytId,
            title,
            url,
            embed_url: `https://www.youtube-nocookie.com/embed/${ytId}`,
            aspect,
            series,
            duration_sec: null,
            duration_label: aspect === '9:16' ? 'Short' : 'Video',
            published_at: pubIso,
            featured: true,
            summary: desc.slice(0, 260),
            trastienda: []
          });
        }
        if (newEntries.length) {
          data.videos = [...newEntries, ...data.videos];
          changed = true;
          console.log(`YouTube RSS: +${newEntries.length} nuevos videos.`);
        }
      }
    } catch (err) {
      console.warn('YouTube RSS skip:', err.message);
    }
  }

  data.stats = recomputeStats(data);
  if (changed) {
    data.updated_at = isoDateOnly(new Date());
    fs.writeFileSync(CONTENT_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
    console.log(`content.json actualizado (${data.stats.youtube_total_published} videos · ${data.stats.substack_total_published} minutas).`);
  } else {
    console.log('Sin novedades en RSS; content.json intacto.');
  }
}

if (process.argv.includes('--seed-from-inventory')) {
  seedFromInventory();
} else {
  await syncFromRss();
}
