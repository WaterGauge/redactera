import React, { useEffect, useState } from 'react';
import { LegalDocumentDialog, LegalLanguagePreferenceSelect, legalDocumentTitles, type LegalDocument } from './LegalDocuments';
import { ModalDialog } from './ModalDialog';
import { systemLegalLanguage, type LegalStartupState } from '../types/legal';

const copy = {
  'zh-Hans': {
    title: '使用条款与隐私说明',
    riskIntro: '页隐按照您选定的脱敏范围移除文档中的敏感内容。',
    riskReview: '请在使用或公开脱敏结果前进行最终复核，确保处理结果符合您的实际保密要求。',
    riskTerms: '有关保证与责任限制，请参阅《使用条款》。',
    rights: '您依 GNU AGPL v3 享有运行、修改和再分发等权利。',
    acknowledgement: '我已阅读并知悉上述法律文件及相关风险。',
    exit: '退出',
    continue: '确认并继续',
    saveNotice: '本次确认已生效。无法将确认保存到本机，下次启动时会再次提示。',
    error: '确认失败，请重试或退出。',
  },
  en: {
    title: 'Terms of Use and Privacy Notice',
    riskIntro: 'Redactera removes sensitive content within the areas you select for redaction. ',
    riskReview: 'Before using or sharing the redacted output, please review it to make sure it meets your confidentiality requirements. ',
    riskTerms: 'See the Terms of Use for details about warranties and limitations of liability.',
    rights: 'Your rights to run, modify, and redistribute the software are granted under the GNU AGPL v3.',
    acknowledgement: 'I have read and acknowledge the legal documents and related risks above.',
    exit: 'Exit',
    continue: 'Acknowledge and continue',
    saveNotice: 'Your acknowledgement applies to this session. It could not be saved, so you will be asked again next time.',
    error: 'Could not acknowledge. Try again or exit.',
  },
};

export function LegalStartup({ children }: { children: (startupStatus?: string, upgrade?: LegalStartupState['upgrade']) => React.ReactNode }) {
  const [startup, setStartup] = useState<LegalStartupState>();
  const [startupStatus, setStartupStatus] = useState<string>();
  const [document, setDocument] = useState<LegalDocument | null>(null);
  const [checked, setChecked] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    window.electronAPI.getLegalState().then(setStartup, () => setStartup({ acknowledged: false,
      languagePreference: 'system', systemLanguage: systemLegalLanguage(navigator.languages) }));
  }, []);

  if (!startup) return null;
  if (startup.acknowledged) return children(startupStatus, startup.upgrade);
  const preference = startup.languagePreference;
  const language = preference === 'system' ? startup.systemLanguage : preference;
  const text = copy[language];

  const exit = () => {
    if (!confirming) void window.electronAPI.exitBeforeLegalAcknowledgement();
  };
  const confirm = async () => {
    setConfirming(true);
    setFailed(false);
    try {
      const saved = await window.electronAPI.acknowledgeLegalDocuments(preference);
      if (!saved) setStartupStatus(text.saveNotice);
      setStartup({ ...startup, acknowledged: true });
    } catch {
      setFailed(true);
      setConfirming(false);
    }
  };

  return <>
    <ModalDialog className="drawer legal-startup" labelledBy="legal-startup-title" describedBy="legal-risk"
      lang={language} onDismiss={exit}>
      <div className="drawer-header">
        <h1 id="legal-startup-title" className="drawer-title">{text.title}</h1>
      </div>
      <div className="drawer-body legal-startup-body">
        <LegalLanguagePreferenceSelect startup preference={preference} disabled={confirming}
          onChange={languagePreference => setStartup({ ...startup, languagePreference })} />
        <p id="legal-risk">{text.riskIntro}<strong>{text.riskReview}</strong>{text.riskTerms}</p>
        <div className="legal-startup-documents">
          <button type="button" className="btn-drawer-cancel" onClick={() => setDocument('terms')}>{legalDocumentTitles[language].terms}</button>
          <button type="button" className="btn-drawer-cancel" onClick={() => setDocument('privacy')}>{legalDocumentTitles[language].privacy}</button>
        </div>
        <p className="form-help-text">{text.rights}</p>
        <label className="legal-startup-check">
          <input type="checkbox" data-testid="legal-acknowledgement" checked={checked} onChange={event => setChecked(event.target.checked)} />
          <span>{text.acknowledgement}</span>
        </label>
      </div>
      <div className="drawer-footer">
        {failed && <div role="alert">{text.error}</div>}
        <button type="button" className="btn-drawer-cancel" onClick={exit} disabled={confirming}>{text.exit}</button>
        <button type="button" className="btn-drawer-save" data-testid="legal-continue" disabled={!checked || confirming}
          onClick={() => void confirm()}>{text.continue}</button>
      </div>
    </ModalDialog>
    {document && <LegalDocumentDialog kind={document} defaultLanguage={language} onClose={() => setDocument(null)} />}
  </>;
}
