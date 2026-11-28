import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';

const FOCUSABLE_SELECTOR =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea,[tabindex]:not([tabindex="-1"])';

let initialized = false;

/**
 * Returns true when running inside Capacitor native shell or when TV mode is forced for testing.
 */
export function isTvMode(): boolean {
  if (typeof window === 'undefined') return false;
  if (Capacitor.isNativePlatform()) return true;
  try {
    if (window.localStorage.getItem('streamflow_tv_mode') === '1') return true;
  } catch {
    // Ignore storage access failures
  }
  return new URLSearchParams(window.location.search).get('tv') === '1';
}

function isElementVisible(el: HTMLElement): boolean {
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function getSearchRoot(): ParentNode {
  const modals = Array.from(
    document.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"]')
  ).filter((m) => isElementVisible(m));
  if (modals.length > 0) {
    return modals[modals.length - 1];
  }
  return document;
}

function getFocusableCandidates(root: ParentNode = getSearchRoot()): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isElementVisible);
}

function focusElement(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}

function focusInitial(): void {
  const active = document.activeElement as HTMLElement | null;
  if (active && active !== document.body && document.contains(active) && isElementVisible(active)) {
    return;
  }
  const root = getSearchRoot();
  const auto = root.querySelector<HTMLElement>('[data-tv-autofocus]');
  if (auto && isElementVisible(auto)) {
    focusElement(auto);
    return;
  }
  const candidates = getFocusableCandidates(root);
  const outsideNav = candidates.find((el) => !el.closest('nav'));
  focusElement(outsideNav || candidates[0]);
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
  const candidates = getFocusableCandidates(root);
  if (candidates.length === 0) return false;

  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body || !root.contains(active)) {
    const inMain = candidates.find((el) => el.closest('main')) || candidates.find((el) => !el.closest('nav'));
    return focusElement(inMain || candidates[0]);
  }

  const aRect = active.getBoundingClientRect();
  const ax = aRect.left + aRect.width / 2;
  const ay = aRect.top + aRect.height / 2;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const el of candidates) {
    if (el === active) continue;
    const r = el.getBoundingClientRect();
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
          shouldAllowHorizontalCursorMove(active, e.key)
        ) {
          return;
        }
        if (moveFocus(e.key)) {
          e.preventDefault();
        }
        return;
      }

      if (e.key === 'Enter' || e.key === 'NumpadEnter') {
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

  window.addEventListener('hashchange', () => {
    window.setTimeout(focusInitial, 300);
  });

  window.setTimeout(focusInitial, 300);

  if (Capacitor.isNativePlatform()) {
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
}
