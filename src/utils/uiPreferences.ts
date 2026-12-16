export type MotionPreference = 'system' | 'off';
const MOTION_KEY = 'pdf.ui.motion';

export function readMotionPreference(): MotionPreference {
  try { return window.localStorage.getItem(MOTION_KEY) === 'off' ? 'off' : 'system'; }
  catch { return 'system'; }
}

export function writeMotionPreference(value: MotionPreference): void {
  try { window.localStorage.setItem(MOTION_KEY, value); }
  catch { /* The preference still applies for the current window. */ }
}

export type ThemePreference = 'system' | 'light' | 'dark';
const THEME_KEY = 'pdf.ui.theme';

export function readThemePreference(): ThemePreference {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch { return 'system'; }
}

export function applyTheme(value: ThemePreference) {
  document.documentElement.style.colorScheme = value === 'system' ? 'light dark' : value;
}

export function saveThemePreference(value: ThemePreference) {
  applyTheme(value);
  try { window.localStorage.setItem(THEME_KEY, value); }
  catch { /* The preference still applies for the current window. */ }
}
