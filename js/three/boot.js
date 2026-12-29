// Loads the 3D only where it is needed: when its section comes near, with
// WebGL, and never for who asked for less motion (the picture stays).
const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const webgl = (() => {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return false;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch (e) { return false; }
})();
const live = !calm && webgl;
if (!live) document.documentElement.classList.add('no-3d');

function near(el, then) {
  if (!el) return;
  const io = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    io.disconnect();
    then();
  }, { rootMargin: '600px 0px' });
  io.observe(el);
}
const failed = (host) => (e) => {
  console.warn('3D view not available:', e);
  host.classList.add('is-still');
};

// ----- typologies: the pictures change even without the 3D ----------------
const pick = document.getElementById('typoPick');
if (pick) {
  const host = document.getElementById('typo3d');
  const photo = document.getElementById('typoPhoto');
  const title = document.getElementById('typoTitle');
  const text = document.getElementById('typoText');
  const buttons = [...pick.querySelectorAll('button')];
  let show = null;
  const choose = (b) => {
    buttons.forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
    photo.src = b.dataset.photo;
    photo.alt = `${b.dataset.title} — rendered in the Composer`;
    title.textContent = b.dataset.title;
    text.textContent = b.dataset.text;
    if (show) show(b.dataset.model).catch(failed(host));
  };
  buttons.forEach((b) => b.addEventListener('click', () => choose(b)));
  if (live) {
    near(host, async () => {
      try {
        const { typologies } = await import('./views.js');
        show = typologies(host);
        await show(buttons.find((b) => b.getAttribute('aria-pressed') === 'true').dataset.model);
      } catch (e) { failed(host)(e); }
    });
  }
}

const shoe = document.getElementById('shoe3d');
if (shoe && live) {
  near(shoe, () => import('./views.js')
    .then((v) => v.shoes(shoe, document.getElementById('shoeToggle'))).catch(failed(shoe)));
}
const cyc = document.getElementById('cycle3d');
if (cyc && live) {
  near(cyc, () => import('./views.js')
    .then((v) => v.cycle(cyc, [...document.querySelectorAll('.cycle-step')])).catch(failed(cyc)));
}

// ----- before / after ------------------------------------------------------
document.querySelectorAll('.compare-shot').forEach((box) => {
  const range = box.querySelector('input');
  const set = () => box.style.setProperty('--cut', `${range.value}%`);
  range.addEventListener('input', set);
  set();
});
