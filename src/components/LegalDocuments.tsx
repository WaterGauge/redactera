import React from 'react';
import termsZh from '../../docs/legal/TERMS_OF_USE.zh-CN.md?raw';
import termsEn from '../../docs/legal/TERMS_OF_USE.en.md?raw';
import privacyZh from '../../docs/legal/PRIVACY.zh-CN.md?raw';
import privacyEn from '../../docs/legal/PRIVACY.en.md?raw';
import { ModalDialog } from './ModalDialog';

export type LegalLanguage = 'zh' | 'en';
export type LegalDocument = 'terms' | 'privacy';

const documents = {
  terms: { zh: termsZh, en: termsEn },
  privacy: { zh: privacyZh, en: privacyEn },
};

export const legalDocumentTitles = {
  zh: { terms: '使用条款', privacy: '隐私说明' },
  en: { terms: 'Terms of Use', privacy: 'Privacy Notice' },
};

export function LegalLanguageSelect({ language, onChange }: {
  language: LegalLanguage; onChange: (language: LegalLanguage) => void;
}) {
  return <label className="legal-language">
    <span className="form-label">语言 / Language</span>
    <select className="form-select" value={language} onChange={event => onChange(event.target.value as LegalLanguage)}>
      <option value="zh">简体中文</option><option value="en">English</option>
    </select>
  </label>;
}

export function LegalDocumentDialog({ kind, language, onLanguageChange, onClose }: {
  kind: LegalDocument; language: LegalLanguage; onLanguageChange: (language: LegalLanguage) => void; onClose: () => void;
}) {
  return <ModalDialog className="drawer" labelledBy="legal-title" lang={language === 'zh' ? 'zh-CN' : 'en'} onDismiss={onClose}>
    <div className="drawer-header">
      <h2 id="legal-title" className="drawer-title">{legalDocumentTitles[language][kind]}</h2>
      <button type="button" className="drawer-close" aria-label={language === 'zh' ? '关闭法律文件' : 'Close legal document'} onClick={onClose}>×</button>
    </div>
    <div className="drawer-body">
      <LegalLanguageSelect language={language} onChange={onLanguageChange} />
      <pre className="legal-text" tabIndex={0}>{documents[kind][language]}</pre>
    </div>
  </ModalDialog>;
}
