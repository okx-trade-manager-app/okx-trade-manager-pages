const key = 'okx-trade-manager:ui:v1';
let disk = {}, session = {};
try { disk = JSON.parse(localStorage.getItem(key)) ?? {}; } catch {}
try { session = JSON.parse(sessionStorage.getItem(key)) ?? {}; } catch {}
export const initialUI = { ...disk, ...session };
export const tradeUI = initialUI.trade ?? {};
const current = { ...initialUI };
export function saveUI(part, value) {
  current[part] = value;
  try {
    const json = JSON.stringify(current);
    sessionStorage.setItem(key, json);
    localStorage.setItem(key, json);
  } catch {}
}
export const afterLayout = fn => requestAnimationFrame(() => requestAnimationFrame(fn));
export function saveAnchor(container, candidates, scroller = window) {
  const top = scroller === window ? 0 : scroller.getBoundingClientRect().top;
  const target = [...container.querySelectorAll(candidates)].find(el =>
    el.getClientRects().length && el.getBoundingClientRect().bottom > top);
  return {
    id: target?.dataset.anchor ?? null,
    offset: target ? target.getBoundingClientRect().top - top : 0,
    y: scroller === window ? scrollY : scroller.scrollTop,
  };
}
export function useAnchor(container, state, scroller = window) {
  if (!state) return;
  const target = state.id && [...container.querySelectorAll('[data-anchor]')]
    .find(el => el.dataset.anchor === state.id && el.getClientRects().length);
  const top = scroller === window ? 0 : scroller.getBoundingClientRect().top;
  const y = scroller === window ? scrollY : scroller.scrollTop;
  const next = target && Number.isFinite(state.offset) ? y + target.getBoundingClientRect().top - top - state.offset : state.y;
  scroller.scrollTo(0, Number.isFinite(next) ? Math.max(0, next) : 0);
}
