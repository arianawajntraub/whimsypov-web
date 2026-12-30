(function () {
  const { Vault, AudioEngine, Editorial } = window.WhimsyStudio;
  const STORAGE_KEY = 'whimsy_studio_v10_state';
  const LIVE_KEY = 'whimsy_live_v10';
  const OBS_PEER_ID = 'whimsy-pov-obs-ariana-v10';
  const busV10 = ('BroadcastChannel' in window) ? new BroadcastChannel('whimsy_studio_v10') : null;

  let obsPeer = null;
  let obsConn = null;
  let obsConnected = false;
  let iphoneCamConnected = false;
  let lastObsPayload = null;
  let obsRetryTimer = null;
  let lastGuestWaveAt = 0;
  const peerDataUrlCache = new Map();

  function updateIphoneCamBadge(connected) {
    const next = !!connected;
    const changed = next !== iphoneCamConnected;
    iphoneCamConnected = next;
    const btn = document.getElementById('btnCamIphone');
    if (btn) {
      btn.textContent = iphoneCamConnected ? '🪟 2 · Ventana (iPhone ● Vivo)' : '🪟 2 · Ventana (iPhone)';
      btn.classList.toggle('btn-sage', iphoneCamConnected && typeof activeCamMode !== 'undefined' && activeCamMode !== 'iphone-cam');
    }
    if (changed) {
      if (iphoneCamConnected) {
        if (typeof toast === 'function') toast('📱 iPhone conectado · Ya podés ponchar «🪟 2 · Ventana (iPhone)» (tecla 2)');
      }
      if (typeof pushToObs === 'function') pushToObs();
    }
  }

  function updateObsStatusBadge(connected) {
    obsConnected = !!connected;
    const btn = document.getElementById('btnOpenObs');
    if (!btn) return;
    if (obsConnected) {
      btn.textContent = '📺 OBS ● Vivo';
      btn.style.background = '#6FA397';
      btn.style.color = '#0C0B0A';
      btn.style.borderColor = '#6FA397';
      btn.title = 'Puente en vivo conectado con tu escena Pantalla Whimsy en OBS';
    } else {
      btn.textContent = '📺 OBS';
      btn.style.background = '';
      btn.style.color = '';
      btn.style.borderColor = '';
      btn.title = 'Abrir monitor OBS (se enlaza automático cuando OBS está abierto)';
    }
  }

  async function blobImageToCompactDataUrl(blobUrl) {
    if (!blobUrl || !String(blobUrl).startsWith('blob:')) return '';
    if (peerDataUrlCache.has(blobUrl)) return peerDataUrlCache.get(blobUrl);
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const maxW = 1080;
          const scale = img.naturalWidth > maxW ? (maxW / img.naturalWidth) : 1;
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          peerDataUrlCache.set(blobUrl, dataUrl);
          resolve(dataUrl);
        } catch { resolve(''); }
      };
      img.onerror = () => resolve('');
      img.src = blobUrl;
    });
  }

  async function preparePeerPayload(payload) {
    const cloned = { ...payload };
    for (const slot of ['centerMedia', 'rightMedia']) {
      const m = cloned[slot];
      if (m && m.kind === 'image' && m.url && String(m.url).startsWith('blob:') && !m.peerDataUrl) {
        const dataUrl = await blobImageToCompactDataUrl(m.url);
        if (dataUrl) cloned[slot] = { ...m, peerDataUrl: dataUrl };
      }
    }
    return cloned;
  }

  async function sendToObsPeer(msg) {
    if (!obsConn || !obsConn.open || !msg) return;
    try {
      if (msg.type === 'OBS_STATE' && msg.payload) {
        const prepared = await preparePeerPayload(msg.payload);
        if (obsConn && obsConn.open) obsConn.send({ type: 'OBS_STATE', payload: prepared });
      } else {
        obsConn.send(msg);
      }
    } catch {}
  }

  function scheduleObsReconnect() {
    clearTimeout(obsRetryTimer);
    obsRetryTimer = setTimeout(dialObsPeer, 3500);
  }

  function dialObsPeer() {
    if (obsConn && obsConn.open) return;
    if (!obsPeer || obsPeer.destroyed) {
      connectObsPeer();
      return;
    }
    if (obsPeer.disconnected) {
      try { obsPeer.reconnect(); } catch {}
      scheduleObsReconnect();
      return;
    }
    if (!obsPeer.open) {
      scheduleObsReconnect();
      return;
    }
    try {
      const conn = obsPeer.connect(OBS_PEER_ID, { reliable: true });
      obsConn = conn;
      conn.on('open', () => {
        updateObsStatusBadge(true);
        if (lastObsPayload) sendToObsPeer({ type: 'OBS_STATE', payload: lastObsPayload });
      });
      conn.on('data', (msg) => {
        if (msg?.type === 'OBS_HELLO') {
          if (!obsConnected) {
            updateObsStatusBadge(true);
            if (lastObsPayload) sendToObsPeer({ type: 'OBS_STATE', payload: lastObsPayload });
          }
          if (typeof msg.iphoneConnected === 'boolean') updateIphoneCamBadge(msg.iphoneConnected);
        } else if (msg?.type === 'OBS_IPHONE_STATUS') {
          updateIphoneCamBadge(!!msg.connected);
        } else if (msg?.type === 'OBS_CINEMA_ENDED') {
          if (openingPlayback && typeof openingPlayback.onObsEnded === 'function') {
            openingPlayback.onObsEnded();
          }
        } else if (msg?.type === 'REMOTE_ACTION') {
          if (msg.action === 'cam-iphone') setCamMode('iphone-cam');
          else if (msg.action === 'cam-mac') setCamMode('obs-alpha');
          else if (msg.action === 'duck') AudioEngine.toggleDuck();
          else if (msg.action === 'prevCue') stepCabinBlock(-1);
          else if (msg.action === 'nextCue') stepCabinBlock(1);
        }
      });
      conn.on('close', () => {
        if (obsConn === conn) obsConn = null;
        updateObsStatusBadge(false);
        scheduleObsReconnect();
      });
      conn.on('error', () => {
        if (obsConn === conn) obsConn = null;
        updateObsStatusBadge(false);
        scheduleObsReconnect();
      });
    } catch {
      scheduleObsReconnect();
    }
  }

  function connectObsPeer() {
    if (typeof window.Peer !== 'function') {
      clearTimeout(obsRetryTimer);
      obsRetryTimer = setTimeout(connectObsPeer, 500);
      return;
    }
    if (obsPeer && !obsPeer.destroyed) {
      dialObsPeer();
      return;
    }
    try {
      obsPeer = new window.Peer({ debug: 0 });
    } catch {
      scheduleObsReconnect();
      return;
    }
    obsPeer.on('open', () => {
      dialObsPeer();
    });
    obsPeer.on('disconnected', () => {
      updateObsStatusBadge(false);
      scheduleObsReconnect();
    });
    obsPeer.on('error', (err) => {
      updateObsStatusBadge(false);
      if (err && err.type === 'peer-unavailable') {
        obsConn = null;
        scheduleObsReconnect();
        return;
      }
      scheduleObsReconnect();
    });
  }

  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const PROMO_CLEAN_RE = /(?:Do stories and artists like this matter to you\?[\s\S]*$|Become a [^\n.!?]{1,40}Member today[\s\S]*$|Support independent(?:\s+arts)? publishing[\s\S]*$|The (?:article|post)\s+['"‘“]?[^'"’”]+['"’”]?\s+appeared first on\s+[^\n.!?]+[\s\S]*$|Read more(?:\.\.\.|…)?\s*$)/gim;
  function cleanPromoText(str = '') {
    return String(str || '')
      .replace(PROMO_CLEAN_RE, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const LENS_NAMES = [
    'Arte', 'Ciencia y buenas noticias científicas', 'Espiritualidad (cero autoayuda)',
    'La Biblia y filología antigua', 'Innovación abierta (Open Innovation)',
    'Innovación en la educación', 'IA y tecnología', 'Grandes ideas y filosofía',
    'Cine', 'Poesía', 'Libros', 'Física', 'Botánica', 'Moda y cultura textil',
    'Conocimiento aborigen y ancestral', 'Movimientos sociales', 'Los colores',
    'Percepción del idioma'
  ];

  const RIGHTS_META = {
    own_cc0: { cls: 'r-own_cc0', label: '🟢 Propio / CC0', short: '🟢 Propio/CC0', canAir: true },
    permission: { cls: 'r-permission', label: '🟡 Permiso archivado', short: '🟡 Permiso', canAir: true },
    critical_quote: { cls: 'r-critical_quote', label: '🟡 Cita crítica + crédito', short: '🟡 Cita', canAir: true },
    read_only: { cls: 'r-read_only', label: '🔴 Solo lectura (prensa)', short: '🔴 Solo lectura', canAir: false }
  };

  const ROUNDUP_TITLE_RE = /^\s*(?:rushes\s*\||weekly\s+roundup|morning\s+briefing|links\s+for\s+|weekend\s+reads)/i;
  const SOURCE_ROLE_META = {
    investigacion: { short: '🧪 Investigación', label: '🧪 Investigación primaria', guide: 'Dato verificable para tu cuerpo principal' },
    caso_visual: { short: '🎨 Caso visual', label: '🎨 Caso visual / Artista', guide: 'Saltar a la artista para epígrafes, video y permiso' },
    archivo: { short: '🏛️ Archivo / Objeto', label: '🏛️ Archivo / Objeto histórico', guide: 'Antecedente histórico y láminas de colección' },
    ensayo_colega: { short: '🧭 Mapa de fuentes', label: '🧭 Mapa de fuentes (Colega)', guide: 'Desarmar hacia 1 fuente primaria o citar en Vitrina' },
    archivo_propio: { short: '✍️ Archivo propio', label: '✍️ Archivo propio Whimsy', guide: 'Material propio de La Minuta W / Mediateca' },
    boletin: { short: '📋 Boletín variado', label: '📋 Boletín variado (varios temas)', guide: 'Resumen de enlaces sueltos: cada párrafo habla de algo distinto' },
    evidencia: { short: '🌍 Evidencia en marcha', label: '🌍 Evidencia en marcha', guide: 'Caso concreto y verificable en curso' }
  };

  function getHostFromUrl(u = '') {
    try {
      return new URL(u).hostname.replace(/^www\./, '').toLowerCase();
    } catch {
      return '';
    }
  }

  function getItemSourceRole(it) {
    if (!it) return SOURCE_ROLE_META.evidencia;
    if (it.origin === 'vault' || it.feedId === 'minutaw') return SOURCE_ROLE_META.archivo_propio;
    if (ROUNDUP_TITLE_RE.test(it.title || '')) return SOURCE_ROLE_META.boletin;
    if (it.sourceRole && SOURCE_ROLE_META[it.sourceRole]) return SOURCE_ROLE_META[it.sourceRole];
    const fid = (it.feedId || '').toLowerCase();
    if (['quanta', 'nautilus', 'sobreciencia-uy', 'nexciencia-uba', 'smithsonian-smart', 'nature', 'nature-neuro', 'nature-humbehav', 'elife', 'neuroscience-news', 'knowable'].includes(fid)) return SOURCE_ROLE_META.investigacion;
    if (['colossal', 'hyperallergic', 'mubi', 'smithsonian-arts', 'fad', 'artnet', 'artnews'].includes(fid)) return SOURCE_ROLE_META.caso_visual;
    if (['pdr', 'vam', 'bhl', 'thetorah', 'marginalia-rev'].includes(fid)) return SOURCE_ROLE_META.archivo;
    if (['marginalian', 'aeon', 'emergence', 'elpais-cultura', 'eternacadencia', 'openculture'].includes(fid)) return SOURCE_ROLE_META.ensayo_colega;
    return SOURCE_ROLE_META.evidencia;
  }

  function getItemFactTime(it) {
    if (!it) return { key: 'atemporal', label: '○ ATEMPORAL', cls: 'is-timeless' };
    if (it.origin === 'vault') return { key: 'atemporal', label: '○ ARCHIVO PROPIO', cls: 'is-timeless' };
    const ft = it.factTime;
    if (ft && ft.label) {
      const cls = ft.key === 'ahora' ? 'is-now' : (ft.key === 'archivo' ? 'is-archive' : 'is-timeless');
      return { ...ft, cls };
    }
    const role = getItemSourceRole(it);
    if (role === SOURCE_ROLE_META.archivo) return { key: 'archivo', label: '◐ ARCHIVO', cls: 'is-archive' };
    if (role === SOURCE_ROLE_META.ensayo_colega || role === SOURCE_ROLE_META.archivo_propio) {
      return { key: 'atemporal', label: '○ ATEMPORAL / ENSAYO', cls: 'is-timeless' };
    }
    const ageDays = Math.max(0, (Date.now() - new Date(it.publishedAt || Date.now()).getTime()) / 86400000);
    if (ageDays <= 180) return { key: 'ahora', label: '● AHORA', cls: 'is-now' };
    return { key: 'atemporal', label: '○ ATEMPORAL', cls: 'is-timeless' };
  }

  function isOpenArchiveImageHost(host = '', caption = '') {
    if (/(?:^|\.)(?:nasa\.gov|wikimedia\.org|metmuseum\.org|wellcomecollection\.org|biodiversitylibrary\.org|loc\.gov|rijksmuseum\.nl|si\.edu|artic\.edu)$/i.test(host)) {
      return true;
    }
    return /\b(?:public domain|cc0|nasa\/jpl|nasa image|nasa|wikimedia commons)\b/i.test(caption || '');
  }

  let rssData = { generatedAt: '', suggestedWords: [], feeds: [], items: [] };
  let vaultMediaList = [];
  let filteredItems = [];
  let state = loadState();
  let lastSavedStateJson = '';
  try { lastSavedStateJson = JSON.stringify(state); } catch {}
  let applyingRemoteState = false;

  // UI ephemeral state
  let currentMode = 'radar'; // radar | mesa | cabina
  let railMode = { type: 'filter', value: 'all' }; // filter | lens | feed | vault
  let radarSortMode = 'algo'; // algo | recent
  let searchQuery = '';
  let viewAsGrid = false;
  let activeCandidateWord = '';
  let selectedItemId = null;
  let paperDarkTheme = false;
  let activeNoteModalCtx = null;
  let noteModalLangView = state.preferredMesaLang || 'es';
  let lastReaderSyncItemId = null;
  let lastRenderedReaderItemId = null;
  let lastRenderedZoomItemId = null;
  let lastRenderedCabinBlockKey = null;

  // Traducción y vista bilingüe (EN/PT -> ES) con caché en navegador
  const TR_CACHE_KEY = 'whimsy_tr_cache_v1';
  let readerLangView = state.preferredReadMode || 'orig'; // orig | es | bi
  let translatingItemId = null;
  let trCache = loadTrCache();
  let inspOpenNoteCtx = null;
  let activeSpeechRec = null;
  let activeSpeechBtn = null;

  function toggleSpeechDictation(onAppendText, btnEl) {
    const prevBtn = activeSpeechBtn;
    if (activeSpeechRec) {
      try { activeSpeechRec.stop(); } catch {}
      activeSpeechRec = null;
      if (prevBtn) {
        prevBtn.classList.remove('mic-recording');
        prevBtn.textContent = '🎙️ Dictar';
      }
      activeSpeechBtn = null;
      if (prevBtn === btnEl) return;
    }

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      toast('Este navegador no soporta dictado directo (usá Chrome o Dictado de Mac con tecla Fn)');
      return;
    }
    try {
      const rec = new SR();
      rec.lang = 'es-UY';
      rec.continuous = true;
      rec.interimResults = false;
      rec.onresult = (ev) => {
        let chunk = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          if (ev.results[i].isFinal) {
            chunk += (chunk ? ' ' : '') + ev.results[i][0].transcript;
          }
        }
        const clean = chunk.trim();
        if (clean) onAppendText(clean);
      };
      rec.onerror = () => {
        if (btnEl) {
          btnEl.classList.remove('mic-recording');
          btnEl.textContent = '🎙️ Dictar';
        }
        activeSpeechRec = null;
        activeSpeechBtn = null;
        toast('No se pudo activar el micrófono para dictar');
      };
      rec.onend = () => {
        if (btnEl) {
          btnEl.classList.remove('mic-recording');
          btnEl.textContent = '🎙️ Dictar';
        }
        if (activeSpeechRec === rec) {
          activeSpeechRec = null;
          activeSpeechBtn = null;
        }
      };
      rec.start();
      activeSpeechRec = rec;
      activeSpeechBtn = btnEl;
      if (btnEl) {
        btnEl.classList.add('mic-recording');
        btnEl.textContent = '⏹ Detener';
      }
      toast('🎙️ Escuchando... hablá tranquila y tocá Detener al terminar');
    } catch {
      toast('No se pudo iniciar el dictado por voz');
    }
  }

  function loadTrCache() {
    try {
      const raw = localStorage.getItem(TR_CACHE_KEY);
      if (raw) {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object') return obj;
      }
    } catch {}
    return {};
  }

  function saveTrCache() {
    try {
      const keys = Object.keys(trCache);
      if (keys.length > 600) {
        const drop = keys.length - 600;
        for (let i = 0; i < drop; i++) delete trCache[keys[i]];
      }
      localStorage.setItem(TR_CACHE_KEY, JSON.stringify(trCache));
    } catch {}
  }

  const EN_FEED_IDS = new Set([
    'colossal', 'fad', 'artnet', 'artnews', 'pdr', 'nature', 'nature-neuro',
    'nature-humbehav', 'elife', 'neuroscience-news', 'knowable', 'quanta',
    'smithsonian-smart', 'smithsonian-arts', 'hyperallergic', 'aeon',
    'openculture', 'nautilus', 'vam', 'bhl', 'thetorah', 'marginalia-rev',
    'creativecommons', 'mit-medialab', 'restofworld', 'mit-tech', 'mubi',
    'marginalian', 'sapiens'
  ]);
  const ES_FEED_IDS = new Set([
    'minutaw', 'conversation-es', 'elpais-cultura', 'sobreciencia-uy',
    'nexciencia-uba', 'eternacadencia'
  ]);

  function detectLang(text = '') {
    const clean = String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean.length < 10) return 'es';
    const enHits = (clean.match(/\b(the|and|of|in|to|with|that|this|from|have|has|been|was|were|they|about|which|their|into|not|are|for|but|you|we|our|his|her|its|how|who|why|what|when|more|than|over|after|through|across|artist|artists|work|century|gallery|exhibition|years|world|new|science)\b/gi) || []).length;
    const ptHits = (clean.match(/\b(não|para|com|uma|mais|você|está|isso|também|pelo|pela|entre|sobre|dos|das|nos|nas|porém|mas|até|já|são|como)\b/gi) || []).length
      + (clean.match(/[ãõçê]/gi) || []).length;
    const esHits = (clean.match(/\b(el|la|los|las|una|unos|unas|para|con|por|que|del|como|entre|sobre|pero|también|desde|hasta|esto|esta|este|cuando|donde|son|fue)\b/gi) || []).length
      + (clean.match(/[áéíóúñ¿¡]/gi) || []).length;
    if (ptHits > esHits && ptHits >= 2 && ptHits >= enHits) return 'pt';
    if (enHits >= 2 && enHits >= esHits) return 'en';
    return 'es';
  }

  function detectItemLang(item) {
    if (!item || item.origin === 'vault' || ES_FEED_IDS.has(item.feedId)) return 'es';
    if (item.lang && item.lang !== 'es') return item.lang;
    const bodySnippet = String(item.cleanReaderHtml || item.fullHtml || '').replace(/<[^>]+>/g, ' ').slice(0, 900);
    const sample = `${item.titleOriginal || item.title || ''} ${cleanPromoText(item.summary || item.quoteOriginal || item.quote || '')} ${bodySnippet}`;
    const det = detectLang(sample);
    if (det === 'es' && EN_FEED_IDS.has(item.feedId)) return 'en';
    return det;
  }

  async function translateTextToEs(text, fromLang = 'auto') {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const cacheKey = `${fromLang}::${clean}`;
    if (trCache[cacheKey]) return trCache[cacheKey];

    // Dividir en fragmentos <= 850 caracteres respetando oraciones/espacios
    const chunks = [];
    let rest = clean;
    while (rest.length > 850) {
      let cut = rest.lastIndexOf('. ', 850);
      if (cut < 350) cut = rest.lastIndexOf(' ', 850);
      if (cut < 200) cut = 850;
      else cut += 1;
      chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) chunks.push(rest);

    try {
      const out = [];
      for (const ch of chunks) {
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(fromLang)}&tl=es&dt=t&q=${encodeURIComponent(ch)}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const segs = Array.isArray(data?.[0]) ? data[0] : [];
        const piece = segs.map(s => (Array.isArray(s) ? (s[0] || '') : '')).join('');
        out.push(piece || ch);
      }
      const joined = out.join(' ').replace(/\s+/g, ' ').trim();
      trCache[cacheKey] = joined;
      saveTrCache();
      return joined;
    } catch {
      return null;
    }
  }

  function extractParagraphsFromHtml(html = '', fallbackText = '') {
    const blocks = [];
    try {
      const doc = new DOMParser().parseFromString(html || '', 'text/html');
      const els = Array.from(doc.body.children || []);
      for (const el of els) {
        const tag = el.tagName.toLowerCase();
        const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const hasImg = !!el.querySelector('img');
        if (hasImg && (tag === 'figure' || txt.length < 25)) {
          blocks.push({ kind: 'html', html: el.outerHTML });
        } else if (txt.length > 0) {
          blocks.push({ kind: 'p', tag: /^(h[1-4]|blockquote)$/.test(tag) ? tag : 'p', text: txt });
        }
      }
    } catch {}
    if (!blocks.some(b => b.kind === 'p')) {
      const clean = cleanPromoText(fallbackText || '');
      if (clean) blocks.push({ kind: 'p', tag: 'p', text: clean });
    }
    return blocks;
  }

  function buildArticleProseHtml(item, viewMode) {
    const cleanSummary = cleanPromoText(item.summary || item.title || '');
    if (viewMode === 'orig') {
      return item.cleanReaderHtml || `<p>${esc(cleanSummary)}</p>`;
    }
    const blocks = item._trBlocks || extractParagraphsFromHtml(item.cleanReaderHtml || '', cleanSummary);
    return blocks.map(blk => {
      if (blk.kind === 'html') return blk.html;
      const origTxt = blk.text;
      const esTxt = blk.esText || origTxt;
      if (viewMode === 'es') {
        const tag = blk.tag || 'p';
        return `<${tag}>${esc(esTxt)}</${tag}>`;
      }
      // Bilingüe: español arriba + original verificable debajo
      return `<div class="bi-pair">
        <p class="bi-es">${blk.tag && blk.tag.startsWith('h') ? `<strong>${esc(esTxt)}</strong>` : esc(esTxt)}</p>
        <p class="bi-orig">${esc(origTxt)}</p>
      </div>`;
    }).join('\n');
  }

  function buildLangPillsHtml(currentView, detLang, attrName = 'data-lang-view') {
    if (!detLang || detLang === 'es') return '';
    const langTag = detLang.toUpperCase();
    return `
      <button type="button" class="btn btn-sm ${currentView === 'orig' ? 'btn-coral' : ''}" ${attrName}="orig">Original (${langTag})</button>
      <button type="button" class="btn btn-sm ${currentView === 'es' ? 'btn-coral' : ''}" ${attrName}="es">🌐 Español</button>
      <button type="button" class="btn btn-sm ${currentView === 'bi' ? 'btn-coral' : ''}" ${attrName}="bi">⇄ Bilingüe</button>
    `;
  }

  async function translateArticleInPlace(item, targetMode, isModal = false) {
    if (!item) return;
    if (isModal) {
      noteModalLangView = targetMode;
    } else {
      readerLangView = targetMode;
      state.preferredReadMode = targetMode;
      saveState();
    }
    if (targetMode === 'orig') {
      if (isModal) {
        renderNoteViewModalBody();
        if (inspTab === 'note') renderInspector();
      } else {
        renderReaderPane();
        if (zoomOpen) renderZoomOverlay();
      }
      return;
    }

    const detLang = detectItemLang(item);
    if (detLang === 'es') {
      if (isModal) {
        renderNoteViewModalBody();
        if (inspTab === 'note') renderInspector();
      } else { renderReaderPane(); if (zoomOpen) renderZoomOverlay(); }
      return;
    }

    if (item._trReady) {
      if (isModal) {
        renderNoteViewModalBody();
        if (inspTab === 'note') renderInspector();
      } else { renderReaderPane(); if (zoomOpen) renderZoomOverlay(); }
      return;
    }

    translatingItemId = item.id || item.title;
    if (isModal) {
      renderNoteViewModalBody();
      if (inspTab === 'note') renderInspector();
    } else { renderReaderPane(); if (zoomOpen) renderZoomOverlay(); }

    const rawHtml = item.cleanReaderHtml || item.fullHtml || '';
    const cleanSummary = cleanPromoText(item.summary || item.quote || item.title || '');
    const blocks = extractParagraphsFromHtml(rawHtml, cleanSummary);
    const titleEs = await translateTextToEs(item.titleOriginal || item.title || '', detLang);
    if (titleEs === null) {
      item._trFailed = true;
      translatingItemId = null;
      toast('No se pudo traducir ahora (sin conexión o límite temporal)');
      if (isModal) {
        renderNoteViewModalBody();
        if (inspTab === 'note') renderInspector();
      } else { renderReaderPane(); if (zoomOpen) renderZoomOverlay(); }
      return;
    }
    item._trFailed = false;
    item._trTitleEs = titleEs;

    const textBlocks = blocks.filter(b => b.kind === 'p').slice(0, 90);
    for (let i = 0; i < textBlocks.length; i += 5) {
      const slice = textBlocks.slice(i, i + 5);
      const resList = await Promise.all(slice.map(b => translateTextToEs(b.text, detLang)));
      slice.forEach((b, si) => {
        if (resList[si]) b.esText = resList[si];
      });
    }
    if (Array.isArray(item.images) && item.images.length) {
      const trCaps = item._trCaptions || {};
      const capImgs = item.images.filter(im => im.hasRealCaption && im.caption && !/^sin epígrafe/i.test(im.caption) && !trCaps[im.url]).slice(0, 12);
      if (capImgs.length) {
        const capRes = await Promise.all(capImgs.map(im => translateTextToEs(im.caption, detLang)));
        capImgs.forEach((im, ci) => {
          if (capRes[ci]) trCaps[im.url] = capRes[ci];
        });
        item._trCaptions = trCaps;
      }
    }
    const sumEs = await translateTextToEs(cleanSummary, detLang);
    if (sumEs) item._trSummaryEs = sumEs;
    item._trBlocks = blocks;
    item._trReady = true;
    translatingItemId = null;

    if (isModal) {
      const compactBlocks = blocks.map(b => (b.kind === 'p' ? { kind: 'p', tag: b.tag, text: b.text, esText: b.esText || '' } : b));
      const syncLists = [state.chosenNotes || [], state.archivedNotes || [], state.gateras || []];
      let touched = false;
      for (const arr of syncLists) {
        const stored = arr.find(n => (item.id && n.id === item.id) || (item.itemId && n.itemId === item.itemId));
        if (stored) {
          stored.lang = detLang;
          stored.titleEs = titleEs || stored.titleEs || '';
          if (sumEs) stored.quoteEs = sumEs;
          stored.trBlocks = compactBlocks;
          stored.fullHtmlEs = buildArticleProseHtml(item, 'es');
          if ((stored.baseLangMode || 'es') === 'es') {
            if (titleEs && (!stored.title || stored.title === stored.titleOriginal)) stored.title = titleEs;
            if (sumEs && (!stored.quote || stored.quote === stored.quoteOriginal)) {
              stored.quote = stored.userIdea ? `💡 Mi idea: ${stored.userIdea}\n\n${sumEs}` : sumEs;
            }
          }
          if (item._trCaptions && Array.isArray(stored.images)) {
            stored.images = stored.images.map(im => (
              item._trCaptions[im.url]
                ? { ...im, captionOriginal: im.captionOriginal || im.caption || im.name, nameOriginal: im.nameOriginal || im.name, caption: item._trCaptions[im.url], name: item._trCaptions[im.url] }
                : im
            ));
          }
          touched = true;
        }
      }
      if (touched) saveState();
      renderNoteViewModalBody();
      if (currentMode === 'mesa' && inspTab === 'note') renderInspector();
    } else {
      renderReaderPane();
      if (zoomOpen) renderZoomOverlay();
    }
  }

  // Zoom overlay state
  let zoomOpen = false;
  let zoomView = 'read'; // read | visual
  let zoomMediaIdx = 0;
  let zoomScale = 1;
  let zoomFontPx = 19;
  let zoomPan = { x: 0, y: 0, dragging: false, startX: 0, startY: 0 };
  let pendingQuoteText = '';
  let activeLookupState = null; // { itemId, term, loading, title, description, extract, url, lang, alts, error }
  const lastComposedDraftByItem = {};
  const previousDraftByItem = {};
  let aiDraftBusyItemId = null;
  let aiDraftBusyMode = '';
  const aiDraftFeedbackByItem = {};

  // Mesa / Cabina state
  let bankTab = 'notes'; // notes | media
  let inspTab = 'preview'; // preview | guests | pack
  let selectedBlockId = null;
  let cabinTab = 'block'; // block | gateras
  let cabinBlockIdx = 0;
  let prompterFontRem = 1.45;
  let activeCamMode = 'loop';
  let activeBumper = false;
  let currentRightMedia = null;
  let currentCenterMedia = null;
  let currentGuestCard = null;
  const WORLD_LIVE_CAMS = {
    'usgs-v1': {
      id: 'usgs-v1',
      label: 'Volcán Kīlauea · Oeste (Hawái)',
      embedUrl: 'https://www.youtube-nocookie.com/embed/HggWKlZv9yk?autoplay=1&mute=1&controls=0&playsinline=1&rel=0',
      credit: 'CORTESÍA USGS · VOLCÁN KĪLAUEA EN VIVO (DOMINIO PÚBLICO)',
      kicker: 'VENTANA AL MUNDO · HAWÁI (USGS)',
      headline: 'Volcán Kīlauea en vivo'
    },
    'usgs-v2': {
      id: 'usgs-v2',
      label: 'Volcán Kīlauea · Este (Hawái)',
      embedUrl: 'https://www.youtube-nocookie.com/embed/JH8npQ8FhjA?autoplay=1&mute=1&controls=0&playsinline=1&rel=0',
      credit: 'CORTESÍA USGS · VOLCÁN KĪLAUEA EN VIVO (DOMINIO PÚBLICO)',
      kicker: 'VENTANA AL MUNDO · HAWÁI (USGS)',
      headline: 'Cráter Halemaʻumaʻu en vivo'
    },
    'nasa-iss': {
      id: 'nasa-iss',
      label: 'La Tierra en vivo · ISS (NASA)',
      embedUrl: 'https://www.youtube-nocookie.com/embed/-7rurBIgjgw?autoplay=1&mute=1&controls=0&playsinline=1&rel=0',
      credit: 'CORTESÍA NASA · ESTACIÓN ESPACIAL INTERNACIONAL (DOMINIO PÚBLICO)',
      kicker: 'VENTANA AL MUNDO · ÓRBITA ISS (NASA)',
      headline: 'La Tierra en vivo desde el espacio'
    },
    'noaa-live': {
      id: 'noaa-live',
      label: 'Océano profundo · Okeanos (NOAA)',
      embedUrl: 'https://www.youtube-nocookie.com/embed/live_stream?channel=UCe_3CoEeinvPMze2u_aENBg&autoplay=1&mute=1&controls=0&playsinline=1&rel=0',
      credit: 'CORTESÍA NOAA OCEAN EXPLORATION · DOMINIO PÚBLICO',
      kicker: 'VENTANA AL MUNDO · OCÉANO PROFUNDO (NOAA)',
      headline: 'Expedición submarina Okeanos Explorer'
    }
  };
  let currentWorldCamId = 'usgs-v1';
  let currentBgLoop = 'loops/sol_pde_espuma_mar_rocas.mp4';

  // Aire timer & Marcadores K
  let recTimerRunning = false;
  let recSeconds = 0;
  let recInterval = null;
  let clipMarkers = [];
  let openClipIn = null;
  let chaptersRecorded = [];
  let dragBlockId = null;
  let recordingSlot = null;
  let readerFocusMode = false;
  let preproStripCollapsed = false;
  let preproIdeaCollapsed = false;
  let placaModalCtx = null;
  let cartVisualTimer = null;
  let openingPlayback = null;
  let outroTimer = null;
  let outroIntervalId = null;

  function trimWordSafe(str, max = 108) {
    const clean = String(str || '').replace(/\s+/g, ' ').trim();
    if (clean.length <= max) return clean;
    const cut = clean.slice(0, max);
    const sp = cut.lastIndexOf(' ');
    return (sp > 24 ? cut.slice(0, sp) : cut).replace(/[.,;:—-]+$/, '').trim() + '…';
  }

  function clearOutroPlayback() {
    if (outroTimer) {
      clearTimeout(outroTimer);
      outroTimer = null;
    }
    if (outroIntervalId) {
      clearInterval(outroIntervalId);
      outroIntervalId = null;
    }
    const btn = document.getElementById('btnPlayOutroAir');
    if (btn) {
      btn.textContent = '🎬 Cierre';
      btn.classList.remove('active');
    }
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.programs) && parsed.programs.length) {
          parsed.trackCuration = parsed.trackCuration || { 'A-7': 'top3', 'A-2': 'top3', 'B-4': 'top3', 'B-9': 'cortina' };
          parsed.readerFontPx = Number(parsed.readerFontPx) || 16;
          parsed.transitionStyle = parsed.transitionStyle || 'fade';
          parsed.cartConfig = (parsed.cartConfig && typeof parsed.cartConfig === 'object') ? parsed.cartConfig : {};
          parsed.mutedFeeds = Array.isArray(parsed.mutedFeeds) ? parsed.mutedFeeds : ['ladiaria-cultura'];
          if (!parsed.mutedFeeds.includes('ladiaria-cultura') && parsed._v10CleanedLaDiaria !== true) {
            parsed.mutedFeeds.push('ladiaria-cultura');
            parsed._v10CleanedLaDiaria = true;
          }
          parsed.dismissedIds = Array.isArray(parsed.dismissedIds) ? parsed.dismissedIds : [];
          parsed.archivedNotes = Array.isArray(parsed.archivedNotes) ? parsed.archivedNotes : [];
          parsed.algoBoosts = parsed.algoBoosts && typeof parsed.algoBoosts === 'object'
            ? { feeds: parsed.algoBoosts.feeds || {}, lenses: parsed.algoBoosts.lenses || {} }
            : { feeds: {}, lenses: {} };
          parsed.mesaGuideDismissed = !!parsed.mesaGuideDismissed;
          parsed.preferredReadMode = parsed.preferredReadMode || 'orig';
          parsed.preferredMesaLang = parsed.preferredMesaLang || 'es';
          parsed.itemNotes = (parsed.itemNotes && typeof parsed.itemNotes === 'object') ? parsed.itemNotes : {};
          parsed.itemResearch = (parsed.itemResearch && typeof parsed.itemResearch === 'object') ? parsed.itemResearch : {};

          const GENERIC_MEDIA_RE = /^(imagen en alta resolución de la fuente|imagen extraída de la fuente original|imagen principal del artículo|lámina de |imagen de )/i;
          const cleanMediaItemName = (m, fallbackTitle, idx) => {
            if (!m || !m.name || GENERIC_MEDIA_RE.test(m.name.trim())) {
              return `${(fallbackTitle || m?.credit || 'Imagen').slice(0, 44)} · Foto #${idx + 1}`;
            }
            return m.name;
          };

          // Limpieza automática de duplicados (incluye mismo artículo en distintos idiomas)
          const byItemId = new Map();
          const seenNoteKeys = new Set();
          const dedupedNotes = [];
          for (const rawN of parsed.chosenNotes || []) {
            const cleanQ = cleanPromoText(rawN.quote || '');
            const cleanN = {
              ...rawN,
              quote: cleanQ || rawN.title || '',
              usedInBlockIds: Array.isArray(rawN.usedInBlockIds) ? rawN.usedInBlockIds : [],
              images: Array.isArray(rawN.images) ? rawN.images.map((im, i) => ({ ...im, name: cleanMediaItemName(im, rawN.title, i) })) : []
            };
            if (cleanN.itemId && byItemId.has(cleanN.itemId)) {
              const prev = byItemId.get(cleanN.itemId);
              const preferNew = (!prev.quoteEs && cleanN.quoteEs) || (prev.baseLangMode === 'orig' && cleanN.baseLangMode !== 'orig');
              const winner = preferNew ? { ...prev, ...cleanN } : { ...cleanN, ...prev };
              winner.usedInBlockIds = Array.from(new Set([...(prev.usedInBlockIds || []), ...(cleanN.usedInBlockIds || [])]));
              winner.titleOriginal = prev.titleOriginal || cleanN.titleOriginal || prev.title;
              winner.quoteOriginal = prev.quoteOriginal || cleanN.quoteOriginal || cleanQ;
              const idxPrev = dedupedNotes.indexOf(prev);
              if (idxPrev >= 0) {
                dedupedNotes[idxPrev] = winner;
                byItemId.set(cleanN.itemId, winner);
              }
              continue;
            }
            const key = `${(cleanN.itemId || cleanN.title || '').toLowerCase()}::${cleanQ.slice(0, 90).toLowerCase()}`;
            if (seenNoteKeys.has(key)) continue;
            seenNoteKeys.add(key);
            if (cleanN.itemId) byItemId.set(cleanN.itemId, cleanN);
            dedupedNotes.push(cleanN);
          }
          parsed.chosenNotes = dedupedNotes;

          parsed.chosenMedia = (parsed.chosenMedia || []).map((m, i) => ({
            ...m,
            name: cleanMediaItemName(m, m.credit, i)
          }));

          for (const p of parsed.programs) {
            for (const b of p.bloques || []) {
              if (b.guion && /Do stories and artists like this matter|appeared first on Colossal/i.test(b.guion)) {
                b.guion = cleanPromoText(b.guion);
              }
              if (Array.isArray(b.medios)) {
                b.medios = b.medios.map((m, i) => ({ ...m, name: cleanMediaItemName(m, b.titulo, i) }));
              }
            }
          }
          return parsed;
        }
      }
    } catch {}
    const pilot = Editorial.createPilotProgram();
    return {
      activeProgramId: pilot.episodioId,
      programs: [pilot],
      readIds: [],
      savedIds: [],
      mutedFeeds: ['ladiaria-cultura'],
      _v10CleanedLaDiaria: true,
      dismissedIds: [],
      algoBoosts: { feeds: {}, lenses: {} },
      mesaGuideDismissed: false,
      preferredReadMode: 'orig',
      preferredMesaLang: 'es',
      itemNotes: {},
      itemResearch: {},
      customRadarItems: [],
      chosenNotes: [], // { id, itemId, title, sourceName, quote, url, lenses, thumbUrl, images, fullHtml, usedInBlockIds, createdAt }
      chosenMedia: [], // { id, url, vaultId, kind, name, rights, noDerivatives, credit, sourceUrl, permissionRef }
      archivedNotes: [],
      gateras: [], // { id, title, sourceName, summary, url, media }
      rightsOverrides: {}, // mediaKey -> { rights, noDerivatives, credit }
      trackCuration: { 'A-7': 'top3', 'A-2': 'top3', 'B-4': 'top3', 'B-9': 'cortina' },
      readerFontPx: 16,
      transitionStyle: 'fade',
      cartConfig: {}
    };
  }

  function saveState(msg = '✓ Guardado', opts = {}) {
    try {
      const serialized = JSON.stringify(state);
      localStorage.setItem(STORAGE_KEY, serialized);
      const changed = serialized !== lastSavedStateJson;
      lastSavedStateJson = serialized;
      const el = document.getElementById('saveStatus');
      if (el) {
        el.textContent = msg;
        clearTimeout(el._t);
        el._t = setTimeout(() => { el.textContent = '✓'; }, 2400);
      }
      updateMesaBadge();
      if (changed && !applyingRemoteState && !opts.skipCloud) {
        window.WhimsyStudio.CloudSync?.notifyLocalSave(state);
      }
    } catch {}
  }

  function applyRemoteCloudState(remoteState, meta = {}) {
    if (!remoteState || !Array.isArray(remoteState.programs) || !remoteState.programs.length) return false;
    applyingRemoteState = true;
    try {
      const serialized = JSON.stringify(remoteState);
      try {
        localStorage.setItem(STORAGE_KEY, serialized);
        state = loadState();
      } catch {
        state = JSON.parse(serialized);
      }
      lastSavedStateJson = JSON.stringify(state);

      const prog = getActiveProgram();
      if (prog && (!selectedBlockId || !(prog.bloques || []).some(b => b.id === selectedBlockId))) {
        selectedBlockId = prog.bloques?.[0]?.id || null;
      }
      if (prog) {
        AudioEngine.setLicenseMode(prog.modoComercial ? 'commercial' : 'pilot');
        AudioEngine.setEpisodeTracks(prog.episodeTrackIds);
      }
      if (cabinBlockIdx >= (prog?.bloques?.length || 1)) {
        cabinBlockIdx = 0;
      }
      renderAll();
      syncLicenseSwitchUI();
      if (!recTimerRunning) pushToObs();
      return true;
    } finally {
      applyingRemoteState = false;
    }
  }

  function toast(msg) {
    saveState(msg);
  }

  function getActiveProgram() {
    let p = state.programs.find(x => x.episodioId === state.activeProgramId);
    if (!p) {
      p = state.programs[0];
      state.activeProgramId = p?.episodioId;
    }
    return p;
  }

  function updateMesaBadge() {
    const count = state.chosenNotes.length + state.chosenMedia.length;
    const badge = document.getElementById('mesaCountBadge');
    if (badge) badge.textContent = String(count);
  }

  function getRightsForMedia(url, fallbackRights = 'read_only') {
    const ov = state.rightsOverrides[url];
    return {
      rights: ov?.rights || fallbackRights || 'read_only',
      noDerivatives: !!ov?.noDerivatives,
      credit: ov?.credit || ''
    };
  }

  function unlockMediaAsCriticalQuote(url, mediaObj = null) {
    if (!url) return null;
    state.rightsOverrides[url] = { ...(state.rightsOverrides[url] || {}), rights: 'critical_quote' };
    for (const m of state.chosenMedia || []) {
      if (m.url === url) m.rights = 'critical_quote';
    }
    const prog = getActiveProgram();
    for (const blk of prog?.bloques || []) {
      for (const m of blk.medios || []) {
        if (m.url === url) m.rights = 'critical_quote';
      }
    }
    for (const n of state.chosenNotes || []) {
      for (const m of n.images || []) {
        if (m.url === url) m.rights = 'critical_quote';
      }
    }
    if (mediaObj) mediaObj.rights = 'critical_quote';
    saveState('🟡 Habilitada como cita crítica con crédito');
    renderReaderPane();
    renderRadarList();
    if (currentMode === 'mesa') {
      renderBankAndGateras();
      renderBlocksList();
      renderRhythmAndBadges();
    }
    if (currentMode === 'cabina') {
      renderCabinContextColumn();
    }
    return mediaObj;
  }

  // ==========================================================
  // BOOTSTRAP E INICIALIZACIÓN
  // ==========================================================
  async function boot() {
    await Vault.init();
    await AudioEngine.init();
    await refreshVaultMedia();
    await fetchLiveInbox();

    window.WhimsyStudio.CloudSync?.init({
      getState: () => state,
      onRemoteState: applyRemoteCloudState,
      onToast: (m) => saveState(m, { skipCloud: true }),
      isBusyEditing: () => {
        const a = document.activeElement;
        return !!(a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable));
      },
      buttonEl: document.getElementById('btnCloudSync')
    });
    await window.WhimsyStudio.CloudSync?.syncNow({ reason: 'boot' });

    const prog = getActiveProgram();
    AudioEngine.setLicenseMode(prog.modoComercial ? 'commercial' : 'pilot');
    AudioEngine.setEpisodeTracks(prog.episodeTrackIds);

    selectedBlockId = prog.bloques[0]?.id || null;
    if (prog.bloques[0]?.medios?.[0]) {
      currentRightMedia = prog.bloques[0].medios[0];
    }

    wireEvents();
    setupMonitorResizeObservers();
    renderAll();
    syncLicenseSwitchUI();
    pushToObs();
    connectObsPeer();

    AudioEngine.onTelemetry(handleAudioTelemetry);
    AudioEngine.onStatus(({ msg }) => toast(msg));

    setInterval(() => {
      const pde = document.getElementById('airClockPde');
      if (pde) {
        pde.textContent = new Date().toLocaleTimeString('es-UY', {
          timeZone: 'America/Montevideo', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit'
        }) + ' PDE';
      }
    }, 1000);
  }

  async function refreshVaultMedia() {
    vaultMediaList = await Vault.listMedia('ALL');
  }

  async function fetchLiveInbox() {
    try {
      const res = await fetch(`rss-inbox-live.json?t=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) {
        rssData = await res.json();
      }
    } catch {}
  }

  function getUnifiedRadarItems() {
    const rssItems = (rssData.items || []).map(it => ({ ...it, origin: 'rss' }));
    const customItems = (state.customRadarItems || []).map(it => ({ ...it, origin: 'custom' }));
    const vaultAsItems = vaultMediaList.map(v => ({
      id: v.id,
      origin: 'vault',
      feedId: 'vault',
      feedName: `Mi Mediateca · ${v.folder}`,
      folder: v.folder,
      title: v.name,
      summary: `${v.credit || 'Archivo propio'} · ${v.kind.toUpperCase()}`,
      link: v.sourceUrl || '',
      publishedAt: v.createdAt || new Date().toISOString(),
      lenses: ['Archivo propio'],
      images: v.kind === 'image' ? [{ url: v.url, vaultId: v.isVault ? v.id : '', caption: v.name, rights: v.rights, credit: v.credit, noDerivatives: v.noDerivatives }] : [],
      videos: v.kind === 'video' ? [{ url: v.url, vaultId: v.isVault ? v.id : '', caption: v.name, rights: v.rights, credit: v.credit, noDerivatives: v.noDerivatives, kind: 'video' }] : [],
      audios: v.kind === 'audio' ? [{ url: v.url, vaultId: v.isVault ? v.id : '', caption: v.name, rights: v.rights, credit: v.credit }] : [],
      cleanReaderHtml: `<p><strong>Archivo en Mi Mediateca (${esc(v.folder)}):</strong> ${esc(v.name)}</p><p>Estado legal: ${esc(RIGHTS_META[v.rights]?.label || v.rights)}</p>`,
      defaultRights: v.rights || 'own_cc0',
      vaultRecord: v
    }));

    return [...customItems, ...vaultAsItems, ...rssItems];
  }

  function getItemAlgoScore(it) {
    if (!it) return 0;
    const base = typeof it.whimsyScore === 'number' ? it.whimsyScore : 50;
    const boosts = state.algoBoosts || { feeds: {}, lenses: {} };
    const fBoost = Number(boosts.feeds?.[it.feedId] || 0);
    const lBoost = (it.lenses || []).reduce((acc, ln) => acc + Number(boosts.lenses?.[ln] || 0), 0);
    const savedBoost = (state.savedIds || []).includes(it.id) ? 8 : 0;
    const customBoost = it.origin === 'custom' ? 25 : 0;
    const roundupPenalty = ROUNDUP_TITLE_RE.test(it.title || '') ? -35 : 0;
    return Math.max(0, Math.min(120, Math.round(base + fBoost + lBoost + savedBoost + customBoost + roundupPenalty)));
  }

  function adjustAlgoBoost(it, delta) {
    if (!it) return;
    state.algoBoosts = state.algoBoosts || { feeds: {}, lenses: {} };
    if (it.feedId && it.feedId !== 'vault' && it.feedId !== 'custom') {
      state.algoBoosts.feeds[it.feedId] = Math.max(-20, Math.min(25, (state.algoBoosts.feeds[it.feedId] || 0) + delta));
    }
    for (const ln of it.lenses || []) {
      if (ln === 'Archivo propio') continue;
      state.algoBoosts.lenses[ln] = Math.max(-15, Math.min(20, (state.algoBoosts.lenses[ln] || 0) + delta));
    }
  }

  function dismissItem(itemId) {
    const it = getUnifiedRadarItems().find(x => x.id === itemId);
    if (!it || it.origin === 'vault') return;
    state.dismissedIds = state.dismissedIds || [];
    if (!state.dismissedIds.includes(itemId)) state.dismissedIds.push(itemId);
    adjustAlgoBoost(it, -2);
    if (selectedItemId === itemId) {
      const idx = filteredItems.findIndex(x => x.id === itemId);
      const next = filteredItems[idx + 1] || filteredItems[idx - 1] || null;
      selectedItemId = next ? next.id : null;
    }
    saveState('✕ Nota descartada · algoritmo ajustado');
    renderAll();
  }

  function muteFeed(feedId, feedName = '') {
    if (!feedId || feedId === 'vault' || feedId === 'custom') return;
    state.mutedFeeds = state.mutedFeeds || [];
    if (!state.mutedFeeds.includes(feedId)) state.mutedFeeds.push(feedId);
    if (railMode.type === 'feed' && railMode.value === feedId) {
      railMode = { type: 'filter', value: 'all' };
    }
    saveState(`🚫 Fuente sacada${feedName ? ': ' + feedName : ''}`);
    renderAll();
  }

  function unmuteFeed(feedId) {
    state.mutedFeeds = (state.mutedFeeds || []).filter(x => x !== feedId);
    saveState('✓ Fuente restaurada al radar');
    renderAll();
  }

  function formatTargetDateBadge(isoDate) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate))) return '';
    try {
      const d = new Date(`${isoDate}T12:00:00`);
      if (Number.isNaN(d.getTime())) return '';
      return `📅 ${d.toLocaleDateString('es-UY', { day: '2-digit', month: 'short' })}`;
    } catch {
      return '';
    }
  }

  function applyFilters() {
    const all = getUnifiedRadarItems();
    const muted = new Set(state.mutedFeeds || []);
    const dismissed = new Set(state.dismissedIds || []);
    const q = searchQuery.trim().toLowerCase();

    if (railMode.type === 'filter' && railMode.value === 'gateras') {
      let gatItems = (state.gateras || []).map(g => {
        const src = findNoteSourceItem(g);
        const rawMedia = g.medios || [];
        return {
          ...(src || {}),
          id: g.itemId || g.id,
          _gateraId: g.id,
          origin: 'gatera',
          targetDate: g.targetDate || '',
          feedId: g.feedId || src?.feedId || 'gatera',
          feedName: g.sourceName || src?.feedName || 'Gateras',
          title: g.title || src?.title || 'Sin título',
          titleOriginal: g.titleOriginal || src?.title || g.title || 'Sin título',
          summary: g.summary || src?.summary || '',
          cleanReaderHtml: src?.cleanReaderHtml || `<p>${esc(g.summary || g.title || '')}</p>`,
          link: g.url || src?.link || '',
          images: (src?.images && src.images.length)
            ? src.images
            : rawMedia.filter(m => m.kind !== 'video').map(m => ({ url: m.url, caption: m.caption || m.name || '', rights: m.rights || 'permission', credit: m.credit || '' })),
          videos: (src?.videos && src.videos.length)
            ? src.videos
            : rawMedia.filter(m => m.kind === 'video'),
          lenses: src?.lenses || [],
          publishedAt: g.createdAt || src?.publishedAt || new Date().toISOString(),
          defaultRights: src?.defaultRights || 'permission',
          _trReady: src?._trReady || false,
          _trBlocks: src?._trBlocks || null,
          _trTitleEs: g.titleEs || src?._trTitleEs || '',
          _trSummaryEs: g.quoteEs || src?._trSummaryEs || '',
          _trCaptions: src?._trCaptions || null
        };
      });
      if (activeCandidateWord) {
        const aw = activeCandidateWord.toLowerCase();
        gatItems = gatItems.filter(it => `${it.title} ${it.summary} ${it.suggestedWord || ''}`.toLowerCase().includes(aw));
      }
      if (q) {
        gatItems = gatItems.filter(it => `${it.title} ${it.summary} ${it.feedName} ${(it.lenses || []).join(' ')} ${it.protagonist?.name || ''}`.toLowerCase().includes(q));
      }
      gatItems.sort((a, b) => {
        if (a.targetDate && b.targetDate && a.targetDate !== b.targetDate) return a.targetDate.localeCompare(b.targetDate);
        if (a.targetDate && !b.targetDate) return -1;
        if (!a.targetDate && b.targetDate) return 1;
        return new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime();
      });
      filteredItems = gatItems;
      if (!filteredItems.some(x => x.id === selectedItemId)) {
        selectedItemId = filteredItems[0]?.id || null;
      }
      return;
    }

    filteredItems = all.filter(it => {
      if (it.origin !== 'vault') {
        if (muted.has(it.feedId)) return false;
        if (dismissed.has(it.id)) return false;
      }

      if (railMode.type === 'filter') {
        if (railMode.value === 'all' && it.origin === 'vault') return false;
        if (railMode.value === 'unread') return it.origin !== 'vault' && !state.readIds.includes(it.id);
        if (railMode.value === 'saved') return state.savedIds.includes(it.id);
        if (railMode.value === 'with_video') return (it.videos || []).length > 0;
      } else if (railMode.type === 'lens') {
        if (!(it.lenses || []).includes(railMode.value)) return false;
      } else if (railMode.type === 'feed') {
        if (it.feedId !== railMode.value) return false;
      } else if (railMode.type === 'vault') {
        if (it.origin !== 'vault') return false;
        if (railMode.value !== 'ALL' && it.folder !== railMode.value) return false;
      }

      if (activeCandidateWord) {
        const hayWord = `${it.title} ${it.summary} ${it.suggestedWord || ''}`.toLowerCase();
        if (!hayWord.includes(activeCandidateWord.toLowerCase())) return false;
      }

      if (q) {
        const hay = `${it.title} ${it.summary} ${it.feedName} ${(it.lenses || []).join(' ')} ${it.protagonist?.name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (radarSortMode === 'algo') {
      filteredItems.sort((a, b) => {
        const diff = getItemAlgoScore(b) - getItemAlgoScore(a);
        if (diff !== 0) return diff;
        return new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime();
      });
    } else {
      filteredItems.sort((a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime());
    }

    if (!filteredItems.some(x => x.id === selectedItemId)) {
      selectedItemId = filteredItems[0]?.id || null;
    }
  }

  // ==========================================================
  // RENDERIZADO GLOBAL Y MODO 1 (RADAR + ZOOM + MEDIATECA)
  // ==========================================================
  function renderAll() {
    renderProgramSelect();
    updateMesaBadge();
    applyFilters();
    renderRail();
    renderWordCandidates();
    renderRadarList();
    renderReaderPane();
    if (currentMode === 'mesa') renderMesa();
    if (currentMode === 'cabina') renderCabina();
  }

  function renderProgramSelect() {
    const sel = document.getElementById('programSelect');
    if (!sel) return;
    sel.innerHTML = state.programs.map(p => (
      `<option value="${esc(p.episodioId)}" ${p.episodioId === state.activeProgramId ? 'selected' : ''}>${esc(p.nombrePrograma || p.palabraRectora)}</option>`
    )).join('');

    const blockSel = document.getElementById('addBlockTypeSelect');
    if (blockSel && !blockSel.options.length) {
      blockSel.innerHTML = Editorial.BLOCK_TYPES.map(t => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('');
    }
  }

  function renderRail() {
    const all = getUnifiedRadarItems();
    const muted = new Set(state.mutedFeeds || []);
    const dismissed = new Set(state.dismissedIds || []);
    const rssOnly = all.filter(i => i.origin !== 'vault' && !muted.has(i.feedId) && !dismissed.has(i.id));
    const activeVisible = all.filter(i => i.origin !== 'vault' ? (!muted.has(i.feedId) && !dismissed.has(i.id)) : true);
    document.getElementById('cntAll').textContent = String(rssOnly.length);
    document.getElementById('cntUnread').textContent = String(rssOnly.filter(i => !state.readIds.includes(i.id)).length);
    document.getElementById('cntSaved').textContent = String(activeVisible.filter(i => state.savedIds.includes(i.id)).length);
    const cntGatEl = document.getElementById('cntGateras');
    if (cntGatEl) cntGatEl.textContent = String((state.gateras || []).length);
    document.getElementById('cntVideo').textContent = String(activeVisible.filter(i => (i.videos || []).length > 0).length);
    document.getElementById('cntVaultAll').textContent = String(vaultMediaList.length);

    const bAlgo = document.getElementById('btnSortAlgo');
    const bRec = document.getElementById('btnSortRecent');
    if (bAlgo) bAlgo.classList.toggle('btn-coral', radarSortMode === 'algo');
    if (bRec) bRec.classList.toggle('btn-coral', radarSortMode === 'recent');

    document.querySelectorAll('#railNovedadesGroup .rail-btn').forEach(b => {
      b.classList.toggle('active', railMode.type === 'filter' && railMode.value === b.dataset.filter);
    });
    const vaultAllBtn = document.querySelector('[data-vault="ALL"]');
    if (vaultAllBtn) vaultAllBtn.classList.toggle('active', railMode.type === 'vault' && railMode.value === 'ALL');

    const folders = Vault.getFolders();
    document.getElementById('railVaultFolders').innerHTML = folders.map(f => {
      const cnt = vaultMediaList.filter(v => v.folder === f).length;
      const act = railMode.type === 'vault' && railMode.value === f;
      return `<button type="button" class="rail-btn ${act ? 'active' : ''}" data-vault="${esc(f)}"><span class="lbl">${esc(f)}</span><span class="pill-cnt tabular">${cnt}</span></button>`;
    }).join('');

    document.getElementById('railLensesList').innerHTML = LENS_NAMES.map(ln => {
      const cnt = rssOnly.filter(i => (i.lenses || []).includes(ln)).length;
      const act = railMode.type === 'lens' && railMode.value === ln;
      return `<button type="button" class="rail-btn ${act ? 'active' : ''}" data-lens="${esc(ln)}"><span class="lbl">${esc(ln)}</span><span class="pill-cnt tabular">${cnt}</span></button>`;
    }).join('');

    const feedCounts = new Map();
    for (const it of rssOnly) {
      if (!feedCounts.has(it.feedId)) feedCounts.set(it.feedId, { id: it.feedId, name: it.feedName, count: 0 });
      feedCounts.get(it.feedId).count += 1;
    }
    document.getElementById('railFeedsList').innerHTML = Array.from(feedCounts.values()).map(fd => {
      const act = railMode.type === 'feed' && railMode.value === fd.id;
      return `<div class="rail-feed-row">
        <button type="button" class="rail-btn ${act ? 'active' : ''}" data-feed="${esc(fd.id)}"><span class="lbl">${esc(fd.name)}</span><span class="pill-cnt tabular">${fd.count}</span></button>
        ${fd.id !== 'custom' ? `<button type="button" class="btn btn-ghost rail-feed-del" data-mute-feed="${esc(fd.id)}" data-mute-name="${esc(fd.name)}" title="Sacar esta publicación del radar">✕</button>` : ''}
      </div>`;
    }).join('');

    const mutedWrap = document.getElementById('railMutedFeedsWrap');
    if (mutedWrap) {
      const mutedList = (state.mutedFeeds || []).filter(fid => fid !== 'ladiaria-cultura');
      if (!mutedList.length) {
        mutedWrap.innerHTML = '';
      } else {
        const nameMap = new Map((rssData.feeds || []).map(f => [f.id, f.name]));
        mutedWrap.innerHTML = `
          <details style="margin-top:6px;">
            <summary class="rail-title" style="cursor:pointer;">Fuentes sacadas (${mutedList.length})</summary>
            <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;">
              ${mutedList.map(fid => `<div style="display:flex;align-items:center;justify-content:space-between;gap:4px;font-size:0.68rem;color:var(--muted);">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(nameMap.get(fid) || fid)}</span>
                <button type="button" class="btn btn-sm" data-unmute-feed="${esc(fid)}">Restaurar</button>
              </div>`).join('')}
            </div>
          </details>
        `;
      }
    }
  }

  function renderWordCandidates() {
    const row = document.getElementById('wordCandidatesRow');
    if (!row) return;
    const words = rssData.suggestedWords || [];
    const pills = [
      `<button type="button" class="chip ${activeCandidateWord === '' ? 'active' : ''}" data-word="">Todas las palabras</button>`,
      ...words.slice(0, 7).map(w => (
        `<button type="button" class="chip ${activeCandidateWord === w.word ? 'active' : ''}" data-word="${esc(w.word)}" title="${esc((w.lenses || []).join(' · '))}">${esc(w.word)} (${w.count})</button>`
      ))
    ];
    row.innerHTML = pills.join('');
  }

  function getItemLeadThumb(it) {
    if (it.images && it.images[0]) return it.images[0].url;
    if (it.videos && it.videos[0] && it.videos[0].poster) return it.videos[0].poster;
    return 'evidencias/aris_cuaderno_boceto.jpg';
  }

  const JUNK_IMG_RE = /(?:^|[\/_-])(?:logo[-_.]|site-logo|brand-logo|wordmark|favicon|apple-touch-icon|avatar[-_.]|placeholder[-_.]|spacer\.gif|pixel\.gif)/i;

  function getVideoEmbedInfo(url = '', embedUrl = '') {
    const raw = String(url || embedUrl || '').trim();
    const ytMatch = raw.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i)
      || String(embedUrl || '').match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
    if (ytMatch) {
      const id = ytMatch[1];
      return {
        isEmbed: true,
        embedUrl: `https://www.youtube-nocookie.com/embed/${id}?rel=0`,
        poster: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
      };
    }
    const vmMatch = raw.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
    if (vmMatch) {
      return {
        isEmbed: true,
        embedUrl: `https://player.vimeo.com/video/${vmMatch[1]}`,
        poster: ''
      };
    }
    if (embedUrl && !/\.(?:mp4|webm|mov)(?:\?|$)/i.test(raw) && !raw.startsWith('blob:')) {
      return { isEmbed: true, embedUrl, poster: '' };
    }
    return { isEmbed: false, embedUrl: '', poster: '' };
  }

  function getItemMediaList(it) {
    if (!it) return [];
    const list = [];
    const seenImgMap = new Map();
    const normImgKey = (u) => {
      let effective = String(u || '');
      try {
        const inner = new URL(effective).searchParams.get('url');
        if (inner) effective = decodeURIComponent(inner);
      } catch {}
      return effective.split('?')[0].replace(/-\d{2,4}x\d{2,4}(?=\.(?:jpe?g|png|webp|gif)$)/i, '').toLowerCase();
    };
    const isWpSized = (u) => /-\d{2,4}x\d{2,4}(?=\.(?:jpe?g|png|webp|gif)(?:\?|$))/i.test(u || '');

    const GENERIC_CAP = /^(imagen en alta resolución de la fuente|imagen extraída de la fuente original|imagen principal del artículo|lámina de |imagen de )/i;
    let uniquePhotoIdx = 0;

    for (const im of it.images || []) {
      if (it.origin !== 'vault' && JUNK_IMG_RE.test(im.url || '')) continue;
      const originHost = im.originHost || getHostFromUrl(im.url) || 'archivo';
      const rawCap = (im.caption || '').trim();
      const isGenericOrEmpty = !rawCap || GENERIC_CAP.test(rawCap) || /^sin epígrafe/i.test(rawCap);
      const hasRealCaption = typeof im.hasRealCaption === 'boolean' ? im.hasRealCaption : !isGenericOrEmpty;
      const inferredRights = isOpenArchiveImageHost(originHost, rawCap) ? 'own_cc0' : (im.rights || it.defaultRights || 'read_only');
      const ov = getRightsForMedia(im.url, inferredRights);
      const k = normImgKey(im.url);
      const isExisting = seenImgMap.has(k);
      if (!isExisting) uniquePhotoIdx += 1;
      const niceCaption = hasRealCaption ? rawCap : 'Sin epígrafe en la nota';
      const niceName = hasRealCaption
        ? rawCap
        : `${(it.title || 'Imagen').slice(0, 44)} · Foto #${isExisting ? seenImgMap.get(k) + 1 : uniquePhotoIdx}`;
      const rec = {
        id: it.vaultRecord?.id || ('med-' + btoa(unescape(encodeURIComponent(im.url))).slice(0, 14).replace(/[^a-zA-Z0-9]/g, '')),
        kind: 'image',
        url: im.url,
        vaultId: im.vaultId || '',
        name: niceName,
        caption: niceCaption,
        hasRealCaption,
        originHost,
        rights: ov.rights,
        noDerivatives: ov.noDerivatives || !!im.noDerivatives,
        credit: ov.credit || im.credit || (originHost !== 'archivo' ? originHost : it.feedName),
        sourceUrl: it.link || '',
        permissionRef: it.vaultRecord?.permissionRef || ''
      };
      if (isExisting) {
        const prevIdx = seenImgMap.get(k);
        if (isWpSized(list[prevIdx].url) && !isWpSized(im.url)) {
          list[prevIdx] = rec;
        }
        continue;
      }
      seenImgMap.set(k, list.length);
      list.push(rec);
    }
    for (const vid of it.videos || []) {
      const src = vid.url || vid.embedUrl || '';
      const vInfo = getVideoEmbedInfo(vid.url || '', vid.embedUrl || '');
      const ov = getRightsForMedia(src, vid.rights || it.defaultRights || 'own_cc0');
      list.push({
        id: it.vaultRecord?.id || ('vid-' + Math.random().toString(36).slice(2, 8)),
        kind: 'video',
        url: src,
        embedUrl: vInfo.embedUrl,
        isEmbed: vInfo.isEmbed,
        poster: vid.poster || vInfo.poster || '',
        vaultId: vid.vaultId || '',
        name: vid.caption || it.title,
        rights: ov.rights,
        noDerivatives: ov.noDerivatives || !!vid.noDerivatives,
        credit: ov.credit || vid.credit || it.feedName,
        sourceUrl: it.link || ''
      });
    }
    return list;
  }

  function renderRadarList() {
    const el = document.getElementById('radarListScroll');
    if (!el) return;
    el.classList.toggle('as-grid', viewAsGrid);
    if (!filteredItems.length) {
      el.innerHTML = '<div style="padding:20px;text-align:center;" class="muted-note">No hay elementos en este filtro. Probá limpiar la búsqueda o arrastrá fotos/videos propios a Mi Mediateca.</div>';
      return;
    }
    el.innerHTML = filteredItems.map(it => {
      const thumb = getItemLeadThumb(it);
      const isSel = it.id === selectedItemId;
      const isSaved = state.savedIds.includes(it.id);
      const isUnread = it.origin !== 'vault' && !state.readIds.includes(it.id);
      const media = getItemMediaList(it);
      const leadR = media[0]?.rights || it.defaultRights || 'read_only';
      const rm = RIGHTS_META[leadR] || RIGHTS_META.read_only;
      const dateStr = it.publishedAt ? new Date(it.publishedAt).toLocaleDateString('es-UY', { day: '2-digit', month: 'short' }) : '';
      const score = it.origin !== 'vault' ? getItemAlgoScore(it) : null;
      const roleMeta = getItemSourceRole(it);
      const factTime = getItemFactTime(it);
      const targetBadge = formatTargetDateBadge(it.targetDate);

      return `<div class="feed-card ${isSel ? 'selected' : ''}" data-item-id="${esc(it.id)}">
        ${it.videos?.[0] && !it.images?.[0]
          ? `<video class="feed-thumb" src="${esc(it.videos[0].url)}" muted playsinline></video>`
          : `<img class="feed-thumb" src="${esc(thumb)}" alt="" loading="lazy">`}
        <div class="feed-card-body">
          <div class="feed-meta">
            <span>${isUnread ? '● ' : ''}${esc(it.feedName)}</span>
            <span class="tabular" title="Fecha de publicación en el sitio fuente">${esc(dateStr)}</span>
          </div>
          <div class="feed-title">${esc(it.title)}</div>
          <div class="feed-role-line">
            <span>${esc(roleMeta.short)}</span>
            <span class="tabular">${esc(factTime.label)}</span>
          </div>
          <div class="feed-foot">
            <div class="feed-foot-left">
              <span class="r-badge ${rm.cls}">${rm.short}</span>
              ${targetBadge ? `<span class="r-badge r-permission tabular" title="Fecha objetivo elegida">${esc(targetBadge)}</span>` : ''}
              ${score !== null ? `<span class="feed-score-pill tabular" title="${esc((it.whimsyReasons || []).join(' · ') || 'Afinidad Whimsy')}">✨ ${score}</span>` : ''}
            </div>
            <div class="feed-foot-right">
              <span class="feed-lens-lbl" title="${esc((it.lenses || [])[0] || '')}">${isSaved ? '★ ' : ''}${esc((it.lenses || [])[0] || '')}</span>
              ${it.origin === 'gatera' && it._gateraId
                ? `<button type="button" class="btn btn-sm btn-ghost" style="padding:1px 5px;font-size:0.62rem;flex-shrink:0;" data-remove-gatera-id="${esc(it._gateraId)}" title="Sacar de Gateras">✕</button>`
                : (it.origin !== 'vault' ? `<button type="button" class="btn btn-sm btn-ghost" style="padding:1px 5px;font-size:0.62rem;flex-shrink:0;" data-dismiss-item="${esc(it.id)}" title="Descartar nota">✕</button>` : '')}
            </div>
          </div>
        </div>
      </div>`;
    }).join('');
  }

  async function searchWikiTitles(q, lang = 'es') {
    try {
      const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=4&format=json&origin=*`;
      const res = await fetch(url);
      if (!res.ok) return [];
      const data = await res.json();
      return (data.query?.search || []).map(x => x.title).filter(Boolean);
    } catch {
      return [];
    }
  }

  async function fetchWikiSummary(title, lang = 'es') {
    if (!title) return null;
    try {
      const slug = encodeURIComponent(String(title).trim().replace(/\s+/g, '_'));
      const res = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${slug}`);
      if (!res.ok) return null;
      const d = await res.json();
      if (!d || (!d.extract && !d.description)) return null;
      return {
        title: d.title || title,
        description: d.description || '',
        extract: d.extract || d.description || '',
        type: d.type || 'standard',
        url: d.content_urls?.desktop?.page || `https://${lang}.wikipedia.org/wiki/${slug}`,
        lang
      };
    } catch {
      return null;
    }
  }

  function trimExtractSentences(txt = '', maxChars = 420) {
    const clean = String(txt || '').replace(/\s+/g, ' ').trim();
    if (clean.length <= maxChars) return clean;
    const cut = clean.slice(0, maxChars);
    const lastDot = cut.lastIndexOf('. ');
    return lastDot > 120 ? cut.slice(0, lastDot + 1) : `${cut.trim()}…`;
  }

  function renderLookupCardHtml(item) {
    if (!item || !activeLookupState || activeLookupState.itemId !== item.id) return '';
    const st = activeLookupState;
    if (st.loading) {
      return `<div class="prepro-lookup-card"><span>Buscando «${esc(st.term)}»…</span></div>`;
    }
    if (st.error || !st.extract) {
      return `<div class="prepro-lookup-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <strong>📖 «${esc(st.term)}»</strong>
          <button type="button" id="btnCloseLookupCard" class="btn btn-sm btn-ghost">✕</button>
        </div>
        <span class="muted-note">No encontramos una entrada directa en Wikipedia. Podés probar con Google o Wikipedia ↗ arriba, o buscar otra palabra más simple.</span>
      </div>`;
    }
    const altsHtml = (st.alts || []).length > 1
      ? `<div class="prepro-lookup-alts">
          <span class="label-xs" style="margin:0;">Otros sentidos:</span>
          ${st.alts.map((a, idx) => `<button type="button" class="chip ${a.title === st.title && a.lang === st.lang ? 'active' : ''}" data-lookup-alt="${idx}">${esc(a.title)}${a.lang === 'en' ? ' (EN)' : ''}</button>`).join('')}
        </div>` : '';
    return `<div class="prepro-lookup-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <div>
          <strong style="color:#8CD4C4;">📖 ${esc(st.title)}</strong>
          ${st.description ? `<span class="muted-note"> · ${esc(st.description)}</span>` : ''}
        </div>
        <div style="display:flex;gap:5px;align-items:center;">
          ${st.url ? `<a href="${esc(st.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">Fuente ↗</a>` : ''}
          <button type="button" id="btnSaveLookupCard" class="btn btn-sm btn-sage">+ Sumar al guion</button>
          <button type="button" id="btnCloseLookupCard" class="btn btn-sm btn-ghost">✕</button>
        </div>
      </div>
      <div>${esc(trimExtractSentences(st.extract, 460))}</div>
      ${altsHtml}
    </div>`;
  }

  async function lookupTermDefinition(rawTerm, item, forcedPick = null) {
    if (!item) return;
    const term = String(rawTerm || '').trim().replace(/^["'«»“”()\[\],.;:¿¡]+|["'«»“”()\[\],.;:?!]+$/g, '').slice(0, 90);
    if (term.length < 2) {
      toast('Escribí o pintá una palabra de al menos 2 letras');
      return;
    }
    preproIdeaCollapsed = false;
    activeLookupState = { itemId: item.id, term, loading: true, alts: activeLookupState?.alts || [] };
    const slot = document.getElementById('preproLookupSlot');
    if (slot && selectedItemId === item.id) slot.innerHTML = renderLookupCardHtml(item);
    else renderReaderPanePreservingScroll();

    let winner = null;
    let alts = forcedPick && activeLookupState?.alts ? activeLookupState.alts : [];

    if (forcedPick) {
      winner = await fetchWikiSummary(forcedPick.title, forcedPick.lang);
    } else {
      const [esTitles, enTitles] = await Promise.all([
        searchWikiTitles(term, 'es'),
        searchWikiTitles(term, 'en')
      ]);
      const seenAlt = new Set();
      const candidateList = [];
      for (const t of esTitles) {
        const k = `es::${t.toLowerCase()}`;
        if (!seenAlt.has(k)) { seenAlt.add(k); candidateList.push({ title: t, lang: 'es' }); }
      }
      for (const t of enTitles) {
        const k = `en::${t.toLowerCase()}`;
        if (!seenAlt.has(k)) { seenAlt.add(k); candidateList.push({ title: t, lang: 'en' }); }
      }
      alts = candidateList.slice(0, 4);

      for (const cand of alts) {
        const s = await fetchWikiSummary(cand.title, cand.lang);
        if (!s) continue;
        if (s.type !== 'disambiguation') {
          winner = s;
          break;
        }
        if (!winner) winner = s;
      }
    }

    if (winner && winner.lang === 'en') {
      const [trExt, trDesc] = await Promise.all([
        translateTextToEs(trimExtractSentences(winner.extract, 460), 'en'),
        winner.description ? translateTextToEs(winner.description, 'en') : Promise.resolve('')
      ]);
      if (trExt) winner.extract = trExt;
      if (trDesc) winner.description = trDesc;
    }

    activeLookupState = winner
      ? { itemId: item.id, term, loading: false, ...winner, alts }
      : { itemId: item.id, term, loading: false, error: true, alts };

    const slotAfter = document.getElementById('preproLookupSlot');
    if (slotAfter && selectedItemId === item.id) {
      slotAfter.innerHTML = renderLookupCardHtml(item);
    } else if (selectedItemId === item.id) {
      renderReaderPanePreservingScroll();
    }
  }

  function renderReaderPanePreservingScroll() {
    const body = document.getElementById('readerBody');
    const prevTop = body ? body.scrollTop : 0;
    renderReaderPane();
    if (body) body.scrollTop = prevTop;
  }

  function addResearchCard(item, { kind = 'quote', label = 'Recorte', text = '', url = '' }) {
    if (!item) return;
    const cleanText = String(text || '').trim();
    if (!cleanText) return;
    state.itemResearch = state.itemResearch || {};
    const list = Array.isArray(state.itemResearch[item.id]) ? state.itemResearch[item.id] : [];
    const norm = cleanText.slice(0, 80).toLowerCase();
    if (list.some(rf => String(rf.text || '').slice(0, 80).toLowerCase() === norm)) {
      toast('✓ Esa ficha ya está en tu guion de Pre-Pro');
      return;
    }
    list.push({
      id: `rf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      kind,
      label: String(label || (kind === 'def' ? 'Dato' : 'Recorte')).slice(0, 48),
      text: cleanText,
      url: url || '',
      checked: true
    });
    state.itemResearch[item.id] = list;
    preproIdeaCollapsed = false;
    saveState('✓ Ficha sumada al guion de Pre-Pro');
    renderReaderPanePreservingScroll();
  }

  function composeDraftFromCards(item) {
    if (!item) return;
    const list = ((state.itemResearch || {})[item.id] || []).filter(rf => rf.checked !== false);
    if (!list.length) {
      toast('Tildá al menos una ficha arriba para armar el borrador');
      return;
    }
    const quotes = list.filter(rf => rf.kind !== 'def');
    const defs = list.filter(rf => rf.kind === 'def');
    const parts = [];
    for (const q of quotes) {
      const cleanQ = String(q.text || '').replace(/^[«"“]+|[»"”]+$/g, '').trim();
      if (cleanQ) parts.push(cleanQ);
    }
    for (const d of defs) {
      parts.push(`Contexto (${d.label}): ${trimExtractSentences(d.text, 280)}`);
    }
    const generatedDraft = parts.join('\n\n');
    state.itemNotes = state.itemNotes || {};
    const currentText = String(state.itemNotes[item.id] || '').trim();
    const prevGen = lastComposedDraftByItem[item.id] || '';

    let finalDraft = generatedDraft;
    if (currentText && currentText !== prevGen) {
      const sep = '\n\n---\n\n';
      if (prevGen && currentText.includes(prevGen)) {
        finalDraft = currentText.replace(prevGen, generatedDraft);
      } else {
        finalDraft = `${currentText}${sep}${generatedDraft}`;
      }
    }

    lastComposedDraftByItem[item.id] = generatedDraft;
    state.itemNotes[item.id] = finalDraft;
    const inp = document.getElementById('preproIdeaInput');
    if (inp) inp.value = finalDraft;
    saveState('📝 Borrador armado en tu caja editable');
    renderReaderPanePreservingScroll();
  }

  async function generateAirDraft(item, mode = 'aire') {
    if (!item || aiDraftBusyItemId === item.id) return;
    if (!window.WhimsyStudio.CloudSync?.requestAirDraft) {
      toast('⚠️ Módulo de redacción no disponible todavía');
      return;
    }
    const cards = ((state.itemResearch || {})[item.id] || [])
      .filter(rf => rf.checked !== false)
      .map(rf => ({ kind: rf.kind, label: rf.label, text: rf.text }));
    const currentDraft = String((state.itemNotes || {})[item.id] || document.getElementById('preproIdeaInput')?.value || '').trim();
    const rawHtml = item._trReady ? buildArticleProseHtml(item, 'es') : (item.cleanReaderHtml || item.summary || item.title || '');
    const articleExcerpt = String(rawHtml || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 3800) || String(item.summary || item.title || '').trim();
    const programWord = getActiveProgram()?.palabraRectora || '';

    aiDraftBusyItemId = item.id;
    aiDraftBusyMode = mode;
    aiDraftFeedbackByItem[item.id] = null;
    renderReaderPanePreservingScroll();

    try {
      const res = await window.WhimsyStudio.CloudSync.requestAirDraft({
        mode,
        title: item._trTitleEs || item.title || '',
        sourceName: item.feedName || '',
        lenses: item.lenses || [],
        programWord,
        currentDraft,
        cards,
        articleExcerpt
      });
      if (res && res.ok && res.text) {
        if (currentDraft && currentDraft !== res.text) {
          previousDraftByItem[item.id] = currentDraft;
        }
        state.itemNotes = state.itemNotes || {};
        state.itemNotes[item.id] = res.text;
        aiDraftFeedbackByItem[item.id] = {
          kind: 'ok',
          text: '✓ Listo para leer · editá arriba y tocá «Pasar este guion a Mesa» cuando quieras'
        };
        saveState('✨ Redacción lista para leer');
      } else {
        const errMsg = res?.message || 'No respondió a tiempo, tocá de nuevo';
        aiDraftFeedbackByItem[item.id] = { kind: 'err', text: `⚠️ ${errMsg}` };
        toast(`⚠️ ${errMsg}`);
      }
    } catch {
      aiDraftFeedbackByItem[item.id] = { kind: 'err', text: '⚠️ Error de conexión al redactar' };
      toast('⚠️ Error de conexión al redactar');
    } finally {
      aiDraftBusyItemId = null;
      aiDraftBusyMode = '';
      renderReaderPanePreservingScroll();
    }
  }

  function renderReaderPane() {
    const body = document.getElementById('readerBody');
    const extBtn = document.getElementById('btnExternalOpen');
    const saveBtn = document.getElementById('btnSaveToggle');
    const pickBtn = document.getElementById('btnPickToMesa');
    const disBtn = document.getElementById('btnDismissItem');
    const muteBtn = document.getElementById('btnMuteFeed');
    const item = filteredItems.find(x => x.id === selectedItemId);

    const headLangBar = document.getElementById('readerHeadLangBar');
    if (!item) {
      if (headLangBar) headLangBar.innerHTML = '';
      body.innerHTML = '<div style="padding:32px;" class="muted-note">Seleccioná una novedad o un archivo propio a la izquierda para leerlo, agrandarlo o pasarlo a la Mesa.</div>';
      if (pickBtn) { pickBtn.textContent = '+ Pasar a Mesa'; pickBtn.classList.remove('active'); }
      return;
    }

    if (item.origin !== 'vault' && item.origin !== 'gatera' && !state.readIds.includes(item.id)) {
      state.readIds.push(item.id);
      saveState();
      renderRail();
    }

    const gateraMatch = (state.gateras || []).find(g => (item._gateraId && g.id === item._gateraId) || (g.itemId && g.itemId === item.id));
    const gatBtn = document.getElementById('btnAddToGateras');
    if (gatBtn) {
      gatBtn.textContent = gateraMatch ? '✓ En Gateras' : '🟡 A Gateras';
      gatBtn.classList.toggle('active', !!gateraMatch);
    }
    const dateInput = document.getElementById('preproTargetDate');
    if (dateInput && lastReaderSyncItemId !== item.id) {
      lastReaderSyncItemId = item.id;
      dateInput.value = gateraMatch?.targetDate || item.targetDate || '';
    }

    if (extBtn) {
      if (item.link) {
        extBtn.href = item.link;
        extBtn.style.display = 'inline-flex';
      } else {
        extBtn.style.display = 'none';
      }
    }
    if (saveBtn) {
      const saved = state.savedIds.includes(item.id);
      saveBtn.textContent = saved ? '★ Guardado' : '☆ Guardar';
      saveBtn.classList.toggle('active', saved);
    }
    if (pickBtn) {
      const alreadyInMesa = (state.chosenNotes || []).some(n => n.itemId === item.id || n.title === item.title);
      pickBtn.textContent = alreadyInMesa ? '✓ En Mesa (ir →)' : '+ Pasar a Mesa';
      pickBtn.classList.toggle('active', alreadyInMesa);
    }
    if (disBtn) disBtn.style.display = item.origin !== 'vault' ? 'inline-flex' : 'none';
    if (muteBtn) muteBtn.style.display = (item.origin !== 'vault' && item.feedId !== 'custom') ? 'inline-flex' : 'none';

    const media = getItemMediaList(item);
    const chosenUrls = new Set(state.chosenMedia.map(m => m.url));
    const detLang = detectItemLang(item);
    const mesaLangSel = document.getElementById('mesaLangSelect');
    if (mesaLangSel) {
      mesaLangSel.style.display = detLang !== 'es' ? 'inline-flex' : 'none';
      mesaLangSel.value = state.preferredMesaLang || 'es';
    }

    const activeView = detLang === 'es' ? 'orig' : readerLangView;
    if (headLangBar) {
      headLangBar.innerHTML = detLang !== 'es' ? buildLangPillsHtml(activeView, detLang, 'data-head-lang-view') : '';
    }
    if (detLang !== 'es' && activeView !== 'orig' && !item._trReady && !item._trFailed && translatingItemId !== (item.id || item.title)) {
      translateArticleInPlace(item, activeView, false);
    }

    const stripHtml = media.length ? `
      <div class="media-strip-caption strip-collapse-row">
        <button type="button" class="btn btn-sm" data-toggle-prepro="strip" title="Plegar o desplegar la tira de fotos para leer más cómodo">
          🖼️ Fotos y videos de esta nota (${media.length}) ${preproStripCollapsed ? '▸ Mostrar' : '▾ Plegar'}
        </button>
        ${!preproStripCollapsed && media.length > 3 ? `<div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
          <button type="button" class="btn btn-sm" data-strip-scroll="-360" title="Desplazar tira a la izquierda">‹</button>
          <button type="button" class="btn btn-sm" data-strip-scroll="360" title="Desplazar tira a la derecha">›</button>
        </div>` : ''}
      </div>
      ${preproStripCollapsed ? '' : `<div class="media-strip" id="readerMediaStrip">
        ${media.map((m, idx) => {
          const rm = RIGHTS_META[m.rights] || RIGHTS_META.read_only;
          const isPicked = chosenUrls.has(m.url);
          const rawCap = m.caption || m.name || 'Sin epígrafe en la nota';
          const trCap = (activeView !== 'orig' && item._trCaptions && item._trCaptions[m.url]) ? item._trCaptions[m.url] : '';
          const capText = trCap || rawCap;
          const hostText = m.originHost || getHostFromUrl(m.url) || '';
          const previewHtml = m.kind === 'video'
            ? (m.isEmbed
                ? `<div class="media-tile-preview" data-zoom-idx="${idx}" style="position:relative;display:flex;align-items:center;justify-content:center;background:#141413;cursor:pointer;">
                    ${m.poster ? `<img src="${esc(m.poster)}" alt="${esc(capText)}" style="width:100%;height:100%;object-fit:cover;opacity:0.78;">` : ''}
                    <span style="position:absolute;padding:5px 10px;border-radius:999px;background:rgba(20,20,19,0.86);color:#F6F4EF;font-size:0.72rem;font-weight:800;border:1px solid rgba(255,255,255,0.22);pointer-events:none;">▶ Video</span>
                  </div>`
                : `<video class="media-tile-preview" src="${esc(m.url)}" muted loop playsinline data-zoom-idx="${idx}"></video>`)
            : `<img class="media-tile-preview" src="${esc(m.url)}" alt="${esc(capText)}" data-zoom-idx="${idx}">`;
          return `<div class="media-tile ${isPicked ? 'picked' : ''}" title="${esc(capText)}">
            ${previewHtml}
            <div class="media-tile-actions">
              <span class="r-badge ${rm.cls}" title="${esc(rm.label)}">${rm.short}${m.noDerivatives ? ' · Sin recorte' : ''}</span>
              <div class="media-tile-cap">${esc(capText)}</div>
              ${hostText ? `<div class="media-tile-host">${esc(hostText)}</div>` : ''}
              <div style="display:flex;gap:4px;">
                <button type="button" class="btn btn-sm ${isPicked ? 'btn-sage active' : 'btn-sage'}" style="flex:1;" data-pick-media-idx="${idx}">${isPicked ? '✓ Elegido' : '+ Elegir'}</button>
                <button type="button" class="btn btn-sm" data-zoom-idx="${idx}" title="Lupa fullscreen (solo esta nota)">⤢</button>
              </div>
              ${m.rights === 'read_only'
                ? `<button type="button" class="btn btn-sm" data-rights-quote="${esc(m.url)}" style="font-size:0.62rem;">Marcar cita c/crédito</button>`
                : ''}
            </div>
          </div>`;
        }).join('')}
      </div>`}` : '';

    const hilo = item.hiloRojo
      ? `<details>
          <summary>🧵 Hilo Rojo con tu archivo (19 Minutas + 91 videos)</summary>
          <p class="muted-note" style="margin-top:6px;">
            ${esc(item.hiloRojo.summaryLine)}<br>
            <a href="${esc(item.hiloRojo.minutaUrl)}" target="_blank" rel="noopener noreferrer">Abrir Minuta W ↗</a> ·
            <a href="${esc(item.hiloRojo.videoUrl)}" target="_blank" rel="noopener noreferrer">Ver en YouTube ↗</a>
          </p>
        </details>` : '';

    const showProt = item.protagonist && (state.savedIds.includes(item.id) || state.chosenNotes.some(n => n.itemId === item.id));
    const prot = showProt
      ? `<details>
          <summary>🎙️ Invitación Nota al Margen · ${esc(item.protagonist.name)} (${esc(item.protagonist.handle)})</summary>
          <p class="muted-note" style="margin-top:6px;">${esc(item.protagonist.inviteEs)}</p>
          <div style="display:flex;gap:6px;margin-top:6px;">
            <button type="button" class="btn btn-sm" id="btnCopyItemInviteEs">Copiar ES (c/autorización)</button>
            <button type="button" class="btn btn-sm" id="btnCopyItemInviteEn">Copiar EN</button>
          </div>
        </details>` : '';

    const algoScore = item.origin !== 'vault' ? getItemAlgoScore(item) : null;
    const reasonsTxt = (item.whimsyReasons || []).length ? ` (${item.whimsyReasons.join(' · ')})` : '';
    const langBarHtml = detLang !== 'es'
      ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
          <div class="lang-pill-group">${buildLangPillsHtml(activeView, detLang, 'data-lang-view')}</div>
          ${translatingItemId === (item.id || item.title) ? '<span class="muted-note" style="color:var(--coral);font-weight:700;">Traduciendo artículo al español...</span>' : ''}
        </div>` : '';
    const displayTitle = (activeView !== 'orig' && item._trTitleEs)
      ? (activeView === 'bi' ? `${item._trTitleEs}` : item._trTitleEs)
      : item.title;
    const subTitleOrig = (activeView === 'bi' && item._trTitleEs && item._trTitleEs !== item.title)
      ? `<div class="bi-orig" style="margin-bottom:10px;">${esc(item.title)}</div>`
      : '';
    const proseHtml = buildArticleProseHtml(item, activeView);
    const savedUserIdea = (state.itemNotes || {})[item.id] || '';
    const itemCards = (state.itemResearch && Array.isArray(state.itemResearch[item.id])) ? state.itemResearch[item.id] : [];
    const searchKw = (item.title || '').replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ\s]/g, ' ').split(/\s+/).filter(w => w.length > 3).slice(0, 4).join(' ');
    const cardsListHtml = itemCards.length ? `
      <div class="rf-list">
        ${itemCards.map(rf => {
          const isChecked = rf.checked !== false;
          const isDef = rf.kind === 'def';
          return `<div class="rf-row ${isChecked ? '' : 'unchecked'}">
            <input type="checkbox" data-rf-toggle="${esc(rf.id)}" ${isChecked ? 'checked' : ''} style="margin-top:2px;cursor:pointer;">
            <span class="rf-badge ${isDef ? 'is-def' : ''}">${isDef ? '📖 ' + esc(rf.label) : '✂️ Recorte'}</span>
            <span style="flex:1;min-width:0;">${esc(trimExtractSentences(rf.text, 220))}</span>
            <button type="button" class="btn btn-sm btn-ghost" data-rf-del="${esc(rf.id)}" title="Quitar ficha" style="padding:1px 5px;">✕</button>
          </div>`;
        }).join('')}
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <button type="button" id="btnComposePreproDraft" class="btn btn-sm btn-sage">📝 Armar guion con tildadas</button>
        <button type="button" id="btnSendDraftToMesa" class="btn btn-sm btn-coral">➡️ Pasar este guion a Mesa</button>
      </div>` : '';
    const preproBoxHtml = `
      <div class="prepro-idea-box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-ghost" data-toggle-prepro="idea" style="padding:2px 4px;font-size:0.7rem;font-weight:800;color:var(--sand);">
            📝 Guion y ampliaciones de Pre-Pro${itemCards.length ? ` · ${itemCards.length} ficha(s)` : ''}${savedUserIdea && !itemCards.length ? ' (cargada)' : ''} ${preproIdeaCollapsed ? '▸ Abrir' : '▾ Plegar'}
          </button>
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            <button type="button" id="btnDictatePrepro" class="btn btn-sm">🎙️ Dictar</button>
            <button type="button" id="btnSearchInRadar" data-search-kw="${esc(searchKw)}" class="btn btn-sm" title="Buscar notas relacionadas dentro de tu Radar">🔍 En mi Radar</button>
            <a href="https://es.wikipedia.org/w/index.php?search=${encodeURIComponent(searchKw)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">Wikipedia ↗</a>
            <a href="https://www.google.com/search?q=${encodeURIComponent(searchKw)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">Google ↗</a>
          </div>
        </div>
        ${preproIdeaCollapsed ? '' : `
          <div class="prepro-lookup-row">
            <input type="text" id="preproTermInput" class="field" style="flex:1;min-width:170px;padding:5px 8px;font-size:0.74rem;" value="${esc(activeLookupState?.itemId === item.id ? activeLookupState.term : '')}" placeholder="¿Qué es...? Escribí o pintá una palabra de la nota (ej. Ute, musaraña)">
            <button type="button" id="btnPreproTermLookup" class="btn btn-sm btn-sand">📖 ¿Qué es esto?</button>
          </div>
          <div id="preproLookupSlot">${renderLookupCardHtml(item)}</div>
          ${cardsListHtml}
          <textarea id="preproIdeaInput" class="field" rows="5" placeholder="Tu texto editable para leer al aire (o dictá / armalo con las fichas tildadas o con los botones de tono abajo)...">${esc(savedUserIdea)}</textarea>
          ${(() => {
            const isAiBusy = aiDraftBusyItemId === item.id;
            const fb = aiDraftFeedbackByItem[item.id];
            const statusLineHtml = isAiBusy
              ? `<div id="aiDraftStatusLine" style="font-size:0.7rem;font-weight:700;color:var(--sand);">⏳ Redactando directo desde esta nota…</div>`
              : (fb
                ? `<div id="aiDraftStatusLine" style="font-size:0.7rem;font-weight:700;color:${fb.kind === 'err' ? '#F4A18E' : '#8CD4C4'};">${esc(fb.text)}</div>`
                : `<div id="aiDraftStatusLine" class="muted-note" style="font-size:0.67rem;">No hace falta recortar ni escribir nada antes: tocá cualquier botón y se arma directo desde esta nota.</div>`);
            return `<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding-top:4px;border-top:1px dashed var(--border);">
              <span class="label-xs" style="margin:0;color:var(--sand);">🎙️ Redactar directo desde esta nota:</span>
              <button type="button" class="btn btn-sm btn-coral" data-ai-tone="aire" ${isAiBusy ? 'disabled' : ''}>${isAiBusy && aiDraftBusyMode === 'aire' ? '⏳ Redactando…' : '🎙️ Para leer'}</button>
              <button type="button" class="btn btn-sm" data-ai-tone="hook" ${isAiBusy ? 'disabled' : ''}>${isAiBusy && aiDraftBusyMode === 'hook' ? '⏳…' : '⚡ Gancho 3s'}</button>
              <button type="button" class="btn btn-sm" data-ai-tone="ironia" ${isAiBusy ? 'disabled' : ''}>${isAiBusy && aiDraftBusyMode === 'ironia' ? '⏳…' : '😏 Ironía'}</button>
              <button type="button" class="btn btn-sm" data-ai-tone="profundidad" ${isAiBusy ? 'disabled' : ''}>${isAiBusy && aiDraftBusyMode === 'profundidad' ? '⏳…' : '🔬 Profundidad'}</button>
              <button type="button" class="btn btn-sm" data-ai-tone="basica" ${isAiBusy ? 'disabled' : ''}>${isAiBusy && aiDraftBusyMode === 'basica' ? '⏳…' : '💡 Explicación clara'}</button>
              <button type="button" class="btn btn-sm" data-ai-tone="hilo" ${isAiBusy ? 'disabled' : ''}>${isAiBusy && aiDraftBusyMode === 'hilo' ? '⏳…' : '🧵 Parte de un hilo'}</button>
              ${previousDraftByItem[item.id] ? `<button type="button" id="btnUndoPreproDraft" class="btn btn-sm btn-ghost" title="Volver al texto anterior">↩ Deshacer</button>` : ''}
            </div>${statusLineHtml}`;
          })()}
          ${!itemCards.length && savedUserIdea.trim() ? `<div style="display:flex;justify-content:flex-end;"><button type="button" id="btnSendDraftToMesa" class="btn btn-sm btn-coral">➡️ Pasar este guion a Mesa</button></div>` : ''}
        `}
      </div>
    `;

    const roleMeta = getItemSourceRole(item);
    const factTime = getItemFactTime(item);
    const openCount = media.filter(m => m.rights === 'own_cc0' || m.rights === 'permission').length;
    const videoCount = media.filter(m => m.kind === 'video').length;
    const readMin = item.readMinutes || Math.max(1, Math.round((item.cleanReaderHtml || '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length / 200));
    const pubDateTxt = item.publishedAt ? new Date(item.publishedAt).toLocaleDateString('es-UY', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
    const BAD_OVILLO_HOST_RE = /(?:^|\.)(?:google\.com|depositphotos\.com|shutterstock\.com|gettyimages\.com|istockphoto\.com|alamy\.com|dreamstime\.com|123rf\.com|unsplash\.com|pexels\.com|facebook\.com|fb\.com|twitter\.com|x\.com|instagram\.com|pinterest\.com|reddit\.com|whatsapp\.com|t\.me|bit\.ly|mailchi\.mp|patreon\.com|paypal\.com|ko-fi\.com|buymeacoffee\.com)$/i;
    const BAD_OVILLO_LABEL_RE = /^(?:prefer us on google|follow us|subscribe|sign up|donate|support us|depositphotos|shutterstock|getty images?|istock|share|tweet|click here|read more|here|link|more)$/i;
    const primaryLinks = (Array.isArray(item.primaryLinks) ? item.primaryLinks : [])
      .filter(lk => lk && lk.url && !BAD_OVILLO_HOST_RE.test(lk.host || getHostFromUrl(lk.url)) && !BAD_OVILLO_LABEL_RE.test((lk.label || '').trim()));
    const harvestPart = item.isPartialExcerpt
      ? `<span class="prod-harvest-warn">⚠️ Extracto parcial del sitio</span> · ${item.link ? `<a href="${esc(item.link)}" target="_blank" rel="noopener noreferrer" style="color:var(--sand);font-weight:700;">Abrir nota completa ↗</a>` : ''}`
      : `Lectura ~${readMin} min · ${media.length} foto(s)${openCount ? ` (${openCount} aptas aire)` : ''}${videoCount ? ` · ${videoCount} video(s)` : ''}`;
    const ovilloChipsHtml = primaryLinks.length
      ? primaryLinks.map(lk => `<a class="ovillo-chip" href="${esc(lk.url)}" target="_blank" rel="noopener noreferrer" title="${esc(lk.url)}">${esc(lk.label)} <span style="opacity:0.65;">(${esc(lk.host)}) ↗</span></a>`).join('')
      : `<span class="muted-note">Sin enlaces externos embebidos en este resumen · usá Wikipedia o Google arriba para ir al origen</span>`;
    const producerCardHtml = `
      <div class="producer-card">
        <div class="producer-row">
          <div class="producer-pills">
            <span class="prod-role-pill" title="${esc(roleMeta.guide)}">${esc(roleMeta.label)}</span>
            <span class="prod-time-pill ${esc(factTime.cls)} tabular" title="Temporalidad del hecho, separada de la fecha del post">${esc(factTime.label)}</span>
            ${pubDateTxt ? `<span class="muted-note tabular">Post: ${esc(pubDateTxt)}</span>` : ''}
          </div>
          <div class="prod-harvest-line tabular">${harvestPart}</div>
        </div>
        <div class="ovillo-row">
          <span class="label-xs" style="margin:0;color:var(--sand);">🧶 Tirar del ovillo (fuentes primarias):</span>
          ${ovilloChipsHtml}
        </div>
      </div>
    `;

    const fontPx = Math.max(13, Math.min(24, Number(state.readerFontPx) || 16));
    body.innerHTML = `
      ${stripHtml}
      ${preproBoxHtml}
      ${producerCardHtml}
      <article class="article-paper ${paperDarkTheme ? 'theme-dark' : ''}" id="articleProseRoot" translate="yes" style="font-size:${fontPx}px;">
        ${langBarHtml}
        <h2>${esc(displayTitle)}</h2>
        ${subTitleOrig}
        <div class="art-meta">
          <span>${esc(item.feedName)}</span>
          <span>·</span>
          <span>${esc((item.lenses || []).join(' · '))}</span>
          ${algoScore !== null ? `<span class="feed-score-pill tabular">✨ ${algoScore} pts${esc(reasonsTxt)}</span>` : ''}
          ${item.suggestedWord ? `<span>· Palabra: ${esc(item.suggestedWord)}</span>` : ''}
          <button type="button" id="btnReaderPaperToggle" class="btn btn-sm" style="margin-left:auto;">Papel / Oscuro</button>
        </div>
        <div class="art-prose">${proseHtml}</div>
      </article>
      <div class="reader-details-bar">
        ${hilo}${prot}
        ${item.vaultRecord?.kind === 'audio' ? `<div style="padding:10px 14px;"><audio controls src="${esc(item.vaultRecord.url)}" style="width:100%;"></audio></div>` : ''}
      </div>
    `;
    if (item.id !== lastRenderedReaderItemId) {
      lastRenderedReaderItemId = item.id;
      if (body) body.scrollTop = 0;
      const pane = document.getElementById('readerPane');
      if (pane) pane.scrollTop = 0;
    }
  }

  // ZOOM / RECORRIDO INMERSIVO
  function openZoomOverlay(viewMode = 'read', mediaIdx = 0) {
    if (!filteredItems.length) return;
    zoomOpen = true;
    zoomView = viewMode;
    zoomMediaIdx = mediaIdx;
    zoomScale = 1;
    zoomPan = { x: 0, y: 0, dragging: false, startX: 0, startY: 0 };
    document.getElementById('zoomOverlay').classList.add('open');
    renderZoomOverlay();
  }

  function closeZoomOverlay() {
    zoomOpen = false;
    document.getElementById('zoomOverlay').classList.remove('open');
  }

  function renderZoomOverlay() {
    if (!zoomOpen) return;
    const itemIdx = Math.max(0, filteredItems.findIndex(x => x.id === selectedItemId));
    const item = filteredItems[itemIdx];
    if (!item) return closeZoomOverlay();

    const media = getItemMediaList(item);
    if (zoomMediaIdx >= media.length) zoomMediaIdx = Math.max(0, media.length - 1);
    const curMedia = media[zoomMediaIdx] || null;
    const detLang = detectItemLang(item);
    const activeView = detLang === 'es' ? 'orig' : readerLangView;

    if (detLang !== 'es' && activeView !== 'orig' && !item._trReady && !item._trFailed && translatingItemId !== (item.id || item.title)) {
      translateArticleInPlace(item, activeView, false);
    }

    const titleBar = document.getElementById('zoomArticleTitle');
    if (titleBar) titleBar.textContent = (activeView !== 'orig' && item._trTitleEs) ? item._trTitleEs : item.title;
    document.getElementById('zoomCounter').textContent = `Nota ${itemIdx + 1} / ${filteredItems.length}`;
    document.getElementById('zoomTabRead').classList.toggle('active', zoomView === 'read');
    document.getElementById('zoomTabVisual').classList.toggle('active', zoomView === 'visual');

    const zLangBar = document.getElementById('zoomLangBar');
    if (zLangBar) zLangBar.innerHTML = buildLangPillsHtml(activeView, detLang, 'data-zoom-lang-view');

    const prevArrow = document.getElementById('zoomPrevItem');
    const nextArrow = document.getElementById('zoomNextItem');
    if (prevArrow && nextArrow) {
      prevArrow.style.display = zoomView === 'visual' ? 'flex' : 'none';
      nextArrow.style.display = zoomView === 'visual' ? 'flex' : 'none';
      prevArrow.disabled = zoomMediaIdx <= 0;
      nextArrow.disabled = zoomMediaIdx >= media.length - 1;
    }

    const pCounter = document.getElementById('zoomPhotoCounter');
    if (pCounter) {
      pCounter.textContent = media.length
        ? (zoomView === 'visual'
          ? `Foto ${zoomMediaIdx + 1} de ${media.length} · de esta nota (tocá ‹ Nota ant. / Nota sig. › arriba para cambiar de artículo)`
          : `Esta nota tiene ${media.length} foto(s)/video(s)`)
        : 'Esta nota no tiene fotos ni videos';
    }

    const readBox = document.getElementById('zoomReadBox');
    const visBox = document.getElementById('zoomVisualBox');
    readBox.style.display = zoomView === 'read' ? 'block' : 'none';
    visBox.style.display = zoomView === 'visual' ? 'flex' : 'none';

    const displayTitle = (activeView !== 'orig' && item._trTitleEs) ? item._trTitleEs : item.title;
    const subTitleOrig = (activeView === 'bi' && item._trTitleEs && item._trTitleEs !== item.title)
      ? `<div class="bi-orig" style="margin-bottom:12px;">${esc(item.title)}</div>`
      : '';
    readBox.className = `zoom-read-container ${paperDarkTheme ? 'dark' : ''}`;
    readBox.style.fontSize = `${zoomFontPx}px`;
    readBox.innerHTML = `
      ${translatingItemId === (item.id || item.title) ? '<div class="muted-note" style="color:var(--coral);font-weight:800;margin-bottom:10px;">Traduciendo artículo al español...</div>' : ''}
      <h2 style="font-size:1.6em;font-weight:800;line-height:1.18;margin-bottom:8px;">${esc(displayTitle)}</h2>
      ${subTitleOrig}
      <div style="font-size:0.78rem;opacity:0.75;font-weight:700;margin-bottom:18px;">${esc(item.feedName)} · ${esc((item.lenses || []).join(' · '))}</div>
      <div class="art-prose" style="line-height:1.68;">${buildArticleProseHtml(item, activeView)}</div>
    `;

    const rKey = curMedia?.rights || item.defaultRights || 'read_only';
    const rm = RIGHTS_META[rKey] || RIGHTS_META.read_only;
    const rBadge = document.getElementById('zoomRightsBadge');
    rBadge.className = `r-badge ${rm.cls}`;
    rBadge.textContent = rm.label;

    const rNote = document.getElementById('zoomRightsNote');
    const rawCurCap = curMedia ? (curMedia.caption || curMedia.name || 'Sin epígrafe en la nota') : '';
    const trCurCap = (curMedia && activeView !== 'orig' && item._trCaptions && item._trCaptions[curMedia.url]) ? item._trCaptions[curMedia.url] : '';
    const curCaption = trCurCap ? (activeView === 'bi' ? `${trCurCap} (${rawCurCap})` : trCurCap) : rawCurCap;
    const curHost = curMedia ? (curMedia.originHost || getHostFromUrl(curMedia.url) || '') : '';
    const openImgLink = curMedia?.url ? ` · <a href="${esc(curMedia.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--sand);font-weight:700;">Ver archivo ↗</a>` : '';
    let rightsExplain = '';
    if (rKey === 'read_only') {
      rightsExplain = 'Prensa RSS: <strong>solo lectura/investigación</strong>. No sale al aire ni va a YouTube sin permiso o sustitución por Mi Mediateca.';
    } else if (curMedia?.noDerivatives) {
      rightsExplain = 'Marcada sin recorte: protegida contra filtros y recortes destructivos al aire.';
    } else if (rKey === 'own_cc0') {
      rightsExplain = 'Apta para salir al aire y YouTube (propia o archivo abierto con crédito).';
    } else {
      rightsExplain = 'Permiso o cita crítica con crédito visible en pantalla.';
    }
    if (curMedia) {
      rNote.innerHTML = `<div style="color:var(--cream);font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(curCaption)}">${esc(curCaption)}${curHost ? ` <span style="opacity:0.7;font-weight:600;">· ${esc(curHost)}</span>` : ''}${openImgLink}</div><div style="font-size:0.68rem;">${rightsExplain}</div>`;
    } else {
      rNote.innerHTML = rightsExplain;
    }

    if (zoomView === 'visual') {
      if (!curMedia) {
        visBox.innerHTML = '<div class="muted-note">Este elemento no tiene foto ni video adjunto.</div>';
      } else if (curMedia.kind === 'video') {
        if (curMedia.isEmbed && curMedia.embedUrl) {
          visBox.innerHTML = `<iframe src="${esc(curMedia.embedUrl)}" style="width:min(92%,1080px);aspect-ratio:16/9;border:0;border-radius:10px;background:#000;" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`;
        } else {
          visBox.innerHTML = `<video src="${esc(curMedia.url)}" controls autoplay playsinline style="transform:translate(${zoomPan.x}px,${zoomPan.y}px) scale(${zoomScale});"></video>`;
        }
      } else {
        visBox.innerHTML = `<img src="${esc(curMedia.url)}" alt="${esc(curMedia.name)}" draggable="false" style="transform:translate(${zoomPan.x}px,${zoomPan.y}px) scale(${zoomScale});">`;
      }
    }

    document.getElementById('zoomThumbs').innerHTML = media.map((m, idx) => (
      `<button type="button" class="zoom-thumb-btn ${idx === zoomMediaIdx ? 'active' : ''}" data-zoom-thumb="${idx}">
        ${m.kind === 'video' ? `<span style="font-size:0.7rem;font-weight:800;">🎬 ${idx + 1}</span>` : `<img src="${esc(m.url)}" alt="">`}
      </button>`
    )).join('');

    const chooseBtn = document.getElementById('btnZoomChooseMedia');
    if (chooseBtn) {
      const picked = curMedia && state.chosenMedia.some(m => m.url === curMedia.url);
      chooseBtn.disabled = !curMedia;
      chooseBtn.textContent = picked ? '✓ Ya en Mesa' : '✓ Elegir este medio';
    }
    const saveBtn = document.getElementById('btnZoomSave');
    if (saveBtn) {
      saveBtn.textContent = state.savedIds.includes(item.id) ? '★ Guardada' : '☆ Guardar';
    }
    const zLangSel = document.getElementById('zoomLangSelect');
    if (zLangSel) {
      zLangSel.style.display = detLang !== 'es' ? 'inline-flex' : 'none';
      zLangSel.value = state.preferredMesaLang || 'es';
    }
    const zToMesaBtn = document.getElementById('btnZoomToMesa');
    if (zToMesaBtn) {
      const alreadyInMesa = (state.chosenNotes || []).some(n => n.itemId === item.id || n.title === item.title || (item._trTitleEs && n.title === item._trTitleEs));
      zToMesaBtn.textContent = alreadyInMesa ? '✓ En Mesa (ir →)' : '→ Pasar a Mesa de Producción';
    }
    if (item.id !== lastRenderedZoomItemId) {
      lastRenderedZoomItemId = item.id;
      const zRead = document.getElementById('zoomReadBox');
      if (zRead) zRead.scrollTop = 0;
      const zStage = document.getElementById('zoomStage');
      if (zStage) zStage.scrollTop = 0;
    }
  }

  function stepZoomMedia(delta) {
    const item = filteredItems.find(x => x.id === selectedItemId);
    const media = getItemMediaList(item);
    if (!media.length) return;
    const next = zoomMediaIdx + delta;
    if (next < 0 || next >= media.length) return;
    zoomMediaIdx = next;
    zoomScale = 1;
    zoomPan.x = 0;
    zoomPan.y = 0;
    renderZoomOverlay();
  }

  function stepZoomItem(delta) {
    if (!filteredItems.length) return;
    const idx = Math.max(0, filteredItems.findIndex(x => x.id === selectedItemId));
    const nextIdx = (idx + delta + filteredItems.length) % filteredItems.length;
    selectedItemId = filteredItems[nextIdx].id;
    zoomMediaIdx = 0;
    zoomScale = 1;
    zoomPan.x = 0;
    zoomPan.y = 0;
    renderRadarList();
    renderReaderPane();
    renderZoomOverlay();
  }

  // ==========================================================
  // PASAR ITEMS, NOTAS Y MEDIOS A MESA DE PRODUCCIÓN
  // ==========================================================
  async function addNoteWithLangToMesa(item, quoteOverride = '', langChoice = '', targetDateOverride = '') {
    if (!item) return;
    const mode = langChoice || state.preferredMesaLang || 'es';
    const targetDate = (targetDateOverride || item.targetDate || document.getElementById('preproTargetDate')?.value || '').trim();
    const rawQuote = cleanPromoText(quoteOverride || item.summary || item.title);
    const detLang = detectItemLang(item);
    const userIdea = ((state.itemNotes || {})[item.id] || '').trim();

    let titleFinal = item.title;
    let quoteFinal = rawQuote || item.title;
    let titleEs = item._trTitleEs || '';
    let quoteEs = '';

    if (detLang !== 'es' && mode !== 'orig') {
      toast('Traduciendo para pasar a Mesa...');
      if (!titleEs) titleEs = (await translateTextToEs(item.titleOriginal || item.title || '', detLang)) || item.title;
      const baseQ = rawQuote || item.title;
      quoteEs = (!quoteOverride && item._trSummaryEs)
        ? item._trSummaryEs
        : ((await translateTextToEs(baseQ, detLang)) || baseQ);

      if (mode === 'es') {
        titleFinal = titleEs;
        quoteFinal = quoteEs;
      } else if (mode === 'bi') {
        titleFinal = titleEs !== item.title ? `${titleEs} (${item.title})` : item.title;
        quoteFinal = quoteEs !== baseQ ? `${quoteEs}\n\n[Original ${detLang.toUpperCase()}]: ${baseQ}` : baseQ;
      }
    }

    if (userIdea && cleanPromoText(quoteOverride || '').trim() !== userIdea) {
      quoteFinal = `💡 Mi idea: ${userIdea}\n\n${quoteFinal}`;
      if (quoteEs) quoteEs = `💡 Mi idea: ${userIdea}\n\n${quoteEs}`;
    }

    const normKey = `${(item.id || item.title || '').toLowerCase()}::${quoteFinal.slice(0, 90).toLowerCase()}`;
    const already = (state.chosenNotes || []).some(n => {
      const nk = `${(n.itemId || n.title || '').toLowerCase()}::${cleanPromoText(n.quote || '').slice(0, 90).toLowerCase()}`;
      return nk === normKey || (n.itemId && item.id && n.itemId === item.id && !quoteOverride);
    });
    if (already) {
      toast('✓ Ya estaba en tu Mesa');
      renderReaderPane();
      if (zoomOpen) renderZoomOverlay();
      return;
    }

    const rawMediaList = getItemMediaList(item).slice(0, 8);
    let trCaps = { ...(item._trCaptions || {}) };
    if (detLang !== 'es' && mode !== 'orig') {
      const missingCaps = rawMediaList.filter(m => m.hasRealCaption && m.caption && !/^sin epígrafe/i.test(m.caption) && !trCaps[m.url]);
      if (missingCaps.length) {
        const capResults = await Promise.all(missingCaps.map(m => translateTextToEs(m.caption, detLang)));
        missingCaps.forEach((m, ci) => {
          if (capResults[ci]) trCaps[m.url] = capResults[ci];
        });
        item._trCaptions = trCaps;
      }
    }
    const mediaForEntry = rawMediaList.map(m => {
      const origCap = m.caption || m.name || '';
      const esCap = trCaps[m.url] || '';
      if (detLang !== 'es' && mode !== 'orig' && esCap) {
        const finalCap = mode === 'bi' && esCap !== origCap ? `${esCap} (${origCap})` : esCap;
        return { ...m, nameOriginal: m.name, captionOriginal: origCap, name: finalCap, caption: finalCap };
      }
      return m;
    });

    const fullHtmlOrig = item.cleanReaderHtml || `<p>${esc(rawQuote)}</p>`;
    const fullHtmlEs = item._trReady ? buildArticleProseHtml(item, 'es') : '';
    const trBlocks = (item._trBlocks && item._trBlocks.length)
      ? item._trBlocks.map(b => (b.kind === 'p' ? { kind: 'p', tag: b.tag, text: b.text, esText: b.esText || '' } : b))
      : null;

    const entry = {
      id: `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      itemId: item.id,
      feedId: item.feedId || '',
      lang: detLang,
      baseLangMode: mode,
      userIdea,
      title: titleFinal,
      titleOriginal: item.title,
      titleEs: titleEs || '',
      sourceName: item.feedName,
      quote: quoteFinal,
      quoteOriginal: rawQuote,
      quoteEs: quoteEs || '',
      url: item.link || '',
      lenses: item.lenses || [],
      protagonist: item.protagonist || null,
      thumbUrl: getItemLeadThumb(item),
      images: mediaForEntry,
      fullHtml: fullHtmlOrig,
      cleanReaderHtml: fullHtmlOrig,
      fullHtmlEs: fullHtmlEs || '',
      trBlocks,
      targetDate,
      usedInBlockIds: [],
      createdAt: new Date().toISOString()
    };
    state.chosenNotes.unshift(entry);
    const dateInputEl = document.getElementById('preproTargetDate');
    if (dateInputEl && !((state.gateras || []).some(g => g.itemId === item.id))) dateInputEl.value = '';
    adjustAlgoBoost(item, 6);
    saveState(detLang !== 'es' && mode !== 'orig' ? '✓ Traducida y pasada a Mesa' : '✓ Pasado a Mesa de Producción');
    if (detLang !== 'es' && mode !== 'orig' && !entry.trBlocks) {
      translateArticleInPlace(entry, mode, true);
    }
    renderReaderPane();
    if (zoomOpen) renderZoomOverlay();
    if (currentMode === 'mesa') renderMesa();
  }

  function addNoteToMesa(item, quoteOverride = '') {
    return addNoteWithLangToMesa(item, quoteOverride, state.preferredMesaLang || 'es');
  }

  async function addMediaToMesa(mediaObj, parentItem = null) {
    if (!mediaObj) return;
    if (state.chosenMedia.some(m => m.url === mediaObj.url)) {
      toast('Ese medio ya está en tu Mesa');
      return;
    }
    const mode = (readerLangView !== 'orig') ? readerLangView : (state.preferredMesaLang || 'es');
    const rawCap = (mediaObj.caption || mediaObj.name || '').trim();
    const detLang = parentItem ? detectItemLang(parentItem) : detectLang(rawCap);
    let finalName = mediaObj.name || rawCap;
    let finalCap = rawCap || finalName;
    if (mode !== 'orig' && rawCap && !/^sin epígrafe/i.test(rawCap) && (detLang !== 'es' || detectLang(rawCap) !== 'es')) {
      const cachedCap = parentItem?._trCaptions?.[mediaObj.url];
      const esCap = cachedCap || (await translateTextToEs(rawCap, detLang !== 'es' ? detLang : 'auto'));
      if (esCap) {
        if (parentItem) {
          parentItem._trCaptions = parentItem._trCaptions || {};
          parentItem._trCaptions[mediaObj.url] = esCap;
        }
        finalCap = (mode === 'bi' && esCap !== rawCap) ? `${esCap} (${rawCap})` : esCap;
        finalName = finalCap;
      }
    }
    state.chosenMedia.unshift({
      ...mediaObj,
      nameOriginal: mediaObj.nameOriginal || mediaObj.name,
      captionOriginal: mediaObj.captionOriginal || rawCap,
      name: finalName,
      caption: finalCap,
      target: 'right'
    });
    saveState(mediaObj.rights === 'read_only'
      ? '⚠️ Guardado en Mesa (🔴 prensa: solo lectura)'
      : '✓ Medio elegido en Mesa');
    renderReaderPane();
    if (zoomOpen) renderZoomOverlay();
    if (currentMode === 'mesa') renderMesa();
  }

  async function addItemToGateras(item, targetDateOverride = '') {
    if (!item) return;
    const targetDate = (targetDateOverride || document.getElementById('preproTargetDate')?.value || '').trim();
    const existing = state.gateras.find(g => (item._gateraId && g.id === item._gateraId) || (g.itemId && g.itemId === item.id));
    if (existing) {
      if (targetDate !== (existing.targetDate || '')) {
        existing.targetDate = targetDate;
        saveState(targetDate ? `📅 Fecha guardada en Gateras (${formatTargetDateBadge(targetDate)})` : '📅 Fecha quitada de Gateras');
        renderAll();
      } else {
        toast('Ya estaba en Gateras');
      }
      return;
    }
    const mode = (readerLangView !== 'orig') ? readerLangView : (state.preferredMesaLang || 'es');
    const detLang = detectItemLang(item);
    const rawSum = cleanPromoText(item.summary || item.title);
    let titleOut = item.title;
    let sumOut = rawSum;
    let titleEs = item._trTitleEs || '';
    let quoteEs = item._trSummaryEs || '';
    if (detLang !== 'es' && mode !== 'orig') {
      if (!titleEs) titleEs = (await translateTextToEs(item.titleOriginal || item.title || '', detLang)) || item.title;
      if (!quoteEs) quoteEs = (await translateTextToEs(rawSum, detLang)) || rawSum;
      titleOut = mode === 'bi' && titleEs !== item.title ? `${titleEs} (${item.title})` : titleEs;
      sumOut = mode === 'bi' && quoteEs !== rawSum ? `${quoteEs}\n\n[Original]: ${rawSum}` : quoteEs;
    }
    const trCaps = item._trCaptions || {};
    const media = getItemMediaList(item)
      .filter(m => RIGHTS_META[m.rights]?.canAir)
      .map(m => (mode !== 'orig' && trCaps[m.url]
        ? { ...m, nameOriginal: m.name, captionOriginal: m.caption || m.name, name: trCaps[m.url], caption: trCaps[m.url] }
        : m));
    state.gateras.unshift({
      id: `gat-${Date.now().toString(36)}`,
      itemId: item.id,
      feedId: item.feedId || '',
      lang: detLang,
      baseLangMode: mode,
      title: titleOut,
      titleOriginal: item.title,
      titleEs: titleEs || '',
      sourceName: item.feedName,
      summary: sumOut,
      quoteOriginal: rawSum,
      quoteEs: quoteEs || '',
      url: item.link || '',
      targetDate,
      createdAt: new Date().toISOString(),
      medios: media
    });
    const dateInputEl = document.getElementById('preproTargetDate');
    if (dateInputEl) dateInputEl.value = '';
    saveState(detLang !== 'es' && mode !== 'orig' ? '🟡 Traducido y cargado en Gateras' : '🟡 Cargado en Gateras (Plan B)');
    renderRail();
    renderReaderPane();
    if (currentMode === 'mesa') renderMesa();
  }

  // ==========================================================
  // MODO 2: MESA DE PRODUCCIÓN / ESCALETA DINESAT
  // ==========================================================
  function findNoteSourceItem(note) {
    if (!note) return null;
    const all = getUnifiedRadarItems();
    return all.find(it => (note.itemId && it.id === note.itemId) || (note.titleOriginal && it.title === note.titleOriginal) || (note.title && it.title === note.title)) || null;
  }

  function resolveRichNote(note) {
    if (!note) return note;
    const src = findNoteSourceItem(note);
    const thumb = note.thumbUrl || (src ? getItemLeadThumb(src) : '');
    const rawImgs = (note.images && note.images.length) ? note.images : (src ? getItemMediaList(src).slice(0, 8) : []);
    const mode = note.baseLangMode || state.preferredMesaLang || 'es';
    const trCaps = src?._trCaptions || null;
    const images = rawImgs.map(im => (
      mode !== 'orig' && trCaps && trCaps[im.url] && (!im.captionOriginal || im.caption === im.captionOriginal)
        ? { ...im, captionOriginal: im.captionOriginal || im.caption || im.name, nameOriginal: im.nameOriginal || im.name, caption: trCaps[im.url], name: trCaps[im.url] }
        : im
    ));
    const origTitle = note.titleOriginal || src?.title || note.title || '';
    const origQuote = note.quoteOriginal || cleanPromoText(src?.summary || note.quote || note.summary || note.title || '');
    const fullHtml = note.fullHtml || src?.cleanReaderHtml || `<p>${esc(origQuote)}</p>`;
    const persistedBlocks = (Array.isArray(note.trBlocks) && note.trBlocks.length)
      ? note.trBlocks
      : (src?._trReady && Array.isArray(src._trBlocks) && src._trBlocks.length ? src._trBlocks : null);
    const resolved = {
      ...note,
      feedId: note.feedId || src?.feedId || '',
      titleOriginal: origTitle,
      quoteOriginal: origQuote,
      thumbUrl: thumb,
      images,
      fullHtml,
      cleanReaderHtml: fullHtml
    };
    if (persistedBlocks) {
      resolved._trBlocks = persistedBlocks;
      resolved._trReady = true;
    }
    if (note.titleEs || src?._trTitleEs) resolved._trTitleEs = note.titleEs || src?._trTitleEs;
    if (note.quoteEs || src?._trSummaryEs) resolved._trSummaryEs = note.quoteEs || src?._trSummaryEs;
    if (trCaps) resolved._trCaptions = trCaps;
    return resolved;
  }

  function renderNoteViewModalBody() {
    if (!activeNoteModalCtx?.note) return;
    const rich = activeNoteModalCtx.note;
    const detLang = detectItemLang(rich);
    const activeView = detLang === 'es' ? 'orig' : noteModalLangView;

    if (detLang !== 'es' && activeView !== 'orig' && !rich._trReady && !rich._trFailed && translatingItemId !== (rich.id || rich.title)) {
      translateArticleInPlace(rich, activeView, true);
    }

    const langBar = document.getElementById('noteViewLangBar');
    if (langBar) langBar.innerHTML = buildLangPillsHtml(activeView, detLang, 'data-modal-lang-view');

    const titleShow = (activeView !== 'orig' && (rich._trTitleEs || rich.titleEs))
      ? (rich._trTitleEs || rich.titleEs)
      : (activeView === 'orig' ? (rich.titleOriginal || rich.title) : rich.title);
    document.getElementById('noteViewTitle').textContent = titleShow || 'Sin título';

    const bodyEl = document.getElementById('noteViewBody');
    if (bodyEl) {
      const loadingMsg = translatingItemId === (rich.id || rich.title)
        ? '<div class="muted-note" style="color:var(--coral);font-weight:800;margin-bottom:8px;">Traduciendo nota al español...</div>'
        : '';
      if (activeView === 'orig') {
        bodyEl.innerHTML = loadingMsg + (rich.fullHtml || `<p>${esc(cleanPromoText(rich.quoteOriginal || rich.quote || rich.summary || ''))}</p>`);
      } else if (rich._trReady) {
        bodyEl.innerHTML = loadingMsg + buildArticleProseHtml(rich, activeView);
      } else if (activeView === 'es' && rich.fullHtmlEs) {
        bodyEl.innerHTML = loadingMsg + rich.fullHtmlEs;
      } else {
        bodyEl.innerHTML = loadingMsg + (rich.fullHtml || `<p>${esc(cleanPromoText(rich.quote || rich.summary || ''))}</p>`);
      }
    }
  }

  function openNoteModal(rawNote, sourceType, idx) {
    const rich = resolveRichNote(rawNote);
    if (!rich) return;
    const detLang = detectItemLang(rich);
    noteModalLangView = detLang === 'es' ? 'orig' : (rich.baseLangMode || state.preferredMesaLang || 'es');
    activeNoteModalCtx = { note: rich, sourceType, idx };
    document.getElementById('noteViewSource').textContent = `${rich.sourceName || 'Whimsy Pre-Pro'} · ${(rich.lenses || []).join(' · ') || 'Nota guardada'}`;
    const mediaBox = document.getElementById('noteViewMedia');
    mediaBox.innerHTML = (rich.images || []).slice(0, 4).map(m => (
      m.kind === 'video'
        ? `<video src="${esc(m.url)}" controls muted style="height:120px;border-radius:6px;background:var(--bg);"></video>`
        : `<img src="${esc(m.url)}" alt="" style="height:120px;border-radius:6px;object-fit:cover;">`
    )).join('');
    renderNoteViewModalBody();
    const ext = document.getElementById('noteViewExtLink');
    if (rich.url) { ext.href = rich.url; ext.style.display = 'inline-flex'; }
    else { ext.style.display = 'none'; }

    const archBtn = document.getElementById('btnNoteModalArchive');
    archBtn.style.display = sourceType === 'notes' ? 'inline-flex' : 'none';
    document.getElementById('noteViewModal').classList.add('open');
  }

  function getInjectedNotePayload(note, forcedView = null) {
    const rich = resolveRichNote(note);
    const view = forcedView || rich.baseLangMode || 'es';
    const origQ = cleanPromoText(rich.quoteOriginal || rich.summary || rich.quote || rich.title);
    const esQ = cleanPromoText(rich._trSummaryEs || rich.quoteEs || '');
    let textOut = cleanPromoText(rich.quote || rich.summary || rich.title);
    if (view === 'orig') textOut = origQ;
    else if (view === 'es' && esQ) textOut = esQ;
    else if (view === 'bi' && esQ) textOut = `${esQ}\n\n[Original]: ${origQ}`;
    return {
      rich,
      textOut,
      origRef: (origQ && origQ !== textOut) ? origQ : '',
      lang: detectItemLang(rich)
    };
  }

  function injectNoteIntoBlock(note, blk, forcedView = null) {
    if (!note || !blk) return;
    const { rich, textOut, origRef, lang } = getInjectedNotePayload(note, forcedView);
    blk.guion = (blk.guion ? blk.guion + '\n\n' : '') + `${textOut}${rich.sourceName ? ` (${rich.sourceName})` : ''}`;
    if (origRef && !blk.guionOriginal) {
      blk.guionOriginal = origRef;
      blk.guionOriginalLang = lang;
    }
    const firstAirMedia = (rich.images || []).find(m => RIGHTS_META[m.rights]?.canAir) || (rich.images || [])[0];
    if (firstAirMedia) {
      blk.medios = blk.medios || [];
      if (!blk.medios.some(x => x.url === firstAirMedia.url)) {
        blk.medios.push({ ...firstAirMedia, target: firstAirMedia.target || 'right' });
      }
    }
    note.usedInBlockIds = Array.isArray(note.usedInBlockIds) ? note.usedInBlockIds : [];
    if (!note.usedInBlockIds.includes(blk.id)) note.usedInBlockIds.push(blk.id);
    saveState(`✓ Sumado a «${blk.titulo.slice(0, 26)}»`);
    renderMesa();
  }

  function createBlockFromNote(note, forcedView = null) {
    if (!note) return;
    const prog = getActiveProgram();
    const { rich, textOut, origRef, lang } = getInjectedNotePayload(note, forcedView);
    const titleOut = (forcedView !== 'orig' && (rich._trTitleEs || rich.titleEs))
      ? (rich._trTitleEs || rich.titleEs)
      : (rich.title || 'Bloque nuevo');
    const newId = 'blk-' + Date.now().toString(36);
    const firstMedia = (rich.images || [])[0];
    const selIdx = prog.bloques.findIndex(b => b.id === selectedBlockId);
    const insertIdx = selIdx >= 0 ? selIdx + 1 : Math.max(1, prog.bloques.length - 1);
    const newBlk = {
      id: newId,
      tipo: 'lente_cultura',
      titulo: titleOut.slice(0, 56),
      duracionSeg: 180,
      cifraMonumental: prog.palabraRectora || '—',
      genderRef: null,
      pistaId: prog.episodeTrackIds[0] || '',
      disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.lente_cultura || 'Barrida → cama media -22 dB',
      guion: `${textOut}${rich.sourceName ? `\n(${rich.sourceName})` : ''}`,
      guionOriginal: origRef || '',
      guionOriginalLang: origRef ? lang : '',
      medios: firstMedia ? [{ ...firstMedia, target: 'right' }] : []
    };
    prog.bloques.splice(insertIdx, 0, newBlk);
    note.usedInBlockIds = Array.isArray(note.usedInBlockIds) ? note.usedInBlockIds : [];
    note.usedInBlockIds.push(newId);
    selectedBlockId = newId;
    saveState('✓ Bloque nuevo creado en la escaleta');
    renderMesa();
    requestAnimationFrame(() => {
      document.querySelector('.block-card.selected')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  function renderMesa() {
    const prog = getActiveProgram();
    const guideEl = document.getElementById('mesaGuideStrip');
    if (guideEl) guideEl.style.display = state.mesaGuideDismissed ? 'none' : 'flex';

    document.getElementById('mesaWordInput').value = prog.palabraRectora || 'PIEL';
    document.getElementById('mesaWordPresets').innerHTML = ['PIEL', 'PAPEL', 'ÁRBOL', 'ANIMAL', 'HILO', 'SOMBRA']
      .map(w => `<button type="button" class="chip ${prog.palabraRectora === w ? 'active' : ''}" data-preset-word="${w}">${w}</button>`).join('');

    const ytIn = document.getElementById('mesaYtTitleInput');
    ytIn.value = prog.tituloYoutube || '';
    document.getElementById('ytTitleLen').textContent = String((prog.tituloYoutube || '').length);

    const mecIn = document.getElementById('mesaMecenasInput');
    mecIn.value = prog.mecenasNombre || '';
    mecIn.disabled = !prog.modoComercial;
    mecIn.placeholder = prog.modoComercial ? 'Nombre del mecenas / museo / institución' : 'Bloqueado en Sin sponsor (mobygratis)';

    renderBankAndGateras();
    renderRhythmAndBadges();
    renderBlocksList();
    renderInspector();
  }

  function renderBankAndGateras() {
    const el = document.getElementById('bankList');
    const prog = getActiveProgram();
    const selIdx = prog.bloques.findIndex(b => b.id === selectedBlockId);
    const selNum = String((selIdx >= 0 ? selIdx : 0) + 1).padStart(2, '0');

    const notesCnt = document.getElementById('bankNotesCnt');
    const mediaCnt = document.getElementById('bankMediaCnt');
    const archCnt = document.getElementById('bankArchiveCnt');
    if (notesCnt) notesCnt.textContent = String((state.chosenNotes || []).length);
    if (mediaCnt) mediaCnt.textContent = String((state.chosenMedia || []).length);
    if (archCnt) archCnt.textContent = String((state.archivedNotes || []).length + (state.gateras || []).length);

    document.querySelectorAll('[data-bank-tab]').forEach(t => {
      t.classList.toggle('active', t.dataset.bankTab === bankTab);
    });

    if (bankTab === 'notes') {
      if (!state.chosenNotes.length) {
        el.innerHTML = '<div class="muted-note" style="padding:12px;">Elegí notas o subrayá citas en <strong>1. Mesa de Pre-Pro</strong> para usarlas acá, abrirlas o armar bloques nuevos.</div>';
      } else {
        el.innerHTML = state.chosenNotes.map((rawN, idx) => {
          const n = resolveRichNote(rawN);
          const usedBadges = (n.usedInBlockIds || []).map(bid => {
            const bi = prog.bloques.findIndex(x => x.id === bid);
            return bi >= 0 ? `#${String(bi + 1).padStart(2, '0')}` : null;
          }).filter(Boolean);
          return `<div class="bank-chip-item" draggable="true" data-drag-type="note" data-drag-idx="${idx}">
            <div style="display:flex;gap:8px;align-items:flex-start;">
              ${n.thumbUrl ? `<img class="bank-thumb" src="${esc(n.thumbUrl)}" alt="" loading="lazy">` : ''}
              <div style="min-width:0;flex:1;">
                <div style="font-size:0.72rem;font-weight:800;line-height:1.25;">${esc((n.baseLangMode !== 'orig' && n.titleEs) ? n.titleEs : n.title)}</div>
                <div style="font-size:0.62rem;color:var(--muted);">${esc(n.sourceName || '')}</div>
              </div>
            </div>
            <div class="muted-note" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${esc(cleanPromoText((n.baseLangMode !== 'orig' && n.quoteEs) ? n.quoteEs : n.quote))}</div>
            ${(usedBadges.length || n.targetDate) ? `<div style="display:flex;flex-wrap:wrap;gap:4px;">${usedBadges.length ? `<span class="r-badge r-own_cc0">✓ Usado en Bloque ${esc(usedBadges.join(', '))}</span>` : ''}${n.targetDate ? `<span class="r-badge r-permission tabular">${esc(formatTargetDateBadge(n.targetDate))}</span>` : ''}</div>` : ''}
            <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">
              <button type="button" class="btn btn-sm" data-view-note="${idx}" title="Abrir nota completa">👁️ Ver</button>
              <button type="button" class="btn btn-sm btn-sage" data-inject-note="${idx}" title="Sumar al bloque #${selNum}">+ Bloque #${selNum}</button>
              <button type="button" class="btn btn-sm btn-sand" data-new-block-note="${idx}" title="Crear un bloque nuevo con esta nota">+ Nuevo</button>
              <button type="button" class="btn btn-sm btn-ghost" data-archive-note="${idx}" title="Mover a Archivo" style="margin-left:auto;">📦</button>
              <button type="button" class="btn btn-sm btn-ghost" data-del-note="${idx}" title="Quitar de Mesa">✕</button>
            </div>
          </div>`;
        }).join('');
      }
    } else if (bankTab === 'media') {
      const combined = [...state.chosenMedia];
      if (!combined.length) {
        el.innerHTML = '<div class="muted-note" style="padding:12px;">Marcá <strong>+ Elegir</strong> sobre fotos o videos en Pre-Pro o arrastrá desde Mi Mediateca.</div>';
      } else {
        el.innerHTML = combined.map((m, idx) => {
          const rm = RIGHTS_META[m.rights] || RIGHTS_META.read_only;
          return `<div class="bank-chip-item" draggable="true" data-drag-type="media" data-drag-idx="${idx}">
            <div style="display:flex;gap:8px;align-items:center;">
              ${m.kind === 'video'
                ? `<video src="${esc(m.url)}" class="bank-thumb" muted></video>`
                : `<img src="${esc(m.url)}" class="bank-thumb">`}
              <div style="min-width:0;flex:1;">
                <div style="font-size:0.7rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(m.name)}</div>
                <span class="r-badge ${rm.cls}">${rm.short}</span>
              </div>
            </div>
            ${!rm.canAir ? `<button type="button" class="btn btn-sm btn-sand" data-bank-unlock-media="${idx}" title="Habilitar con crédito para proyectar al aire">🟡 Habilitar cita c/crédito</button>` : ''}
            <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">
              <button type="button" class="btn btn-sm btn-coral" data-bank-fire-media="${idx}:center" title="Sumar al bloque #${selNum} y poner en Centro 9:16" ${!rm.canAir ? 'disabled' : ''}>🎯 Al centro</button>
              <button type="button" class="btn btn-sm btn-sage" data-bank-fire-media="${idx}:right" title="Sumar al bloque #${selNum} en Ala derecha" ${!rm.canAir ? 'disabled' : ''}>Ala der.</button>
              <button type="button" class="btn btn-sm btn-ghost" data-del-media="${idx}" title="Quitar" style="margin-left:auto;">✕</button>
            </div>
          </div>`;
        }).join('');
      }
    } else {
      const arch = state.archivedNotes || [];
      const gat = state.gateras || [];
      if (!arch.length && !gat.length) {
        el.innerHTML = '<div class="muted-note" style="padding:12px;">Todavía no hay notas archivadas ni temas en Plan B (Gateras).</div>';
      } else {
        const archHtml = arch.map((n, ai) => (
          `<div class="bank-chip-item">
            <div style="display:flex;justify-content:space-between;gap:6px;align-items:center;flex-wrap:wrap;">
              <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
                <span class="r-badge r-own_cc0">📦 Archivado</span>
                ${n.targetDate ? `<span class="r-badge r-permission tabular">${esc(formatTargetDateBadge(n.targetDate))}</span>` : ''}
              </div>
              <span style="font-size:0.62rem;color:var(--muted);">${esc(n.sourceName || '')}</span>
            </div>
            <div style="font-size:0.72rem;font-weight:800;line-height:1.25;">${esc(n.title)}</div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm" data-view-arch="${ai}">👁️ Ver</button>
              <button type="button" class="btn btn-sm btn-sage" data-restore-arch="${ai}">↩ Traer a Mesa</button>
              <button type="button" class="btn btn-sm btn-ghost" data-del-arch="${ai}" style="margin-left:auto;">✕</button>
            </div>
          </div>`
        )).join('');
        const gatHtml = gat.map((g, gi) => (
          `<div class="bank-chip-item">
            <div style="display:flex;justify-content:space-between;gap:6px;align-items:center;flex-wrap:wrap;">
              <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
                <span class="r-badge r-permission">🟡 Plan B (Gateras)</span>
                ${g.targetDate ? `<span class="r-badge r-permission tabular">${esc(formatTargetDateBadge(g.targetDate))}</span>` : ''}
              </div>
              <span style="font-size:0.62rem;color:var(--muted);">${esc(g.sourceName || '')}</span>
            </div>
            <div style="font-size:0.72rem;font-weight:800;line-height:1.25;">${esc(g.title)}</div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm" data-view-gat="${gi}">👁️ Ver</button>
              <button type="button" class="btn btn-sm btn-sage" data-restore-gat="${gi}">↩ Traer a Mesa</button>
              <button type="button" class="btn btn-sm btn-ghost" data-del-gatera="${gi}" style="margin-left:auto;">✕</button>
            </div>
          </div>`
        )).join('');
        el.innerHTML = archHtml + gatHtml;
      }
    }
  }

  function renderRhythmAndBadges() {
    const prog = getActiveProgram();
    const totalSec = prog.bloques.reduce((s, b) => s + (Number(b.duracionSeg) || 0), 0);
    document.getElementById('rhythmTotalLabel').textContent = `${Editorial.formatMMSS(totalSec)} / 24:00`;

    const bar = document.getElementById('rhythmBar');
    bar.innerHTML = prog.bloques.map((b, i) => {
      const pct = totalSec > 0 ? ((Number(b.duracionSeg) || 10) / totalSec) * 100 : 10;
      const tMeta = Editorial.BLOCK_TYPES.find(t => t.id === b.tipo) || { color: 't-lente_ciencia' };
      return `<div class="rhythm-seg ${tMeta.color}" style="width:${pct.toFixed(2)}%;" data-select-block="${esc(b.id)}" title="${esc(b.titulo)} (${Editorial.formatMMSS(b.duracionSeg)})">${i + 1}</div>`;
    }).join('');

    const par = Editorial.calcParity(prog);
    const parEl = document.getElementById('parityBadge');
    parEl.className = `r-badge tabular ${par.ok ? 'r-own_cc0' : 'r-permission'}`;
    parEl.textContent = `Paridad 80/20: ${par.pctWomen}% mujeres`;

    const fullScript = prog.bloques.map(b => b.guion || '').join('\n');
    const lint = Editorial.lintText(fullScript + '\n' + (prog.tituloYoutube || ''));
    const lintEl = document.getElementById('linterBadge');
    lintEl.className = `r-badge ${lint.ok ? 'r-own_cc0' : 'r-permission'}`;
    lintEl.textContent = lint.ok ? 'Linter 13 reglas OK' : `${lint.warnings.length} aviso(s) de estilo`;
    lintEl.title = lint.warnings.join(' | ');
  }

  function renderBlocksList() {
    const prog = getActiveProgram();
    const tracks = AudioEngine.getCatalogForMode(prog.modoComercial ? 'commercial' : 'pilot');
    const container = document.getElementById('blocksList');

    container.innerHTML = prog.bloques.map((b, idx) => {
      const isOpen = b.id === selectedBlockId;
      const speechSec = Editorial.estimateSpeechSec(b.guion || '');
      const lint = Editorial.lintText(b.guion || '');
      const hasReadOnlyMedia = (b.medios || []).some(m => m.rights === 'read_only');

      const trackOpts = [
        `<option value="">— Sin pista asignada —</option>`,
        ...tracks.map(t => `<option value="${esc(t.id)}" ${b.pistaId === t.id ? 'selected' : ''}>${esc(t.title)} (${esc(t.bpm)} BPM)</option>`)
      ].join('');

      const guestBoxHtml = b.tipo === 'nota_al_margen' ? `
        <div style="border:1px solid var(--sand);border-radius:7px;padding:10px;background:rgba(234,215,183,0.06);display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:0.76rem;color:var(--sand);">🎙️ Configuración «Nota al Margen»</strong>
            <select class="tb-select" data-guest-preset="${esc(b.id)}">
              <option value="">Cargar invitada/o del Radar 80/20...</option>
              ${Editorial.CURATED_GUESTS_80_20.map(g => `<option value="${esc(g.id)}">${esc(g.name)} (${esc(g.word)})</option>`).join('')}
            </select>
          </div>
          <div class="grid-3">
            <div><span class="label-xs">Nombre</span><input type="text" class="field" data-guest-field="nombre" data-bid="${esc(b.id)}" value="${esc(b.notaAlMargen?.nombre || '')}"></div>
            <div><span class="label-xs">Oficio / Institución</span><input type="text" class="field" data-guest-field="oficio" data-bid="${esc(b.id)}" value="${esc(b.notaAlMargen?.oficio || '')}"></div>
            <div><span class="label-xs">Ciudad y @handle</span><input type="text" class="field" data-guest-field="handle" data-bid="${esc(b.id)}" value="${esc(b.notaAlMargen?.handle || '')}"></div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <label class="btn btn-sm btn-sand">
              Subir audio WhatsApp (.ogg / .m4a / .mp3)
              <input type="file" accept="audio/*,.ogg,.opus,.m4a,.mp3,.wav" data-guest-audio="${esc(b.id)}" style="display:none;">
            </label>
            <span class="muted-note">${esc(b.notaAlMargen?.audioName || 'Sin archivo cargado')}</span>
          </div>
          <label style="display:flex;align-items:center;gap:8px;font-size:0.74rem;font-weight:700;cursor:pointer;color:${b.notaAlMargen?.permisoOk ? 'var(--sage)' : 'var(--coral)'};">
            <input type="checkbox" data-guest-perm="${esc(b.id)}" ${b.notaAlMargen?.permisoOk ? 'checked' : ''}>
            Consentimiento confirmado («Sí, autorizo» — Ley 18.331 UY / Art. 53 CCyC AR)
          </label>
        </div>` : '';

      const mediasHtml = (b.medios || []).length ? (b.medios || []).map((m, mi) => {
        const rm = RIGHTS_META[m.rights] || RIGHTS_META.read_only;
        return `<div style="display:flex;flex-direction:column;gap:4px;padding:7px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;">
              ${m.kind === 'video'
                ? `<video src="${esc(m.url)}" style="width:46px;height:46px;border-radius:4px;object-fit:cover;flex-shrink:0;" muted></video>`
                : `<img src="${esc(m.url)}" alt="" style="width:46px;height:46px;border-radius:4px;object-fit:cover;flex-shrink:0;">`}
              <div style="min-width:0;flex:1;">
                <div style="font-size:0.72rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(m.name)}</div>
                <span class="r-badge ${rm.cls}">${rm.short}</span>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;flex-wrap:wrap;">
              ${!rm.canAir ? `<button type="button" class="btn btn-sm btn-sand" data-block-unlock-media="${esc(b.id)}:${mi}" title="Marcar como cita crítica con crédito y habilitar para aire">🟡 Habilitar cita</button>` : ''}
              <button type="button" class="btn btn-sm btn-coral" data-show-bmedia="${esc(b.id)}:${mi}" title="Proyectar esta imagen ahora en el monitor 16:9">📺 Ver</button>
              <label style="font-size:0.65rem;display:flex;align-items:center;gap:3px;cursor:pointer;" title="Protegido sin filtros ni recortes">
                <input type="checkbox" data-media-nd="${esc(b.id)}:${mi}" ${m.noDerivatives ? 'checked' : ''}> Sin recorte
              </label>
              <select class="tb-select" data-media-target="${esc(b.id)}:${mi}" style="padding:2px 5px;font-size:0.66rem;">
                <option value="right" ${m.target === 'right' ? 'selected' : ''}>Ala derecha</option>
                <option value="center" ${m.target === 'center' ? 'selected' : ''}>Centro 9:16</option>
                <option value="cine-16x9" ${m.target === 'cine-16x9' ? 'selected' : ''}>Pantalla completa</option>
              </select>
              <button type="button" class="btn btn-sm btn-ghost" data-remove-bmedia="${esc(b.id)}:${mi}">✕</button>
            </div>
          </div>
          <input type="text" class="field media-cue-input" data-media-cue="${esc(b.id)}:${mi}" value="${esc(m.cue || '')}" placeholder="💬 Qué digo cuando muestro esta foto al aire...">
        </div>`;
      }).join('') : '<div class="muted-note">Arrastrá fotos o videos desde la izquierda o sumalos con «+ Bloque» para proyectarlos al aire.</div>';

      return `<div class="block-card ${isOpen ? 'selected' : ''}" data-block-id="${esc(b.id)}" draggable="true">
        <div class="block-head" data-toggle-block="${esc(b.id)}">
          <span class="drag-handle" title="Arrastrar para reordenar">⋮⋮</span>
          <span class="tabular" style="font-size:0.72rem;font-weight:800;color:var(--coral);">${String(idx + 1).padStart(2, '0')}</span>
          <span style="font-size:0.8rem;font-weight:800;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(b.titulo)}</span>
          ${hasReadOnlyMedia ? '<span class="r-badge r-read_only">🔴 Revisar medios</span>' : ''}
          <span class="tabular" style="font-size:0.72rem;color:var(--sand);font-weight:700;">${Editorial.formatMMSS(b.duracionSeg)}</span>
          <button type="button" class="btn btn-sm btn-ghost" data-move-block="${esc(b.id)}:-1" title="Subir">↑</button>
          <button type="button" class="btn btn-sm btn-ghost" data-move-block="${esc(b.id)}:1" title="Bajar">↓</button>
          <button type="button" class="btn btn-sm btn-ghost" data-del-block="${esc(b.id)}" title="Quitar bloque">✕</button>
        </div>

        ${isOpen ? `<div class="block-body">
          <div style="display:grid;grid-template-columns:1fr 110px auto auto;gap:8px;align-items:end;">
            <div><span class="label-xs">Título del bloque</span><input type="text" class="field" data-b-field="titulo" data-bid="${esc(b.id)}" value="${esc(b.titulo)}"></div>
            <div><span class="label-xs">Duración (seg)</span><input type="number" class="field tabular" data-b-field="duracionSeg" data-bid="${esc(b.id)}" value="${Number(b.duracionSeg) || 60}" min="5" step="5"></div>
            <button type="button" class="btn btn-sm btn-sand" data-edit-placa="${esc(b.id)}" title="Editar placa, título al aire, bajada y foto">🎴 Editar placa</button>
            <button type="button" class="btn btn-sm btn-coral" data-preview-block="${esc(b.id)}">📺 Ver en monitor</button>
          </div>
          ${b.placa ? `<div class="muted-note" style="padding:5px 8px;border:1px dashed var(--border-strong);border-radius:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <span>🎴 <strong>Placa lista:</strong> ${esc(b.placa.kicker ? b.placa.kicker + ' · ' : '')}${esc(b.titulo)}${b.placa.subtitle ? ' — ' + esc(b.placa.subtitle) : ''}</span>
            <button type="button" class="btn btn-sm" data-fire-placa-blk="${esc(b.id)}">📺 Probar placa</button>
          </div>` : ''}

          <div class="block-section-box">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="label-xs" style="margin:0;">1. Guion o punteo hablado (140 PPM ≈ ${Editorial.formatMMSS(speechSec)})</span>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-sm" data-dictate-block="${esc(b.id)}" title="Dictar con el micrófono al guion">🎙️ Dictar</button>
                ${detectLang(b.guion || '') !== 'es' ? `<button type="button" class="btn btn-sm btn-sand" data-translate-block="${esc(b.id)}">🌐 Traducir borrador a Español (guardando original)</button>` : ''}
                <span style="font-size:0.65rem;font-weight:700;color:${lint.ok ? 'var(--sage)' : 'var(--coral)'};">${lint.ok ? '● Estilo limpio' : '⚠ ' + esc(lint.warnings[0])}</span>
              </div>
            </div>
            <textarea class="field" rows="5" data-b-field="guion" data-bid="${esc(b.id)}">${esc(b.guion || '')}</textarea>
            ${b.guionOriginal ? `<details class="block-orig-ref">
              <summary>Ver original (${esc((b.guionOriginalLang || 'EN').toUpperCase())}) para cotejar</summary>
              <div style="margin-top:6px;white-space:pre-wrap;line-height:1.45;">${esc(b.guionOriginal)}</div>
              <button type="button" class="btn btn-sm" style="margin-top:6px;" data-restore-orig-block="${esc(b.id)}">↩ Restaurar original</button>
            </details>` : ''}
          </div>

          <div class="block-section-box">
            <span class="label-xs" style="margin:0;">2. Qué se ve en pantalla (visuales de este bloque)</span>
            ${mediasHtml}
          </div>

          <div class="block-section-box">
            <span class="label-xs" style="margin:0;">3. Música y diseño sonoro</span>
            <div class="grid-2">
              <div>
                <span class="label-xs">Pista de este bloque</span>
                <select class="tb-select" style="width:100%;max-width:none;" data-b-field="pistaId" data-bid="${esc(b.id)}">${trackOpts}</select>
              </div>
              <div>
                <span class="label-xs">Diseño sonoro (barrida, cama, silencio, fade)</span>
                <input type="text" class="field" data-b-field="disenoSonoro" data-bid="${esc(b.id)}" value="${esc(b.disenoSonoro || '')}" placeholder="Ej. Silencio 1,5s → Barrida → Cama rítmica -22 dB → Fade 3s">
              </div>
            </div>
          </div>

          ${guestBoxHtml}

          <details class="block-adv-details">
            <summary>▸ Estructura y control (tipo de bloque, cifra lateral, paridad 80/20)</summary>
            <div class="grid-3">
              <div>
                <span class="label-xs">Tipo de bloque</span>
                <select class="tb-select" style="width:100%;max-width:none;" data-b-field="tipo" data-bid="${esc(b.id)}">
                  ${Editorial.BLOCK_TYPES.map(t => `<option value="${esc(t.id)}" ${b.tipo === t.id ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
                </select>
              </div>
              <div><span class="label-xs">Cifra lateral (izq.)</span><input type="text" class="field" data-b-field="cifraMonumental" data-bid="${esc(b.id)}" value="${esc(b.cifraMonumental || '')}"></div>
              <div>
                <span class="label-xs">Paridad 80/20</span>
                <select class="tb-select" style="width:100%;max-width:none;" data-b-field="genderRef" data-bid="${esc(b.id)}">
                  <option value="" ${!b.genderRef ? 'selected' : ''}>Sin persona eje</option>
                  <option value="mujer" ${b.genderRef === 'mujer' ? 'selected' : ''}>Referente Mujer (80%)</option>
                  <option value="hombre" ${b.genderRef === 'hombre' ? 'selected' : ''}>Referente Hombre (20%)</option>
                </select>
              </div>
            </div>
          </details>
        </div>` : ''}
      </div>`;
    }).join('');
  }

  function renderInspector(skipAutoPush = false) {
    const el = document.getElementById('inspectorContent');
    if (!el) return;
    const prog = getActiveProgram();

    document.querySelectorAll('[data-insp-tab]').forEach(t => {
      t.classList.toggle('active', t.dataset.inspTab === inspTab);
    });

    if (inspTab === 'preview') {
      const selB = prog.bloques.find(b => b.id === selectedBlockId) || prog.bloques[0];
      const tracksAll = AudioEngine.getCatalogForMode(prog.modoComercial ? 'commercial' : 'pilot');
      const curMap = state.trackCuration || {};
      const orderRank = { cortina: 0, top3: 1, rotacion: 2 };
      const sortedTracks = [...tracksAll].sort((a, b) => (orderRank[curMap[a.id] || 'rotacion'] ?? 2) - (orderRank[curMap[b.id] || 'rotacion'] ?? 2));
      const epSet = new Set(prog.episodeTrackIds || []);
      const curLabel = {
        cortina: '📌 Cortina fija',
        top3: '⭐ Top 3 (queda)',
        rotacion: '↻ Rotación'
      };
      el.innerHTML = `
        <div class="preview-16x9-frame" id="inspPreviewWrap">
          <iframe id="inspPreviewIframe" src="obs-salida.html?preview=1&v=20261230c"></iframe>
        </div>
        <button type="button" class="btn btn-coral btn-sm" id="btnInspPushPreview">Proyectar bloque elegido en previa y OBS</button>
        <div style="border-top:1px solid var(--border);padding-top:10px;display:flex;flex-direction:column;gap:6px;">
          <span class="label-xs">Checklist pre-aire</span>
          <div class="muted-note">1. Bloque seleccionado: <strong>${esc(selB?.titulo || '—')}</strong></div>
          <div class="muted-note">2. Medios habilitados (🟢/🟡): <strong>${(selB?.medios || []).filter(m => RIGHTS_META[m.rights]?.canAir).length}</strong></div>
          <div class="muted-note">3. Modo música: <strong>${prog.modoComercial ? 'Con sponsor / Radio' : 'Sin sponsor (mobygratis)'}</strong></div>
        </div>
        <div style="border-top:1px solid var(--border);padding-top:10px;display:flex;flex-direction:column;gap:6px;">
          <span class="label-xs">Curación musical semanal (📌 Fijas · ⭐ Top 3 · ↻ Rotación)</span>
          <div style="display:flex;flex-direction:column;gap:5px;">
            ${sortedTracks.map(t => {
              const st = curMap[t.id] || 'rotacion';
              const inEp = epSet.has(t.id);
              return `<div style="display:flex;align-items:center;justify-content:space-between;gap:5px;padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:var(--surface);">
                <div style="min-width:0;flex:1;">
                  <div style="font-size:0.7rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(t.title)}</div>
                  <div style="font-size:0.62rem;color:var(--muted);">${esc(t.bpm)} BPM</div>
                </div>
                <button type="button" class="btn btn-sm ${st === 'cortina' ? 'btn-coral' : (st === 'top3' ? 'btn-sand' : '')}" data-cycle-curation="${esc(t.id)}" title="Clic para cambiar entre Rotación, Top 3 semanal y Cortina fija">${curLabel[st]}</button>
                <button type="button" class="btn btn-sm ${inEp ? 'btn-sage active' : ''}" data-toggle-ep-track="${esc(t.id)}" title="Incluir en las 6 pistas de la Cabina">${inEp ? '✓ En Cabina' : '+ Cabina'}</button>
              </div>`;
            }).join('')}
          </div>
        </div>
      `;
      requestAnimationFrame(() => scaleIframeInside(document.getElementById('inspPreviewWrap')));
      if (!skipAutoPush) pushToObsFromBlock(selB);
    } else if (inspTab === 'note') {
      if (!inspOpenNoteCtx?.note) {
        el.innerHTML = '<div class="muted-note" style="padding:14px;">Tocá <strong>👁️ Ver</strong> en cualquier tarjeta de la izquierda (<em>En Mesa</em> o <em>Archivo</em>) para leer la nota completa acá al costado mientras escribís o dictás tu guion en el centro.</div>';
        return;
      }
      const rich = resolveRichNote(inspOpenNoteCtx.note);
      inspOpenNoteCtx.note = rich;
      const selIdx = prog.bloques.findIndex(b => b.id === selectedBlockId);
      const selNum = String((selIdx >= 0 ? selIdx : 0) + 1).padStart(2, '0');
      const detLang = detectItemLang(rich);
      const activeView = detLang === 'es' ? 'orig' : noteModalLangView;

      if (detLang !== 'es' && activeView !== 'orig' && !rich._trReady && !rich._trFailed && translatingItemId !== (rich.id || rich.title)) {
        translateArticleInPlace(rich, activeView, true);
      }

      const paras = (rich._trBlocks && rich._trBlocks.length)
        ? rich._trBlocks
        : extractParagraphsFromHtml(rich.fullHtml || '', rich.quoteOriginal || rich.quote || '');
      const textParas = paras.filter(p => p.kind === 'p');
      const displayTitle = (activeView !== 'orig' && (rich._trTitleEs || rich.titleEs))
        ? (rich._trTitleEs || rich.titleEs)
        : (activeView === 'orig' ? (rich.titleOriginal || rich.title) : rich.title);
      const langBar = buildLangPillsHtml(activeView, detLang, 'data-insp-lang-view');

      el.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-coral" id="btnInspBackToPreview">📺 Volver a Previa 16:9</button>
          ${rich.url ? `<a href="${esc(rich.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">Abrir fuente ↗</a>` : ''}
        </div>
        ${langBar ? `<div class="lang-pill-group">${langBar}</div>` : ''}
        ${translatingItemId === (rich.id || rich.title) ? '<div class="muted-note" style="color:var(--coral);font-weight:800;">Traduciendo nota al español...</div>' : ''}
        <div>
          <span class="label-xs">${esc(rich.sourceName || 'Nota guardada')}</span>
          <h3 style="font-size:0.9rem;font-weight:800;line-height:1.25;color:var(--cream);">${esc(displayTitle)}</h3>
        </div>
        ${rich.userIdea ? `<div style="border:1px solid var(--sand);border-radius:7px;padding:8px;background:rgba(234,215,183,0.08);display:flex;flex-direction:column;gap:5px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span class="label-xs" style="margin:0;color:var(--sand);">💡 Tu idea de Pre-Pro</span>
            <button type="button" class="btn btn-sm btn-sage" data-insp-add-idea="1">+ Al guion #${selNum}</button>
          </div>
          <div style="font-size:0.74rem;line-height:1.4;">${esc(rich.userIdea)}</div>
        </div>` : ''}
        ${(rich.images || []).length ? `<div>
          <span class="label-xs">Fotos de esta nota (tocá para sumar al Bloque #${selNum})</span>
          <div style="display:flex;gap:6px;overflow-x:auto;padding-bottom:4px;">
            ${(rich.images || []).slice(0, 6).map((im, mi) => `
              <div style="width:92px;flex-shrink:0;border:1px solid var(--border);border-radius:6px;padding:4px;background:var(--surface);display:flex;flex-direction:column;gap:4px;">
                <img src="${esc(im.url)}" alt="" style="width:100%;height:54px;object-fit:cover;border-radius:4px;">
                <button type="button" class="btn btn-sm btn-sage" style="font-size:0.6rem;padding:2px 4px;" data-insp-add-photo="${mi}">+ Bloque #${selNum}</button>
              </div>
            `).join('')}
          </div>
        </div>` : ''}
        <div style="display:flex;flex-direction:column;gap:6px;" translate="yes">
          <span class="label-xs">Artículo completo — sumá párrafos sueltos al Bloque #${selNum}</span>
          ${textParas.map((p, pi) => {
            const esTxt = p.esText || p.text;
            const showHtml = activeView === 'bi'
              ? `<div class="bi-es">${esc(esTxt)}</div><div class="bi-orig">${esc(p.text)}</div>`
              : esc(activeView === 'es' ? esTxt : p.text);
            return `<div class="insp-note-para">
              <div style="flex:1;min-width:0;">${showHtml}</div>
              <button type="button" class="btn btn-sm btn-sage" style="flex-shrink:0;" data-insp-add-para="${pi}" title="Pasar este párrafo al guion del Bloque #${selNum}">+ Guion</button>
            </div>`;
          }).join('')}
        </div>
      `;
    } else if (inspTab === 'guests') {
      el.innerHTML = `
        <span class="label-xs">Invitaciones «Nota al Margen» (80/20 con consentimiento legal integrado)</span>
        ${Editorial.CURATED_GUESTS_80_20.map((g, gi) => (
          `<div style="border:1px solid var(--border);border-radius:7px;padding:9px;background:var(--surface);display:flex;flex-direction:column;gap:5px;">
            <div style="display:flex;justify-content:space-between;gap:6px;align-items:center;">
              <strong style="font-size:0.75rem;">${esc(g.name)}</strong>
              <span class="r-badge r-own_cc0">${esc(g.word)}</span>
            </div>
            <div class="muted-note">${esc(g.role)} · ${esc(g.territory)}</div>
            <div style="display:flex;gap:5px;">
              <button type="button" class="btn btn-sm btn-sand" data-copy-guest-es="${gi}">Copiar Invitación ES</button>
              <button type="button" class="btn btn-sm" data-copy-guest-en="${gi}">Copiar EN</button>
            </div>
          </div>`
        )).join('')}
      `;
    } else {
      const tracks = AudioEngine.getCatalogForMode(prog.modoComercial ? 'commercial' : 'pilot');
      const pack = Editorial.buildProductPack(prog, clipMarkers, chaptersRecorded, tracks);
      el.innerHTML = `
        <span class="label-xs">Salida 1-clic post-vivo (YouTube, Substack, Redes, Aprobalo)</span>
        <div>
          <span class="label-xs">Título YouTube (${pack.ytTitle.length}/100 car.)</span>
          <textarea class="field" rows="2" readonly>${esc(pack.ytTitle)}</textarea>
        </div>
        <div>
          <span class="label-xs">Descripción YouTube (capítulos + fuentes + créditos)</span>
          <textarea class="field" rows="5" readonly>${esc(pack.youtubeDesc)}</textarea>
          <button type="button" class="btn btn-sm" style="margin-top:4px;" data-copy-pack="yt">Copiar YouTube</button>
        </div>
        <div>
          <span class="label-xs">Instagram / TikTok (0 URLs crudas · Linter ${pack.lintIg.ok ? 'OK' : 'Avisos'})</span>
          <textarea class="field" rows="4" readonly>${esc(pack.igCopy)}</textarea>
          <button type="button" class="btn btn-sm" style="margin-top:4px;" data-copy-pack="ig">Copiar IG</button>
        </div>
        <div>
          <span class="label-xs">Entrega 48h al invitado (Nota al Margen)</span>
          <textarea class="field" rows="3" readonly>${esc(pack.guestDelivery48h)}</textarea>
          <button type="button" class="btn btn-sm" style="margin-top:4px;" data-copy-pack="guest48">Copiar entrega 48h</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--border);padding-top:10px;">
          <button type="button" class="btn btn-coral btn-sm" id="btnDownloadAprobalo">⬇ Descargar lote_aprobala_whimsy.json</button>
          <button type="button" class="btn btn-sand btn-sm" id="btnDownloadMarkers">⬇ Descargar marcadores.json (Cortes K + Capítulos)</button>
        </div>
      `;
    }
  }

  // ==========================================================
  // MODO 3: CABINA DE AIRE / AUTOCONTROL (WINAMP + DINESAT)
  // ==========================================================
  function renderCabina() {
    const prog = getActiveProgram();
    document.getElementById('cabinLicLabel').textContent = prog.modoComercial ? 'CON SPONSOR / RADIO' : 'SIN SPONSOR';
    document.getElementById('airDot').classList.toggle('is-air', recTimerRunning);

    const blkIdx = Math.max(0, Math.min(cabinBlockIdx, prog.bloques.length - 1));
    cabinBlockIdx = blkIdx;
    const curBlk = prog.bloques[blkIdx];
    const nextBlk = prog.bloques[blkIdx + 1];

    document.getElementById('airBlockTitle').textContent = curBlk ? curBlk.titulo : '—';
    const sdEl = document.getElementById('airBlockSoundDesign');
    if (sdEl) sdEl.textContent = curBlk?.disenoSonoro ? `🎛️ ${curBlk.disenoSonoro}` : '';
    document.getElementById('airNextLabel').textContent = nextBlk
      ? `EN AIRE ${String(blkIdx + 1).padStart(2, '0')} · SIGUIENTE: ${nextBlk.titulo.slice(0, 32)}`
      : `BLOQUE FINAL ${String(blkIdx + 1).padStart(2, '0')} · CIERRE OFICIAL`;

    const isLastBlk = blkIdx >= prog.bloques.length - 1;
    const nextBtn = document.getElementById('btnCabinNext');
    if (nextBtn) {
      nextBtn.textContent = isLastBlk ? '🎬 CIERRE OFICIAL (Espacio / E)' : 'SIGUIENTE + PLACA (Espacio) →';
      nextBtn.classList.toggle('btn-sand', isLastBlk);
      nextBtn.classList.toggle('btn-coral', !isLastBlk);
    }

    document.getElementById('prompterSteps').innerHTML = prog.bloques.map((b, i) => (
      `<button type="button" class="step-pill ${i === blkIdx ? 'active' : (i < blkIdx ? 'done' : '')}" data-jump-cabin="${i}">${String(i + 1).padStart(2, '0')} ${esc(b.titulo.slice(0, 18))}</button>`
    )).join('');

    const pt = document.getElementById('prompterText');
    pt.style.fontSize = `${prompterFontRem}rem`;
    pt.textContent = curBlk?.guion || '(Bloque sin texto)';
    const blkKey = `${prog.episodioId}:${blkIdx}`;
    if (blkKey !== lastRenderedCabinBlockKey) {
      lastRenderedCabinBlockKey = blkKey;
      const stageEl = document.querySelector('.prompter-stage');
      if (stageEl) stageEl.scrollTop = 0;
      pt.scrollTop = 0;
      const ctxEl = document.getElementById('cabinContextList');
      if (ctxEl) ctxEl.scrollTop = 0;
    }

    document.getElementById('clipCountLabel').textContent = String(clipMarkers.length);

    // 6 pistas curadas del episodio con distintivo Cortina / Top 3
    const six = AudioEngine.getEpisodeTracks();
    const curSnap = AudioEngine.getTelemetrySnapshot();
    const curMap = state.trackCuration || {};
    document.getElementById('deckTracks6').innerHTML = six.map(t => {
      const st = curMap[t.id] || 'rotacion';
      const pref = st === 'cortina' ? '📌 ' : (st === 'top3' ? '⭐ ' : '');
      return `<button type="button" class="track-slot-btn ${curSnap.trackId === t.id ? 'active' : ''}" data-play-track="${esc(t.id)}" title="${esc(t.title)}">${pref}${esc(t.title)}</button>`;
    }).join('');

    // Cartwall F1..F6
    const carts = Editorial.BARRIDA_SCRIPTS;
    const cartCfgMap = state.cartConfig || {};
    document.getElementById('cartwallGrid').innerHTML = carts.map(c => {
      const saved = curSnap.cartSummary?.[c.slot];
      const locked = c.slot === 'F6' && !prog.modoComercial;
      const isPlaying = curSnap.playingCart === c.slot;
      const cfg = cartCfgMap[c.slot] || {};
      const dispName = (cfg.customName || '').trim() || c.name;
      const vBadge = cfg.visualMode === 'bumper' ? ' 🎴' : (cfg.visualMode === 'media' && cfg.mediaUrl ? ' 🖼️' : '');
      return `<button type="button" class="cart-pad ${saved ? 'ready' : ''} ${isPlaying ? 'playing' : ''}" data-play-cart="${c.slot}" ${locked ? 'disabled' : ''} title="${esc(dispName)}">
        <span style="font-size:0.64rem;font-weight:800;color:${isPlaying ? 'var(--coral)' : 'var(--sand)'};">${c.slot}${vBadge}${saved ? ' · ' + saved.durationSec.toFixed(1) + 's' : ' (sin grabar)'}</span>
        <span style="font-size:0.68rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(dispName)}</span>
      </button>`;
    }).join('');

    document.querySelectorAll('.cam-mode-btn').forEach(btn => {
      btn.classList.toggle('btn-coral', btn.dataset.cam === activeCamMode);
      if (btn.dataset.cam === 'iphone-cam') {
        btn.textContent = iphoneCamConnected ? '🪟 2 · Ventana (iPhone ● Vivo)' : '🪟 2 · Ventana (iPhone)';
        btn.classList.toggle('btn-sage', iphoneCamConnected && activeCamMode !== 'iphone-cam');
      }
    });
    const stBtn = document.getElementById('btnStandbyBlack');
    if (stBtn) {
      const inStandby = activeCamMode === 'standby-black';
      stBtn.classList.toggle('btn-coral', inStandby);
      stBtn.textContent = inStandby ? '▶ Salir de gatera' : '⏸ En gatera';
    }
    const trSel = document.getElementById('cabinTransitionSelect');
    if (trSel) trSel.value = state.transitionStyle || 'fade';
    const lSel = document.getElementById('cabinBgLoopSelect');
    if (lSel && currentBgLoop) lSel.value = currentBgLoop;
    const wSel = document.getElementById('cabinWorldCamSelect');
    if (wSel && currentWorldCamId) wSel.value = currentWorldCamId;

    renderCabinContextColumn();
    scaleIframeInside(document.getElementById('cabinMonitorWrap'));
  }

  function renderCabinContextColumn() {
    const prog = getActiveProgram();
    const curBlk = prog.bloques[cabinBlockIdx];
    const el = document.getElementById('cabinContextList');
    if (!el) return;

    const chosenCntEl = document.getElementById('cabChosenCnt');
    if (chosenCntEl) chosenCntEl.textContent = String((state.chosenMedia || []).length);

    document.querySelectorAll('[data-cab-tab]').forEach(t => {
      t.classList.toggle('active', t.dataset.cabTab === cabinTab);
    });

    const centerBannerHtml = currentCenterMedia ? `
      <div class="cabin-panel" style="padding:6px 8px;border-color:var(--coral);background:rgba(204,123,103,0.12);flex-direction:row;align-items:center;justify-content:space-between;gap:6px;">
        <div style="min-width:0;flex:1;">
          <div style="font-size:0.6rem;font-weight:800;color:var(--coral);">📺 EN EL CENTRO AHORA</div>
          <div style="font-size:0.68rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(currentCenterMedia.name || 'Media en centro')}</div>
        </div>
        <button type="button" class="btn btn-sm" id="btnClearCenterMedia" title="Volver el centro al loop de ventana/cámara">✕ Sacar</button>
      </div>` : '';

    const renderMediaCard = (m, mi, srcType) => {
      const rm = RIGHTS_META[m.rights] || RIGHTS_META.read_only;
      const isAir = (currentRightMedia?.url === m.url) || (currentCenterMedia?.url === m.url);
      const directOk = isPlayableDirectMedia(m);
      const thumbHtml = !directOk
        ? `<div style="height:74px;display:flex;align-items:center;justify-content:center;text-align:center;padding:8px;background:var(--bg);color:var(--muted);font-size:0.66rem;font-weight:700;">🔗 Enlace externo<br>(no es video reproducible en OBS)</div>`
        : (m.kind === 'video'
          ? `<video src="${esc(m.url)}" muted loop playsinline preload="metadata"></video>`
          : `<img src="${esc(m.url)}" alt="">`);
      const removeChosenBtn = srcType === 'chosen'
        ? `<button type="button" class="btn btn-sm" style="padding:2px 6px;" data-cab-remove-chosen="${mi}" title="Quitar de Elegidas">✕ Quitar</button>`
        : '';
      return `<div class="ctx-media-card ${isAir ? 'on-air' : ''}">
        ${thumbHtml}
        <div style="padding:6px 7px;display:flex;flex-direction:column;gap:4px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
            <span class="r-badge ${rm.cls}">${rm.short}</span>
            ${removeChosenBtn || `<span style="font-size:0.64rem;color:var(--muted);">${m.noDerivatives ? 'Sin recorte' : ''}</span>`}
          </div>
          <div style="font-size:0.69rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(m.name)}</div>
          ${m.cue ? `<div style="font-size:0.66rem;color:var(--sand);line-height:1.25;">💬 ${esc(m.cue)}</div>` : ''}
          ${!directOk
            ? `<div style="font-size:0.64rem;color:var(--muted);">No se puede proyectar directo en OBS.</div>`
            : (!rm.canAir
              ? `<button type="button" class="btn btn-sm btn-sand" data-cab-unlock="${esc(srcType)}:${mi}">🟡 Habilitar cita c/crédito (para aire)</button>`
              : `<div style="display:flex;gap:4px;">
                  <button type="button" class="btn btn-sm btn-coral" style="flex:1;" data-air-media="${esc(srcType)}:${mi}:center">🎯 Al centro</button>
                  <button type="button" class="btn btn-sm" data-air-media="${esc(srcType)}:${mi}:right">Ala der.</button>
                  <button type="button" class="btn btn-sm" data-air-media="${esc(srcType)}:${mi}:cine">Cine</button>
                </div>`)}
        </div>
      </div>`;
    };

    if (cabinTab === 'block') {
      const media = curBlk?.medios || [];
      if (!media.length) {
        el.innerHTML = centerBannerHtml + `<div class="muted-note" style="padding:10px;display:flex;flex-direction:column;gap:8px;">
          <span>Este bloque todavía no tiene fotos pegadas.</span>
          ${(state.chosenMedia || []).length ? `<button type="button" class="btn btn-sm btn-coral" data-cab-tab-jump="chosen">🖼️ Abrir mis ${(state.chosenMedia || []).length} fotos elegidas →</button>` : ''}
        </div>`;
        return;
      }
      el.innerHTML = centerBannerHtml + media.map((m, mi) => renderMediaCard(m, mi, 'block')).join('');
    } else if (cabinTab === 'chosen') {
      const chosen = state.chosenMedia || [];
      if (!chosen.length) {
        el.innerHTML = centerBannerHtml + '<div class="muted-note" style="padding:10px;">Todavía no elegiste fotos desde Pre-Pro (tocá <strong>+ Elegir</strong> sobre cualquier foto).</div>';
        return;
      }
      el.innerHTML = centerBannerHtml + chosen.map((m, mi) => renderMediaCard(m, mi, 'chosen')).join('');
    } else {
      el.innerHTML = centerBannerHtml + (state.gateras.length
        ? state.gateras.map((g, gi) => (
          `<div class="cabin-panel">
            <div style="font-size:0.74rem;font-weight:800;">${esc(g.title)}</div>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
              <span class="muted-note">${esc(g.sourceName)}</span>
              ${g.targetDate ? `<span class="r-badge r-permission tabular">${esc(formatTargetDateBadge(g.targetDate))}</span>` : ''}
            </div>
            <button type="button" class="btn btn-sand btn-sm" data-launch-gatera="${gi}">🚀 Mandar al aire ahora</button>
          </div>`
        )).join('')
        : '<div class="muted-note" style="padding:10px;">No tenés notas cargadas en Gateras (Plan B).</div>');
    }
  }

  function handleAudioTelemetry(snap) {
    const cd = document.getElementById('deckCountdown');
    if (cd) {
      cd.textContent = `-${Editorial.formatMMSS(snap.remaining)}`;
      cd.classList.toggle('warn', !!snap.warn15s);
    }
    const tEl = document.getElementById('deckTrackTitle');
    const cEl = document.getElementById('deckTrackCredit');
    if (tEl) tEl.textContent = snap.trackTitle;
    if (cEl) cEl.textContent = snap.trackCredit;

    const playBtn = document.getElementById('btnDeckPlay');
    if (playBtn) {
      playBtn.classList.toggle('btn-sage', !!snap.isPlaying);
      playBtn.classList.toggle('btn-coral', !snap.isPlaying);
      playBtn.textContent = snap.isPlaying ? '⏸ Sonando' : '▶ Play';
    }
    const duckBtn = document.getElementById('btnDeckDuck');
    if (duckBtn) {
      duckBtn.classList.toggle('btn-coral', snap.isDucked);
      duckBtn.textContent = snap.isDucked ? '🎙️ En cortina 12% (D)' : '🎙️ Cortina 12% (D)';
    }
    const loopBtn = document.getElementById('btnDeckLoop');
    if (loopBtn) loopBtn.classList.toggle('btn-sage', snap.isLooping);

    const gTimer = document.getElementById('guestTimerLabel');
    if (gTimer) {
      gTimer.textContent = snap.guestPlaying ? `(-${Editorial.formatMMSS(snap.guestRemaining)})` : '';
    }
    const bar = document.getElementById('setupMicBar');
    if (bar) {
      bar.style.width = `${Math.round((snap.micLevel || 0) * 100)}%`;
    }

    if (snap.guestPlaying) {
      if (busV10) busV10.postMessage({ type: 'OBS_GUEST_LEVEL', level: snap.guestLevel });
      const nowMs = Date.now();
      if (nowMs - lastGuestWaveAt > 80) {
        lastGuestWaveAt = nowMs;
        sendToObsPeer({ type: 'OBS_GUEST_LEVEL', level: snap.guestLevel });
      }
    }
  }

  // ==========================================================
  // SINCRONIZACIÓN A OBS-SALIDA V2
  // ==========================================================
  function previewMediaItem(m, blk) {
    if (!m) return;
    if (!RIGHTS_META[m.rights]?.canAir) {
      toast('🔴 Esta foto es solo lectura (prensa): marcá cita o usá archivo propio/permiso para proyectarla');
      return;
    }
    if (m.target === 'center') {
      currentCenterMedia = m;
      activeCamMode = 'loop';
    } else if (m.target === 'cine-16x9') {
      currentCenterMedia = m;
      activeCamMode = 'cine-16x9';
    } else {
      currentRightMedia = m;
      activeCamMode = 'loop';
    }
    if (inspTab !== 'preview') {
      inspTab = 'preview';
      renderInspector(true);
    } else {
      requestAnimationFrame(() => scaleIframeInside(document.getElementById('inspPreviewWrap')));
    }
    const prog = getActiveProgram();
    pushToObs({
      headline: blk?.titulo || m.name,
      kicker: `${(prog.palabraRectora || 'WHIMSY').toUpperCase()} · BLOQUE`,
      fact: (m.cue || '').trim() || m.name,
      heroNumber: blk?.cifraMonumental || '—'
    });
    const zoneLabel = m.target === 'center' ? 'Centro 9:16' : (m.target === 'cine-16x9' ? 'Pantalla completa' : 'Ala derecha');
    toast(`📺 En monitor (${zoneLabel})`);
  }

  const DEFAULT_RIGHT_MEDIA = {
    id: 'default-right-pde',
    url: 'evidencias/pde_muralla_horizonte_propia.jpg',
    kind: 'image',
    name: 'Muralla y horizonte (PDE)',
    target: 'right',
    rights: 'own_cc0',
    credit: 'Grabación propia Punta del Este',
    noDerivatives: false
  };

  function isPlayableDirectMedia(m) {
    return !!(m && m.url && !m.isEmbed && !/youtube\.com|youtu\.be|vimeo\.com/i.test(m.url));
  }

  function pushToObsFromBlock(blk) {
    const prog = getActiveProgram();
    const b = blk || prog.bloques[cabinBlockIdx] || prog.bloques[0];
    if (!b) return;
    const airMedias = (b.medios || []).filter(m => RIGHTS_META[m.rights]?.canAir);
    const playable = airMedias.filter(isPlayableDirectMedia);
    const centerMed = playable.find(m => m.target === 'center' || m.target === 'cine-16x9') || null;
    const rightMed = playable.find(m => (!m.target || m.target === 'right') && m.url !== centerMed?.url) || null;

    if (centerMed) {
      currentCenterMedia = centerMed;
      if (centerMed.target === 'cine-16x9') {
        activeCamMode = 'cine-16x9';
      } else {
        activeCamMode = (activeCamMode === 'obs-alpha' || activeCamMode === 'split') ? 'split' : 'loop';
      }
    } else {
      currentCenterMedia = null;
      if (b.tipo === 'ventana_interludio') {
        activeCamMode = 'loop';
      } else if (activeCamMode === 'obs-alpha' || activeCamMode === 'split') {
        activeCamMode = 'obs-alpha';
      }
    }
    currentRightMedia = rightMed || DEFAULT_RIGHT_MEDIA;

    const activeMed = centerMed || rightMed || airMedias[0];
    const placaMode = b.placa?.mode || '';
    activeBumper = placaMode === 'bumper';
    pushToObs({
      headline: b.titulo,
      kicker: b.placa?.kicker || `${(prog.palabraRectora || 'WHIMSY').toUpperCase()} · BLOQUE`,
      fact: b.placa?.subtitle || (activeMed?.cue || '').trim() || trimWordSafe((b.guion || '').split('\n')[0], 108),
      heroNumber: b.cifraMonumental || '—'
    });
  }

  function getAllSelectableMedia(sourceNoteItem = null, extraBlk = null) {
    const seen = new Set();
    const out = [];
    const pushM = (m, grp) => {
      if (!m || !m.url || seen.has(m.url)) return;
      seen.add(m.url);
      out.push({ ...m, _group: grp });
    };
    if (sourceNoteItem) {
      const trCaps = sourceNoteItem._trCaptions || {};
      for (const m of getItemMediaList(sourceNoteItem)) {
        const cap = (readerLangView !== 'orig' && trCaps[m.url]) ? trCaps[m.url] : m.name;
        pushM({ ...m, name: cap }, 'Nota actual');
      }
    }
    if (extraBlk && Array.isArray(extraBlk.medios)) {
      for (const m of extraBlk.medios) pushM(m, 'Bloque');
    }
    for (const m of state.chosenMedia || []) pushM(m, 'Elegidas');
    for (const v of vaultMediaList || []) {
      if (v.kind === 'image' || v.kind === 'video') {
        pushM({ id: v.id, url: v.url, vaultId: v.isVault ? v.id : '', kind: v.kind, name: v.name, rights: v.rights || 'own_cc0', credit: v.credit || 'Archivo propio' }, 'Mi Mediateca');
      }
    }
    return out;
  }

  function updatePlacaMediaPreviewUI() {
    const sel = document.getElementById('placaMediaSelect');
    const prev = document.getElementById('placaMediaPreview');
    const unlockBtn = document.getElementById('btnPlacaUnlockMedia');
    if (!sel || !prev) return;
    const url = sel.value;
    const found = placaModalCtx?.mediaPool?.find(m => m.url === url) || null;
    if (!found) {
      prev.innerHTML = '<span class="muted-note">Sin foto específica (sale el logo con placa limpia o tu ventana al mar).</span>';
      if (unlockBtn) unlockBtn.style.display = 'none';
      return;
    }
    const rm = RIGHTS_META[found.rights] || RIGHTS_META.read_only;
    if (unlockBtn) unlockBtn.style.display = rm.canAir ? 'none' : 'inline-flex';
    prev.innerHTML = `<div style="display:flex;align-items:center;gap:8px;padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg);">
      ${found.kind === 'video'
        ? `<video src="${esc(found.url)}" muted style="width:52px;height:38px;object-fit:cover;border-radius:4px;"></video>`
        : `<img src="${esc(found.url)}" alt="" style="width:52px;height:38px;object-fit:cover;border-radius:4px;">`}
      <div style="min-width:0;flex:1;">
        <div style="font-size:0.7rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(found.name)}</div>
        <span class="r-badge ${rm.cls}">${rm.short}</span>
      </div>
    </div>`;
  }

  function openPlacaModal({ sourceNoteItem = null, editBlockId = null } = {}) {
    const prog = getActiveProgram();
    const editIdx = editBlockId ? prog.bloques.findIndex(b => b.id === editBlockId) : -1;
    const editBlk = editIdx >= 0 ? prog.bloques[editIdx] : null;
    const mediaPool = getAllSelectableMedia(sourceNoteItem, editBlk);
    placaModalCtx = { sourceNoteItem, editBlockId, mediaPool };

    const heading = document.getElementById('placaModalHeading');
    if (heading) heading.textContent = editBlk ? `🎴 Editar Placa · Bloque #${String(editIdx + 1).padStart(2, '0')}` : '🎴 Armar Placa y Bloque para el Aire';

    const ordSel = document.getElementById('placaOrderSelect');
    const orderOpts = [];
    if (editBlk) {
      orderOpts.push(`<option value="keep">Dejar en Bloque #${String(editIdx + 1).padStart(2, '0')}</option>`);
    }
    prog.bloques.forEach((b, i) => {
      orderOpts.push(`<option value="at:${i}">Poner antes del #${String(i + 1).padStart(2, '0')} (${esc(b.titulo.slice(0, 26))})</option>`);
    });
    orderOpts.push(`<option value="end">Agregar al final (#${String(prog.bloques.length + 1).padStart(2, '0')})</option>`);
    ordSel.innerHTML = orderOpts.join('');
    ordSel.value = editBlk ? 'keep' : 'end';

    const medSel = document.getElementById('placaMediaSelect');
    medSel.innerHTML = `<option value="">Sin foto (solo placa limpia / ventana)</option>` +
      mediaPool.map(m => {
        const rm = RIGHTS_META[m.rights] || RIGHTS_META.read_only;
        return `<option value="${esc(m.url)}">[${esc(m._group)} · ${rm.short}] ${esc(String(m.name || '').slice(0, 58))}</option>`;
      }).join('');

    if (editBlk) {
      const m0 = editBlk.medios?.[0];
      document.getElementById('placaModeSelect').value = editBlk.placa?.mode || (m0?.target === 'cine-16x9' ? 'cine-16x9' : (m0?.target === 'right' ? 'right' : 'center'));
      document.getElementById('placaKickerInput').value = editBlk.placa?.kicker || `${(prog.palabraRectora || 'WHIMSY').toUpperCase()} · BLOQUE`;
      document.getElementById('placaTitleInput').value = editBlk.titulo || '';
      document.getElementById('placaSubInput').value = editBlk.placa?.subtitle || m0?.cue || '';
      document.getElementById('placaHeroInput').value = editBlk.cifraMonumental || prog.palabraRectora || '';
      document.getElementById('placaCueInput').value = editBlk.guion || '';
      medSel.value = m0?.url || '';
    } else if (sourceNoteItem) {
      const trTitle = (readerLangView !== 'orig' && sourceNoteItem._trTitleEs) ? sourceNoteItem._trTitleEs : sourceNoteItem.title;
      const trSum = (readerLangView !== 'orig' && sourceNoteItem._trSummaryEs) ? sourceNoteItem._trSummaryEs : cleanPromoText(sourceNoteItem.summary || '');
      const ideaTxt = ((state.itemNotes || {})[sourceNoteItem.id] || '').trim();
      const primaryLens = (sourceNoteItem.lenses || [])[0] || 'Cultura';
      document.getElementById('placaModeSelect').value = mediaPool.length ? 'center' : 'bumper';
      document.getElementById('placaKickerInput').value = `LENTE ${primaryLens.toUpperCase()} · ${String(sourceNoteItem.feedName || '').toUpperCase()}`;
      document.getElementById('placaTitleInput').value = trTitle || '';
      document.getElementById('placaSubInput').value = `${sourceNoteItem.feedName || ''}${sourceNoteItem.factTime?.label ? ' · ' + sourceNoteItem.factTime.label : ''}`;
      document.getElementById('placaHeroInput').value = sourceNoteItem.suggestedWord || prog.palabraRectora || '';
      document.getElementById('placaCueInput').value = ideaTxt ? `${ideaTxt}\n\n${trSum}` : trSum;
      const firstCanAir = mediaPool.find(m => RIGHTS_META[m.rights]?.canAir) || mediaPool[0];
      medSel.value = firstCanAir?.url || '';
    } else {
      document.getElementById('placaModeSelect').value = 'bumper';
      document.getElementById('placaKickerInput').value = `WHIMSY POV · ${(prog.palabraRectora || 'SEPARADOR').toUpperCase()}`;
      document.getElementById('placaTitleInput').value = '';
      document.getElementById('placaSubInput').value = '';
      document.getElementById('placaHeroInput').value = prog.palabraRectora || '';
      document.getElementById('placaCueInput').value = '';
      medSel.value = '';
    }

    updatePlacaMediaPreviewUI();
    document.getElementById('placaModal').classList.add('open');
  }

  function triggerDinesatCart(slot) {
    AudioEngine.playCart(slot);
    const cfg = (state.cartConfig || {})[slot];
    if (!cfg || !cfg.visualMode || cfg.visualMode === 'audio') return;

    const snap = AudioEngine.getTelemetrySnapshot();
    const base = Editorial.BARRIDA_SCRIPTS.find(x => x.slot === slot);
    const durMs = Math.max(2500, ((snap.cartSummary?.[slot]?.durationSec || base?.estSec || 4) + 0.7) * 1000);
    if (cartVisualTimer) clearTimeout(cartVisualTimer);

    if (cfg.visualMode === 'bumper') {
      activeBumper = true;
      pushToObs({
        bumper: {
          active: true,
          slot,
          kicker: `WHIMSY POV · ${slot}`,
          title: (cfg.visualTitle || cfg.customName || base?.name || 'Whimsy POV').trim(),
          sub: (cfg.visualSub || '').trim()
        }
      });
      cartVisualTimer = setTimeout(() => {
        activeBumper = false;
        pushToObs();
        if (currentMode === 'cabina') renderCabina();
      }, durMs);
    } else if (cfg.visualMode === 'media' && cfg.mediaUrl) {
      const pool = getAllSelectableMedia(null, null);
      const found = pool.find(m => m.url === cfg.mediaUrl);
      if (found && RIGHTS_META[found.rights]?.canAir) {
        currentCenterMedia = found;
        activeCamMode = (activeCamMode === 'obs-alpha' || activeCamMode === 'split') ? 'split' : 'loop';
        pushToObs({ headline: (cfg.visualTitle || cfg.customName || found.name || '').trim() });
        if (currentMode === 'cabina') renderCabina();
      }
    }
  }

  function pushToObs(overrides = {}) {
    const prog = getActiveProgram();
    const b = prog.bloques[cabinBlockIdx] || prog.bloques[0];
    const snap = AudioEngine.getTelemetrySnapshot();
    const comingUp = prog.bloques.slice(cabinBlockIdx, cabinBlockIdx + 4).map(x => x.titulo);

    const payload = {
      ts: Date.now(),
      palabraRectora: prog.palabraRectora || 'WHIMSY',
      heroNumber: overrides.heroNumber ?? b?.cifraMonumental ?? '0,5 cm',
      kicker: overrides.kicker ?? `${prog.palabraRectora || 'WHIMSY'} · EN AIRE`,
      headline: overrides.headline ?? b?.titulo ?? prog.tituloYoutube,
      fact: overrides.fact ?? trimWordSafe((b?.guion || '').split('\n')[0], 108),
      blockMeta: 'WHIMSY POV · LA MINUTA W',
      comingUp,
      licenseMode: prog.modoComercial ? 'commercial' : 'pilot',
      mecenasNombre: prog.modoComercial ? (prog.mecenasNombre || '') : '',
      musicCredit: snap.trackTitle !== 'Sin música cargada'
        ? (prog.modoComercial ? (snap.trackLicense === 'commercial_owned' ? snap.trackCredit : '') : (snap.trackCredit || ''))
        : '',
      bpm: snap.trackTitle !== 'Sin música cargada' ? '102' : '',
      camMode: activeCamMode,
      iphoneConnected: iphoneCamConnected,
      transitionStyle: state.transitionStyle || 'fade',
      bgLoopSrc: currentBgLoop,
      worldLive: activeCamMode === 'world-live' ? (WORLD_LIVE_CAMS[currentWorldCamId] || WORLD_LIVE_CAMS['usgs-v1']) : null,
      centerMedia: currentCenterMedia,
      rightMedia: currentRightMedia,
      notaCard: currentGuestCard,
      bumper: activeBumper ? {
        active: true,
        slot: 'SEPARADOR',
        kicker: b?.placa?.kicker || 'WHIMSY POV · SEPARADOR',
        title: b?.titulo || 'Whimsy POV',
        subtitle: b?.placa?.subtitle || prog.palabraRectora
      } : { active: false },
      ...overrides
    };

    lastObsPayload = payload;
    try {
      localStorage.setItem(LIVE_KEY, JSON.stringify(payload));
      if (busV10) busV10.postMessage({ type: 'OBS_STATE', payload });
    } catch {}
    sendToObsPeer({ type: 'OBS_STATE', payload });
  }

  function scaleIframeInside(wrap) {
    if (!wrap) return;
    const ifr = wrap.querySelector('iframe');
    if (!ifr || !wrap.clientWidth) return;
    const s = wrap.clientWidth / 1920;
    ifr.style.transform = `scale(${s})`;
  }

  function setupMonitorResizeObservers() {
    if (!('ResizeObserver' in window)) return;
    const ro = new ResizeObserver(entries => {
      for (const e of entries) scaleIframeInside(e.target);
    });
    const m1 = document.getElementById('cabinMonitorWrap');
    if (m1) ro.observe(m1);
  }

  function syncLicenseSwitchUI() {
    const prog = getActiveProgram();
    const pBtn = document.getElementById('btnLicensePilot');
    const cBtn = document.getElementById('btnLicenseCommercial');
    pBtn.className = prog.modoComercial ? '' : 'active-pilot';
    cBtn.className = prog.modoComercial ? 'active-commercial' : '';
  }

  function switchMode(mode) {
    currentMode = mode;
    document.querySelectorAll('.mode-tab').forEach(t => t.classList.toggle('active', t.dataset.mode === mode));
    document.getElementById('viewRadar').classList.toggle('active', mode === 'radar');
    document.getElementById('viewMesa').classList.toggle('active', mode === 'mesa');
    document.getElementById('viewCabina').classList.toggle('active', mode === 'cabina');

    if (mode === 'mesa') renderMesa();
    if (mode === 'cabina') {
      const prog = getActiveProgram();
      AudioEngine.setEpisodeTracks(prog.episodeTrackIds);
      renderCabina();
      pushToObsFromBlock(prog.bloques[cabinBlockIdx]);
    }
  }

  // ==========================================================
  // ACCIONES DE AIRE Y ATAJOS DE TECLADO
  // ==========================================================
  function syncRecTimerUI() {
    const btn = document.getElementById('btnToggleRecTimer');
    if (!btn) return;
    btn.textContent = `⏱ ${Editorial.formatMMSS(recSeconds)}`;
    btn.classList.toggle('btn-coral', recTimerRunning);
    document.getElementById('airDot')?.classList.toggle('is-air', recTimerRunning);
  }

  function startRecTimer() {
    if (recTimerRunning) return;
    recTimerRunning = true;
    clearInterval(recInterval);
    recInterval = setInterval(() => {
      recSeconds++;
      syncRecTimerUI();
    }, 1000);
    syncRecTimerUI();
  }

  function stopRecTimer() {
    recTimerRunning = false;
    clearInterval(recInterval);
    syncRecTimerUI();
  }

  function stepCabinBlock(delta) {
    if (openingPlayback) stopOpeningAir(false);
    clearOutroPlayback();
    const prog = getActiveProgram();
    if (delta > 0 && cabinBlockIdx >= prog.bloques.length - 1) {
      toggleOutroAir();
      return;
    }
    const nextIdx = Math.max(0, Math.min(prog.bloques.length - 1, cabinBlockIdx + delta));
    cabinBlockIdx = nextIdx;
    cabinTab = 'block';
    const blk = prog.bloques[nextIdx];
    chaptersRecorded.push({ sec: recSeconds, title: blk.titulo });

    if (blk.tipo === 'ventana_interludio') {
      AudioEngine.toggleDuck(false);
    } else {
      AudioEngine.toggleDuck(true);
    }
    if (blk.pistaId && AudioEngine.getTelemetrySnapshot().trackId !== blk.pistaId) {
      AudioEngine.playTrackById(blk.pistaId, 3.0);
    }
    if (blk.barridaSlot && AudioEngine.getTelemetrySnapshot().cartSummary?.[blk.barridaSlot]) {
      triggerDinesatCart(blk.barridaSlot);
    }
    renderCabina();
    pushToObsFromBlock(blk);
  }

  function toggleOutroAir() {
    if (openingPlayback) stopOpeningAir(false);
    clearOutroPlayback();
    activeCamMode = 'outro-16x9';
    activeBumper = false;
    currentGuestCard = null;
    AudioEngine.fadeStop(5.0);
    let rem = 6;
    const btn = document.getElementById('btnPlayOutroAir');
    if (btn) {
      btn.classList.add('active');
      btn.textContent = `⏹ Cierre (${rem}s)`;
    }
    outroIntervalId = setInterval(() => {
      rem -= 1;
      if (btn && outroTimer) {
        btn.textContent = rem > 0 ? `⏹ Cierre (${rem}s)` : '⏹ Cerrando...';
      }
    }, 1000);
    renderCabina();
    pushToObs();
    toast('🎬 Cierre oficial en pantalla · Fundido suave a negro en 6,5s');
    outroTimer = setTimeout(() => {
      clearOutroPlayback();
      activeCamMode = 'standby-black';
      stopRecTimer();
      renderCabina();
      pushToObs();
      toast('✓ Cierre terminado · Ya podés frenar la grabación en OBS');
    }, 6500);
  }

  function stopOpeningAir(restore = true) {
    clearOutroPlayback();
    const cur = openingPlayback;
    openingPlayback = null;
    if (cur) {
      if (cur.intervalId) clearInterval(cur.intervalId);
      if (cur.fadeIntervalId) clearInterval(cur.fadeIntervalId);
      if (cur.safetyTimer) clearTimeout(cur.safetyTimer);
      if (cur.waitObsTimer) clearTimeout(cur.waitObsTimer);
      if (cur.audioEl) {
        try { cur.audioEl.pause(); cur.audioEl.removeAttribute('src'); } catch {}
      }
      if (restore) {
        activeCamMode = cur.prevCamMode || 'loop';
        currentCenterMedia = cur.prevCenterMedia || null;
      }
    }
    const btnOpen = document.getElementById('btnPlayOpeningAir');
    if (btnOpen) {
      btnOpen.textContent = '🎬 Apertura (12s)';
      btnOpen.classList.remove('active');
    }
    const btnLand = document.getElementById('btnPlayLandsatAir');
    if (btnLand) {
      btnLand.textContent = '🛰️ Landsat (8.5s)';
      btnLand.classList.remove('active');
    }
    if (restore) {
      renderCabina();
      pushToObs();
    }
  }

  function playFullscreenBumper(cfg) {
    if (openingPlayback && openingPlayback.id === cfg.id) {
      stopOpeningAir(true);
      toast(`⏹ ${cfg.shortLabel} detenida`);
      return;
    }
    const wasOther = !!openingPlayback;
    if (wasOther) stopOpeningAir(false);
    const prevTrackId = AudioEngine.getTelemetrySnapshot().trackId;
    const wasStandby = (activeCamMode === 'standby-black');
    const prevCamMode = wasStandby ? 'loop' : activeCamMode;
    const prevCenterMedia = currentCenterMedia;
    try { AudioEngine.fadeStop(0.25); } catch {}
    activeCamMode = 'cine-16x9';
    activeBumper = false;
    currentCenterMedia = {
      id: cfg.mediaId,
      kind: 'video',
      url: cfg.url,
      name: cfg.name,
      rights: 'own_cc0',
      credit: cfg.credit,
      noDerivatives: true,
      loop: false,
      restartToken: Date.now()
    };

    const OPENING_VOL = 0.42;
    const audioEl = new Audio(cfg.url);
    audioEl.muted = false;
    audioEl.volume = OPENING_VOL;
    audioEl.preload = 'auto';

    let remaining = cfg.durationSec;
    const btn = document.getElementById(cfg.btnId);
    if (btn) {
      btn.classList.add('active');
      btn.textContent = `⏹ ${cfg.shortLabel} (${remaining}s)`;
    }

    const intervalId = setInterval(() => {
      remaining -= 1;
      if (btn && openingPlayback && openingPlayback.id === cfg.id) {
        btn.textContent = remaining > 0 ? `⏹ ${cfg.shortLabel} (${remaining}s)` : '⏹ Volviendo...';
      }
    }, 1000);

    const fadeIntervalId = setInterval(() => {
      if (!openingPlayback || openingPlayback.id !== cfg.id || !audioEl) return;
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 2) {
        const rem = audioEl.duration - audioEl.currentTime;
        if (rem >= 0 && rem <= cfg.fadeTailSec) {
          audioEl.volume = Math.max(0, Math.min(OPENING_VOL, OPENING_VOL * (rem / cfg.fadeTailSec)));
        }
      }
    }, 60);

    let obsEndedFlag = false;
    let audioEndedFlag = false;

    const finish = () => {
      if (!openingPlayback || openingPlayback.id !== cfg.id) return;
      stopOpeningAir(false);
      const prog = getActiveProgram();
      const epTracks = AudioEngine.getEpisodeTracks();
      const firstTrackId = epTracks[0]?.id || prog.bloques[1]?.pistaId || prog.bloques[0]?.pistaId;
      if (cfg.id === 'landsat' && !wasStandby) {
        activeCamMode = prevCamMode || 'loop';
        currentCenterMedia = prevCenterMedia;
        const resumeTrackId = prevTrackId || prog.bloques[cabinBlockIdx]?.pistaId || firstTrackId;
        AudioEngine.toggleLoop(true);
        AudioEngine.toggleDuck(true);
        if (resumeTrackId) {
          AudioEngine.playTrackById(resumeTrackId, 1.4).then(() => {
            renderCabina();
            pushToObs();
          }).catch(() => {});
        }
        renderCabina();
        pushToObs();
        toast('✓ Barrida Landsat terminada · Volviste al bloque con cortina al 12%');
        return;
      }
      activeCamMode = 'loop';
      currentCenterMedia = null;
      if (!currentRightMedia || !isPlayableDirectMedia(currentRightMedia)) {
        const b0 = prog.bloques[cabinBlockIdx];
        const bPlayable = (b0?.medios || []).filter(m => RIGHTS_META[m.rights]?.canAir && isPlayableDirectMedia(m));
        currentRightMedia = bPlayable[0] || DEFAULT_RIGHT_MEDIA;
      }
      AudioEngine.toggleLoop(true);
      AudioEngine.toggleDuck(true);
      if (firstTrackId) {
        AudioEngine.playTrackById(firstTrackId, 1.8).then(() => {
          renderCabina();
          pushToObs();
        }).catch(() => {});
      }
      if (!recTimerRunning) startRecTimer();
      renderCabina();
      pushToObs();
      toast('✓ Apertura terminada · Estás al aire con tu fondo vivo y cortina al 12%');
    };

    const onObsEnded = () => {
      obsEndedFlag = true;
      if (audioEndedFlag) finish();
      else setTimeout(finish, 180);
    };

    const onAudioEnded = () => {
      audioEndedFlag = true;
      if (!obsConnected || obsEndedFlag) {
        setTimeout(finish, obsConnected ? 180 : 350);
        return;
      }
      if (openingPlayback && openingPlayback.id === cfg.id) {
        clearTimeout(openingPlayback.waitObsTimer);
        openingPlayback.waitObsTimer = setTimeout(finish, 2200);
      }
    };

    const safetyTimer = setTimeout(finish, cfg.safetyMs);
    audioEl.onended = onAudioEnded;

    openingPlayback = { id: cfg.id, audioEl, intervalId, fadeIntervalId, safetyTimer, waitObsTimer: null, onObsEnded, prevCamMode, prevCenterMedia };
    audioEl.play().catch(() => {});

    renderCabina();
    pushToObs({
      headline: cfg.headline,
      kicker: cfg.kicker,
      fact: cfg.fact,
      musicCredit: cfg.credit,
      bpm: cfg.bpm
    });
    toast(`🎬 ${cfg.shortLabel} al aire (${cfg.durationSec}s)`);
  }

  function toggleOpeningAir() {
    playFullscreenBumper({
      id: 'opening',
      btnId: 'btnPlayOpeningAir',
      shortLabel: 'Apertura',
      url: 'loops/apertura_whimsy_contraste_16x9.mp4',
      durationSec: 12,
      fadeTailSec: 1.2,
      safetyMs: 14800,
      mediaId: 'seed-apertura-whimsy-12s',
      name: 'Apertura Whimsy · Contraste (12s)',
      credit: 'Apertura Whimsy POV · Music: hollywood provided by mobygratis',
      headline: 'Apertura · Whimsy POV',
      kicker: 'WHIMSY POV · APERTURA',
      fact: 'Contraste Whimsy · Punta del Este',
      bpm: '120'
    });
  }

  function toggleLandsatAir() {
    playFullscreenBumper({
      id: 'landsat',
      btnId: 'btnPlayLandsatAir',
      shortLabel: 'Landsat',
      url: 'loops/barrida_whimsy_landsat_16x9.mp4',
      durationSec: 9,
      fadeTailSec: 0.35,
      safetyMs: 10800,
      mediaId: 'seed-barrida-landsat-85s',
      name: 'Barrida NASA Landsat · 3-2-1 + WHIMSY (8.5s)',
      credit: 'Imagery: NASA/USGS Landsat · Music: out stands provided by mobygratis',
      headline: 'Whimsy POV · Tierra desde Landsat',
      kicker: 'WHIMSY POV · LANDSAT',
      fact: '3 · 2 · 1 · W H I M S Y · NASA Earth Observatory',
      bpm: '118'
    });
  }

  function triggerNotaAlMargen() {
    const prog = getActiveProgram();
    const blk = prog.bloques[cabinBlockIdx] || prog.bloques.find(b => b.tipo === 'nota_al_margen');
    const ng = blk?.notaAlMargen;
    if (!ng) {
      toast('Este bloque no tiene configurada una Nota al Margen.');
      return;
    }
    if (!ng.permisoOk) {
      toast('🔴 BLOQUEO LEGAL: Confirmá primero «Sí, autorizo» en Modo 2 (Mesa de Producción).');
      return;
    }
    if (!ng.audioVaultId) {
      toast('Cargá primero el audio (.ogg / .m4a) del invitado en Modo 2.');
      return;
    }
    Vault.getMediaBlobUrl(ng.audioVaultId).then(url => {
      if (!url) return toast('No se encontró el archivo de audio.');
      activeCamMode = 'nota';
      currentGuestCard = { active: true, nombre: ng.nombre, oficio: ng.oficio, ciudad: ng.ciudad, handle: ng.handle, level: 0.2 };
      pushToObs();
      AudioEngine.runNotaAlMargenMacro(url, ng.nombre, (phase) => {
        if (phase === 'ariana_ready' || phase === 'idle') {
          currentGuestCard = null;
          if (activeCamMode === 'nota') activeCamMode = 'loop';
          pushToObs();
        }
      });
    });
  }

  function setCamMode(mode) {
    if (!mode) return;
    if (openingPlayback) stopOpeningAir(false);
    clearOutroPlayback();
    activeCamMode = mode;
    activeBumper = false;
    if (mode === 'loop') {
      currentCenterMedia = null;
      currentGuestCard = null;
    }
    if (mode === 'iphone-cam' && !iphoneCamConnected) {
      toast('🪟 Ventana iPhone · Mientras no esté conectado, OBS muestra el mar grabado');
    }
    renderCabina();
    pushToObs();
  }

  function triggerWindowInterlude() {
    if (iphoneCamConnected) {
      activeCamMode = 'iphone-cam';
      currentCenterMedia = null;
      renderCabina();
      pushToObs({ kicker: 'VENTANA EN VIVO · PUNTA DEL ESTE', headline: '15 segundos mirando afuera', fact: 'Cámara iPhone en vivo e interludio musical' });
    } else {
      activeCamMode = 'loop';
      currentBgLoop = 'loops/sol_pde_espuma_mar_rocas.mp4';
      currentCenterMedia = null;
      renderCabina();
      pushToObs({ kicker: 'PARÉNTESIS DE VENTANA · PUNTA DEL ESTE', headline: '15 segundos frente al mar', fact: 'Respiro visual e interludio musical' });
    }
    AudioEngine.runWindowInterludeMacro(15);
  }

  function markClipK() {
    if (!openClipIn) {
      openClipIn = recSeconds;
      toast(`✂️ Marca IN de Clip grabada en ${Editorial.formatMMSS(openClipIn)}. Tocá K otra vez para cerrar OUT.`);
    } else {
      const prog = getActiveProgram();
      const blk = prog.bloques[cabinBlockIdx];
      clipMarkers.push({
        inSeg: openClipIn,
        outSeg: Math.max(openClipIn + 15, recSeconds),
        tituloShort: blk?.titulo || prog.palabraRectora
      });
      openClipIn = null;
      toast(`✓ Clip 9:16 guardado (${clipMarkers.length} marcados)`);
      renderCabina();
    }
  }

  function downloadJsonFile(filename, dataObj) {
    const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  // ==========================================================
  // EVENT WIRING
  // ==========================================================
  function wireEvents() {
    document.getElementById('btnCloudSync')?.addEventListener('click', () => {
      window.WhimsyStudio.CloudSync?.syncNow({ reason: 'manual' });
    });

    // Tabs superiores
    document.querySelectorAll('.mode-tab').forEach(tab => {
      tab.addEventListener('click', () => switchMode(tab.dataset.mode));
    });

    document.getElementById('programSelect').addEventListener('change', (ev) => {
      state.activeProgramId = ev.target.value;
      const prog = getActiveProgram();
      selectedBlockId = prog.bloques[0]?.id || null;
      cabinBlockIdx = 0;
      AudioEngine.setLicenseMode(prog.modoComercial ? 'commercial' : 'pilot');
      AudioEngine.setEpisodeTracks(prog.episodeTrackIds);
      syncLicenseSwitchUI();
      saveState();
      renderAll();
    });

    document.getElementById('btnNewProgram').addEventListener('click', () => {
      const name = prompt('Nombre corto o Palabra rectora del nuevo programa:');
      if (!name) return;
      const base = Editorial.createPilotProgram();
      base.episodioId = 'whimsy-' + Date.now().toString(36);
      base.palabraRectora = name.trim().toUpperCase().slice(0, 24);
      base.nombrePrograma = `Programa · ${base.palabraRectora}`;
      base.tituloYoutube = `${base.palabraRectora}: nueva mesa polifónica | Whimsy POV`;
      base.bloques.forEach(b => { b.guion = ''; b.medios = []; });
      state.programs.unshift(base);
      state.activeProgramId = base.episodioId;
      selectedBlockId = base.bloques[0]?.id;
      saveState('✓ Nuevo programa creado');
      renderAll();
      switchMode('mesa');
    });

    document.getElementById('btnNewDay')?.addEventListener('click', () => {
      const todayStr = new Date().toLocaleDateString('es-UY', { day: '2-digit', month: 'short' }).toUpperCase();
      const raw = prompt(
        '🌅 Arrancar Nuevo Día\n\nSe archiva SOLO lo que ya usaste en algún bloque del episodio actual.\nSe conservan tus notas sin usar, fotos elegidas, Gateras y Mi Mediateca.\n\nPalabra rectora o tema de hoy:',
        `${todayStr} · NUEVO`
      );
      if (raw === null) return;
      const word = (raw.trim() || `${todayStr} · NUEVO`).toUpperCase().slice(0, 24);
      const prev = getActiveProgram();
      if (prev && !prev.closedAt) {
        prev.closedAt = new Date().toISOString();
        if (!String(prev.nombrePrograma || '').startsWith('✓ ')) {
          prev.nombrePrograma = `✓ ${prev.nombrePrograma || prev.palabraRectora} (${todayStr})`;
        }
      }

      const keptNotes = [];
      let archivedCount = 0;
      const existingArchIds = new Set((state.archivedNotes || []).map(a => a.id));
      for (const n of (state.chosenNotes || [])) {
        if ((n.usedInBlockIds || []).length > 0) {
          archivedCount += 1;
          if (!existingArchIds.has(n.id)) {
            state.archivedNotes.unshift({
              ...n,
              archivedFromProgram: prev?.nombrePrograma || '',
              archivedAt: new Date().toISOString()
            });
            existingArchIds.add(n.id);
          }
        } else {
          keptNotes.push(n);
        }
      }
      state.chosenNotes = keptNotes;

      if (recInterval) { clearInterval(recInterval); recInterval = null; }
      recTimerRunning = false;
      recSeconds = 0;
      clipMarkers = [];
      openClipIn = null;
      chaptersRecorded = [];
      currentCenterMedia = null;
      currentRightMedia = null;
      currentGuestCard = null;
      activeBumper = false;
      cabinBlockIdx = 0;
      if (openingPlayback) stopOpeningAir(false);
      try {
        AudioEngine.fadeStop(0.25);
        AudioEngine.stopGuest();
        AudioEngine.cancelMacros();
        AudioEngine.stopCart();
      } catch {}

      const mkId = (suf) => `blk-${Date.now().toString(36)}-${suf}`;
      const newProg = {
        episodioId: 'whimsy-' + Date.now().toString(36),
        nombrePrograma: `Episodio · ${word}`,
        palabraRectora: word,
        tituloYoutube: `${word}: mesa polifónica | Whimsy POV`,
        modoComercial: false,
        mecenasNombre: '',
        episodeTrackIds: [...(prev?.episodeTrackIds || ['A-7', 'A-2', 'B-4', 'B-9', 'A-0', 'A-4'])],
        bloques: [
          {
            id: mkId('1'),
            tipo: 'apertura',
            titulo: `Apertura · ${word}`,
            duracionSeg: 60,
            cifraMonumental: word,
            genderRef: null,
            pistaId: 'A-7',
            disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.apertura || 'Voz en seco → Barrida F1',
            guion: '',
            medios: []
          },
          {
            id: mkId('2'),
            tipo: 'lente_cultura',
            titulo: 'Bloque central · Tema 1',
            duracionSeg: 240,
            cifraMonumental: word,
            genderRef: null,
            pistaId: 'A-2',
            disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.lente_cultura || 'Barrida → cama suave -22 dB',
            guion: '',
            medios: []
          },
          {
            id: mkId('3'),
            tipo: 'cierre',
            titulo: 'Cierre + Pregunta',
            duracionSeg: 90,
            cifraMonumental: word,
            genderRef: null,
            pistaId: 'B-9',
            disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.cierre || 'Silencio 1,5s → firma oficial',
            guion: '',
            medios: []
          }
        ]
      };
      state.programs.unshift(newProg);
      state.activeProgramId = newProg.episodioId;
      selectedBlockId = newProg.bloques[0].id;
      AudioEngine.setLicenseMode('pilot');
      AudioEngine.setEpisodeTracks(newProg.episodeTrackIds);
      syncLicenseSwitchUI();
      saveState(`🌅 Nuevo día listo · ${archivedCount} usadas archivadas, ${keptNotes.length} en Mesa y ${(state.gateras || []).length} en Gateras`);
      renderAll();
      pushToObsFromBlock(newProg.bloques[0]);
    });

    document.getElementById('btnNewBlankEpisode').addEventListener('click', () => {
      const raw = prompt('Palabra rectora o tema de tu episodio en blanco:', 'ABUNDANCIA');
      if (raw === null) return;
      const word = (raw.trim() || 'NUEVO').toUpperCase().slice(0, 24);
      const mkId = (suf) => `blk-${Date.now().toString(36)}-${suf}`;
      const newProg = {
        episodioId: 'whimsy-' + Date.now().toString(36),
        nombrePrograma: `Episodio · ${word}`,
        palabraRectora: word,
        tituloYoutube: `${word}: mesa polifónica | Whimsy POV`,
        modoComercial: false,
        mecenasNombre: '',
        episodeTrackIds: [...(getActiveProgram().episodeTrackIds || ['A-7', 'A-2', 'B-4', 'B-9', 'A-0', 'A-4'])],
        bloques: [
          {
            id: mkId('1'),
            tipo: 'apertura',
            titulo: `Apertura · ${word}`,
            duracionSeg: 60,
            cifraMonumental: word,
            genderRef: null,
            pistaId: 'A-7',
            disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.apertura || 'Voz en seco → Barrida F1',
            guion: '',
            medios: []
          },
          {
            id: mkId('2'),
            tipo: 'lente_cultura',
            titulo: 'Bloque central · Tema 1',
            duracionSeg: 240,
            cifraMonumental: word,
            genderRef: null,
            pistaId: 'A-2',
            disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.lente_cultura || 'Barrida → cama suave -22 dB',
            guion: '',
            medios: []
          },
          {
            id: mkId('3'),
            tipo: 'cierre',
            titulo: 'Cierre + Pregunta',
            duracionSeg: 90,
            cifraMonumental: word,
            genderRef: null,
            pistaId: 'B-9',
            disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.cierre || 'Silencio 1,5s → firma oficial',
            guion: '',
            medios: []
          }
        ]
      };
      state.programs.unshift(newProg);
      state.activeProgramId = newProg.episodioId;
      selectedBlockId = newProg.bloques[0].id;
      saveState('✓ Episodio en blanco listo');
      renderAll();
      switchMode('mesa');
    });

    document.getElementById('btnNewDay')?.addEventListener('click', () => {
      const todayStr = new Date().toLocaleDateString('es-UY', { day: '2-digit', month: 'short' }).toUpperCase();
      const raw = prompt(
        '🌅 Arrancar Nuevo Día\n\nSe archiva SOLO lo que ya usaste en algún bloque del episodio actual.\nSe conservan tus notas sin usar, fotos elegidas, Gateras y Mi Mediateca.\n\nPalabra rectora o tema de hoy:',
        `${todayStr} · NUEVO`
      );
      if (raw === null) return;
      const word = (raw.trim() || `${todayStr} · NUEVO`).toUpperCase().slice(0, 24);
      const prev = getActiveProgram();
      if (prev && !prev.closedAt) {
        prev.closedAt = new Date().toISOString();
        if (!String(prev.nombrePrograma || '').startsWith('✓ ')) {
          prev.nombrePrograma = `✓ ${prev.nombrePrograma || prev.palabraRectora} (${todayStr})`;
        }
      }

      const keptNotes = [];
      let archivedCount = 0;
      const existingArchIds = new Set((state.archivedNotes || []).map(a => a.id));
      for (const n of (state.chosenNotes || [])) {
        if ((n.usedInBlockIds || []).length > 0) {
          archivedCount += 1;
          if (!existingArchIds.has(n.id)) {
            state.archivedNotes.unshift({
              ...n,
              archivedFromProgram: prev?.nombrePrograma || '',
              archivedAt: new Date().toISOString()
            });
            existingArchIds.add(n.id);
          }
        } else {
          keptNotes.push(n);
        }
      }
      state.chosenNotes = keptNotes;

      if (recInterval) { clearInterval(recInterval); recInterval = null; }
      recTimerRunning = false;
      recSeconds = 0;
      clipMarkers = [];
      openClipIn = null;
      chaptersRecorded = [];
      currentCenterMedia = null;
      currentRightMedia = null;
      currentGuestCard = null;
      activeBumper = false;
      cabinBlockIdx = 0;
      if (openingPlayback) stopOpeningAir(false);
      try {
        AudioEngine.fadeStop(0.25);
        AudioEngine.stopGuest();
        AudioEngine.cancelMacros();
        AudioEngine.stopCart();
      } catch {}

      const mkId = (suf) => `blk-${Date.now().toString(36)}-${suf}`;
      const newProg = {
        episodioId: 'whimsy-' + Date.now().toString(36),
        nombrePrograma: `Episodio · ${word}`,
        palabraRectora: word,
        tituloYoutube: `${word}: mesa polifónica | Whimsy POV`,
        modoComercial: false,
        mecenasNombre: '',
        episodeTrackIds: [...(prev?.episodeTrackIds || ['A-7', 'A-2', 'B-4', 'B-9', 'A-0', 'A-4'])],
        bloques: [
          {
            id: mkId('1'),
            tipo: 'apertura',
            titulo: `Apertura · ${word}`,
            duracionSeg: 60,
            cifraMonumental: word,
            genderRef: null,
            pistaId: 'A-7',
            disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.apertura || 'Voz en seco → Barrida F1',
            guion: '',
            medios: []
          },
          {
            id: mkId('2'),
            tipo: 'lente_cultura',
            titulo: 'Bloque central · Tema 1',
            duracionSeg: 240,
            cifraMonumental: word,
            genderRef: null,
            pistaId: 'A-2',
            disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.lente_cultura || 'Barrida → cama suave -22 dB',
            guion: '',
            medios: []
          },
          {
            id: mkId('3'),
            tipo: 'cierre',
            titulo: 'Cierre + Pregunta',
            duracionSeg: 90,
            cifraMonumental: word,
            genderRef: null,
            pistaId: 'B-9',
            disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.cierre || 'Silencio 1,5s → firma oficial',
            guion: '',
            medios: []
          }
        ]
      };
      state.programs.unshift(newProg);
      state.activeProgramId = newProg.episodioId;
      selectedBlockId = newProg.bloques[0].id;
      AudioEngine.setLicenseMode('pilot');
      AudioEngine.setEpisodeTracks(newProg.episodeTrackIds);
      syncLicenseSwitchUI();
      saveState(`🌅 Nuevo día listo · ${archivedCount} usadas archivadas, ${keptNotes.length} en Mesa y ${(state.gateras || []).length} en Gateras`);
      renderAll();
      pushToObsFromBlock(newProg.bloques[0]);
    });

    document.getElementById('btnLicensePilot').addEventListener('click', () => {
      const p = getActiveProgram();
      p.modoComercial = false;
      AudioEngine.setLicenseMode('pilot');
      syncLicenseSwitchUI();
      saveState('Sin sponsor (mobygratis) activo');
      renderAll();
      pushToObs();
    });

    document.getElementById('btnLicenseCommercial').addEventListener('click', () => {
      const p = getActiveProgram();
      p.modoComercial = true;
      AudioEngine.setLicenseMode('commercial');
      syncLicenseSwitchUI();
      saveState('Con sponsor / Radio activo');
      renderAll();
      pushToObs();
    });

    document.getElementById('btnOpenObs').addEventListener('click', () => {
      window.open('obs-salida.html?monitor=1', 'WhimsyObsMonitor', 'width=1120,height=640');
    });
    document.getElementById('btnOpenObsMonitor').addEventListener('click', () => {
      window.open('obs-salida.html?monitor=1', 'WhimsyObsMonitor', 'width=1120,height=640');
    });

    // Rail Modo 1
    document.getElementById('btnToggleRail').addEventListener('click', () => {
      document.getElementById('viewRadar').classList.toggle('rail-collapsed');
    });

    document.getElementById('railPane').addEventListener('click', (ev) => {
      const muteBtn = ev.target.closest('[data-mute-feed]');
      if (muteBtn) {
        ev.stopPropagation();
        muteFeed(muteBtn.dataset.muteFeed, muteBtn.dataset.muteName || '');
        return;
      }
      const unmuteBtn = ev.target.closest('[data-unmute-feed]');
      if (unmuteBtn) {
        ev.stopPropagation();
        unmuteFeed(unmuteBtn.dataset.unmuteFeed);
        return;
      }
      const b = ev.target.closest('.rail-btn');
      if (!b) return;
      if (b.dataset.filter) railMode = { type: 'filter', value: b.dataset.filter };
      else if (b.dataset.vault) railMode = { type: 'vault', value: b.dataset.vault };
      else if (b.dataset.lens) railMode = { type: 'lens', value: b.dataset.lens };
      else if (b.dataset.feed) railMode = { type: 'feed', value: b.dataset.feed };
      renderAll();
    });

    document.getElementById('btnNewFolder').addEventListener('click', () => {
      const f = prompt('Nombre de la nueva carpeta en Mi Mediateca:');
      if (!f) return;
      Vault.addFolder(f);
      renderRail();
      toast('✓ Carpeta agregada');
    });

    // Drag & drop + Upload + Cmd+V en Mi Mediateca
    const dropBox = document.getElementById('dropVaultBox');
    const fileIn = document.getElementById('vaultFileInput');
    dropBox.addEventListener('click', () => fileIn.click());
    dropBox.addEventListener('dragover', (e) => { e.preventDefault(); dropBox.classList.add('drag-over'); });
    dropBox.addEventListener('dragleave', () => dropBox.classList.remove('drag-over'));
    dropBox.addEventListener('drop', async (e) => {
      e.preventDefault();
      dropBox.classList.remove('drag-over');
      const targetFolder = railMode.type === 'vault' && railMode.value !== 'ALL' ? railMode.value : 'Fotos PDE';
      for (const f of e.dataTransfer.files || []) {
        await Vault.addFile(f, { folder: targetFolder, rights: 'own_cc0' });
      }
      await refreshVaultMedia();
      await AudioEngine.refreshCustomResources();
      renderAll();
      toast('✓ Archivo guardado en Mi Mediateca');
    });

    fileIn.addEventListener('change', async (e) => {
      const targetFolder = railMode.type === 'vault' && railMode.value !== 'ALL' ? railMode.value : 'Fotos PDE';
      for (const f of e.target.files || []) {
        await Vault.addFile(f, { folder: targetFolder, rights: 'own_cc0' });
      }
      fileIn.value = '';
      await refreshVaultMedia();
      await AudioEngine.refreshCustomResources();
      renderAll();
      toast('✓ Subido a Mi Mediateca');
    });

    window.addEventListener('paste', async (e) => {
      if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
      const saved = await Vault.addFromClipboard(e, 'Capturas WhatsApp');
      if (saved.length) {
        await refreshVaultMedia();
        railMode = { type: 'vault', value: 'Capturas WhatsApp' };
        selectedItemId = saved[0].id;
        renderAll();
        toast('✓ Captura pegada en Mi Mediateca');
      }
    });

    // Búsqueda, Grilla, Palabras candidatas
    document.getElementById('radarSearch').addEventListener('input', (e) => {
      searchQuery = e.target.value;
      renderAll();
    });
    document.getElementById('btnToggleGrid').addEventListener('click', () => {
      viewAsGrid = !viewAsGrid;
      document.getElementById('btnToggleGrid').classList.toggle('btn-coral', viewAsGrid);
      renderRadarList();
    });
    document.getElementById('btnRefreshRss').addEventListener('click', async () => {
      await fetchLiveInbox();
      renderAll();
      toast('↻ Bandeja RSS actualizada');
    });
    document.getElementById('btnSortAlgo').addEventListener('click', () => {
      radarSortMode = 'algo';
      renderAll();
    });
    document.getElementById('btnSortRecent').addEventListener('click', () => {
      radarSortMode = 'recent';
      renderAll();
    });
    document.getElementById('wordCandidatesRow').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-word]');
      if (!chip) return;
      activeCandidateWord = chip.dataset.word;
      renderAll();
    });

    document.getElementById('radarListScroll').addEventListener('click', (e) => {
      const remG = e.target.closest('[data-remove-gatera-id]');
      if (remG) {
        e.stopPropagation();
        const gid = remG.dataset.removeGateraId;
        state.gateras = (state.gateras || []).filter(g => g.id !== gid);
        saveState('✕ Sacado de Gateras');
        renderAll();
        return;
      }
      const dis = e.target.closest('[data-dismiss-item]');
      if (dis) {
        e.stopPropagation();
        dismissItem(dis.dataset.dismissItem);
        return;
      }
      const card = e.target.closest('[data-item-id]');
      if (!card) return;
      selectedItemId = card.dataset.itemId;
      renderRadarList();
      renderReaderPane();
    });

    // Visor Modo 1 acciones
    document.getElementById('btnReaderPrev').addEventListener('click', () => {
      const idx = Math.max(0, filteredItems.findIndex(x => x.id === selectedItemId));
      if (idx > 0) {
        selectedItemId = filteredItems[idx - 1].id;
        renderRadarList();
        renderReaderPane();
      }
    });
    document.getElementById('btnReaderNext').addEventListener('click', () => {
      const idx = Math.max(0, filteredItems.findIndex(x => x.id === selectedItemId));
      if (idx + 1 < filteredItems.length) {
        selectedItemId = filteredItems[idx + 1].id;
        renderRadarList();
        renderReaderPane();
      }
    });
    document.getElementById('btnOpenZoom').addEventListener('click', () => openZoomOverlay('read', 0));
    document.getElementById('btnToggleReaderFocus')?.addEventListener('click', () => {
      readerFocusMode = !readerFocusMode;
      const view = document.getElementById('viewRadar');
      if (view) view.classList.toggle('reader-focus', readerFocusMode);
      const b = document.getElementById('btnToggleReaderFocus');
      if (b) {
        b.classList.toggle('btn-coral', readerFocusMode);
        b.textContent = readerFocusMode ? '⤡ Ver columnas' : '⤢ Solo lectura';
      }
    });
    const adjustReaderFont = (delta) => {
      state.readerFontPx = Math.max(13, Math.min(24, (Number(state.readerFontPx) || 16) + delta));
      saveState(`Letra ${state.readerFontPx}px`);
      const art = document.getElementById('articleProseRoot');
      if (art) art.style.fontSize = `${state.readerFontPx}px`;
    };
    document.getElementById('btnReaderFontMinus')?.addEventListener('click', () => adjustReaderFont(-2));
    document.getElementById('btnReaderFontPlus')?.addEventListener('click', () => adjustReaderFont(2));
    document.getElementById('btnOpenPlacaFromPrepro')?.addEventListener('click', () => {
      const it = filteredItems.find(x => x.id === selectedItemId) || null;
      openPlacaModal({ sourceNoteItem: it });
    });
    document.getElementById('btnOpenNewPlaca')?.addEventListener('click', () => {
      openPlacaModal({});
    });
    document.getElementById('btnClosePlacaModal')?.addEventListener('click', () => {
      document.getElementById('placaModal').classList.remove('open');
      placaModalCtx = null;
    });
    document.getElementById('placaMediaSelect')?.addEventListener('change', updatePlacaMediaPreviewUI);
    document.getElementById('btnPlacaUnlockMedia')?.addEventListener('click', () => {
      const url = document.getElementById('placaMediaSelect')?.value;
      const found = placaModalCtx?.mediaPool?.find(m => m.url === url);
      if (found) {
        unlockMediaAsCriticalQuote(found.url, found);
        updatePlacaMediaPreviewUI();
      }
    });
    document.getElementById('btnPlacaPreview')?.addEventListener('click', () => {
      const mode = document.getElementById('placaModeSelect').value;
      const kicker = document.getElementById('placaKickerInput').value.trim();
      const title = document.getElementById('placaTitleInput').value.trim() || 'Placa Whimsy POV';
      const sub = document.getElementById('placaSubInput').value.trim();
      const hero = document.getElementById('placaHeroInput').value.trim();
      const mediaUrl = document.getElementById('placaMediaSelect').value;
      const med = placaModalCtx?.mediaPool?.find(m => m.url === mediaUrl) || null;
      if (med && mode !== 'bumper' && !RIGHTS_META[med.rights]?.canAir) {
        return toast('🟡 Tocá primero «Habilitar cita c/crédito» arriba de la foto');
      }
      if (mode === 'bumper') {
        activeBumper = true;
      } else {
        activeBumper = false;
        if (med) {
          if (mode === 'center' || mode === 'cine-16x9') {
            currentCenterMedia = { ...med, target: mode };
            activeCamMode = mode === 'cine-16x9' ? 'cine-16x9' : 'loop';
          } else {
            currentRightMedia = { ...med, target: 'right' };
            activeCamMode = 'loop';
          }
        }
      }
      pushToObs({
        kicker: kicker || 'WHIMSY POV · PLACA',
        headline: title,
        fact: sub,
        heroNumber: hero || undefined,
        bumper: mode === 'bumper' ? { active: true, slot: 'PLACA', kicker: kicker || 'WHIMSY POV · SEPARADOR', title, sub } : { active: false }
      });
      if (currentMode === 'mesa') {
        inspTab = 'preview';
        renderInspector(true);
      }
      toast('📺 Placa enviada al monitor 16:9 / OBS');
    });
    document.getElementById('btnPlacaSave')?.addEventListener('click', () => {
      const prog = getActiveProgram();
      const orderVal = document.getElementById('placaOrderSelect').value;
      const mode = document.getElementById('placaModeSelect').value;
      const kicker = document.getElementById('placaKickerInput').value.trim();
      const title = document.getElementById('placaTitleInput').value.trim() || 'Placa sin título';
      const sub = document.getElementById('placaSubInput').value.trim();
      const hero = document.getElementById('placaHeroInput').value.trim() || prog.palabraRectora || 'WHIMSY';
      const cue = document.getElementById('placaCueInput').value.trim();
      const mediaUrl = document.getElementById('placaMediaSelect').value;
      const med = placaModalCtx?.mediaPool?.find(m => m.url === mediaUrl) || null;
      const targetZone = mode === 'bumper' ? 'center' : mode;
      const mediaObj = med ? { ...med, target: targetZone, cue: sub } : null;

      let savedBlk = null;
      const existingIdx = placaModalCtx?.editBlockId ? prog.bloques.findIndex(b => b.id === placaModalCtx.editBlockId) : -1;
      if (existingIdx >= 0) {
        savedBlk = prog.bloques[existingIdx];
        savedBlk.titulo = title;
        savedBlk.cifraMonumental = hero;
        savedBlk.guion = cue;
        savedBlk.placa = { mode, kicker, subtitle: sub };
        if (mediaObj) {
          savedBlk.medios = savedBlk.medios || [];
          const rest = savedBlk.medios.filter(x => x.url !== mediaObj.url);
          savedBlk.medios = [mediaObj, ...rest];
        }
        if (orderVal.startsWith('at:')) {
          const targetIdx = Math.max(0, Math.min(prog.bloques.length - 1, Number(orderVal.slice(3))));
          const [moved] = prog.bloques.splice(existingIdx, 1);
          prog.bloques.splice(targetIdx, 0, moved);
        } else if (orderVal === 'end') {
          const [moved] = prog.bloques.splice(existingIdx, 1);
          prog.bloques.push(moved);
        }
      } else {
        savedBlk = {
          id: 'blk-' + Date.now().toString(36),
          tipo: mode === 'bumper' ? 'respiro' : 'lente_cultura',
          titulo: title,
          duracionSeg: mode === 'bumper' ? 30 : 180,
          cifraMonumental: hero,
          genderRef: null,
          pistaId: 'A-2',
          disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.lente_cultura || 'Barrida → cama suave -22 dB',
          guion: cue,
          placa: { mode, kicker, subtitle: sub },
          medios: mediaObj ? [mediaObj] : []
        };
        if (orderVal.startsWith('at:')) {
          const targetIdx = Math.max(0, Math.min(prog.bloques.length, Number(orderVal.slice(3))));
          prog.bloques.splice(targetIdx, 0, savedBlk);
        } else {
          prog.bloques.push(savedBlk);
        }
      }
      selectedBlockId = savedBlk.id;
      saveState('🎴 Placa guardada en la escaleta');
      document.getElementById('placaModal').classList.remove('open');
      placaModalCtx = null;
      if (currentMode !== 'mesa') switchMode('mesa');
      else renderMesa();
    });
    document.getElementById('readerHeadLangBar')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-head-lang-view]');
      if (!b) return;
      const it = filteredItems.find(x => x.id === selectedItemId);
      if (it) translateArticleInPlace(it, b.dataset.headLangView, false);
    });
    document.getElementById('btnSaveToggle').addEventListener('click', () => {
      if (!selectedItemId) return;
      const it = filteredItems.find(x => x.id === selectedItemId);
      const idx = state.savedIds.indexOf(selectedItemId);
      if (idx >= 0) {
        state.savedIds.splice(idx, 1);
      } else {
        state.savedIds.push(selectedItemId);
        if (it) adjustAlgoBoost(it, 6);
      }
      saveState();
      renderAll();
    });
    document.getElementById('mesaLangSelect').addEventListener('change', (e) => {
      state.preferredMesaLang = e.target.value;
      const zSel = document.getElementById('zoomLangSelect');
      if (zSel) zSel.value = state.preferredMesaLang;
      saveState();
    });
    document.getElementById('btnPickToMesa').addEventListener('click', () => {
      const it = filteredItems.find(x => x.id === selectedItemId);
      if (!it) return;
      const already = (state.chosenNotes || []).some(n => n.itemId === it.id || n.title === it.title || (it._trTitleEs && n.title === it._trTitleEs));
      if (already) {
        switchMode('mesa');
        return;
      }
      const langChoice = document.getElementById('mesaLangSelect')?.value || state.preferredMesaLang || 'es';
      addNoteWithLangToMesa(it, '', langChoice);
    });
    document.getElementById('btnAddToGateras').addEventListener('click', () => {
      const it = filteredItems.find(x => x.id === selectedItemId);
      if (it) addItemToGateras(it);
    });
    document.getElementById('preproTargetDate')?.addEventListener('change', (e) => {
      const it = filteredItems.find(x => x.id === selectedItemId);
      if (!it) return;
      const newDate = (e.target.value || '').trim();
      const gMatch = (state.gateras || []).find(g => (it._gateraId && g.id === it._gateraId) || (g.itemId && g.itemId === it.id));
      if (gMatch) {
        gMatch.targetDate = newDate;
        saveState(newDate ? `📅 Fecha en Gateras: ${formatTargetDateBadge(newDate)}` : '📅 Fecha quitada de Gateras');
        renderAll();
      }
    });
    document.getElementById('btnDismissItem').addEventListener('click', () => {
      if (selectedItemId) dismissItem(selectedItemId);
    });
    document.getElementById('btnMuteFeed').addEventListener('click', () => {
      const it = filteredItems.find(x => x.id === selectedItemId);
      if (it) muteFeed(it.feedId, it.feedName);
    });

    document.getElementById('readerBody').addEventListener('input', (e) => {
      if (e.target.id === 'preproIdeaInput') {
        const it = filteredItems.find(x => x.id === selectedItemId);
        if (!it) return;
        state.itemNotes = state.itemNotes || {};
        state.itemNotes[it.id] = e.target.value;
        saveState();
      }
    });

    document.getElementById('readerBody').addEventListener('change', (e) => {
      const rfToggle = e.target.closest('[data-rf-toggle]');
      if (rfToggle) {
        const it = filteredItems.find(x => x.id === selectedItemId);
        if (!it || !state.itemResearch || !Array.isArray(state.itemResearch[it.id])) return;
        const rf = state.itemResearch[it.id].find(x => x.id === rfToggle.dataset.rfToggle);
        if (rf) {
          rf.checked = !!rfToggle.checked;
          const row = rfToggle.closest('.rf-row');
          if (row) row.classList.toggle('unchecked', !rf.checked);
          saveState('✓ Ficha actualizada');
        }
      }
    });

    document.getElementById('readerBody').addEventListener('keydown', (e) => {
      if (e.target.id === 'preproTermInput' && e.key === 'Enter') {
        e.preventDefault();
        const it = filteredItems.find(x => x.id === selectedItemId);
        if (it) lookupTermDefinition(e.target.value, it);
      }
    });

    document.getElementById('readerBody').addEventListener('click', (e) => {
      const togglePreBtn = e.target.closest('[data-toggle-prepro]');
      if (togglePreBtn) {
        const which = togglePreBtn.dataset.togglePrepro;
        if (which === 'strip') preproStripCollapsed = !preproStripCollapsed;
        if (which === 'idea') preproIdeaCollapsed = !preproIdeaCollapsed;
        renderReaderPanePreservingScroll();
        return;
      }
      const stripBtn = e.target.closest('[data-strip-scroll]');
      if (stripBtn) {
        const stripEl = document.getElementById('readerMediaStrip');
        if (stripEl) stripEl.scrollBy({ left: Number(stripBtn.dataset.stripScroll) || 360, behavior: 'smooth' });
        return;
      }
      if (e.target.id === 'btnReaderPaperToggle') {
        paperDarkTheme = !paperDarkTheme;
        renderReaderPanePreservingScroll();
        return;
      }
      const it = filteredItems.find(x => x.id === selectedItemId);
      if (!it) return;
      if (e.target.id === 'btnPreproTermLookup') {
        const tInp = document.getElementById('preproTermInput');
        lookupTermDefinition(tInp ? tInp.value : '', it);
        return;
      }
      const altBtn = e.target.closest('[data-lookup-alt]');
      if (altBtn && activeLookupState?.alts) {
        const pick = activeLookupState.alts[Number(altBtn.dataset.lookupAlt)];
        if (pick) lookupTermDefinition(activeLookupState.term, it, pick);
        return;
      }
      if (e.target.id === 'btnSaveLookupCard' && activeLookupState && activeLookupState.extract) {
        addResearchCard(it, {
          kind: 'def',
          label: activeLookupState.title || activeLookupState.term,
          text: trimExtractSentences(activeLookupState.extract, 320),
          url: activeLookupState.url || ''
        });
        return;
      }
      if (e.target.id === 'btnCloseLookupCard') {
        activeLookupState = null;
        const slot = document.getElementById('preproLookupSlot');
        if (slot) slot.innerHTML = '';
        return;
      }
      const rfDelBtn = e.target.closest('[data-rf-del]');
      if (rfDelBtn) {
        state.itemResearch = state.itemResearch || {};
        state.itemResearch[it.id] = (state.itemResearch[it.id] || []).filter(x => x.id !== rfDelBtn.dataset.rfDel);
        saveState('✕ Ficha quitada');
        renderReaderPanePreservingScroll();
        return;
      }
      if (e.target.id === 'btnComposePreproDraft') {
        composeDraftFromCards(it);
        return;
      }
      const aiToneBtn = e.target.closest('[data-ai-tone]');
      if (aiToneBtn) {
        generateAirDraft(it, aiToneBtn.dataset.aiTone);
        return;
      }
      if (e.target.id === 'btnUndoPreproDraft' && previousDraftByItem[it.id]) {
        state.itemNotes = state.itemNotes || {};
        state.itemNotes[it.id] = previousDraftByItem[it.id];
        delete previousDraftByItem[it.id];
        saveState('↩ Versión anterior restaurada');
        renderReaderPanePreservingScroll();
        return;
      }
      if (e.target.id === 'btnSendDraftToMesa') {
        const draft = String((state.itemNotes || {})[it.id] || document.getElementById('preproIdeaInput')?.value || '').trim();
        if (!draft) {
          toast('Escribí o armá primero el texto en la caja');
          return;
        }
        state.itemNotes = state.itemNotes || {};
        state.itemNotes[it.id] = draft;
        addNoteWithLangToMesa(it, draft, 'orig');
        return;
      }
      if (e.target.id === 'btnDictatePrepro') {
        toggleSpeechDictation((chunk) => {
          const inp = document.getElementById('preproIdeaInput');
          state.itemNotes = state.itemNotes || {};
          const prev = (state.itemNotes[it.id] || '').trim();
          const next = prev ? `${prev} ${chunk}` : chunk;
          state.itemNotes[it.id] = next;
          if (inp) inp.value = next;
          saveState('✓ Dictado guardado en nota');
        }, e.target);
        return;
      }
      if (e.target.id === 'btnSearchInRadar') {
        const kw = (e.target.dataset.searchKw || '').split(/\s+/).filter(Boolean)[0] || '';
        searchQuery = kw;
        railMode = { type: 'filter', value: 'all' };
        const rs = document.getElementById('radarSearch');
        if (rs) rs.value = kw;
        renderAll();
        toast(`🔍 Buscando «${kw}» en tu Radar`);
        return;
      }
      const langBtn = e.target.closest('[data-lang-view]');
      if (langBtn) {
        translateArticleInPlace(it, langBtn.dataset.langView, false);
        return;
      }
      const media = getItemMediaList(it);
      const pickBtn = e.target.closest('[data-pick-media-idx]');
      if (pickBtn) {
        addMediaToMesa(media[Number(pickBtn.dataset.pickMediaIdx)], it);
        return;
      }
      const zoomTrig = e.target.closest('[data-zoom-idx]');
      if (zoomTrig) {
        openZoomOverlay('visual', Number(zoomTrig.dataset.zoomIdx));
        return;
      }
      const rightsQuoteBtn = e.target.closest('[data-rights-quote]');
      if (rightsQuoteBtn) {
        const u = rightsQuoteBtn.dataset.rightsQuote;
        state.rightsOverrides[u] = { ...(state.rightsOverrides[u] || {}), rights: 'critical_quote' };
        saveState('🟡 Marcado como cita crítica con crédito');
        renderReaderPane();
        renderRadarList();
        return;
      }
      if (e.target.id === 'btnCopyItemInviteEs' && it.protagonist) {
        navigator.clipboard?.writeText(it.protagonist.inviteEs);
        toast('✓ Invitación ES copiada');
      }
      if (e.target.id === 'btnCopyItemInviteEn' && it.protagonist) {
        navigator.clipboard?.writeText(it.protagonist.inviteEn);
        toast('✓ Invitación EN copiada');
      }
    });

    // Subrayar texto -> barra flotante (¿Qué es esto? / Sumar al guion / Directo a Mesa)
    const selBar = document.getElementById('selFloatBar');
    const btnSelLookup = document.getElementById('btnSelLookup');
    const btnSelHarvest = document.getElementById('btnSelHarvest');
    const btnSelQuoteMesa = document.getElementById('btnSelQuoteMesa');
    let selTimer = null;

    const refreshSelFloatBar = () => {
      if (!selBar) return;
      const sel = window.getSelection();
      const txt = sel ? sel.toString().trim() : '';
      const anchorNode = sel && sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null;
      const anchorEl = anchorNode ? (anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement) : null;
      const inside = anchorEl ? (anchorEl.closest('#articleProseRoot') || anchorEl.closest('#zoomReadBox')) : null;
      if (!inside || txt.length < 2) {
        selBar.style.display = 'none';
        return;
      }
      pendingQuoteText = txt;
      if (btnSelLookup) {
        const showLookup = txt.length >= 2 && txt.length <= 90;
        btnSelLookup.style.display = showLookup ? 'inline-flex' : 'none';
        btnSelLookup.textContent = showLookup ? `📖 ¿Qué es «${txt.slice(0, 18)}${txt.length > 18 ? '…' : ''}»?` : '📖 ¿Qué es esto?';
      }
      if (btnSelHarvest) btnSelHarvest.style.display = txt.length >= 6 ? 'inline-flex' : 'none';
      if (btnSelQuoteMesa) btnSelQuoteMesa.style.display = txt.length >= 12 ? 'inline-flex' : 'none';

      const rect = sel.getRangeAt(0).getBoundingClientRect();
      selBar.style.left = `${Math.min(Math.max(10, window.innerWidth - 360), Math.max(10, rect.left))}px`;
      selBar.style.top = `${Math.min(window.innerHeight - 54, Math.max(12, rect.bottom + 8))}px`;
      selBar.style.display = 'inline-flex';
    };

    const scheduleSelRefresh = (delay = 25) => {
      clearTimeout(selTimer);
      selTimer = setTimeout(refreshSelFloatBar, delay);
    };

    document.addEventListener('mouseup', (e) => {
      if (e.target.closest('#selFloatBar')) return;
      scheduleSelRefresh(20);
    });
    document.addEventListener('touchend', (e) => {
      if (e.target.closest('#selFloatBar')) return;
      scheduleSelRefresh(140);
    });
    document.addEventListener('selectionchange', () => scheduleSelRefresh(120));

    btnSelLookup?.addEventListener('click', () => {
      const it = filteredItems.find(x => x.id === selectedItemId);
      const q = pendingQuoteText;
      if (selBar) selBar.style.display = 'none';
      window.getSelection()?.removeAllRanges();
      if (!it || !q) return;
      if (zoomOpen) closeZoomOverlay();
      lookupTermDefinition(q, it);
      requestAnimationFrame(() => {
        document.querySelector('.prepro-idea-box')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });

    btnSelHarvest?.addEventListener('click', () => {
      const it = filteredItems.find(x => x.id === selectedItemId);
      const q = pendingQuoteText;
      if (selBar) selBar.style.display = 'none';
      window.getSelection()?.removeAllRanges();
      pendingQuoteText = '';
      if (!it || !q) return;
      addResearchCard(it, { kind: 'quote', label: 'Recorte', text: q });
    });

    btnSelQuoteMesa?.addEventListener('click', () => {
      const it = filteredItems.find(x => x.id === selectedItemId);
      if (it && pendingQuoteText) {
        addNoteToMesa(it, `«${pendingQuoteText}»`);
        pendingQuoteText = '';
        if (selBar) selBar.style.display = 'none';
        window.getSelection()?.removeAllRanges();
      }
    });

    // Zoom overlay controls
    document.getElementById('btnZoomClose').addEventListener('click', closeZoomOverlay);
    document.getElementById('zoomTabRead').addEventListener('click', () => { zoomView = 'read'; renderZoomOverlay(); });
    document.getElementById('zoomTabVisual').addEventListener('click', () => { zoomView = 'visual'; renderZoomOverlay(); });
    document.getElementById('zoomPrevItem').addEventListener('click', () => stepZoomMedia(-1));
    document.getElementById('zoomNextItem').addEventListener('click', () => stepZoomMedia(1));
    document.getElementById('zoomArticlePrev').addEventListener('click', () => stepZoomItem(-1));
    document.getElementById('zoomArticleNext').addEventListener('click', () => stepZoomItem(1));
    document.getElementById('zoomLangBar').addEventListener('click', (e) => {
      const b = e.target.closest('[data-zoom-lang-view]');
      if (!b) return;
      const it = filteredItems.find(x => x.id === selectedItemId);
      if (it) translateArticleInPlace(it, b.dataset.zoomLangView, false);
    });
    document.getElementById('zoomLangSelect').addEventListener('change', (e) => {
      state.preferredMesaLang = e.target.value;
      const mSel = document.getElementById('mesaLangSelect');
      if (mSel) mSel.value = state.preferredMesaLang;
      saveState();
    });
    document.getElementById('btnZoomTheme').addEventListener('click', () => { paperDarkTheme = !paperDarkTheme; renderZoomOverlay(); });
    document.querySelectorAll('.zoom-font-btn').forEach(b => {
      b.addEventListener('click', () => { zoomFontPx = Number(b.dataset.size) || 19; renderZoomOverlay(); });
    });
    document.querySelectorAll('.zoom-scale-btn').forEach(b => {
      b.addEventListener('click', () => {
        zoomScale = Number(b.dataset.scale) || 1;
        if (zoomScale === 1) { zoomPan.x = 0; zoomPan.y = 0; }
        zoomView = 'visual';
        renderZoomOverlay();
      });
    });
    document.getElementById('zoomThumbs').addEventListener('click', (e) => {
      const t = e.target.closest('[data-zoom-thumb]');
      if (!t) return;
      zoomMediaIdx = Number(t.dataset.zoomThumb);
      zoomScale = 1; zoomPan.x = 0; zoomPan.y = 0;
      zoomView = 'visual';
      renderZoomOverlay();
    });
    document.getElementById('btnZoomChooseMedia').addEventListener('click', () => {
      const it = filteredItems.find(x => x.id === selectedItemId);
      const media = getItemMediaList(it);
      if (media[zoomMediaIdx]) addMediaToMesa(media[zoomMediaIdx], it);
    });
    document.getElementById('btnZoomSave').addEventListener('click', () => {
      document.getElementById('btnSaveToggle').click();
      renderZoomOverlay();
    });
    document.getElementById('btnZoomToMesa').addEventListener('click', () => {
      const it = filteredItems.find(x => x.id === selectedItemId);
      if (!it) return;
      const already = (state.chosenNotes || []).some(n => n.itemId === it.id || n.title === it.title || (it._trTitleEs && n.title === it._trTitleEs));
      if (already) {
        closeZoomOverlay();
        switchMode('mesa');
        return;
      }
      const langChoice = document.getElementById('zoomLangSelect')?.value || state.preferredMesaLang || 'es';
      addNoteWithLangToMesa(it, '', langChoice);
    });

    // Pan en Lupa Visual
    const zVis = document.getElementById('zoomVisualBox');
    zVis.addEventListener('mousedown', (e) => {
      if (zoomScale <= 1) return;
      zoomPan.dragging = true;
      zoomPan.startX = e.clientX - zoomPan.x;
      zoomPan.startY = e.clientY - zoomPan.y;
      zVis.classList.add('dragging');
    });
    window.addEventListener('mousemove', (e) => {
      if (!zoomPan.dragging) return;
      zoomPan.x = e.clientX - zoomPan.startX;
      zoomPan.y = e.clientY - zoomPan.startY;
      const target = zVis.querySelector('img, video');
      if (target) target.style.transform = `translate(${zoomPan.x}px,${zoomPan.y}px) scale(${zoomScale})`;
    });
    window.addEventListener('mouseup', () => {
      zoomPan.dragging = false;
      zVis.classList.remove('dragging');
    });

    // MODO 2: MESA DE PRODUCCIÓN
    document.querySelectorAll('[data-bank-tab]').forEach(t => {
      t.addEventListener('click', () => {
        bankTab = t.dataset.bankTab;
        document.querySelectorAll('[data-bank-tab]').forEach(x => x.classList.toggle('active', x.dataset.bankTab === bankTab));
        renderBankAndGateras();
      });
    });

    document.getElementById('btnDismissMesaGuide').addEventListener('click', () => {
      state.mesaGuideDismissed = true;
      saveState();
      const g = document.getElementById('mesaGuideStrip');
      if (g) g.style.display = 'none';
    });

    document.getElementById('viewMesa').addEventListener('click', (e) => {
      const prog = getActiveProgram();
      const presetWord = e.target.closest('[data-preset-word]');
      if (presetWord) {
        prog.palabraRectora = presetWord.dataset.presetWord;
        saveState();
        renderMesa();
        return;
      }
      const inspT = e.target.closest('[data-insp-tab]');
      if (inspT) {
        inspTab = inspT.dataset.inspTab;
        renderInspector();
        return;
      }
      if (e.target.id === 'btnInspBackToPreview') {
        inspTab = 'preview';
        renderInspector();
        return;
      }
      const inspLangBtn = e.target.closest('[data-insp-lang-view]');
      if (inspLangBtn && inspOpenNoteCtx?.note) {
        translateArticleInPlace(inspOpenNoteCtx.note, inspLangBtn.dataset.inspLangView, true);
        return;
      }
      if (e.target.closest('[data-insp-add-idea]') && inspOpenNoteCtx?.note?.userIdea) {
        const blk = prog.bloques.find(b => b.id === selectedBlockId) || prog.bloques[0];
        if (blk) {
          blk.guion = (blk.guion ? blk.guion + '\n\n' : '') + inspOpenNoteCtx.note.userIdea;
          saveState(`✓ Idea sumada a «${blk.titulo.slice(0, 24)}»`);
          renderBlocksList();
          renderRhythmAndBadges();
        }
        return;
      }
      const inspPhotoBtn = e.target.closest('[data-insp-add-photo]');
      if (inspPhotoBtn && inspOpenNoteCtx?.note) {
        const blk = prog.bloques.find(b => b.id === selectedBlockId) || prog.bloques[0];
        const im = (inspOpenNoteCtx.note.images || [])[Number(inspPhotoBtn.dataset.inspAddPhoto)];
        if (blk && im) {
          blk.medios = blk.medios || [];
          if (!blk.medios.some(x => x.url === im.url)) blk.medios.push({ ...im, target: 'right' });
          saveState(`✓ Foto sumada a «${blk.titulo.slice(0, 24)}»`);
          renderBlocksList();
        }
        return;
      }
      const inspParaBtn = e.target.closest('[data-insp-add-para]');
      if (inspParaBtn && inspOpenNoteCtx?.note) {
        const rich = inspOpenNoteCtx.note;
        const paras = ((rich._trBlocks && rich._trBlocks.length)
          ? rich._trBlocks
          : extractParagraphsFromHtml(rich.fullHtml || '', rich.quoteOriginal || rich.quote || '')).filter(p => p.kind === 'p');
        const pObj = paras[Number(inspParaBtn.dataset.inspAddPara)];
        const blk = prog.bloques.find(b => b.id === selectedBlockId) || prog.bloques[0];
        if (pObj && blk) {
          const detLang = detectItemLang(rich);
          const useEs = (detLang !== 'es' && noteModalLangView !== 'orig' && pObj.esText) ? pObj.esText : pObj.text;
          blk.guion = (blk.guion ? blk.guion + '\n\n' : '') + useEs;
          if (detLang !== 'es' && pObj.text && pObj.text !== useEs) {
            blk.guionOriginal = (blk.guionOriginal ? blk.guionOriginal + '\n\n' : '') + pObj.text;
            blk.guionOriginalLang = detLang;
          }
          saveState(`✓ Párrafo sumado a «${blk.titulo.slice(0, 24)}»`);
          renderBlocksList();
          renderRhythmAndBadges();
        }
        return;
      }
      const viewN = e.target.closest('[data-view-note]');
      if (viewN) {
        const idx = Number(viewN.dataset.viewNote);
        const rich = resolveRichNote(state.chosenNotes[idx]);
        if (rich) {
          const detLang = detectItemLang(rich);
          noteModalLangView = detLang === 'es' ? 'orig' : (rich.baseLangMode || state.preferredMesaLang || 'es');
          inspOpenNoteCtx = { note: rich, sourceType: 'notes', idx };
          inspTab = 'note';
          renderInspector();
        }
        return;
      }
      const injN = e.target.closest('[data-inject-note]');
      if (injN) {
        const note = state.chosenNotes[Number(injN.dataset.injectNote)];
        const blk = prog.bloques.find(b => b.id === selectedBlockId) || prog.bloques[0];
        injectNoteIntoBlock(note, blk);
        return;
      }
      const newBN = e.target.closest('[data-new-block-note]');
      if (newBN) {
        const note = state.chosenNotes[Number(newBN.dataset.newBlockNote)];
        createBlockFromNote(note);
        return;
      }
      const archN = e.target.closest('[data-archive-note]');
      if (archN) {
        const idx = Number(archN.dataset.archiveNote);
        const [moved] = state.chosenNotes.splice(idx, 1);
        if (moved) {
          state.archivedNotes = state.archivedNotes || [];
          state.archivedNotes.unshift(moved);
          saveState('📦 Guardado en Archivo');
          renderMesa();
        }
        return;
      }
      const viewA = e.target.closest('[data-view-arch]');
      if (viewA) {
        const idx = Number(viewA.dataset.viewArch);
        const rich = resolveRichNote(state.archivedNotes[idx]);
        if (rich) {
          const detLang = detectItemLang(rich);
          noteModalLangView = detLang === 'es' ? 'orig' : (rich.baseLangMode || state.preferredMesaLang || 'es');
          inspOpenNoteCtx = { note: rich, sourceType: 'archive', idx };
          inspTab = 'note';
          renderInspector();
        }
        return;
      }
      const restA = e.target.closest('[data-restore-arch]');
      if (restA) {
        const idx = Number(restA.dataset.restoreArch);
        const [moved] = state.archivedNotes.splice(idx, 1);
        if (moved) {
          state.chosenNotes.unshift(moved);
          saveState('↩ Devuelto a En Mesa');
          bankTab = 'notes';
          renderMesa();
        }
        return;
      }
      const delA = e.target.closest('[data-del-arch]');
      if (delA) {
        state.archivedNotes.splice(Number(delA.dataset.delArch), 1);
        saveState();
        renderBankAndGateras();
        return;
      }
      const viewG = e.target.closest('[data-view-gat]');
      if (viewG) {
        const idx = Number(viewG.dataset.viewGat);
        const rich = resolveRichNote(state.gateras[idx]);
        if (rich) {
          const detLang = detectItemLang(rich);
          noteModalLangView = detLang === 'es' ? 'orig' : (rich.baseLangMode || state.preferredMesaLang || 'es');
          inspOpenNoteCtx = { note: rich, sourceType: 'gateras', idx };
          inspTab = 'note';
          renderInspector();
        }
        return;
      }
      const restG = e.target.closest('[data-restore-gat]');
      if (restG) {
        const idx = Number(restG.dataset.restoreGat);
        const [g] = state.gateras.splice(idx, 1);
        if (g) {
          state.chosenNotes.unshift({
            id: g.id,
            itemId: g.itemId,
            feedId: g.feedId || '',
            lang: g.lang || 'es',
            baseLangMode: g.baseLangMode || state.preferredMesaLang || 'es',
            title: g.title,
            titleOriginal: g.titleOriginal || g.title,
            titleEs: g.titleEs || '',
            sourceName: g.sourceName,
            quote: cleanPromoText(g.summary || g.title),
            quoteOriginal: g.quoteOriginal || cleanPromoText(g.summary || g.title),
            quoteEs: g.quoteEs || '',
            url: g.url || '',
            lenses: [],
            targetDate: g.targetDate || '',
            images: g.medios || [],
            usedInBlockIds: [],
            createdAt: new Date().toISOString()
          });
          saveState('↩ Pasado de Plan B a En Mesa');
          bankTab = 'notes';
          renderMesa();
        }
        return;
      }
      const prevBlkBtn = e.target.closest('[data-preview-block]');
      if (prevBlkBtn) {
        selectedBlockId = prevBlkBtn.dataset.previewBlock;
        const blk = prog.bloques.find(b => b.id === selectedBlockId);
        if (inspTab !== 'preview') {
          inspTab = 'preview';
          renderInspector();
        }
        pushToObsFromBlock(blk);
        toast('📺 Bloque proyectado en previa');
        return;
      }
      const dictBlkBtn = e.target.closest('[data-dictate-block]');
      if (dictBlkBtn) {
        const bid = dictBlkBtn.dataset.dictateBlock;
        toggleSpeechDictation((chunk) => {
          const blk = prog.bloques.find(b => b.id === bid);
          if (!blk) return;
          const prev = (blk.guion || '').trim();
          blk.guion = prev ? `${prev} ${chunk}` : chunk;
          const ta = document.querySelector(`textarea[data-b-field="guion"][data-bid="${bid}"]`);
          if (ta) ta.value = blk.guion;
          saveState('✓ Dictado agregado al guion');
          renderRhythmAndBadges();
        }, dictBlkBtn);
        return;
      }
      const showMedBtn = e.target.closest('[data-show-bmedia]');
      if (showMedBtn) {
        const [bid, mi] = showMedBtn.dataset.showBmedia.split(':');
        const blk = prog.bloques.find(b => b.id === bid);
        const m = blk?.medios?.[Number(mi)];
        if (m) previewMediaItem(m, blk);
        return;
      }
      const editPlacaBtn = e.target.closest('[data-edit-placa]');
      if (editPlacaBtn) {
        openPlacaModal({ editBlockId: editPlacaBtn.dataset.editPlaca });
        return;
      }
      const firePlacaBlkBtn = e.target.closest('[data-fire-placa-blk]');
      if (firePlacaBlkBtn) {
        const blk = prog.bloques.find(b => b.id === firePlacaBlkBtn.dataset.firePlacaBlk);
        if (blk) {
          selectedBlockId = blk.id;
          inspTab = 'preview';
          renderInspector(true);
          pushToObsFromBlock(blk);
          toast('📺 Placa proyectada en monitor 16:9');
        }
        return;
      }
      const blkUnlockBtn = e.target.closest('[data-block-unlock-media]');
      if (blkUnlockBtn) {
        const [bid, mi] = blkUnlockBtn.dataset.blockUnlockMedia.split(':');
        const blk = prog.bloques.find(b => b.id === bid);
        const m = blk?.medios?.[Number(mi)];
        if (m) {
          unlockMediaAsCriticalQuote(m.url, m);
          previewMediaItem(m, blk);
        }
        return;
      }
      const trBlkBtn = e.target.closest('[data-translate-block]');
      if (trBlkBtn) {
        const blk = prog.bloques.find(b => b.id === trBlkBtn.dataset.translateBlock);
        if (blk && blk.guion) {
          const orig = blk.guion;
          const bLang = detectLang(orig);
          toast('Traduciendo borrador a español...');
          (async () => {
            const parts = orig.split(/\n{2,}/).filter(Boolean);
            const translatedParts = [];
            for (const pt of parts) {
              const res = await translateTextToEs(pt, bLang);
              if (res === null) {
                toast('No se pudo traducir ahora (sin conexión o límite temporal)');
                return;
              }
              translatedParts.push(res);
            }
            if (!blk.guionOriginal) {
              blk.guionOriginal = orig;
              blk.guionOriginalLang = bLang;
            }
            blk.guion = translatedParts.join('\n\n');
            saveState('✓ Borrador traducido (original guardado abajo)');
            renderMesa();
          })();
        }
        return;
      }
      const restOrigBtn = e.target.closest('[data-restore-orig-block]');
      if (restOrigBtn) {
        const blk = prog.bloques.find(b => b.id === restOrigBtn.dataset.restoreOrigBlock);
        if (blk?.guionOriginal) {
          blk.guion = blk.guionOriginal;
          saveState('↩ Original restaurado');
          renderMesa();
        }
        return;
      }
      const bankUnlockBtn = e.target.closest('[data-bank-unlock-media]');
      if (bankUnlockBtn) {
        const med = state.chosenMedia[Number(bankUnlockBtn.dataset.bankUnlockMedia)];
        if (med) unlockMediaAsCriticalQuote(med.url, med);
        return;
      }
      const bankFireBtn = e.target.closest('[data-bank-fire-media]');
      if (bankFireBtn) {
        const [idxStr, zone] = bankFireBtn.dataset.bankFireMedia.split(':');
        const med = state.chosenMedia[Number(idxStr)];
        const blk = prog.bloques.find(b => b.id === selectedBlockId) || prog.bloques[0];
        if (med && blk) {
          if (!RIGHTS_META[med.rights]?.canAir) {
            toast('🟡 Primero tocá «Habilitar cita c/crédito» para poder proyectarla');
            return;
          }
          blk.medios = blk.medios || [];
          let targetMed = blk.medios.find(x => x.url === med.url);
          if (!targetMed) {
            targetMed = { ...med, target: zone || 'center' };
            blk.medios.push(targetMed);
          } else {
            targetMed.target = zone || 'center';
          }
          saveState();
          renderBlocksList();
          renderRhythmAndBadges();
          previewMediaItem(targetMed, blk);
        }
        return;
      }
      const injM = e.target.closest('[data-inject-media]');
      if (injM) {
        const med = state.chosenMedia[Number(injM.dataset.injectMedia)];
        const blk = prog.bloques.find(b => b.id === selectedBlockId) || prog.bloques[0];
        if (med && blk) {
          blk.medios = blk.medios || [];
          if (!blk.medios.some(x => x.url === med.url)) blk.medios.push({ ...med });
          saveState('✓ Medio agregado al bloque');
          renderBlocksList();
        }
        return;
      }
      const delN = e.target.closest('[data-del-note]');
      if (delN) { state.chosenNotes.splice(Number(delN.dataset.delNote), 1); saveState(); renderBankAndGateras(); return; }
      const delM = e.target.closest('[data-del-media]');
      if (delM) { state.chosenMedia.splice(Number(delM.dataset.delMedia), 1); saveState(); renderBankAndGateras(); return; }
      const delG = e.target.closest('[data-del-gatera]');
      if (delG) { state.gateras.splice(Number(delG.dataset.delGatera), 1); saveState(); renderBankAndGateras(); return; }

      const seg = e.target.closest('[data-select-block]');
      if (seg) {
        selectedBlockId = seg.dataset.selectBlock;
        renderBankAndGateras();
        renderBlocksList();
        renderInspector();
        return;
      }
      const mvBtn = e.target.closest('[data-move-block]');
      if (mvBtn) {
        const [bid, dirStr] = mvBtn.dataset.moveBlock.split(':');
        const dir = Number(dirStr);
        const i = prog.bloques.findIndex(b => b.id === bid);
        const target = i + dir;
        if (i >= 0 && target >= 0 && target < prog.bloques.length) {
          const [item] = prog.bloques.splice(i, 1);
          prog.bloques.splice(target, 0, item);
          saveState();
          renderBankAndGateras();
          renderBlocksList();
          renderRhythmAndBadges();
        }
        return;
      }
      const delB = e.target.closest('[data-del-block]');
      if (delB) {
        if (prog.bloques.length <= 1) return toast('El programa debe tener al menos 1 bloque.');
        prog.bloques = prog.bloques.filter(b => b.id !== delB.dataset.delBlock);
        selectedBlockId = prog.bloques[0].id;
        saveState();
        renderBankAndGateras();
        renderBlocksList();
        renderRhythmAndBadges();
        return;
      }
      const toggleB = e.target.closest('[data-toggle-block]');
      if (toggleB && !e.target.closest('button')) {
        selectedBlockId = toggleB.dataset.toggleBlock;
        renderBankAndGateras();
        renderBlocksList();
        renderInspector();
        return;
      }
      const remBM = e.target.closest('[data-remove-bmedia]');
      if (remBM) {
        const [bid, mi] = remBM.dataset.removeBmedia.split(':');
        const blk = prog.bloques.find(b => b.id === bid);
        if (blk?.medios) { blk.medios.splice(Number(mi), 1); saveState(); renderBlocksList(); }
        return;
      }
      const cEs = e.target.closest('[data-copy-guest-es]');
      if (cEs) {
        const msgs = Editorial.buildInviteMessages(Editorial.CURATED_GUESTS_80_20[Number(cEs.dataset.copyGuestEs)]);
        navigator.clipboard?.writeText(msgs.es);
        toast('✓ Invitación Nota al Margen ES copiada');
        return;
      }
      const cEn = e.target.closest('[data-copy-guest-en]');
      if (cEn) {
        const msgs = Editorial.buildInviteMessages(Editorial.CURATED_GUESTS_80_20[Number(cEn.dataset.copyGuestEn)]);
        navigator.clipboard?.writeText(msgs.en);
        toast('✓ Invitación EN copiada');
        return;
      }
      const cycleCur = e.target.closest('[data-cycle-curation]');
      if (cycleCur) {
        const tid = cycleCur.dataset.cycleCuration;
        state.trackCuration = state.trackCuration || {};
        const seq = ['rotacion', 'top3', 'cortina'];
        const cur = state.trackCuration[tid] || 'rotacion';
        const next = seq[(seq.indexOf(cur) + 1) % seq.length];
        state.trackCuration[tid] = next;
        saveState(next === 'cortina' ? '📌 Guardada como Cortina fija para siempre' : (next === 'top3' ? '⭐ Guardada en Top 3 semanal' : '↻ Puesta en rotación'));
        renderInspector();
        return;
      }
      const togEp = e.target.closest('[data-toggle-ep-track]');
      if (togEp) {
        const tid = togEp.dataset.toggleEpTrack;
        prog.episodeTrackIds = Array.isArray(prog.episodeTrackIds) ? [...prog.episodeTrackIds] : [];
        const pos = prog.episodeTrackIds.indexOf(tid);
        if (pos >= 0) {
          prog.episodeTrackIds.splice(pos, 1);
        } else {
          if (prog.episodeTrackIds.length >= 6) prog.episodeTrackIds.pop();
          prog.episodeTrackIds.unshift(tid);
        }
        AudioEngine.setEpisodeTracks(prog.episodeTrackIds);
        saveState(`Deck del episodio actualizado (${prog.episodeTrackIds.length}/6)`);
        renderInspector();
        return;
      }
      if (e.target.id === 'btnInspPushPreview') {
        const blk = prog.bloques.find(b => b.id === selectedBlockId);
        pushToObsFromBlock(blk);
        toast('✓ Previa actualizada');
      }
      if (e.target.id === 'btnDownloadAprobalo' || e.target.id === 'btnDownloadMarkers' || e.target.dataset.copyPack) {
        const tracks = AudioEngine.getCatalogForMode(prog.modoComercial ? 'commercial' : 'pilot');
        const pack = Editorial.buildProductPack(prog, clipMarkers, chaptersRecorded, tracks);
        if (e.target.id === 'btnDownloadAprobalo') {
          downloadJsonFile(`lote_aprobala_${prog.episodioId}.json`, pack.loteAprobalo);
          toast('✓ Descargado lote Aprobalo JSON');
        } else if (e.target.id === 'btnDownloadMarkers') {
          downloadJsonFile(`marcadores_${prog.episodioId}.json`, pack.marcadoresJson);
          toast('✓ Descargado marcadores.json');
        } else if (e.target.dataset.copyPack === 'yt') {
          navigator.clipboard?.writeText(pack.youtubeDesc); toast('✓ Copiado YouTube');
        } else if (e.target.dataset.copyPack === 'ig') {
          navigator.clipboard?.writeText(pack.igCopy); toast('✓ Copiado IG');
        } else if (e.target.dataset.copyPack === 'guest48') {
          navigator.clipboard?.writeText(pack.guestDelivery48h); toast('✓ Copiado entrega 48h');
        }
      }
    });

    document.getElementById('mesaWordInput').addEventListener('input', (e) => {
      getActiveProgram().palabraRectora = e.target.value.toUpperCase();
      saveState();
      pushToObsFromBlock(getActiveProgram().bloques.find(b => b.id === selectedBlockId));
    });
    document.getElementById('mesaYtTitleInput').addEventListener('input', (e) => {
      getActiveProgram().tituloYoutube = e.target.value;
      document.getElementById('ytTitleLen').textContent = String(e.target.value.length);
      saveState();
    });
    document.getElementById('mesaMecenasInput').addEventListener('input', (e) => {
      getActiveProgram().mecenasNombre = e.target.value;
      saveState();
    });

    document.getElementById('btnAddBlock').addEventListener('click', () => {
      const prog = getActiveProgram();
      const typeId = document.getElementById('addBlockTypeSelect').value;
      const meta = Editorial.BLOCK_TYPES.find(t => t.id === typeId) || Editorial.BLOCK_TYPES[2];
      const newId = 'blk-' + Date.now().toString(36);
      prog.bloques.push({
        id: newId,
        tipo: meta.id,
        titulo: meta.label,
        duracionSeg: meta.defaultSec,
        cifraMonumental: prog.palabraRectora || '—',
        genderRef: null,
        pistaId: prog.episodeTrackIds[0] || '',
        disenoSonoro: Editorial.DEFAULT_SOUND_DESIGN_BY_TYPE?.[meta.id] || '',
        guion: '',
        medios: [],
        notaAlMargen: meta.id === 'nota_al_margen' ? { nombre: '', oficio: '', ciudad: '', handle: '', gender: 'mujer', audioVaultId: '', audioName: '', permisoOk: false } : undefined
      });
      selectedBlockId = newId;
      saveState('✓ Bloque sumado a la escaleta');
      renderMesa();
    });

    document.getElementById('btnGoCabina').addEventListener('click', () => switchMode('cabina'));

    // Edición inline de campos dentro de Bloques
    document.getElementById('blocksList').addEventListener('input', (e) => {
      const prog = getActiveProgram();
      const f = e.target.dataset.bField;
      if (f) {
        const blk = prog.bloques.find(b => b.id === e.target.dataset.bid);
        if (!blk) return;
        blk[f] = f === 'duracionSeg' ? Math.max(5, Number(e.target.value) || 30) : e.target.value;
        saveState();
        renderRhythmAndBadges();
        return;
      }
      const gf = e.target.dataset.guestField;
      if (gf) {
        const blk = prog.bloques.find(b => b.id === e.target.dataset.bid);
        if (!blk) return;
        blk.notaAlMargen = blk.notaAlMargen || {};
        blk.notaAlMargen[gf] = e.target.value;
        saveState();
        return;
      }
      if (e.target.dataset.mediaCue) {
        const [bid, mi] = e.target.dataset.mediaCue.split(':');
        const blk = prog.bloques.find(b => b.id === bid);
        if (blk?.medios?.[Number(mi)]) {
          blk.medios[Number(mi)].cue = e.target.value;
          saveState();
        }
      }
    });

    document.getElementById('blocksList').addEventListener('change', async (e) => {
      const prog = getActiveProgram();
      if (e.target.dataset.bField) {
        renderBlocksList();
        renderRhythmAndBadges();
        return;
      }
      if (e.target.dataset.guestPreset) {
        const blk = prog.bloques.find(b => b.id === e.target.dataset.guestPreset);
        const g = Editorial.CURATED_GUESTS_80_20.find(x => x.id === e.target.value);
        if (blk && g) {
          blk.notaAlMargen = {
            ...(blk.notaAlMargen || {}),
            nombre: g.name,
            oficio: g.role,
            ciudad: g.territory,
            handle: g.handle,
            gender: g.gender
          };
          saveState('✓ Invitado cargado en Nota al Margen');
          renderBlocksList();
          renderRhythmAndBadges();
        }
        return;
      }
      if (e.target.dataset.guestAudio) {
        const blk = prog.bloques.find(b => b.id === e.target.dataset.guestAudio);
        const f = e.target.files?.[0];
        if (blk && f) {
          const rec = await Vault.addFile(f, { folder: 'Notas al Margen', rights: 'permission', name: f.name });
          blk.notaAlMargen = blk.notaAlMargen || {};
          blk.notaAlMargen.audioVaultId = rec.id;
          blk.notaAlMargen.audioName = f.name;
          await refreshVaultMedia();
          saveState('✓ Audio invitado guardado en Vault');
          renderBlocksList();
        }
        return;
      }
      if (e.target.dataset.guestPerm) {
        const blk = prog.bloques.find(b => b.id === e.target.dataset.guestPerm);
        if (blk) {
          blk.notaAlMargen = blk.notaAlMargen || {};
          blk.notaAlMargen.permisoOk = e.target.checked;
          saveState();
          renderBlocksList();
        }
        return;
      }
      if (e.target.dataset.mediaNd) {
        const [bid, mi] = e.target.dataset.mediaNd.split(':');
        const blk = prog.bloques.find(b => b.id === bid);
        if (blk?.medios?.[Number(mi)]) {
          blk.medios[Number(mi)].noDerivatives = e.target.checked;
          saveState();
        }
        return;
      }
      if (e.target.dataset.mediaTarget) {
        const [bid, mi] = e.target.dataset.mediaTarget.split(':');
        const blk = prog.bloques.find(b => b.id === bid);
        if (blk?.medios?.[Number(mi)]) {
          blk.medios[Number(mi)].target = e.target.value;
          saveState();
          previewMediaItem(blk.medios[Number(mi)], blk);
        }
      }
    });

    // Drag & Drop entre Banco y Bloques
    document.getElementById('viewMesa').addEventListener('dragstart', (e) => {
      const bankCard = e.target.closest('.bank-chip-item');
      if (bankCard) {
        e.dataTransfer.setData('text/plain', JSON.stringify({ kind: bankCard.dataset.dragType, idx: Number(bankCard.dataset.dragIdx) }));
        dragBlockId = null;
        return;
      }
      const blk = e.target.closest('.block-card');
      if (blk) {
        dragBlockId = blk.dataset.blockId;
        e.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'block', id: dragBlockId }));
      }
    });
    document.getElementById('blocksList').addEventListener('dragover', (e) => {
      const card = e.target.closest('.block-card');
      if (card) { e.preventDefault(); card.classList.add('drop-target'); }
    });
    document.getElementById('blocksList').addEventListener('dragleave', (e) => {
      const card = e.target.closest('.block-card');
      if (card) card.classList.remove('drop-target');
    });
    document.getElementById('blocksList').addEventListener('drop', (e) => {
      const card = e.target.closest('.block-card');
      if (!card) return;
      e.preventDefault();
      card.classList.remove('drop-target');
      try {
        const data = JSON.parse(e.dataTransfer.getData('text/plain'));
        const prog = getActiveProgram();
        const targetId = card.dataset.blockId;
        const targetBlk = prog.bloques.find(b => b.id === targetId);
        if (data.kind === 'block' && data.id !== targetId) {
          const fromIdx = prog.bloques.findIndex(b => b.id === data.id);
          const toIdx = prog.bloques.findIndex(b => b.id === targetId);
          if (fromIdx >= 0 && toIdx >= 0) {
            const [moved] = prog.bloques.splice(fromIdx, 1);
            prog.bloques.splice(toIdx, 0, moved);
            saveState(); renderBlocksList(); renderRhythmAndBadges();
          }
        } else if (data.kind === 'note' && targetBlk) {
          const n = state.chosenNotes[data.idx];
          if (n) {
            selectedBlockId = targetBlk.id;
            injectNoteIntoBlock(n, targetBlk);
          }
        } else if (data.kind === 'media' && targetBlk) {
          const m = state.chosenMedia[data.idx];
          if (m) {
            targetBlk.medios = targetBlk.medios || [];
            if (!targetBlk.medios.some(x => x.url === m.url)) targetBlk.medios.push({ ...m });
            saveState('✓ Medio soltado en bloque'); renderBlocksList();
          }
        }
      } catch {}
    });

    // MODO 3: CABINA DE AIRE
    document.getElementById('btnStandbyBlack')?.addEventListener('click', () => {
      if (openingPlayback) stopOpeningAir(false);
      clearOutroPlayback();
      if (activeCamMode === 'standby-black') {
        activeCamMode = 'loop';
        renderCabina();
        pushToObs();
        toast('📺 Salió de gatera · Cabina visible');
      } else {
        activeCamMode = 'standby-black';
        activeBumper = false;
        try { AudioEngine.fadeStop(0.25); } catch {}
        renderCabina();
        pushToObs();
        toast('⏸ OBS en gatera (negro limpio) · tocá Grabar en OBS y luego 🎬 Apertura (tecla A)');
      }
    });
    document.getElementById('btnPlayOpeningAir')?.addEventListener('click', toggleOpeningAir);
    document.getElementById('btnPlayLandsatAir')?.addEventListener('click', toggleLandsatAir);
    document.getElementById('btnPlayOutroAir')?.addEventListener('click', toggleOutroAir);

    document.getElementById('btnToggleGhostGuide').addEventListener('click', () => {
      const g = document.getElementById('ghost9x16Guide');
      g.classList.toggle('on');
      document.getElementById('btnToggleGhostGuide').classList.toggle('active', g.classList.contains('on'));
    });

    document.querySelectorAll('.cam-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => setCamMode(btn.dataset.cam));
    });

    document.getElementById('btnShareIphoneCam')?.addEventListener('click', async () => {
      const camUrl = new URL('camara-celu.html?v=20261216a', window.location.href).href;
      let copied = false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(camUrl);
          copied = true;
        }
      } catch {}
      if (copied) {
        toast('📱 Enlace copiado · Abrilo en Safari de tu iPhone y tocá «🪟 Transmitir ventana»');
      } else {
        window.prompt('Copiá este enlace y abrilo en tu iPhone:', camUrl);
      }
    });

    document.getElementById('btnToggleBumper').addEventListener('click', () => {
      activeBumper = !activeBumper;
      document.getElementById('btnToggleBumper').classList.toggle('btn-coral', activeBumper);
      pushToObs();
    });
    document.getElementById('cabinTransitionSelect')?.addEventListener('change', (e) => {
      state.transitionStyle = e.target.value || 'fade';
      saveState(`Transición: ${e.target.selectedOptions?.[0]?.textContent || state.transitionStyle}`);
      pushToObs();
    });

    document.getElementById('cabinBgLoopSelect')?.addEventListener('change', (e) => {
      currentBgLoop = e.target.value || 'loops/sol_pde_espuma_mar_rocas.mp4';
      currentCenterMedia = null;
      if (activeCamMode === 'obs-alpha' || activeCamMode === 'cine-16x9') activeCamMode = 'loop';
      renderCabina();
      pushToObs();
    });

    document.getElementById('cabinWorldCamSelect')?.addEventListener('change', (e) => {
      currentWorldCamId = e.target.value || 'usgs-v1';
      const cam = WORLD_LIVE_CAMS[currentWorldCamId] || WORLD_LIVE_CAMS['usgs-v1'];
      setCamMode('world-live');
      toast(`🌍 En vivo: ${cam.label}`);
    });

    document.getElementById('btnDeckPlay').addEventListener('click', () => AudioEngine.togglePlayPause());
    document.getElementById('btnDeckDuck').addEventListener('click', () => AudioEngine.toggleDuck());
    document.getElementById('btnDeckFade').addEventListener('click', () => AudioEngine.fadeStop(3.0));
    document.getElementById('btnDeckNext').addEventListener('click', () => AudioEngine.nextTrack());
    document.getElementById('btnDeckLoop').addEventListener('click', () => AudioEngine.toggleLoop());
    document.getElementById('deckVolSlider').addEventListener('input', (e) => {
      document.getElementById('deckVolPct').textContent = `${e.target.value}%`;
      AudioEngine.setVolume(Number(e.target.value) / 100);
    });
    document.getElementById('deckTracks6').addEventListener('click', (e) => {
      const b = e.target.closest('[data-play-track]');
      if (b) { AudioEngine.playTrackById(b.dataset.playTrack, 2.5).then(() => { renderCabina(); pushToObs(); }); }
    });
    document.getElementById('cartwallGrid').addEventListener('click', (e) => {
      const b = e.target.closest('[data-play-cart]');
      if (b) triggerDinesatCart(b.dataset.playCart);
    });
    document.getElementById('btnCancelMacros').addEventListener('click', () => {
      AudioEngine.cancelMacros();
      activeBumper = false;
      currentGuestCard = null;
      if (activeCamMode === 'nota') activeCamMode = 'loop';
      pushToObs();
    });

    document.getElementById('btnMacroNota').addEventListener('click', triggerNotaAlMargen);
    document.getElementById('btnGuestPause').addEventListener('click', () => AudioEngine.togglePauseGuest());
    document.getElementById('btnMacroVentana').addEventListener('click', triggerWindowInterlude);

    document.getElementById('btnCabinPrev').addEventListener('click', () => stepCabinBlock(-1));
    document.getElementById('btnCabinNext').addEventListener('click', () => stepCabinBlock(1));
    document.getElementById('btnMarkClip').addEventListener('click', markClipK);

    document.getElementById('prompterSteps').addEventListener('click', (e) => {
      const p = e.target.closest('[data-jump-cabin]');
      if (!p) return;
      if (openingPlayback) stopOpeningAir(false);
      clearOutroPlayback();
      cabinBlockIdx = Number(p.dataset.jumpCabin);
      cabinTab = 'block';
      renderCabina();
      pushToObsFromBlock(getActiveProgram().bloques[cabinBlockIdx]);
    });

    document.getElementById('btnPromptFontMinus').addEventListener('click', () => {
      prompterFontRem = Math.max(1.0, prompterFontRem - 0.15);
      document.getElementById('prompterText').style.fontSize = `${prompterFontRem}rem`;
    });
    document.getElementById('btnPromptFontPlus').addEventListener('click', () => {
      prompterFontRem = Math.min(2.4, prompterFontRem + 0.15);
      document.getElementById('prompterText').style.fontSize = `${prompterFontRem}rem`;
    });

    const recTimerBtn = document.getElementById('btnToggleRecTimer');
    recTimerBtn.addEventListener('click', () => {
      if (recTimerRunning) stopRecTimer();
      else startRecTimer();
    });
    recTimerBtn.addEventListener('dblclick', () => {
      stopRecTimer();
      recSeconds = 0;
      syncRecTimerUI();
    });

    document.querySelectorAll('[data-cab-tab]').forEach(t => {
      t.addEventListener('click', () => {
        cabinTab = t.dataset.cabTab;
        renderCabinContextColumn();
      });
    });

    document.getElementById('cabinContextList').addEventListener('click', (e) => {
      const prog = getActiveProgram();
      const blk = prog.bloques[cabinBlockIdx];
      if (e.target.id === 'btnClearCenterMedia') {
        currentCenterMedia = null;
        if (activeCamMode === 'split') activeCamMode = 'obs-alpha';
        else if (activeCamMode === 'cine-16x9') activeCamMode = 'loop';
        renderCabina();
        pushToObs();
        toast(activeCamMode === 'obs-alpha' ? '✓ Volviste a tu cámara (1 · Yo)' : '✓ Volviste a tu fondo vivo');
        return;
      }
      const jumpBtn = e.target.closest('[data-cab-tab-jump]');
      if (jumpBtn) {
        cabinTab = jumpBtn.dataset.cabTabJump || 'chosen';
        renderCabinContextColumn();
        return;
      }
      const rmChosenBtn = e.target.closest('[data-cab-remove-chosen]');
      if (rmChosenBtn) {
        const idx = Number(rmChosenBtn.dataset.cabRemoveChosen);
        if (Number.isInteger(idx) && state.chosenMedia?.[idx]) {
          state.chosenMedia.splice(idx, 1);
          saveState('✓ Quitado de Elegidas');
          renderCabinContextColumn();
        }
        return;
      }
      const unlockCabBtn = e.target.closest('[data-cab-unlock]');
      if (unlockCabBtn) {
        const [srcType, miStr] = unlockCabBtn.dataset.cabUnlock.split(':');
        const srcList = srcType === 'chosen' ? (state.chosenMedia || []) : (blk?.medios || []);
        const m = srcList[Number(miStr)];
        if (m) unlockMediaAsCriticalQuote(m.url, m);
        return;
      }
      const airBtn = e.target.closest('[data-air-media]');
      if (airBtn) {
        const parts = airBtn.dataset.airMedia.split(':');
        const srcType = parts.length === 3 ? parts[0] : 'block';
        const miStr = parts.length === 3 ? parts[1] : parts[0];
        const zone = parts.length === 3 ? parts[2] : parts[1];
        const srcList = srcType === 'chosen' ? (state.chosenMedia || []) : (blk?.medios || []);
        const m = srcList[Number(miStr)];
        if (!m || !isPlayableDirectMedia(m)) return toast('🔗 Ese enlace externo no se puede reproducir directo en OBS.');
        if (!RIGHTS_META[m.rights]?.canAir) return toast('🟡 Primero tocá «Habilitar cita c/crédito» para proyectarla');
        if (zone === 'right') {
          currentRightMedia = m;
        } else if (zone === 'center') {
          currentCenterMedia = m;
          activeCamMode = (activeCamMode === 'obs-alpha' || activeCamMode === 'split') ? 'split' : 'loop';
          if (currentRightMedia && currentRightMedia.url === m.url) {
            const altRight = (blk?.medios || []).find(x => RIGHTS_META[x.rights]?.canAir && isPlayableDirectMedia(x) && x.url !== m.url);
            currentRightMedia = altRight || DEFAULT_RIGHT_MEDIA;
          }
        } else if (zone === 'cine') {
          currentCenterMedia = m;
          activeCamMode = 'cine-16x9';
          AudioEngine.fadeStop(2.5);
        }
        activeBumper = false;
        renderCabina();
        const cueLine = (m.cue || '').trim();
        const isPhotoDoc = m.kind === 'image';
        pushToObs({
          headline: isPhotoDoc ? m.name : (blk?.titulo || m.name),
          fact: cueLine || (isPhotoDoc ? (m.credit || '') : trimWordSafe((blk?.guion || '').split('\n')[0], 108))
        });
        if (cueLine) toast(`📺 Al aire · 💬 ${cueLine}`);
        else toast(zone === 'center' ? '🎯 Foto puesta en el centro 9:16' : (zone === 'cine' ? '🎬 Foto en pantalla completa' : '📺 Foto en ala derecha'));
        return;
      }
      const gatBtn = e.target.closest('[data-launch-gatera]');
      if (gatBtn) {
        const g = state.gateras[Number(gatBtn.dataset.launchGatera)];
        if (!g) return;
        currentRightMedia = g.medios?.[0] || currentRightMedia;
        document.getElementById('prompterText').textContent = `${g.title}\n\n${g.summary}`;
        pushToObs({ kicker: '⚡ PLAN B EN GATERAS', headline: g.title, fact: g.sourceName });
        toast('⚡ Tema de Gateras al aire');
      }
    });

    // MODALES: + SUMAR Y SETUP
    document.getElementById('btnOpenSumar').addEventListener('click', () => {
      const sel = document.getElementById('sumarFolder');
      sel.innerHTML = Vault.getFolders().map(f => `<option value="${esc(f)}">${esc(f)}</option>`).join('');
      document.getElementById('sumarModal').classList.add('open');
    });
    document.getElementById('btnCloseSumar').addEventListener('click', () => {
      document.getElementById('sumarModal').classList.remove('open');
    });
    document.getElementById('btnSubmitSumar').addEventListener('click', async () => {
      const title = document.getElementById('sumarTitle').value.trim();
      const lens = document.getElementById('sumarLens').value.trim() || 'Arte';
      const url = document.getElementById('sumarUrl').value.trim();
      const folder = document.getElementById('sumarFolder').value || 'Fotos PDE';
      const summary = document.getElementById('sumarSummary').value.trim();
      const files = Array.from(document.getElementById('sumarFilesInput').files || []);

      const imgs = [];
      const vids = [];
      for (const f of files) {
        const rec = await Vault.addFile(f, { folder, rights: 'own_cc0', sourceUrl: url, name: f.name });
        if (rec.kind === 'video') vids.push({ url: rec.url, vaultId: rec.id, caption: f.name, rights: 'own_cc0', credit: 'Archivo propio' });
        else if (rec.kind === 'image') imgs.push({ url: rec.url, vaultId: rec.id, caption: f.name, rights: 'own_cc0', credit: 'Archivo propio' });
      }
      if (title || url || summary) {
        const customId = 'custom-' + Date.now().toString(36);
        state.customRadarItems.unshift({
          id: customId,
          origin: 'custom',
          feedId: 'custom',
          feedName: 'Sumado por Ariana',
          title: title || url || 'Hallazgo propio',
          link: url,
          summary: summary || title,
          publishedAt: new Date().toISOString(),
          lenses: [lens],
          images: imgs,
          videos: vids,
          cleanReaderHtml: `<p>${esc(summary || title)}</p>${url ? `<p><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a></p>` : ''}`,
          defaultRights: 'own_cc0'
        });
        selectedItemId = customId;
      }
      await refreshVaultMedia();
      await AudioEngine.refreshCustomResources();
      saveState('✓ Sumado a tu Radar y Mediateca');
      document.getElementById('sumarTitle').value = '';
      document.getElementById('sumarUrl').value = '';
      document.getElementById('sumarSummary').value = '';
      document.getElementById('sumarFilesInput').value = '';
      document.getElementById('sumarModal').classList.remove('open');
      renderAll();
    });

    // Modal Setup + Grabador de 5 Barridas + Config visual Dinesat
    function renderBarridasSetup() {
      const snap = AudioEngine.getTelemetrySnapshot();
      const cartCfg = state.cartConfig || {};
      const mediaPool = getAllSelectableMedia(null, null).filter(m => RIGHTS_META[m.rights]?.canAir);
      document.getElementById('setupBarridasList').innerHTML = Editorial.BARRIDA_SCRIPTS.map(b => {
        const saved = snap.cartSummary?.[b.slot];
        const isRec = recordingSlot === b.slot;
        const cfg = cartCfg[b.slot] || {};
        const vMode = cfg.visualMode || 'audio';
        return `<div style="border:1px solid var(--border);border-radius:7px;padding:9px 11px;background:var(--bg);display:flex;flex-direction:column;gap:6px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:6px;flex:1;min-width:210px;">
              <strong style="font-size:0.78rem;color:var(--sand);">${b.slot}</strong>
              <input type="text" class="field" data-cart-name="${b.slot}" value="${esc(cfg.customName || b.name)}" placeholder="Ej. Susurro de Whimsy" style="padding:3px 7px;font-size:0.75rem;font-weight:700;">
            </div>
            <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
              ${saved ? `<span class="r-badge r-own_cc0 tabular">${saved.durationSec.toFixed(1)}s grabada</span>` : '<span class="r-badge r-permission">Sin grabar</span>'}
              <button type="button" class="btn btn-sm ${isRec ? 'btn-coral' : 'btn-sand'}" data-rec-slot="${b.slot}">${isRec ? '⏹ Detener y guardar' : '🎙️ Grabar'}</button>
              ${saved ? `<button type="button" class="btn btn-sm" data-test-cart="${b.slot}">▶ Oír</button>` : ''}
              ${saved ? `<button type="button" class="btn btn-sm btn-ghost" data-del-cart="${b.slot}">✕</button>` : ''}
            </div>
          </div>
          <p style="font-size:0.74rem;color:var(--muted);line-height:1.4;">Texto guía: «${esc(b.text)}»</p>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding-top:4px;border-top:1px dashed var(--border);">
            <span class="label-xs" style="margin:0;">Al disparar en Cabina:</span>
            <select class="tb-select" data-cart-vmode="${b.slot}" style="font-size:0.68rem;">
              <option value="audio" ${vMode === 'audio' ? 'selected' : ''}>Solo audio (sin tocar pantalla)</option>
              <option value="bumper" ${vMode === 'bumper' ? 'selected' : ''}>🎴 Audio + Placa limpia con título</option>
              <option value="media" ${vMode === 'media' ? 'selected' : ''}>🖼️ Audio + Foto/video en Centro 9:16</option>
            </select>
            ${vMode === 'bumper' ? `
              <input type="text" class="field" data-cart-vtitle="${b.slot}" value="${esc(cfg.visualTitle || '')}" placeholder="Título en placa (ej. Susurro)" style="flex:1;min-width:140px;padding:3px 7px;font-size:0.7rem;">
              <input type="text" class="field" data-cart-vsub="${b.slot}" value="${esc(cfg.visualSub || '')}" placeholder="Bajada breve" style="flex:1;min-width:140px;padding:3px 7px;font-size:0.7rem;">
            ` : ''}
            ${vMode === 'media' ? `
              <select class="tb-select" data-cart-media="${b.slot}" style="flex:1;max-width:none;font-size:0.68rem;">
                <option value="">Elegir foto/video de Mediateca o Elegidas...</option>
                ${mediaPool.map(m => `<option value="${esc(m.url)}" ${cfg.mediaUrl === m.url ? 'selected' : ''}>[${esc(m._group)}] ${esc(String(m.name || '').slice(0, 52))}</option>`).join('')}
              </select>
            ` : ''}
          </div>
        </div>`;
      }).join('');
    }

    document.getElementById('setupBarridasList').addEventListener('input', (e) => {
      const slot = e.target.dataset.cartName || e.target.dataset.cartVtitle || e.target.dataset.cartVsub;
      if (!slot) return;
      state.cartConfig = state.cartConfig || {};
      state.cartConfig[slot] = state.cartConfig[slot] || {};
      if (e.target.dataset.cartName) state.cartConfig[slot].customName = e.target.value;
      if (e.target.dataset.cartVtitle) state.cartConfig[slot].visualTitle = e.target.value;
      if (e.target.dataset.cartVsub) state.cartConfig[slot].visualSub = e.target.value;
      saveState();
      if (currentMode === 'cabina') renderCabina();
    });
    document.getElementById('setupBarridasList').addEventListener('change', (e) => {
      const slot = e.target.dataset.cartVmode || e.target.dataset.cartMedia;
      if (!slot) return;
      state.cartConfig = state.cartConfig || {};
      state.cartConfig[slot] = state.cartConfig[slot] || {};
      if (e.target.dataset.cartVmode) {
        state.cartConfig[slot].visualMode = e.target.value;
        saveState();
        renderBarridasSetup();
      } else if (e.target.dataset.cartMedia) {
        state.cartConfig[slot].mediaUrl = e.target.value;
        saveState();
      }
      if (currentMode === 'cabina') renderCabina();
    });

    document.getElementById('btnOpenSetup').addEventListener('click', () => {
      renderBarridasSetup();
      document.getElementById('setupModal').classList.add('open');
    });
    document.getElementById('btnCloseSetup').addEventListener('click', () => {
      AudioEngine.stopMicMonitor();
      document.getElementById('setupModal').classList.remove('open');
    });
    document.getElementById('btnStartMicCheck').addEventListener('click', () => AudioEngine.startMicMonitor());
    document.getElementById('btnStopMicCheck').addEventListener('click', () => AudioEngine.stopMicMonitor());

    document.getElementById('setupBarridasList').addEventListener('click', async (e) => {
      const recBtn = e.target.closest('[data-rec-slot]');
      if (recBtn) {
        const slot = recBtn.dataset.recSlot;
        const meta = Editorial.BARRIDA_SCRIPTS.find(x => x.slot === slot);
        if (recordingSlot === slot) {
          await AudioEngine.stopRecordCart();
          recordingSlot = null;
          renderBarridasSetup();
          if (currentMode === 'cabina') renderCabina();
        } else {
          recordingSlot = slot;
          await AudioEngine.startRecordCart(slot, meta?.name || slot);
          renderBarridasSetup();
        }
        return;
      }
      const playB = e.target.closest('[data-test-cart]');
      if (playB) { AudioEngine.playCart(playB.dataset.testCart); return; }
      const delB = e.target.closest('[data-del-cart]');
      if (delB) {
        await Vault.deleteCartSlot(delB.dataset.delCart);
        await AudioEngine.refreshCustomResources();
        renderBarridasSetup();
        if (currentMode === 'cabina') renderCabina();
      }
    });

    document.getElementById('noteViewLangBar').addEventListener('click', (e) => {
      const b = e.target.closest('[data-modal-lang-view]');
      if (!b || !activeNoteModalCtx?.note) return;
      translateArticleInPlace(activeNoteModalCtx.note, b.dataset.modalLangView, true);
    });
    document.getElementById('btnCloseNoteView').addEventListener('click', () => {
      document.getElementById('noteViewModal').classList.remove('open');
      activeNoteModalCtx = null;
    });
    document.getElementById('btnNoteModalInject').addEventListener('click', () => {
      if (!activeNoteModalCtx?.note) return;
      const prog = getActiveProgram();
      const blk = prog.bloques.find(b => b.id === selectedBlockId) || prog.bloques[0];
      injectNoteIntoBlock(activeNoteModalCtx.note, blk, noteModalLangView);
      document.getElementById('noteViewModal').classList.remove('open');
      activeNoteModalCtx = null;
    });
    document.getElementById('btnNoteModalNewBlock').addEventListener('click', () => {
      if (!activeNoteModalCtx?.note) return;
      createBlockFromNote(activeNoteModalCtx.note, noteModalLangView);
      document.getElementById('noteViewModal').classList.remove('open');
      activeNoteModalCtx = null;
    });
    document.getElementById('btnNoteModalArchive').addEventListener('click', () => {
      if (!activeNoteModalCtx || activeNoteModalCtx.sourceType !== 'notes') return;
      const [moved] = state.chosenNotes.splice(activeNoteModalCtx.idx, 1);
      if (moved) {
        state.archivedNotes = state.archivedNotes || [];
        state.archivedNotes.unshift(moved);
        saveState('📦 Guardado en Archivo');
        renderMesa();
      }
      document.getElementById('noteViewModal').classList.remove('open');
      activeNoteModalCtx = null;
    });

    window.addEventListener('resize', () => {
      scaleIframeInside(document.getElementById('inspPreviewWrap'));
      scaleIframeInside(document.getElementById('cabinMonitorWrap'));
    });

    document.getElementById('btnDownloadBackup').addEventListener('click', async () => {
      const data = await Vault.exportBackupJson(state);
      downloadJsonFile(`whimsy_studio_backup_${new Date().toISOString().slice(0, 10)}.json`, data);
      toast('✓ Backup descargado');
    });

    // ATAJOS DE TECLADO FÍSICOS (DESACTIVADOS EN CAMPOS DE TEXTO)
    window.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || document.activeElement?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (zoomOpen) {
        if (e.key === 'Escape') { e.preventDefault(); closeZoomOverlay(); }
        else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (zoomView === 'visual') stepZoomMedia(-1);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          if (zoomView === 'visual') stepZoomMedia(1);
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          if (zoomView === 'visual') {
            e.preventDefault();
            stepZoomMedia(e.key === 'ArrowDown' ? 1 : -1);
          }
        }
        return;
      }

      if (currentMode === 'radar' && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openZoomOverlay('read', 0);
        return;
      }

      if (currentMode !== 'cabina') return;

      if (e.code === 'Space') {
        e.preventDefault();
        stepCabinBlock(e.shiftKey ? -1 : 1);
      } else if (e.key.toLowerCase() === 'd') {
        e.preventDefault(); AudioEngine.toggleDuck();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault(); AudioEngine.fadeStop(3.0);
      } else if (e.key.toLowerCase() === 'n') {
        e.preventDefault(); AudioEngine.nextTrack();
      } else if (e.key.toLowerCase() === 'p') {
        e.preventDefault();
        const snap = AudioEngine.getTelemetrySnapshot();
        if (snap.guestPlaying || snap.guestDuration > 0 && snap.macroState === 'guest_playing') AudioEngine.togglePauseGuest();
        else triggerNotaAlMargen();
      } else if (e.key.toLowerCase() === 'w') {
        e.preventDefault(); triggerWindowInterlude();
      } else if (e.key.toLowerCase() === 'a') {
        e.preventDefault(); toggleOpeningAir();
      } else if (e.key.toLowerCase() === 'l') {
        e.preventDefault(); toggleLandsatAir();
      } else if (e.key.toLowerCase() === 'e') {
        e.preventDefault(); toggleOutroAir();
      } else if (e.key.toLowerCase() === 'k') {
        e.preventDefault(); markClipK();
      } else if (e.key === '1') {
        e.preventDefault(); setCamMode('obs-alpha');
      } else if (e.key === '2') {
        e.preventDefault(); setCamMode('iphone-cam');
      } else if (e.key === '3') {
        e.preventDefault(); setCamMode('split');
      } else if (e.key === '4') {
        e.preventDefault(); setCamMode('loop');
      } else if (e.key === '5') {
        e.preventDefault(); setCamMode('world-live');
      } else if (e.key.toLowerCase() === 'c') {
        e.preventDefault();
        const cycle = ['obs-alpha', 'iphone-cam', 'split', 'loop'];
        setCamMode(cycle[(cycle.indexOf(activeCamMode) + 1) % cycle.length]);
      } else if (e.key.toLowerCase() === 'v') {
        e.preventDefault();
        setCamMode(activeCamMode === 'cine-16x9' ? 'loop' : 'cine-16x9');
      } else if (/^F[1-6]$/.test(e.key)) {
        e.preventDefault(); triggerDinesatCart(e.key);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        AudioEngine.cancelMacros();
        activeBumper = false;
        activeCamMode = 'loop';
        currentGuestCard = null;
        renderCabina(); pushToObs();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
