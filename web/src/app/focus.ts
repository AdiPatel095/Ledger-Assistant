import { create } from '@ledger/store';

/**
 * What a page of tiles is concentrating on. Picking a budget group in one tile (the ring, the budget, an
 * insight, the year grid) makes the others follow: lists filter to it, charts dim everything else.
 */
export const useFocus = create<{ group: string | null; toggle: (id: string) => void; set: (id: string | null) => void }>((set) => ({
  group: null,
  toggle: (id) => set((s) => ({ group: s.group === id ? null : id })),
  set: (group) => set({ group }),
}));
