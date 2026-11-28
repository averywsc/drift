/* ==========================================================================
   Drift Unified World Bridge
   Connects embedded worlds seamlessly to the main Drift shell:
   - Synchronizes sound mute/volume across Web Audio contexts
   - Enables Save PNG capture even on WebGL canvases
   - Forwards keyboard shortcuts (arrows, G, H, F, M, Escape) to Drift
   - Syncs idle/drag/hide UI states
   ========================================================================== */
(() => {
  'use strict';

  const embedded = window.parent !== window || location.search.includes('embed=1');
  if (embedded) {
    document.documentElement.classList.add('drift-embed');
  }

  /* ---- 1. Patch WebGL getContext so Save PNG always works ---- */
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
      attrs = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true });
    }
    return origGetContext.call(this, type, attrs);
  };

  /* ---- 2. Track Web AudioContexts for unified master mute/volume ---- */
  const audioContexts = [];
  let masterSoundOn = true;
  let masterVol = 0.6;

  const wrapAC = (Ctor) => {
    if (!Ctor || Ctor.__driftWrapped) return Ctor;
    const Wrapped = function (...args) {
      const ctx = new Ctor(...args);
      audioContexts.push(ctx);
      if (!masterSoundOn && ctx.state === 'running') {
        ctx.suspend().catch(() => {});
      }
      return ctx;
    };
    Wrapped.prototype = Ctor.prototype;
    Object.setPrototypeOf(Wrapped, Ctor);
    Wrapped.__driftWrapped = true;
    return Wrapped;
  };
  if (window.AudioContext) window.AudioContext = wrapAC(window.AudioContext);
  if (window.webkitAudioContext) window.webkitAudioContext = wrapAC(window.webkitAudioContext);

  const applySound = (on) => {
    masterSoundOn = !!on;
    // Sync any native sound toggle button if present
    const btn = document.getElementById('snd') || document.getElementById('sound') || document.getElementById('sndBtn');
    if (btn) {
      const pressed = btn.getAttribute('aria-pressed');
      if (pressed !== null) {
        const isOn = pressed === 'true';
        if (isOn !== masterSoundOn) {
          try { btn.click(); } catch (e) {}
        }
      } else if (btn.textContent) {
        const isOff = /off/i.test(btn.textContent);
        if (isOff === masterSoundOn) {
          try { btn.click(); } catch (e) {}
        }
      }
    }
    // Enforce on all tracked AudioContexts
    audioContexts.forEach(ctx => {
      try {
        if (masterSoundOn) {
          if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        } else {
          if (ctx.state === 'running') ctx.suspend().catch(() => {});
        }
      } catch (e) {}
    });
  };

  if (!embedded) return;

  /* ---- 3. PostMessage bridge with parent Drift shell ---- */
  const send = (msg) => {
    try { window.parent.postMessage(msg, '*'); } catch (e) {}
  };

  const selectSubMode = (sub, sim) => {
    if (sim && typeof window.__driftSelectSim === 'function') {
      try { window.__driftSelectSim(sim); } catch (e) {}
      return true;
    }
    if (typeof sub === 'number' && !isNaN(sub)) {
      // Find sub-mode buttons across all supported world families
      const selectors = [
        '.bar .modes button',
        'nav#n button',
        'nav#moods button',
        '#md button',
        '#pals button',
        '#tones button'
      ];
      for (const sel of selectors) {
        const btns = document.querySelectorAll(sel);
        if (btns.length > sub && btns[sub]) {
          try { btns[sub].click(); } catch (e) {}
          return true;
        }
      }
    }
    return false;
  };

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'drift:sound') {
      applySound(d.on);
    } else if (d.type === 'drift:vol') {
      masterVol = typeof d.vol === 'number' ? d.vol : 0.6;
    } else if (d.type === 'drift:hide') {
      document.documentElement.classList.toggle('drift-hide', !!d.hidden);
    } else if (d.type === 'drift:ui') {
      document.documentElement.classList.toggle('drift-dock-on', !!d.dock);
    } else if (d.type === 'drift:sub') {
      selectSubMode(d.sub, d.sim);
    } else if (d.type === 'drift:capture') {
      const cv = document.querySelector('canvas');
      if (cv) {
        try {
          const url = cv.toDataURL('image/png');
          send({ type: 'drift:captured', url });
        } catch (err) {
          send({ type: 'drift:captured', url: null });
        }
      }
    }
  });

  /* ---- 4. Pointer idle/drag & hover-dwell sync with Drift dock ---- */
  let idleTimer = 0, topDwellT = 0, topHideT = 0, inTopZone = false, topOn = false, ptrDown = false;
  const setTopUI = (on) => {
    topOn = !!on;
    document.documentElement.classList.toggle('drift-top-on', topOn);
  };
  const handlePtr = (e, isTap) => {
    const x = e.clientX, y = e.clientY, isTouch = e.pointerType === 'touch';
    send({ type: 'drift:ptr', x, y, touch: isTouch || !!isTap });
    const nearTopRight = x >= window.innerWidth - 360 && y <= 95;
    if (isTouch) {
      if (nearTopRight) { setTopUI(true); clearTimeout(topHideT); topHideT = setTimeout(() => setTopUI(false), 4500); }
      return;
    }
    if (nearTopRight) {
      clearTimeout(topHideT);
      if (!inTopZone) {
        inTopZone = true;
        if (!topOn) { clearTimeout(topDwellT); topDwellT = setTimeout(() => { if (inTopZone && !ptrDown) setTopUI(true); }, 900); }
      }
    } else if (inTopZone) {
      inTopZone = false;
      clearTimeout(topDwellT);
      clearTimeout(topHideT);
      topHideT = setTimeout(() => { if (!inTopZone) setTopUI(false); }, 1100);
    }
  };
  const poke = () => {
    document.documentElement.classList.remove('drift-idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      document.documentElement.classList.add('drift-idle');
    }, 5000);
    send({ type: 'drift:poke' });
  };
  window.addEventListener('pointermove', (e) => { poke(); handlePtr(e, false); }, { passive: true });
  window.addEventListener('pointerdown', (e) => {
    ptrDown = true;
    poke();
    if (e.pointerType === 'touch') handlePtr(e, true);
    if (e.target && e.target.tagName === 'CANVAS') {
      document.documentElement.classList.add('drift-drag');
      send({ type: 'drift:drag', down: true });
    }
  }, { passive: true });
  ['pointerup', 'pointercancel'].forEach(ev => {
    window.addEventListener(ev, () => {
      ptrDown = false;
      document.documentElement.classList.remove('drift-drag');
      send({ type: 'drift:drag', down: false });
    }, { passive: true });
  });
  poke();

  /* ---- 5. Forward global Drift shortcuts from inside iframe ---- */
  window.addEventListener('keydown', (e) => {
    if (/INPUT|TEXTAREA/.test((document.activeElement || {}).tagName || '')) return;
    const k = e.key;
    if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'g' || k === 'G' || k === 'h' || k === 'H' || k === 'f' || k === 'F' || k === 'm' || k === 'M' || k === 's' || k === 'S' || k === 'a' || k === 'A' || k === 'Escape') {
      // Let Kinetic's catalog Escape/G work if catalog is open
      const cat = document.getElementById('catalog');
      if (cat && !cat.hidden && (k === 'Escape' || k === 'g' || k === 'G')) return;
      // Forward to Drift
      send({ type: 'drift:key', key: k });
      if (k === 'g' || k === 'G' || k === 'h' || k === 'H' || k === 'f' || k === 'F' || k === 'm' || k === 'M') {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }
  }, true);

  /* ---- 6. Apply initial ?sub / ?sim deep-link & notify parent ---- */
  window.addEventListener('DOMContentLoaded', () => {
    const params = new URLSearchParams(location.search);
    const subParam = params.get('sub');
    const simParam = params.get('sim');
    if (subParam !== null || simParam) {
      const subIdx = subParam !== null ? parseInt(subParam, 10) : NaN;
      let tries = 0;
      const attempt = () => {
        if (selectSubMode(subIdx, simParam) || ++tries > 12) return;
        setTimeout(attempt, 80);
      };
      setTimeout(attempt, 40);
    }
    send({ type: 'drift:ready' });
  });
})();
