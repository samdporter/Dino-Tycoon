// ===== 53-screen-shell.js =====
window.Z = window.Z || {}; var Z = window.Z;
/* Shared modal framing, tabs and refresh lifecycle for Dino and Zoo screens. */
(function () {
  'use strict';
  Z.createScreenShell = function (UI, options) {
    var Screens = options.screens, h = UI.h, ic = UI.ic;
    var el, tabEls = {}, curTab = null, tabUpdate = null, pausedBy = false, pressing = false, tick = 0, returnFocus = null;
    function init() {
      el = UI.el; var m = el.modal; m.innerHTML = '';
      var tabs = h('div#mtabs', { role: 'tablist', 'aria-label': 'Management sections' });
      var tabWrap = h('div#mtabs-wrap');
      var tabPrev = h('button.modal-scroll-arrow.prev', { type: 'button', text: '‹', 'aria-label': 'Scroll management tabs left', on: { click: function () { scrollTabs(-1); } } });
      var tabNext = h('button.modal-scroll-arrow.next', { type: 'button', text: '›', 'aria-label': 'Scroll management tabs right', on: { click: function () { scrollTabs(1); } } });
      tabWrap.appendChild(tabPrev); tabWrap.appendChild(tabs); tabWrap.appendChild(tabNext);
      options.tabs.forEach(function (t) {
        var b = h('button', { html: ic(t[2]) + '<span>' + t[1] + '</span>', id: 'mtab-' + t[0], role: 'tab', 'aria-controls': 'mbody', 'aria-selected': 'false', tabindex: '-1', 'data-t': t[0], on: { click: function () { UI.snd('click'); Screens.open(t[0]); } } });
        tabEls[t[0]] = b; tabs.appendChild(b);
      });
      el.mbody = h('div#mbody', { role: 'tabpanel', tabindex: '0' });
      var box = h('div#mbox', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Park management' }, h('div#mhead', tabWrap, h('button#mclose', { html: ic('close'), 'aria-label': 'Close', on: { click: function () { UI.snd('click'); UI.closeModal(); } } })), el.mbody);
      m.appendChild(box);
      m.addEventListener('pointerdown', function (e) { if (e.target === m) UI.closeModal(); else pressing = true; });
      m.addEventListener('keydown', onModalKeydown, true);
      tabs.addEventListener('keydown', onTabKeydown);
      tabs.addEventListener('scroll', updateTabArrows, { passive: true });
      window.addEventListener('pointerup', function () { pressing = false; });
      window.addEventListener('pointercancel', function () { pressing = false; });
      window.addEventListener('resize', function () { if (modalOpen()) updateTabArrows(); });
      updateTabArrows();
    }
    function scrollTabs(dir) {
      var tabs = el.modal.querySelector('#mtabs');
      if (!tabs) return;
      tabs.scrollLeft += dir * Math.max(120, Math.floor(tabs.clientWidth * 0.65));
      updateTabArrows();
    }
    function updateTabArrows() {
      if (!el) return;
      var tabs = el.modal.querySelector('#mtabs'), prev = el.modal.querySelector('.modal-scroll-arrow.prev'), next = el.modal.querySelector('.modal-scroll-arrow.next');
      if (!tabs || !prev || !next) return;
      var overflow = tabs.scrollWidth > tabs.clientWidth + 1;
      prev.hidden = !overflow; next.hidden = !overflow;
      prev.disabled = tabs.scrollLeft <= 0; next.disabled = tabs.scrollLeft + tabs.clientWidth >= tabs.scrollWidth - 1;
    }
    function onTabKeydown(e) {
      if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].indexOf(e.key) < 0) return;
      var keys = options.tabs.map(function (t) { return t[0]; }), index = keys.indexOf(curTab); if (index < 0) index = 0;
      if (e.key === 'ArrowRight') index = (index + 1) % keys.length;
      else if (e.key === 'ArrowLeft') index = (index + keys.length - 1) % keys.length;
      else if (e.key === 'Home') index = 0; else index = keys.length - 1;
      e.preventDefault(); Screens.open(keys[index]); if (tabEls[keys[index]].focus) tabEls[keys[index]].focus();
    }
    function onModalKeydown(e) {
      if (e.key !== 'Tab' || !modalOpen()) return;
      var box = el.modal.querySelector('#mbox');
      var nodes = box.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex]');
      var focusables = Array.prototype.filter.call(nodes, function (n) {
        return n.tabIndex >= 0 && !n.matches(':disabled, input[type="hidden"]') && n.getClientRects().length > 0;
      });
      if (!focusables.length) { e.preventDefault(); if (el.mbody.focus) el.mbody.focus(); return; }
      var first = focusables[0], last = focusables[focusables.length - 1], active = document.activeElement;
      if (e.shiftKey && (active === first || !box.contains(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (active === last || !box.contains(active))) { e.preventDefault(); first.focus(); }
    }
    function modalOpen() { return el && el.modal.classList.contains('on'); }
    function openModal(tab) {
      var S = Z.state;
      if (!modalOpen()) { returnFocus = document.activeElement; if (S.speed > 0) { UI.lastSpeed = S.speed; Z.Sim.setSpeed(0); pausedBy = true; } else pausedBy = false; }
      if (UI.Panel) UI.Panel.closeSheet();
      if (options.beforeOpen) options.beforeOpen();
      el.modal.classList.add('on'); UI.unread = 0; Screens.open(tab || 'ov');
    }
    function closeModal() {
      if (!modalOpen()) return;
      el.modal.classList.remove('on'); curTab = null; tabUpdate = null; el.mbody.innerHTML = '';
      if (pausedBy && Z.state.speed === 0 && !Z.state.gameOver) Z.Sim.setSpeed(UI.lastSpeed || 1);
      pausedBy = false;
      var target = returnFocus; returnFocus = null;
      if (target && target.focus && (!document.contains || document.contains(target))) target.focus();
    }
    function open(tab) {
      curTab = tab; for (var k in tabEls) { var selected = k === tab; tabEls[k].classList.toggle('on', selected); tabEls[k].setAttribute('aria-selected', selected ? 'true' : 'false'); tabEls[k].setAttribute('tabindex', selected ? '0' : '-1'); }
      el.mbody.innerHTML = ''; el.mbody.scrollTop = 0; tabUpdate = options.build(tab, el.mbody) || null;
      var b = tabEls[tab]; if (b) { el.mbody.setAttribute('aria-labelledby', b.id); if (b.scrollIntoView) { try { b.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) { } } if (b.focus) b.focus(); }
      updateTabArrows();
      if (UI.Tutorial) UI.Tutorial.onModal && UI.Tutorial.onModal(tab);
    }
    function update() {
      if (!modalOpen() || !tabUpdate) return;
      tick++; if (tick % 4 !== 0 || pressing) return;
      var focused = document.activeElement;
      if (focused && focused !== el.mbody && el.mbody.contains(focused)) return;
      var sc = el.mbody.scrollTop; tabUpdate(); el.mbody.scrollTop = sc;
    }
    return { init: init, modalOpen: modalOpen, openModal: openModal, closeModal: closeModal, open: open, update: update, curTab: function () { return curTab; } };
  };
})();
