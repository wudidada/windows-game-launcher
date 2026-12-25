export function createNavigation(main, article, settings, ready, chapter) {
  const paged = () => document.body.classList.contains('paginated');
  const gap = 24;
  article.style.columnGap = gap + 'px';
  const stride = () => article.getBoundingClientRect().width + gap;
  const page = () => Math.round(article.scrollLeft / stride());
  const count = () => Math.max(1, Math.round((article.scrollWidth + gap) / stride()));
  const limit = () => main.scrollHeight - main.clientHeight;
  function anchor() {
    const box = article.getBoundingClientRect();
    const items = article.children;
    const horizontal = paged();
    let l = 0,
      r = items.length;
    while (l < r) {
      const m = (l + r) >> 1;
      const rects = items[m].getClientRects();
      const end = rects[rects.length - 1];
      if (!end || (horizontal ? end.right <= box.left + 0.5 : end.bottom <= 12.5)) l = m + 1;
      else r = m;
    }
    // 跨页段落的开头可能在上一页，优先记录本页第一个完整段落。
    if (horizontal && items[l]?.getClientRects()[0]?.left < box.left - 0.5) {
      const next = items[l + 1]?.getClientRects()[0];
      if (next && next.left < box.right - 0.5) return l + 1;
    }
    return l;
  }
  function goTo(node) {
    if (!node) return;
    if (!paged()) return node.scrollIntoView({ block: 'center' });
    const left = node.getClientRects()[0].left - article.getBoundingClientRect().left + article.scrollLeft;
    article.scrollLeft = Math.floor((left + 0.5) / stride()) * stride();
  }
  function relocate(n) {
    main.scrollTop = article.scrollLeft = 0;
    if (!n) return;
    if (n === Infinity) {
      if (paged()) article.scrollLeft = article.scrollWidth;
      else main.scrollTop = limit();
      return;
    }
    const p = article.children[Math.min(n, article.children.length - 1)];
    if (!p) return;
    if (paged()) goTo(p);
    else main.scrollTop = p.getBoundingClientRect().top - 12;
  }
  function proportion() {
    if (paged()) return (page() + 1) / count();
    return limit() > 1 ? Math.min(1, main.scrollTop / limit()) : 1;
  }
  function nearEnd() {
    if (paged()) return page() > 0 && page() === count() - 1;
    return main.scrollTop > 0 && main.scrollTop >= limit() - main.clientHeight * 0.5;
  }
  let frame, animation;
  function stop() {
    cancelAnimationFrame(frame);
    animation?.cancel();
  }
  function turn(dir) {
    stop();
    if (!ready()) return;
    const horizontal = paged();
    if (horizontal) {
      const next = page() + dir;
      if (next < 0 || next >= count()) return chapter(dir);
      article.scrollLeft = stride() * next;
    } else {
      if (dir < 0 ? main.scrollTop <= 1 : main.scrollTop >= limit() - 2) return chapter(dir);
      const line = parseFloat(getComputedStyle(article).lineHeight);
      main.scrollTop +=
        dir * line * Math.max(1, Math.floor(main.clientHeight / line) - Number(settings.repeat));
    }
    if (settings.duration && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const axis = horizontal ? 'X' : 'Y';
      animation = article.animate(
        [
          { opacity: 0.55, translate: axis === 'X' ? dir * 18 + 'px' : '0 ' + dir * 18 + 'px' },
          { translate: 'none' },
        ],
        { duration: settings.duration, easing: 'ease-out' },
      );
    }
  }
  function start() {
    let last = performance.now(),
      distance = 0,
      initial = main.scrollTop;
    function step(now) {
      if (!ready() || document.hidden) return;
      distance += (Math.max(0, now - last) * settings.speed) / 1000;
      last = now;
      if (paged()) {
        if (distance >= article.clientHeight) {
          if (page() + 1 >= count()) return;
          turn(1);
          distance = 0;
        }
      } else {
        main.scrollTop = initial + distance;
        if (main.scrollTop >= limit() - 1) return;
      }
      frame = requestAnimationFrame(step);
    }
    frame = requestAnimationFrame(step);
  }
  let lastWheel = 0;
  main.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey) return;
      stop();
      if (!paged()) return;
      e.preventDefault();
      const delta = e.deltaY || e.deltaX;
      if (delta && e.timeStamp - lastWheel > 250) {
        turn(Math.sign(delta));
        lastWheel = e.timeStamp;
      }
    },
    { passive: false },
  );
  window.addEventListener('blur', stop);
  window.addEventListener('keydown', stop);
  main.addEventListener('pointerdown', stop);
  let savedAnchor = 0;
  function rememberAnchor() {
    if (ready()) savedAnchor = anchor();
  }
  window.addEventListener('resize', () => {
    stop();
    if (ready() && paged()) relocate(savedAnchor);
  });
  return { rememberAnchor, anchor, relocate, turn, stop, start, nearEnd, proportion, goTo };
}
