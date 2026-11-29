import { create } from '@ledger/store';

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private browsing: the choice lasts for this page only.
  }
}

export type Appearance = 'system' | 'light' | 'dark';

interface ShellState {
  /** LEA's panel is open: docked beside the area on a wide window, a sheet on a phone. */
  leaOpen: boolean;
  toggleLea: () => void;
  appearance: Appearance;
  setAppearance: (appearance: Appearance) => void;
  /** Text size as a multiple of the browser's own; 0 lets the window decide (135% on a 4K-class one). */
  textScale: number;
  setTextScale: (scale: number) => void;
}

function applyAppearance(appearance: Appearance): void {
  if (appearance === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = appearance;
}

function applyTextScale(scale: number): void {
  if (scale > 0) document.documentElement.style.setProperty('--text-scale', String(scale));
  else document.documentElement.style.removeProperty('--text-scale');
}

// A link can ask for an appearance for this visit only: /?theme=dark
const asked = new URLSearchParams(location.search).get('theme');
const initialAppearance = asked === 'light' || asked === 'dark' ? asked : (stored('ledger.appearance') as Appearance | null) ?? 'system';
const initialScale = Number(stored('ledger.textScale') ?? 0) || 0;
applyAppearance(initialAppearance);
applyTextScale(initialScale);

export const useShell = create<ShellState>((set) => ({
  // Open by default where there's room for it; on a phone LEA waits behind its button.
  leaOpen: (stored('ledger.leaOpen') ?? (window.matchMedia('(min-width: 75rem)').matches ? '1' : '0')) === '1',
  toggleLea: () => set((s) => {
    store('ledger.leaOpen', s.leaOpen ? '0' : '1');
    return { leaOpen: !s.leaOpen };
  }),
  appearance: initialAppearance,
  setAppearance: (appearance) => {
    store('ledger.appearance', appearance);
    applyAppearance(appearance);
    set({ appearance });
  },
  textScale: initialScale,
  setTextScale: (textScale) => {
    store('ledger.textScale', String(textScale));
    applyTextScale(textScale);
    set({ textScale });
  },
}));
