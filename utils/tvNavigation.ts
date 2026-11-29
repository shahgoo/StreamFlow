import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';

const FOCUSABLE_SELECTOR =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea,[tabindex]:not([tabindex="-1"])';

const NAV_THROTTLE_MS = 90;

let initialized = false;
let nativeListenersInitialized = false;
let lastNavAt = 0;
let userHasNavigated = false;

/**
 * Returns true when running inside Capacitor native TV shell or when TV mode is forced for testing.
 */
export function isTvMode(): boolean {
  if (typeof window === 'undefined') return false;
  if (Capacitor.isNativePlatform()) {
    return !/StreamFlowMobile/i.test(navigator.userAgent || '');
  }
  try {
    if (window.localStorage.getItem('streamflow_tv_mode') === '1') return true;
  } catch {
    // Ignore storage access failures
  }
  return new URLSearchParams(window.location.search).get('tv') === '1';
}

function initNativeAppListeners(): void {
  if (nativeListenersInitialized || !Capacitor.isNativePlatform()) return;
  nativeListenersInitialized = true;

  App.addListener('backButton', () => {
    goBack();
  });

  App.addListener('appUrlOpen', ({ url }) => {
    const prefix = 'streamflow://setup/';
    if (url && url.startsWith(prefix)) {
      const config = url.slice(prefix.length).replace(/^\/+/, '');
      if (config) {
        window.location.hash = `#/setup/${config}`;
      }
    }
  });
}

interface FocusableCandidate {
  el: HTMLElement;
  rect: DOMRect;
}

function getVisibleRect(el: HTMLElement): DOMRect | null {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect : null;
}

function getSearchRoot(): ParentNode {
  const modals = Array.from(
    document.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"]')
  ).filter((m) => getVisibleRect(m) !== null);
  if (modals.length > 0) {
    return modals[modals.length - 1];
  }
  return document;
}

function getFocusableWithRects(root: ParentNode = getSearchRoot()): FocusableCandidate[] {
  const result: FocusableCandidate[] = [];
  const nodes = root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (el.getAttribute('tabindex') === '-1') continue;
    const rect = getVisibleRect(el);
    if (rect) {
      result.push({ el, rect });
    }
  }
  return result;
}

function focusElement(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  // Keep the on-screen keyboard closed until the user presses OK on a text field
  if (isTextEditable(el) && !el.readOnly) {
    el.readOnly = true;
    el.dataset.tvReadonly = '1';
  }
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}

function focusInitial(): void {
  const root = getSearchRoot();
  const auto = root.querySelector<HTMLElement>('[data-tv-autofocus]');
  const active = document.activeElement as HTMLElement | null;
  const activeValid =
    !!active && active !== document.body && document.contains(active) && getVisibleRect(active) !== null;
  if (activeValid && (userHasNavigated || !auto || active === auto)) return;
  if (auto && getVisibleRect(auto)) {
    focusElement(auto);
    return;
  }
  if (activeValid) return;
  const candidates = getFocusableWithRects(root);
  const outsideNav = candidates.find((c) => !c.el.closest('nav'));
  focusElement((outsideNav || candidates[0])?.el);
}

function isTextEditable(el: HTMLElement | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type.toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(type);
  }
  return false;
}

function shouldAllowHorizontalCursorMove(
  el: HTMLInputElement | HTMLTextAreaElement,
  key: 'ArrowLeft' | 'ArrowRight'
): boolean {
  const val = el.value || '';
  if (val.length === 0) return false;
  try {
    const start = el.selectionStart;
    const end = el.selectionEnd;
    if (start === null || end === null) return false;
    if (key === 'ArrowLeft') return !(start === 0 && end === 0);
    return !(start === val.length && end === val.length);
  } catch {
    return false;
  }
}

type Direction = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

function moveFocus(direction: Direction): boolean {
  const root = getSearchRoot();
  const candidates = getFocusableWithRects(root);
  if (candidates.length === 0) return false;

  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body || !root.contains(active)) {
    const inMain =
      candidates.find((c) => c.el.closest('main')) || candidates.find((c) => !c.el.closest('nav'));
    return focusElement((inMain || candidates[0]).el);
  }

  const activeEntry = candidates.find((c) => c.el === active);
  const aRect = activeEntry ? activeEntry.rect : active.getBoundingClientRect();
  const ax = aRect.left + aRect.width / 2;
  const ay = aRect.top + aRect.height / 2;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (let i = 0; i < candidates.length; i++) {
    const { el, rect: r } = candidates[i];
    if (el === active) continue;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;

    let primary = 0;
    let orthogonal = 0;

    if (direction === 'ArrowRight') {
      primary = cx - ax;
      orthogonal = Math.abs(cy - ay);
    } else if (direction === 'ArrowLeft') {
      primary = ax - cx;
      orthogonal = Math.abs(cy - ay);
    } else if (direction === 'ArrowDown') {
      primary = cy - ay;
      orthogonal = Math.abs(cx - ax);
    } else {
      primary = ay - cy;
      orthogonal = Math.abs(cx - ax);
    }

    if (primary <= 1) continue;

    const score = primary + 2.5 * orthogonal;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  if (best) {
    return focusElement(best);
  }
  return false;
}

export function goBack(): void {
  const hash = window.location.hash;
  const atRoot = hash === '' || hash === '#' || hash === '#/';
  if (atRoot) {
    if (Capacitor.isNativePlatform()) {
      App.exitApp();
    }
    return;
  }
  window.history.back();
}

/**
 * Initializes spatial D-pad navigation, Back button handling, and deep link routing in TV mode.
 */
export function initTvNavigation(): void {
  initNativeAppListeners();
  if (initialized || !isTvMode()) return;
  initialized = true;

  document.documentElement.classList.add('tv-mode');

  window.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (
          (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
          isTextEditable(active) &&
          !active.readOnly &&
          shouldAllowHorizontalCursorMove(active, e.key)
        ) {
          return;
        }
        const now = performance.now();
        if (e.repeat && now - lastNavAt < NAV_THROTTLE_MS) {
          e.preventDefault();
          return;
        }
        userHasNavigated = true;
        lastNavAt = now;
        if (moveFocus(e.key)) {
          e.preventDefault();
        }
        return;
      }

      if (e.key === 'Enter' || e.key === 'NumpadEnter') {
        userHasNavigated = true;
        if (active && isTextEditable(active) && active.dataset.tvReadonly === '1') {
          e.preventDefault();
          active.readOnly = false;
          delete active.dataset.tvReadonly;
          active.blur();
          active.focus({ preventScroll: true });
          active.click();
          return;
        }
        if (active && active !== document.body) {
          const tag = active.tagName;
          if (!['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) {
            e.preventDefault();
            active.click();
          }
        }
        return;
      }

      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault();
        goBack();
        return;
      }

      if (e.key === 'Backspace' && !isTextEditable(active)) {
        e.preventDefault();
        goBack();
      }
    },
    { capture: true }
  );

  let focusTimer: number | undefined;
  const scheduleFocusInitial = (delay: number) => {
    window.clearTimeout(focusTimer);
    focusTimer = window.setTimeout(focusInitial, delay);
  };
  // Re-focus after async renders (library data, route changes, unmounted focused nodes)
  const observer = new MutationObserver(() => {
    const a = document.activeElement as HTMLElement | null;
    if (
      !a ||
      a === document.body ||
      !a.isConnected ||
      (!userHasNavigated && !a.hasAttribute('data-tv-autofocus') && document.querySelector('[data-tv-autofocus]'))
    ) {
      scheduleFocusInitial(250);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('hashchange', () => {
    userHasNavigated = false;
    scheduleFocusInitial(300);
  });
  scheduleFocusInitial(300);
}
