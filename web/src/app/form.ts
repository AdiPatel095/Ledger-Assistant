// Which of Ledger's three designs this window gets. Each is designed for its device from scratch and has its
// own frame and its own version of every area; they share the core, the data and the editors.
//   desk:   a 4K-class display ("Strata", `app/<area>/`)
//   laptop: a MacBook Air-class window (`laptop/`)
//   phone:  an iPhone (`phone/`)
// An area a design hasn't built yet falls back to the desk one, so the app always works.

import { create } from '@ledger/store';

export type Form = 'desk' | 'laptop' | 'phone';
export const FORMS: readonly Form[] = ['desk', 'laptop', 'phone'];

const isForm = (v: string | null): v is Form => v === 'desk' || v === 'laptop' || v === 'phone';

/** `?form=phone` picks a design for this visit, to look at one on another device. */
const asked = new URLSearchParams(location.search).get('form');

function stored(): Form | null {
  try {
    const v = localStorage.getItem('ledger.form');
    return isForm(v) ? v : null;
  } catch {
    return null;
  }
}

/** The design a window of this size gets when nothing has chosen one. */
export function formFor(width: number, coarse: boolean): Form {
  // A phone held either way; a touch screen has no pointer to hover with.
  if (width < 700 || (coarse && width < 1000)) return 'phone';
  return width >= 2400 ? 'desk' : 'laptop';
}

function measure(choice: Form | null): Form {
  if (isForm(asked)) return asked;
  return choice ?? formFor(window.innerWidth, window.matchMedia('(pointer: coarse)').matches);
}

interface FormState {
  form: Form;
  /** A design chosen by hand in Settings; null follows the window. */
  choice: Form | null;
  choose: (choice: Form | null) => void;
}

export const useForm = create<FormState>((set) => ({
  form: measure(stored()),
  choice: stored(),
  choose: (choice) => {
    try {
      if (choice) localStorage.setItem('ledger.form', choice);
      else localStorage.removeItem('ledger.form');
    } catch {
      // Private browsing: the choice lasts for this page only.
    }
    set({ choice, form: measure(choice) });
  },
}));

function apply(): void {
  const { choice, form } = useForm.getState();
  const next = measure(choice);
  if (next !== form) useForm.setState({ form: next });
  document.documentElement.dataset.form = next;
}
apply();
window.addEventListener('resize', apply);
useForm.subscribe((s) => { document.documentElement.dataset.form = s.form; });
