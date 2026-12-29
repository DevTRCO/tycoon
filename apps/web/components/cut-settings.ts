/** How much staging the table shows. Kept apart from the cutscene layer so the menu can read it without loading the layer. */
export type CutMode = 'full' | 'short' | 'off';

const STORAGE_KEY = 'tycoon.cutscenes';

export function cutMode(): CutMode {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'short' || value === 'off' ? value : 'full';
  } catch {
    return 'full';
  }
}

export function setCutMode(mode: CutMode): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Private mode: the choice lasts for this page only, which means not at all.
  }
}
