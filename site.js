/* WHIMSY POV + LA MINUTA W — Archivo vivo, Visor lite y Medición UTM */
(function () {
  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  // Captura liviana de UTMs + gancho para GA4 cuando esté activo
  const utmParams = new URLSearchParams(window.location.search);
  const utmContext = {};
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].forEach((k) => {
    const val = utmParams.get(k);
    if (val) {
      utmContext[k] = val;
      try { sessionStorage.setItem('whimsy_' + k, val); } catch {}
    } else {
      try {
        const stored = sessionStorage.getItem('whimsy_' + k);
        if (stored) utmContext[k] = stored;
      } catch {}
    }
  });

  window.whimsyTrack = function (eventName, params = {}) {
    const payload = { ...utmContext, ...params };
    if (typeof window.gtag === 'function') {
      try { window.gtag('event', eventName, payload); } catch {}
    }
  };

  const state = {
    data: null,
    activeFilter: 'todos',
    query: '',
    heroVideoId: 'nVfw1EuRiDA',
    shown16x9: 6,
    shown9x16: 4,
    shownMinutas: 6
  };

  const dom = {
    pulseText: document.getElementById('pulseText'),
    heroStage: document.getElementById('heroPlayerStage'),
    heroEyebrow: document.getElementById('heroEyebrow'),
    heroTitle: document.getElementById('heroTitle'),
    heroSummary: document.getElementById('heroSummary'),
    heroTrastienda: document.getElementById('heroTrastienda'),
    heroTrastiendaDetails: document.getElementById('heroTrastiendaDetails'),
    heroYtLink: document.getElementById('heroYtLink'),
    heroCopyBtn: document.getElementById('heroCopyLink'),
    quickRail: document.getElementById('quickRail'),
    filterPills: document.getElementById('filterPills'),
    searchInput: document.getElementById('archiveSearch'),
    band16x9: document.getElementById('band16x9'),
    grid16x9: document.getElementById('grid16x9'),
    more16x9Btn: document.getElementById('btnMore16x9'),
    arbolesNote: document.getElementById('arbolesNote'),
    band9x16: document.getElementById('band9x16'),
    grid9x16: document.getElementById('grid9x16'),
    more9x16Btn: document.getElementById('btnMore9x16'),
    bandMinutas: document.getElementById('bandMinutas'),
    gridMinutas: document.getElementById('gridMinutas'),
    moreMinutasBtn: document.getElementById('btnMoreMinutas'),
    shortModal: document.getElementById('shortModal'),
    shortModalTitle: document.getElementById('shortModalTitle'),
    shortModalFrame: document.getElementById('shortModalFrame'),
    shortModalYtLink: document.getElementById('shortModalYtLink'),
    shortModalClose: document.getElementById('shortModalClose')
  };

  function isMobileViewport() {
    return window.innerWidth <= 720;
  }

  function thumbUrl(id) {
    return `https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg`;
  }

  function stopHeroEmbedIfPlaying() {
    const v = state.data?.videos?.find(item => item.id === state.heroVideoId);
    if (v) renderHeroLitePoster(v);
  }

  function renderHeroLitePoster(video) {
    dom.heroStage.innerHTML = `
      <button type="button" class="lite-player-btn" id="btnPlayHeroLite" aria-label="Reproducir ${esc(video.title)}">
        <img src="${thumbUrl(video.id)}" alt="${esc(video.title)}" fetchpriority="high">
        <span class="play-badge"><span class="play-triangle"></span></span>
        <span class="player-duration-tag">${esc(video.duration_label || 'Video')}</span>
      </button>
    `;
    const playBtn = document.getElementById('btnPlayHeroLite');
    if (playBtn) {
      playBtn.addEventListener('click', () => activateHeroEmbed(video));
    }
  }

  function activateHeroEmbed(video) {
    closeShortModal();
    dom.heroStage.innerHTML = `
      <iframe
        src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.id)}?autoplay=1&rel=0"
        title="${esc(video.title)}"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        allowfullscreen>
      </iframe>
    `;
    window.whimsyTrack('play_episode_16x9', { video_id: video.id, video_title: video.title });
  }

  function selectHeroVideo(videoId, autoPlay = false, scrollTop = false) {
    const video = state.data?.videos?.find(v => v.id === videoId) || state.data?.videos?.[0];
    if (!video) return;

    state.heroVideoId = video.id;
    const seriesLabel = video.series === 'teloleo'
      ? 'TeLoLeo · Lectura'
      : video.series === 'arboles'
        ? 'Árboles Puros'
        : 'Episodio en vivo';

    dom.heroEyebrow.textContent = `${seriesLabel} · ${video.duration_label || '16:9'}`;
    dom.heroTitle.textContent = video.title;
    dom.heroSummary.textContent = video.summary || 'Episodio completo del archivo de Whimsy POV en YouTube.';
    dom.heroYtLink.href = video.url;

    const trastienda = Array.isArray(video.trastienda) ? video.trastienda : [];
    if (trastienda.length) {
      dom.heroTrastiendaDetails.style.display = 'block';
      dom.heroTrastienda.innerHTML = trastienda.map((item) => {
        if (item.videoId) {
          return `<div class="trastienda-item">
            <button type="button" class="trastienda-link" data-jump-video="${esc(item.videoId)}">${esc(item.label)} →</button>
            ${item.note ? `<small>${esc(item.note)}</small>` : ''}
          </div>`;
        }
        if (item.url) {
          return `<div class="trastienda-item">
            <a class="trastienda-link" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.label)} ↗</a>
            ${item.note ? `<small>${esc(item.note)}</small>` : ''}
          </div>`;
        }
        return `<div class="trastienda-item">
          <span>${esc(item.label)}</span>
          ${item.note ? `<small>${esc(item.note)}</small>` : ''}
        </div>`;
      }).join('');
    } else {
      dom.heroTrastiendaDetails.style.display = 'block';
      dom.heroTrastienda.innerHTML = `<div class="trastienda-item">
        <a class="trastienda-link" href="#minuta-w">Leer entregas de La minuta W en Substack →</a>
        <small>Ensayos escritos que acompañan y expanden los episodios.</small>
      </div>`;
    }

    if (window.innerWidth > 720) {
      dom.heroTrastiendaDetails.setAttribute('open', '');
    } else {
      dom.heroTrastiendaDetails.removeAttribute('open');
    }

    if (autoPlay) activateHeroEmbed(video);
    else renderHeroLitePoster(video);

    updateUrlParam(video.id);
    renderQuickRail();

    if (scrollTop) {
      document.getElementById('visor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function updateUrlParam(videoId) {
    try {
      const next = new URL(window.location.href);
      if (videoId) next.searchParams.set('v', videoId);
      else next.searchParams.delete('v');
      window.history.replaceState({}, '', next.toString());
    } catch {}
  }

  function openShortModal(video) {
    if (!video) return;
    stopHeroEmbedIfPlaying();
    dom.shortModalTitle.textContent = video.title;
    dom.shortModalYtLink.href = video.url;
    dom.shortModalFrame.innerHTML = `
      <iframe
        src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.id)}?autoplay=1&rel=0"
        title="${esc(video.title)}"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        allowfullscreen>
      </iframe>
    `;
    dom.shortModal.classList.add('is-open');
    dom.shortModal.setAttribute('aria-hidden', 'false');
    updateUrlParam(video.id);
    window.whimsyTrack('play_short_9x16', { video_id: video.id, video_title: video.title });
  }

  function closeShortModal() {
    if (!dom.shortModal.classList.contains('is-open')) return;
    dom.shortModal.classList.remove('is-open');
    dom.shortModal.setAttribute('aria-hidden', 'true');
    dom.shortModalFrame.innerHTML = '';
  }

  function openVideoById(videoId, autoPlay = true) {
    const v = state.data?.videos?.find(item => item.id === videoId);
    if (!v) return;
    if (v.aspect === '9:16') openShortModal(v);
    else selectHeroVideo(v.id, autoPlay, true);
  }

  function renderQuickRail() {
    const picks = (state.data?.videos || [])
      .filter(v => v.aspect === '16:9')
      .slice(0, 4);
    const displayPicks = picks.slice(0, 3);
    dom.quickRail.innerHTML = displayPicks.map(v => `
      <button type="button" class="quick-chip ${v.id === state.heroVideoId ? 'is-active' : ''}" data-pick-hero="${esc(v.id)}">
        <img src="${thumbUrl(v.id)}" alt="" loading="lazy">
        <span class="quick-chip-meta">
          <span class="quick-chip-title">${esc(v.title)}</span>
          <span class="quick-chip-sub">${esc(v.duration_label)} · Ver aquí</span>
        </span>
      </button>
    `).join('');
  }

  function matchQuery(text, q) {
    if (!q) return true;
    return String(text || '').toLowerCase().includes(q);
  }

  function getFilteredData() {
    const allVideos = state.data?.videos || [];
    const allMinutas = state.data?.minutas || [];
    const q = state.query.trim().toLowerCase();

    const videos = allVideos.filter(v => {
      if (!matchQuery(`${v.title} ${v.summary}`, q)) return false;
      if (state.activeFilter === 'episodios') return v.aspect === '16:9' && v.series !== 'teloleo';
      if (state.activeFilter === 'teloleo') return v.series === 'teloleo';
      if (state.activeFilter === 'arboles') return v.series === 'arboles';
      if (state.activeFilter === 'shorts') return v.aspect === '9:16';
      if (state.activeFilter === 'minutas') return false;
      return true;
    });

    const minutas = (state.activeFilter === 'todos' || state.activeFilter === 'minutas')
      ? allMinutas.filter(m => matchQuery(`${m.title} ${m.dialogue} ${m.summary}`, q))
      : [];

    return { videos, minutas };
  }

  function renderFilterPills() {
    const allVideos = state.data?.videos || [];
    const allMinutas = state.data?.minutas || [];
    const counts = {
      todos: allVideos.length + allMinutas.length,
      episodios: allVideos.filter(v => v.aspect === '16:9' && v.series !== 'teloleo').length,
      teloleo: allVideos.filter(v => v.series === 'teloleo').length,
      arboles: allVideos.filter(v => v.series === 'arboles').length,
      shorts: allVideos.filter(v => v.aspect === '9:16').length,
      minutas: allMinutas.length
    };

    const defs = [
      ['todos', 'Todos'],
      ['episodios', 'Episodios 16:9'],
      ['teloleo', 'TeLoLeo'],
      ['arboles', 'Árboles'],
      ['shorts', 'Shorts 9:16'],
      ['minutas', 'La minuta W']
    ];

    dom.filterPills.innerHTML = defs.map(([key, label]) => `
      <button type="button" class="filter-pill ${state.activeFilter === key ? 'is-active' : ''}" data-filter="${key}">
        <span>${label}</span>
        <span class="filter-count">${key === 'arboles' && counts[key] === 0 ? 'S01' : counts[key]}</span>
      </button>
    `).join('');
  }

  function renderArchive() {
    const { videos, minutas } = getFilteredData();
    const horiz = videos.filter(v => v.aspect === '16:9');
    const vert = videos.filter(v => v.aspect === '9:16');

    // Nota informativa de Árboles si se filtra ese carril
    if (state.activeFilter === 'arboles' && horiz.length === 0 && vert.length === 0) {
      dom.arbolesNote.hidden = false;
      dom.band16x9.hidden = false;
      const relatedTrees = (state.data?.videos || []).filter(v =>
        /(Siete días|El vértigo del borde|geometría secreta|tensión del vacío)/i.test(v.title) && v.aspect === '16:9'
      ).slice(0, 3);
      dom.grid16x9.innerHTML = relatedTrees.map(renderCard16x9).join('');
      dom.more16x9Btn.hidden = true;
      dom.band9x16.hidden = true;
      dom.bandMinutas.hidden = true;
      return;
    }
    dom.arbolesNote.hidden = true;

    // Banda 16:9
    if (state.activeFilter === 'minutas' || state.activeFilter === 'shorts') {
      dom.band16x9.hidden = true;
    } else {
      dom.band16x9.hidden = false;
      const limit16 = state.query ? horiz.length : state.shown16x9;
      const slice16 = horiz.slice(0, limit16);
      dom.grid16x9.innerHTML = slice16.length
        ? slice16.map(renderCard16x9).join('')
        : '<div class="empty-state">No hay episodios horizontales que coincidan con esa búsqueda.</div>';
      const remaining16 = horiz.length - slice16.length;
      dom.more16x9Btn.hidden = remaining16 <= 0;
      if (remaining16 > 0) {
        dom.more16x9Btn.textContent = `Ver ${Math.min(12, remaining16)} más (${remaining16} disponibles)`;
      }
    }

    // Banda 9:16
    if (state.activeFilter === 'minutas' || state.activeFilter === 'episodios') {
      dom.band9x16.hidden = true;
    } else {
      dom.band9x16.hidden = false;
      const defaultMobileCount = isMobileViewport() ? Math.max(state.shown9x16, 8) : state.shown9x16;
      const limit9 = state.query ? vert.length : defaultMobileCount;
      const slice9 = vert.slice(0, limit9);
      dom.grid9x16.innerHTML = slice9.length
        ? slice9.map(renderCard9x16).join('')
        : '<div class="empty-state">No hay videos verticales que coincidan con esa búsqueda.</div>';
      const remaining9 = vert.length - slice9.length;
      dom.more9x16Btn.hidden = remaining9 <= 0;
      if (remaining9 > 0) {
        dom.more9x16Btn.textContent = `Ver ${Math.min(12, remaining9)} cortes más (${remaining9} disponibles)`;
      }
    }

    // Banda La Minuta W
    if (state.activeFilter !== 'todos' && state.activeFilter !== 'minutas') {
      dom.bandMinutas.hidden = true;
    } else {
      dom.bandMinutas.hidden = false;
      const limitM = (state.query || state.activeFilter === 'minutas') ? minutas.length : state.shownMinutas;
      const sliceM = minutas.slice(0, limitM);
      dom.gridMinutas.innerHTML = sliceM.length
        ? sliceM.map(renderCardMinuta).join('')
        : '<div class="empty-state">No hay entregas de La minuta W que coincidan con esa búsqueda.</div>';
      const remainingM = minutas.length - sliceM.length;
      dom.moreMinutasBtn.hidden = remainingM <= 0;
      if (remainingM > 0) {
        dom.moreMinutasBtn.textContent = `Ver las ${minutas.length} entregas de La minuta W`;
      }
    }
  }

  function renderCard16x9(v) {
    const isArbol = v.series === 'arboles';
    const isTeloleo = v.series === 'teloleo';
    const badgeTxt = isArbol ? 'Árboles' : isTeloleo ? 'TeLoLeo' : 'Episodio';
    return `
      <article class="card-16x9 ${isArbol ? 'is-arboles' : ''} ${isTeloleo ? 'is-teloleo' : ''}">
        <button type="button" class="card-thumb-btn" data-open-video="${esc(v.id)}" aria-label="Ver ${esc(v.title)}">
          <img src="${thumbUrl(v.id)}" alt="${esc(v.title)}" loading="lazy">
          <span class="card-series-corner ${isArbol ? 'is-sage' : ''}">${badgeTxt}</span>
          <span class="card-badge-corner">${esc(v.duration_label || 'Video')}</span>
        </button>
        <div class="card-body">
          <button type="button" class="card-title-btn" data-open-video="${esc(v.id)}">${esc(v.title)}</button>
          ${v.summary ? `<p class="card-summary">${esc(v.summary)}</p>` : ''}
          <div class="card-foot">
            <button type="button" class="card-title-btn" style="font-size:0.76rem;color:inherit;" data-open-video="${esc(v.id)}">Reproducir arriba ↑</button>
            <a class="card-yt-link" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">YouTube ↗</a>
          </div>
        </div>
      </article>
    `;
  }

  function renderCard9x16(v) {
    const isTeloleo = v.series === 'teloleo';
    const tag = isTeloleo ? 'TeLoLeo' : 'Short 9:16';
    return `
      <article class="card-9x16 ${isTeloleo ? 'is-teloleo' : ''}">
        <button type="button" class="short-poster-btn" data-open-video="${esc(v.id)}" aria-label="Abrir corte vertical ${esc(v.title)}">
          <img src="${thumbUrl(v.id)}" alt="${esc(v.title)}" loading="lazy">
          <span class="short-play-pill">▶ ${esc(v.duration_label || 'Short')}</span>
          <div class="short-overlay-meta">
            <span class="short-tag">${tag}</span>
            <h4 class="short-title">${esc(v.title)}</h4>
          </div>
        </button>
        ${isTeloleo && v.summary ? `<div class="short-footer-note">${esc(v.summary)}</div>` : ''}
      </article>
    `;
  }

  function renderCardMinuta(m) {
    return `
      <article class="card-minuta">
        <div class="minuta-top">
          <span class="minuta-num">Entrega #${String(m.number || '').padStart(2, '0')}</span>
          <span>${esc(m.date_label || '')}</span>
        </div>
        <h4 class="minuta-title"><a href="${esc(m.url)}" target="_blank" rel="noopener noreferrer">${esc(m.title)}</a></h4>
        ${m.dialogue ? `<p class="minuta-dialogue">${esc(m.dialogue)}</p>` : ''}
        ${m.summary ? `<p class="minuta-summary">${esc(m.summary)}</p>` : ''}
        <a class="minuta-read" href="${esc(m.url)}" target="_blank" rel="noopener noreferrer">Leer en Substack ↗</a>
      </article>
    `;
  }

  function applyQuickFilter(filterName) {
    state.activeFilter = filterName;
    renderFilterPills();
    renderArchive();
    document.getElementById('archivo')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function wireEvents() {
    document.addEventListener('click', (ev) => {
      const openVidBtn = ev.target.closest('[data-open-video]');
      if (openVidBtn) {
        openVideoById(openVidBtn.dataset.openVideo, true);
        return;
      }
      const jumpBtn = ev.target.closest('[data-jump-video]');
      if (jumpBtn) {
        openVideoById(jumpBtn.dataset.jumpVideo, true);
        return;
      }
      const pickHero = ev.target.closest('[data-pick-hero]');
      if (pickHero) {
        selectHeroVideo(pickHero.dataset.pickHero, true, false);
        return;
      }
      const filterBtn = ev.target.closest('[data-filter]');
      if (filterBtn) {
        state.activeFilter = filterBtn.dataset.filter;
        renderFilterPills();
        renderArchive();
        window.whimsyTrack('filter_archive', { filter: state.activeFilter });
        return;
      }
      const quickNav = ev.target.closest('[data-quick-filter]');
      if (quickNav) {
        applyQuickFilter(quickNav.dataset.quickFilter);
      }
    });

    dom.searchInput.addEventListener('input', (ev) => {
      state.query = ev.target.value || '';
      renderArchive();
    });

    dom.more16x9Btn.addEventListener('click', () => {
      state.shown16x9 += 12;
      renderArchive();
    });

    dom.more9x16Btn.addEventListener('click', () => {
      state.shown9x16 += 12;
      renderArchive();
    });

    dom.moreMinutasBtn.addEventListener('click', () => {
      state.shownMinutas = (state.data?.minutas || []).length;
      renderArchive();
    });

    dom.heroCopyBtn.addEventListener('click', async () => {
      const shareUrl = `${window.location.origin}${window.location.pathname}?v=${encodeURIComponent(state.heroVideoId)}`;
      try {
        await navigator.clipboard.writeText(shareUrl);
        dom.heroCopyBtn.textContent = '✓ Enlace copiado';
        setTimeout(() => { dom.heroCopyBtn.textContent = 'Copiar enlace directo'; }, 2200);
      } catch {
        dom.heroCopyBtn.textContent = shareUrl;
      }
    });

    dom.shortModalClose.addEventListener('click', closeShortModal);
    dom.shortModal.addEventListener('click', (ev) => {
      if (ev.target === dom.shortModal) closeShortModal();
    });
    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') closeShortModal();
    });
  }

  async function init() {
    wireEvents();
    try {
      const res = await fetch(`content.json?v=20261214a`, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      state.data = await res.json();
    } catch {
      dom.pulseText.textContent = 'Whimsy POV · Substack y YouTube';
      return;
    }

    const stats = state.data.stats || {};
    const ytTotal = stats.youtube_total_published || (state.data.videos || []).length;
    const mwTotal = stats.substack_total_published || (state.data.minutas || []).length;
    dom.pulseText.textContent = `${ytTotal} videos · ${mwTotal} entregas de La minuta W`;

    const requestedVideoId = utmParams.get('v');
    const initialVideo = (requestedVideoId && state.data.videos.find(v => v.id === requestedVideoId)) || state.data.videos[0];
    if (initialVideo) {
      if (requestedVideoId && initialVideo.aspect === '9:16') {
        selectHeroVideo(state.data.videos[0].id, false, false);
        openShortModal(initialVideo);
      } else {
        selectHeroVideo(initialVideo.id, false, false);
      }
    }

    renderFilterPills();
    renderArchive();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
