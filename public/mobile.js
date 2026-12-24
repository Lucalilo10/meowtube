// mobile.js — phone behaviour layered on top of app.js (loaded after it).
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const mq = window.matchMedia('(max-width: 640px)');
  const body = document.body;

  // ---------- slide-in drawer ----------
  const backdrop = document.createElement('div');
  backdrop.id = 'drawerBackdrop';
  body.appendChild(backdrop);

  const setDrawer = (open) => body.classList.toggle('drawer-open', !!open && mq.matches);

  // capture phase: on phones the menu button opens the drawer instead of collapsing the rail
  $('#menuBtn').addEventListener('click', (e) => {
    if (!mq.matches) return;
    e.stopImmediatePropagation();
    setDrawer(!body.classList.contains('drawer-open'));
  }, true);
  backdrop.addEventListener('click', () => setDrawer(false));
  $('#sidebar').addEventListener('click', (e) => { if (e.target.closest('a')) setDrawer(false); });

  // top-bar actions that no longer fit on a phone live in the drawer
  const links = $('#sidebarLinks');
  if (links) {
    const box = document.createElement('div');
    box.id = 'mobileExtras';
    [['randomBtn', 'Random video'], ['selectBtn', 'Select videos'],
     ['downloadBtn', 'Download from YouTube'], ['lanBtn', 'Open on your phone'],
     ['themeBtn', 'Light / dark mode']].forEach(([id, label]) => {
      const src = document.getElementById(id);
      const svg = src && src.querySelector('svg');
      if (!svg) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'side-action';
      b.innerHTML = `<span class="side-ico">${svg.outerHTML.replace(/ id="[^"]*"/g, '')}</span><span>${label}</span>`;
      b.addEventListener('click', () => { setDrawer(false); setTimeout(() => src.click(), 60); });
      box.appendChild(b);
    });
    box.appendChild(document.createElement('hr'));
    links.after(box);
  }

  // ---------- search toggle ----------
  const searchBox = $('#searchBox');
  const sBtn = document.createElement('button');
  sBtn.id = 'mSearchBtn';
  sBtn.type = 'button';
  sBtn.className = 'icon-btn';
  sBtn.title = 'Search';
  sBtn.innerHTML = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z"/></svg>';
  $('#topActions').prepend(sBtn);
  const back = document.createElement('button');
  back.id = 'mSearchBack';
  back.type = 'button';
  back.className = 'icon-btn';
  back.title = 'Back';
  back.innerHTML = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20z"/></svg>';
  searchBox.prepend(back);

  const setSearch = (on) => {
    body.classList.toggle('search-open', !!on && mq.matches);
    if (on && mq.matches) setTimeout(() => $('#searchInput').focus(), 30);
  };
  sBtn.addEventListener('click', () => setSearch(true));
  back.addEventListener('click', () => setSearch(false));
  $('#searchForm').addEventListener('submit', () => {
    setSearch(false);
    if (document.activeElement) document.activeElement.blur();
  });

  window.addEventListener('hashchange', () => { setDrawer(false); setSearch(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setDrawer(false); setSearch(false); } });
  mq.addEventListener('change', () => { setDrawer(false); setSearch(false); });

  // ---------- player: double-tap / double-click right = +5s, left = -5s ----------
  const SEEK = 5;
  let wasHidden = false, lastTap = 0, tapTimer = null;

  function seekBy(wrap, v, fwd) {
    v.currentTime = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + (fwd ? SEEK : -SEEK)));
    wrap.querySelectorAll('.seek-flash').forEach((n) => n.remove());
    const f = document.createElement('div');
    f.className = 'seek-flash ' + (fwd ? 'right' : 'left');
    f.textContent = (fwd ? '+' : '\u2212') + SEEK + 's';
    wrap.appendChild(f);
    setTimeout(() => f.remove(), 650);
  }
  const side = (wrap, e) => {
    const r = wrap.getBoundingClientRect();
    return (e.clientX - r.left) / r.width;
  };

  // mouse (PC): native double-click
  document.addEventListener('dblclick', (e) => {
    const wrap = e.target.closest('#playerWrap');
    const v = $('#player');
    if (!wrap || !v || e.target.closest('.p-controls')) return;
    const x = side(wrap, e);
    if (x < 0.4) seekBy(wrap, v, false);
    else if (x > 0.6) seekBy(wrap, v, true);
  });

  // touch (phone): taps are handled manually; keep tapping to keep skipping
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    if (!e.target.closest('#playerWrap') || e.target.closest('.p-controls')) return;
    wasHidden = $('#pControls').classList.contains('hide');
  }, true);

  document.addEventListener('click', (e) => {
    const wrap = e.target.closest('#playerWrap');
    const v = $('#player');
    if (!wrap || !v || e.target.closest('.p-controls')) return;
    if (!window.matchMedia('(pointer: coarse)').matches) return;

    const x = side(wrap, e);
    const now = Date.now();
    if (now - lastTap < 300 && (x < 0.4 || x > 0.6)) {
      clearTimeout(tapTimer);
      lastTap = now;
      seekBy(wrap, v, x > 0.5);
      return;
    }
    lastTap = now;
    if (wasHidden) return; // this tap only revealed the controls
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => { v.paused ? v.play() : v.pause(); }, 280);
  });

  // ---------- long descriptions collapse on phones ----------
  const content = $('#content');
  new MutationObserver(() => {
    const d = $('.description:not([data-m])');
    if (!d) return;
    d.dataset.m = '1';
    if (mq.matches && d.scrollHeight > 90) d.classList.add('collapsible');
  }).observe(content, { childList: true, subtree: true });
  content.addEventListener('click', (e) => {
    const d = e.target.closest('.description.collapsible');
    if (d) d.classList.toggle('open');
  });

  // ---------- fullscreen ----------
  // iPhone Safari can't fullscreen a <div>; use the native video player there
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#fsBtn')) return;
    const wrap = $('#playerWrap'), v = $('#player');
    if (wrap && v && !wrap.requestFullscreen && v.webkitEnterFullscreen) {
      e.stopImmediatePropagation();
      e.preventDefault();
      try { v.webkitEnterFullscreen(); } catch {}
    }
  }, true);

  // Android: rotate to landscape in fullscreen for wide videos
  document.addEventListener('fullscreenchange', () => {
    const o = screen.orientation;
    if (!o) return;
    const v = $('#player');
    if (document.fullscreenElement) {
      if (window.matchMedia('(pointer: coarse)').matches && v && v.videoWidth >= v.videoHeight && o.lock) o.lock('landscape').catch(() => {});
    } else if (o.unlock) {
      try { o.unlock(); } catch {}
    }
  });

  // ---------- browser UI colour follows the theme ----------
  const meta = $('meta[name="theme-color"]');
  const syncTheme = () => meta && meta.setAttribute('content', body.classList.contains('light') ? '#f9f9f9' : '#0f0f0f');
  new MutationObserver(syncTheme).observe(body, { attributes: true, attributeFilter: ['class'] });
  syncTheme();
})();