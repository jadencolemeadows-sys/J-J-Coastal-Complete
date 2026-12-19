/* J&J Coastal Complete: menu, wide-screen header, fade-in on scroll */
(function () {
  var doc = document.documentElement;
  doc.classList.add('js');
  var header = document.querySelector('header.site');
  var d = document.querySelector('details.menu');
  var wide = window.matchMedia('(min-width: 1000px)');
  function layout() {
    if (!header || !d) return;
    if (wide.matches) { header.classList.add('wide'); d.open = true; }
    else if (header.classList.contains('wide')) { header.classList.remove('wide'); d.open = false; }
  }
  function setH() { if (header) doc.style.setProperty('--hh', header.offsetHeight + 'px'); }
  function lock() { doc.classList.toggle('menu-open', !!(d && d.open && !wide.matches)); setH(); }
  if (d) {
    layout(); setH();
    d.addEventListener('toggle', lock);
    window.addEventListener('resize', setH);
    if (wide.addEventListener) wide.addEventListener('change', lock); else if (wide.addListener) wide.addListener(lock);
    if (wide.addEventListener) wide.addEventListener('change', layout); else if (wide.addListener) wide.addListener(layout);
    d.addEventListener('toggle', function () { if (wide.matches && !d.open) d.open = true; });
    document.addEventListener('click', function (e) { if (!wide.matches && d.open && !d.contains(e.target)) d.open = false; });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && d.open && !wide.matches) { d.open = false; d.querySelector('summary').focus(); } });
    d.addEventListener('click', function (e) { if (!wide.matches && e.target.closest('a')) d.open = false; });
  }
  /* fade-in on scroll */
  if (!('IntersectionObserver' in window)) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var sel = 'main .head, main .prose, main .split .side, main .tile, main .menu, main .guidecard, main .price, main .cred, main .plan, main .gcard, main .expbox, main details:not(.menu), main .quote, main .gallery figure, main .workgrid a, main .ecard, main .band h2, main .contact .l';
  var els = document.querySelectorAll(sel);
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  var vh = window.innerHeight || 800;
  Array.prototype.forEach.call(els, function (el) {
    if (el.getBoundingClientRect().top < vh) return; /* already on screen: no fade */
    el.classList.add('rv'); io.observe(el);
  });
})();
