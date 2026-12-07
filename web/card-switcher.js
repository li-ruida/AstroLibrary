// Keep a small moving window of cards, even for libraries with thousands of photos.
function mountCardSwitcher(container, { items, selectedId, renderCard, onSelect }) {
  const controller = new AbortController();
  const listen = (target, type, handler, options = {}) => target.addEventListener(type, handler, { ...options, signal: controller.signal });
  let index = Math.max(0, items.findIndex(item => item.id === selectedId));
  let drag = null, suppressClickUntil = 0, wheelAmount = 0, lastWheel = 0, lastStep = 0;
  const cards = new Map();
  container.tabIndex = 0;
  container.setAttribute('aria-roledescription', '轮播');
  container.setAttribute('aria-label', '照片卡片，左右方向键切换');
  container.innerHTML = `<div class="switcher-stage"></div><nav class="switcher-navigation" aria-label="切换照片">
    <button type="button" class="view-button" data-card-step="-1" aria-label="上一张照片" title="上一张（←）"><svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg></button>
    <span class="switcher-position" role="status" aria-live="polite" aria-atomic="true"></span>
    <button type="button" class="view-button" data-card-step="1" aria-label="下一张照片" title="下一张（→）"><svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6 6 6-6 6"/></svg></button>
  </nav>`;
  const stage = container.querySelector('.switcher-stage');
  const previous = container.querySelector('[data-card-step="-1"]');
  const next = container.querySelector('[data-card-step="1"]');
  const position = container.querySelector('.switcher-position');

  function render() {
    const first = Math.max(0, index - 2), last = Math.min(items.length - 1, index + 2);
    for (const [i, card] of cards) {
      if (i < first || i > last) { card.remove(); cards.delete(i); }
    }
    for (const i of [index, index - 1, index + 1, index - 2, index + 2].filter(i => i >= first && i <= last)) {
      let card = cards.get(i);
      if (!card) {
        const template = document.createElement('template');
        template.innerHTML = renderCard(items[i]);
        card = template.content.firstElementChild;
        card.classList.add('switcher-card');
        card.dataset.cardIndex = i;
        cards.set(i, card);
        stage.append(card);
      }
      const offset = i - index, active = offset === 0;
      card.style.setProperty('--offset', offset);
      card.style.setProperty('--card-scale', 1 - Math.abs(offset) * .12);
      card.style.zIndex = 3 - Math.abs(offset);
      card.classList.toggle('is-current', active);
      if (active) card.setAttribute('aria-current', 'true');
      else card.removeAttribute('aria-current');
      card.querySelectorAll('button').forEach(button => { button.tabIndex = active ? 0 : -1; });
      const preview = card.querySelector('.photo-preview');
      preview.setAttribute('aria-label', `${active ? '预览' : '切换到'} ${card.querySelector('.card-title').textContent}`);
      // These few images are intentionally loaded before the next gesture.
      card.querySelector('img').loading = 'eager';
    }
    previous.disabled = index === 0;
    next.disabled = index === items.length - 1;
    position.textContent = `${index + 1} / ${items.length}`;
    onSelect(items[index].id);
  }

  function select(value, focus = false) {
    const nextIndex = Math.max(0, Math.min(items.length - 1, value));
    if (nextIndex === index) return;
    // Do not leave keyboard focus on a card moving behind the current one.
    const hadCardFocus = stage.contains(document.activeElement);
    index = nextIndex;
    render();
    if (focus || hadCardFocus || document.activeElement.disabled) container.focus({ preventScroll: true });
  }

  listen(container, 'click', event => {
    if (performance.now() < suppressClickUntil) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    const step = event.target.closest('[data-card-step]');
    const card = event.target.closest('[data-card-index]');
    if (step) {
      event.stopImmediatePropagation();
      if (!step.disabled) select(index + Number(step.dataset.cardStep));
    } else if (card && Number(card.dataset.cardIndex) !== index) {
      event.preventDefault(); event.stopImmediatePropagation();
      select(Number(card.dataset.cardIndex), true);
    }
  }, { capture: true });

  listen(container, 'keydown', event => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: items.length - 1 }[event.key];
    if (target !== undefined) { event.preventDefault(); select(target, true); }
    else if (event.key === 'Enter' && event.target === container) {
      event.preventDefault(); cards.get(index).querySelector('.photo-preview').click();
    }
  });

  listen(stage, 'wheel', event => {
    // Preserve vertical page scrolling and trackpad pinch-to-zoom.
    if (event.ctrlKey || (!event.shiftKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY))) return;
    event.preventDefault();
    const now = performance.now();
    const delta = (event.shiftKey ? event.deltaY || event.deltaX : event.deltaX) * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientWidth : 1);
    if (now - lastWheel > 180 || Math.sign(delta) !== Math.sign(wheelAmount)) wheelAmount = 0;
    lastWheel = now;
    wheelAmount += delta;
    if (Math.abs(wheelAmount) >= 50 && now - lastStep > 280) {
      select(index + Math.sign(wheelAmount), true);
      wheelAmount = 0; lastStep = now;
    }
  }, { passive: false });

  listen(stage, 'pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || !event.target.closest('.photo-preview')) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, active: false };
  });
  listen(stage, 'pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
      if (Math.abs(dx) < 10) return;
      drag.active = true; stage.setPointerCapture(event.pointerId);
      stage.classList.add('is-dragging');
    }
    event.preventDefault();
    drag.dx = dx;
    const atEdge = (index === 0 && dx > 0) || (index === items.length - 1 && dx < 0);
    stage.style.setProperty('--drag-x', `${Math.max(-180, Math.min(180, dx)) * (atEdge ? .2 : .65)}px`);
  });
  function endDrag(event) {
    if (!drag || drag.id !== event.pointerId) return;
    const gesture = drag; drag = null;
    stage.classList.remove('is-dragging'); stage.style.removeProperty('--drag-x');
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    if (gesture.active) {
      suppressClickUntil = performance.now() + 350;
      if (event.type === 'pointerup' && Math.abs(gesture.dx) > 45) select(index - Math.sign(gesture.dx), true);
    }
  }
  listen(stage, 'pointerup', endDrag);
  listen(stage, 'pointercancel', endDrag);
  listen(stage, 'lostpointercapture', endDrag);
  listen(stage, 'dragstart', event => event.preventDefault());
  render();

  return () => {
    controller.abort();
    container.removeAttribute('tabindex');
    container.removeAttribute('aria-roledescription');
    container.setAttribute('aria-label', '图库照片');
  };
}
