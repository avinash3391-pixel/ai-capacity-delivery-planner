import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

interface PlannerUiState {
  navigationCollapsed: boolean;
  theme: 'light' | 'dark';
  density: 'comfortable' | 'compact';
  toggleNavigation(): void;
  toggleTheme(): void;
  toggleDensity(): void;
}

export const usePlannerUi = create<PlannerUiState>()(
  persist(
    (set) => ({
      navigationCollapsed: false,
      theme: 'light',
      density: 'comfortable',
      toggleNavigation: () => set((state) => ({ navigationCollapsed: !state.navigationCollapsed })),
      toggleTheme: () => set((state) => ({ theme: state.theme === 'light' ? 'dark' : 'light' })),
      toggleDensity: () => set((state) => ({ density: state.density === 'comfortable' ? 'compact' : 'comfortable' }))
    }),
    {
      name: 'delivery-planner-ui',
      storage: createJSONStorage(() => localStorage),
      partialize: ({ navigationCollapsed, theme, density }) => ({ navigationCollapsed, theme, density })
    }
  )
);
