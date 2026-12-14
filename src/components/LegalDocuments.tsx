import { Icon } from './Icon';
import React, { useId, useState } from 'react';
import termsZh from '../../docs/legal/TERMS_OF_USE.zh-CN.md?raw';
import termsEn from '../../docs/legal/TERMS_OF_USE.en.md?raw';
import privacyZh from '../../docs/legal/PRIVACY.zh-CN.md?raw';
import privacyEn from '../../docs/legal/PRIVACY.en.md?raw';
import { ModalDialog } from './ModalDialog';
import { MarkdownContent } from './MarkdownContent';
import type { LegalLanguage, LegalLanguagePreference } from '../types/legal';

export type LegalDocument = 'terms' | 'privacy';

const documents = {
  terms: { 'zh-Hans': termsZh, en: termsEn },
  privacy: { 'zh-Hans': privacyZh, en: privacyEn },
};

export const legalDocumentTitles = {
  'zh-Hans': { terms: '使用条款', privacy: '隐私说明' },
  en: { terms: 'Terms of Use', privacy: 'Privacy Notice' },
};

const legalLanguages = <><option value="zh-Hans">简体中文</option><option value="en">English</option></>;

export function LegalLanguagePreferenceSelect({ preference, onChange, disabled }: {
  preference: LegalLanguagePreference; onChange: (value: LegalLanguagePreference) => void; disabled?: boolean;
}) {
  const id = useId();
  return <div className="legal-language">
    <label htmlFor={id} className="form-label">语言偏好 / Language preference</label>
    <select id={id} className="form-select" value={preference} disabled={disabled} aria-describedby={id + '-scope'}
      onChange={event => onChange(event.target.value as LegalLanguagePreference)}>
      <option value="system">跟随系统 / System default</option>
      {legalLanguages}
    </select>
    <span id={id + '-scope'} className="form-help-text">
      <span lang="zh-Hans">当前用于法律确认和法律文件，完整多语言版本会沿用此偏好。</span>{' '}
      <span lang="en">Applies to legal notices and documents. Your preference will carry over when full interface translations are available.</span>
    </span>
  </div>;
}

export function LegalDocumentDialog({ kind, defaultLanguage, onClose }: {
  kind: LegalDocument; defaultLanguage: LegalLanguage; onClose: () => void;
}) {
  const [language, setLanguage] = useState(defaultLanguage);
  return <ModalDialog className="drawer" labelledBy="legal-title" lang={language} onDismiss={onClose}>
    <div className="drawer-header">
      <h2 id="legal-title" className="drawer-title" tabIndex={-1}>{legalDocumentTitles[language][kind]}</h2>
      <button type="button" className="drawer-close" aria-label={language === 'en' ? 'Close legal document' : '关闭法律文件'} onClick={onClose}><Icon name="close"/></button>
    </div>
    <div className="drawer-body">
      <label className="legal-language">
        <span className="form-label">阅读语言 / Reading language</span>
        <select className="form-select" value={language} onChange={event => setLanguage(event.target.value as LegalLanguage)}>
          {legalLanguages}
        </select>
      </label>
      <MarkdownContent markdown={documents[kind][language]} language={language} />
    </div>
  </ModalDialog>;
}
