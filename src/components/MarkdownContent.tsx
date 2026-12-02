import React, { useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { LegalLanguage } from '../types/legal';

export function MarkdownContent({ markdown, language = 'zh-Hans' }: {
  markdown: string;
  language?: LegalLanguage;
}) {
  const [linkError, setLinkError] = useState(false);
  const openLink = async (href: string) => {
    setLinkError(false);
    try {
      setLinkError(!(await window.electronAPI.openDocumentLink(href)));
    } catch {
      setLinkError(true);
    }
  };

  return <div className="markdown-content" lang={language}>
    <Markdown skipHtml disallowedElements={['img']} remarkPlugins={[remarkGfm]} components={{
      a: ({ href, children }) => href?.startsWith('https://')
        ? <button type="button" className="btn-link-inline" role="link" onClick={() => void openLink(href)}>{children}</button>
        : <>{children}</>,
      table: ({ children }) => <div className="markdown-table" tabIndex={0}><table>{children}</table></div>,
    }}>{markdown}</Markdown>
    {linkError && <p role="status">{language === 'en' ? 'Could not open the link.' : '无法打开此链接。'}</p>}
  </div>;
}
