import type { ChangelogEntry } from './updates';

export interface LegalDocumentRevisions {
  terms: number;
  privacy: number;
}

// Advance a revision when that document changes substantively.
export const LEGAL_DOCUMENT_REVISIONS: Readonly<LegalDocumentRevisions> = { terms: 1, privacy: 2 };

export type LegalLanguage = 'zh-Hans' | 'en';
export type LegalLanguagePreference = LegalLanguage | 'system';

export interface LegalStatus {
  acknowledged: boolean;
  languagePreference: LegalLanguagePreference;
}

export interface LegalStartupState extends LegalStatus {
  systemLanguage: LegalLanguage;
  upgrade?: ChangelogEntry;
}

export function isLegalLanguage(value: unknown): value is LegalLanguage {
  return value === 'zh-Hans' || value === 'en';
}

export function systemLegalLanguage(languages: readonly string[]): LegalLanguage {
  let chinese = false;
  for (const tag of languages) {
    try {
      const locale = new Intl.Locale(tag).maximize();
      if (locale.language === 'en') return 'en';
      if (locale.language === 'zh') {
        if (locale.script === 'Hans') return 'zh-Hans';
        chinese = true;
      }
    } catch { /* Try the next language supplied by the system. */ }
  }
  return chinese ? 'zh-Hans' : 'en';
}
