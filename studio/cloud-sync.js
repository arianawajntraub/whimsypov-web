(function () {
  window.WhimsyStudio = window.WhimsyStudio || {};

  const SYNC_URL = 'https://whimsy-studio-sync.943ari.workers.dev';
  const SYNC_KEY = '1a0e2385ec91152ab8d7857a50ee5255';
  const META_TS_KEY = 'whimsy_studio_v10_cloud_ts';
  const META_REV_KEY = 'whimsy_studio_v10_cloud_rev';
  const DEVICE_ID_KEY = 'whimsy_studio_v10_device_id';

  let cfg = {
    getState: () => null,
    onRemoteState: () => {},
    onToast: () => {},
    isBusyEditing: () => false,
    buttonEl: null
  };

  let initialized = false;
  let pushTimer = null;
  let dirtyPending = false;
  let syncInFlight = null;
  let pendingRemoteState = null;

  function getDeviceId() {
    try {
      let id = localStorage.getItem(DEVICE_ID_KEY);
      if (!id) {
        id = `dev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        localStorage.setItem(DEVICE_ID_KEY, id);
      }
      return id;
    } catch {
      return 'dev_mem';
    }
  }

  function getLocalTs() {
    try { return Number(localStorage.getItem(META_TS_KEY)) || 0; } catch { return 0; }
  }

  function getLocalRev() {
    try { return Number(localStorage.getItem(META_REV_KEY)) || 0; } catch { return 0; }
  }

  function setLocalMeta(ts, rev) {
    try {
      if (ts !== undefined && ts !== null) localStorage.setItem(META_TS_KEY, String(Number(ts) || 0));
      if (rev !== undefined && rev !== null) localStorage.setItem(META_REV_KEY, String(Number(rev) || 0));
    } catch {}
  }

  function formatTimeShort(ts) {
    try {
      const d = ts ? new Date(Number(ts)) : new Date();
      return d.toLocaleTimeString('es-UY', { hour12: false, hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  function setUi(mode, customTitle) {
    const btn = cfg.buttonEl || document.getElementById('btnCloudSync');
    if (!btn) return;
    btn.classList.remove('btn-sage', 'btn-sand');
    if (mode === 'ok') {
      const hhmm = formatTimeShort(getLocalTs() || Date.now());
      btn.textContent = '☁️ Nube OK';
      btn.classList.add('btn-sage');
      btn.title = customTitle || `Sincronizado entre iPad y Mac · Última vez: ${hhmm} (tocá para actualizar)`;
    } else if (mode === 'pushing') {
      btn.textContent = '☁️ Guardando…';
      btn.title = customTitle || 'Subiendo tus cambios a la nube…';
    } else if (mode === 'pulling') {
      btn.textContent = '☁️ Sincronizando…';
      btn.title = customTitle || 'Buscando cambios en tu otro dispositivo…';
    } else if (mode === 'offline') {
      btn.textContent = '☁️ Sin red';
      btn.title = customTitle || 'Sin conexión a internet ahora · Se guarda local y se sube al volver la señal';
    }
  }

  function sanitizeMediaList(list) {
    if (!Array.isArray(list)) return [];
    return list.map((m) => {
      if (!m || typeof m !== 'object') return m;
      const clean = { ...m };
      if ('peerDataUrl' in clean) delete clean.peerDataUrl;
      if (typeof clean.url === 'string' && clean.url.startsWith('blob:')) {
        clean.url = '';
      }
      return clean;
    });
  }

  function sanitizeForCloud(state) {
    const cloned = JSON.parse(JSON.stringify(state || {}));
    if (Array.isArray(cloned.chosenMedia)) {
      cloned.chosenMedia = sanitizeMediaList(cloned.chosenMedia);
    }
    if (Array.isArray(cloned.chosenNotes)) {
      cloned.chosenNotes = cloned.chosenNotes.map((n) => (
        n && typeof n === 'object' ? { ...n, images: sanitizeMediaList(n.images) } : n
      ));
    }
    if (Array.isArray(cloned.programs)) {
      cloned.programs = cloned.programs.map((p) => (
        p && typeof p === 'object'
          ? {
              ...p,
              bloques: Array.isArray(p.bloques)
                ? p.bloques.map((b) => (b && typeof b === 'object' ? { ...b, medios: sanitizeMediaList(b.medios) } : b))
                : []
            }
          : p
      ));
    }
    return cloned;
  }

  function hasMeaningfulLocalData(st) {
    if (!st || typeof st !== 'object') return false;
    return (
      (Array.isArray(st.savedIds) && st.savedIds.length > 0) ||
      (Array.isArray(st.gateras) && st.gateras.length > 0) ||
      (Array.isArray(st.chosenNotes) && st.chosenNotes.length > 0) ||
      (Array.isArray(st.chosenMedia) && st.chosenMedia.length > 0) ||
      (Array.isArray(st.customRadarItems) && st.customRadarItems.length > 0) ||
      (Array.isArray(st.archivedNotes) && st.archivedNotes.length > 0) ||
      (Array.isArray(st.programs) && st.programs.length > 1) ||
      Object.keys(st.itemNotes || {}).length > 0 ||
      Object.keys(st.rightsOverrides || {}).length > 0 ||
      getLocalTs() > 0
    );
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, {
        ...options,
        signal: ctrl.signal,
        cache: 'no-store'
      });
    } finally {
      clearTimeout(timer);
    }
  }

  function applyPendingIfReady() {
    if (!pendingRemoteState) return;
    if (cfg.isBusyEditing && cfg.isBusyEditing()) return;
    const cloud = pendingRemoteState;
    pendingRemoteState = null;
    setLocalMeta(cloud.updatedAt, cloud.rev);
    cfg.onRemoteState(cloud.state, { reason: 'deferred', updatedAt: cloud.updatedAt });
    setUi('ok');
  }

  async function pushNow(rawState) {
    const st = rawState || (cfg.getState ? cfg.getState() : null);
    if (!st || !Array.isArray(st.programs) || !st.programs.length) return;
    setUi('pushing');
    const ts = getLocalTs() || Date.now();
    setLocalMeta(ts, null);

    try {
      const res = await fetchWithTimeout(`${SYNC_URL}/api/state`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Whimsy-Key': SYNC_KEY
        },
        body: JSON.stringify({
          updatedAt: ts,
          deviceId: getDeviceId(),
          state: sanitizeForCloud(st)
        })
      }, 6500);

      if (res.status === 409) {
        const conflictData = await res.json().catch(() => null);
        if (conflictData && conflictData.state) {
          dirtyPending = false;
          setLocalMeta(conflictData.updatedAt, conflictData.rev);
          cfg.onRemoteState(conflictData.state, { reason: 'conflict', updatedAt: conflictData.updatedAt });
          cfg.onToast('☁️ Se trajo una versión más reciente desde tu otro dispositivo');
          setUi('ok');
          return;
        }
      }

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      dirtyPending = false;
      setLocalMeta(data.updatedAt || ts, data.rev);
      setUi('ok');
    } catch {
      dirtyPending = true;
      setUi('offline');
    }
  }

  async function syncNow({ reason = 'auto' } = {}) {
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async () => {
      if (dirtyPending && reason !== 'boot') {
        await pushNow();
        return;
      }
      setUi('pulling');
      try {
        const res = await fetchWithTimeout(`${SYNC_URL}/api/state`, {
          method: 'GET',
          headers: { 'X-Whimsy-Key': SYNC_KEY }
        }, 4500);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const cloud = await res.json();
        const localState = cfg.getState ? cfg.getState() : null;
        const localTs = getLocalTs();

        if (cloud.empty) {
          if (hasMeaningfulLocalData(localState) || reason === 'manual') {
            await pushNow(localState);
          } else {
            setUi('ok');
          }
          return;
        }

        const cloudTs = Number(cloud.updatedAt || 0);
        const cloudRev = Number(cloud.rev || 0);
        const localRev = getLocalRev();
        const isFreshEmptyDevice = !hasMeaningfulLocalData(localState) && localTs === 0;

        if (cloudTs > localTs || (cloudRev > 0 && cloudRev > localRev) || isFreshEmptyDevice) {
          if (reason === 'poll' && cfg.isBusyEditing && cfg.isBusyEditing()) {
            pendingRemoteState = cloud;
            setUi('ok', 'Hay cambios nuevos de tu otro dispositivo · Se aplican al salir del cuadro de texto');
            return;
          }
          pendingRemoteState = null;
          dirtyPending = false;
          const applied = cfg.onRemoteState(cloud.state, { reason, updatedAt: cloudTs, rev: cloudRev });
          if (applied !== false) {
            setLocalMeta(cloudTs, cloudRev);
          }
          setUi('ok');
          if (reason === 'manual') {
            cfg.onToast('☁️ Actualizado con lo último de tu otro dispositivo');
          }
        } else if (localTs > cloudTs && reason !== 'manual') {
          await pushNow(localState);
        } else if (reason === 'manual' && cloud.state) {
          pendingRemoteState = null;
          dirtyPending = false;
          const applied = cfg.onRemoteState(cloud.state, { reason, updatedAt: cloudTs, rev: cloudRev });
          if (applied !== false) {
            setLocalMeta(cloudTs, cloudRev);
          }
          setUi('ok');
          cfg.onToast('☁️ Recargado desde la nube (todo al día)');
        } else {
          dirtyPending = false;
          setUi('ok');
        }
      } catch {
        setUi('offline');
      } finally {
        syncInFlight = null;
      }
    })();
    return syncInFlight;
  }

  function notifyLocalSave(state) {
    setLocalMeta(Date.now(), null);
    dirtyPending = true;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      pushNow(state);
    }, 1400);
  }

  function init(options = {}) {
    cfg = { ...cfg, ...options };
    if (!initialized) {
      initialized = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') syncNow({ reason: 'focus' });
      });
      document.addEventListener('focusout', () => {
        setTimeout(applyPendingIfReady, 150);
      });
      window.addEventListener('online', () => {
        if (dirtyPending) pushNow(cfg.getState ? cfg.getState() : null);
        else syncNow({ reason: 'online' });
      });
      setInterval(() => {
        if (document.visibilityState === 'visible') syncNow({ reason: 'poll' });
      }, 45000);
    }
    setUi('ok');
  }

  async function requestAirDraft(payload) {
    try {
      const res = await fetchWithTimeout(`${SYNC_URL}/api/draft`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Whimsy-Key': SYNC_KEY
        },
        body: JSON.stringify(payload || {})
      }, 32000);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        return {
          ok: false,
          error: data.error || `http_${res.status}`,
          message: data.message || `Error ${res.status}`
        };
      }
      return data;
    } catch (err) {
      return {
        ok: false,
        error: 'network',
        message: err?.name === 'AbortError' ? 'Tardó demasiado en responder' : 'Sin conexión'
      };
    }
  }

  window.WhimsyStudio.CloudSync = {
    init,
    syncNow,
    pushNow,
    notifyLocalSave,
    requestAirDraft
  };
})();
