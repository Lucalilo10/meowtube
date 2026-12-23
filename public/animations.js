// animations.js — effects only; load after app.js and mobile.js
(() => {
  'use strict';
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  // create an element, animate it, remove it when done
  function burst(cls, text, x, y, frames, ms) {
    const el = document.createElement('span');
    el.className = cls;
    el.textContent = text;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    document.body.appendChild(el);
    el.animate(frames, { duration: ms, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' })
      .onfinish = () => el.remove();
  }

  // ring on every button press; flying shapes on like / dislike / subscribe
  // capture phase: runs even if another handler stops the event or redraws the button
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button, .cat-chip');
    if (!b) return;
    const r = b.getBoundingClientRect();
    const x = e.clientX || r.left + r.width / 2;
    const y = e.clientY || r.top + r.height / 2;

    burst('ma-ripple', '', x, y, [{ scale: .2, opacity: .9 }, { scale: 1.6, opacity: 0 }], 450);

    const icon = b.matches('[data-like="like"]') ? '♥'
      : b.matches('[data-like="dislike"]') ? '💧'
      : b.matches('#subBtn:not(.subbed), #chSubBtn:not(.subbed)') ? '★'
      : null;
    if (!icon) return;
    for (let i = 0; i < 10; i++) {
      const a = (Math.PI * 2 * i) / 10 + Math.random() * .5;
      const d = 40 + Math.random() * 35;
      burst('ma-particle', icon, x, y, [
        { translate: '-50% -50%', scale: .5, opacity: 1 },
        { translate: `calc(-50% + ${Math.cos(a) * d}px) calc(-50% + ${Math.sin(a) * d}px)`, scale: 1.3, opacity: 0 },
      ], 700);
    }
  }, true);

  // cards further down the page animate when you scroll to them
  const content = document.getElementById('content');
  const seen = new WeakSet();
  const io = new IntersectionObserver((entries) => {
    let n = 0;
    entries.forEach(({ target, isIntersecting }) => {
      if (!isIntersecting) return;
      io.unobserve(target);
      target.style.opacity = '';
      target.animate(
        [{ opacity: 0, translate: '0 36px', scale: .92 }, { opacity: 1, translate: '0 0', scale: 1 }],
        { duration: 500, delay: n++ * 60, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' }
      );
    });
  }, { root: content, threshold: .1 });

  new MutationObserver(() => {
    const bottom = content.getBoundingClientRect().bottom;
    content.querySelectorAll('.video-card').forEach((card) => {
      if (seen.has(card)) return;
      seen.add(card);
      if (card.getBoundingClientRect().top < bottom) return; // already on screen: CSS handles it
      card.style.opacity = '0';
      io.observe(card);
    });
  }).observe(content, { childList: true, subtree: true });

  // ================= pack 2 =================
  const PAW_TRAIL = true; // set to false to turn off the paw prints

  // paw prints behind the mouse (PC) or the finger (mobile)
  let lx = 0, ly = 0, side = 1;
  document.addEventListener('pointermove', (e) => {
    if (!PAW_TRAIL || e.target.closest('#playerWrap, .modal, input, textarea')) return;
    const dx = e.clientX - lx, dy = e.clientY - ly;
    if (Math.hypot(dx, dy) < 90) return;
    lx = e.clientX; ly = e.clientY; side = -side;
    const rot = `${Math.atan2(dy, dx) * 180 / Math.PI + 90}deg`;
    burst('ma-paw', '🐾', lx + side * 6, ly, [
      { opacity: .7, scale: 1, rotate: rot }, { opacity: 0, scale: .6, rotate: rot },
    ], 900);
  }, { passive: true });

  // 3D tilt + spotlight on cards
  if (window.matchMedia('(hover: hover)').matches) {
    document.addEventListener('pointermove', (e) => {
      const card = e.target.closest('.video-card');
      if (!card) return;
      const r = card.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      card.style.setProperty('--ry', `${(x - .5) * 8}deg`);
      card.style.setProperty('--rx', `${(.5 - y) * 8}deg`);
      const t = card.querySelector('.thumb-wrap');
      if (!t) return;
      const tr = t.getBoundingClientRect();
      t.style.setProperty('--mx', `${e.clientX - tr.left}px`);
      t.style.setProperty('--my', `${e.clientY - tr.top}px`);
    }, { passive: true });
  }

  // big icon in the middle of the player on play / pause
  const flash = (e) => {
    const wrap = e.target.id === 'player' && e.target.closest('#playerWrap');
    if (!wrap || e.target.currentTime < .3) return;
    wrap.querySelectorAll('.ma-flash').forEach((n) => n.remove());
    const el = document.createElement('div');
    el.className = 'ma-flash';
    el.textContent = e.type === 'play' ? '▶' : '❚❚';
    wrap.appendChild(el);
    el.animate([{ opacity: 1, scale: .6 }, { opacity: 0, scale: 1.6 }], { duration: 550, fill: 'forwards' })
      .onfinish = () => el.remove();
  };
  document.addEventListener('play', flash, true);  // media events don't bubble
  document.addEventListener('pause', flash, true);

  // scroll progress line at the top
  const bar = document.createElement('div');
  bar.id = 'maScrollBar';
  document.body.appendChild(bar);
  content.addEventListener('scroll', () => {
    const max = content.scrollHeight - content.clientHeight;
    bar.style.transform = `scaleX(${max > 0 ? content.scrollTop / max : 0})`;
  }, { passive: true });
  window.addEventListener('hashchange', () => { bar.style.transform = 'scaleX(0)'; });

  // stat numbers count up (plain numbers only)
  new MutationObserver(() => {
    content.querySelectorAll('.stat-card b:not([data-ma])').forEach((b) => {
      b.dataset.ma = '1';
      const text = b.textContent.trim();
      if (!/^\d+%?$/.test(text)) return;
      const end = parseInt(text, 10), suffix = text.endsWith('%') ? '%' : '';
      const start = performance.now();
      const step = (now) => {
        const p = Math.max(0, Math.min(1, (now - start) / 900));
        b.textContent = Math.round(end * (1 - (1 - p) ** 3)) + suffix;
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }).observe(content, { childList: true, subtree: true });

  // confetti when something succeeds (watched, saved, comment posted...)
  const toastEl = document.getElementById('toast');
  new MutationObserver(() => {
    if (!/^(Marked|Saved|Updated|Comment posted|Thumbnail updated)/.test(toastEl.textContent)) return;
    const x = innerWidth / 2, y = innerHeight - 70;
    for (let i = 0; i < 24; i++) {
      const dx = (Math.random() - .5) * 320, dy = -(60 + Math.random() * 180);
      burst('ma-particle', ['🎉', '✨', '🐱', '♥'][i % 4], x, y, [
        { translate: '-50% -50%', opacity: 1, rotate: '0deg' },
        { translate: `${dx}px ${dy}px`, opacity: 1, rotate: `${dx}deg`, offset: .6 },
        { translate: `${dx * 1.3}px ${dy + 140}px`, opacity: 0, rotate: `${dx * 2}deg` },
      ], 1100);
    }
  }).observe(toastEl, { childList: true, characterData: true, subtree: true });
})();