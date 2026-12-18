// MISORA desktop overlay mode (?overlay=1, opened by misora/overlay.py in a transparent,
// always-on-top window). Drag the bar to move the window; the close button closes it.
const isOverlay = document.documentElement.classList.contains('overlay');
if (isOverlay) {
  const api = () => window.pywebview?.api;
  const drag = document.querySelector('.ov-drag');
  let last = null, pending = { x: 0, y: 0 }, raf = 0;
  const flush = () => {
    raf = 0;
    const { x, y } = pending;
    pending = { x: 0, y: 0 };
    if (x || y) api()?.move_by(x, y);
  };
  drag.addEventListener('pointerdown', e => {
    last = { x: e.screenX, y: e.screenY };
    try { drag.setPointerCapture(e.pointerId); } catch (_) {}
  });
  drag.addEventListener('pointermove', e => {
    if (!last) return;
    pending.x += e.screenX - last.x;
    pending.y += e.screenY - last.y;
    last = { x: e.screenX, y: e.screenY };
    if (!raf) raf = requestAnimationFrame(flush);
  });
  const end = () => { last = null; };
  drag.addEventListener('pointerup', end);
  drag.addEventListener('pointercancel', end);
  document.getElementById('ov-close').addEventListener('click', () => api()?.close());
  // Subtitles help in a small window: show them there by default.
  if (!localStorage.getItem('misora.subs')) window.misoraSubs?.set({ on: true, size: 's' });
}
