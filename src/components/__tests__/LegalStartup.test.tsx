import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { LegalStartup } from '../LegalStartup';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mount(acknowledged: boolean, saved = true) {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN');
  const api = {
    getLegalState: vi.fn().mockResolvedValue({ acknowledged, languagePreference: 'system', systemLanguage: 'zh-Hans' }),
    acknowledgeLegalDocuments: vi.fn().mockResolvedValue(saved),
    exitBeforeLegalAcknowledgement: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal('electronAPI', api);
  render(<LegalStartup>{notice => <main><h1>工作台</h1>{notice && <p role="status">{notice}</p>}</main>}</LegalStartup>);
  return api;
}

it('uses the existing record directly on ordinary startup', async () => {
  const api = mount(true);
  expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(api.acknowledgeLegalDocuments).not.toHaveBeenCalled();
});

it('opens complete offline documents and confirms only after active acknowledgement', async () => {
  const api = mount(false);
  const dialog = await screen.findByRole('dialog', { name: '使用条款与隐私说明' });
  expect(screen.queryByRole('heading', { name: '工作台' })).not.toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: '确认并继续' })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole('button', { name: '使用条款' }));
  const terms = await screen.findByRole('dialog', { name: '使用条款' });
  expect(terms.querySelector('.markdown-content')?.textContent).toMatch(/第三条[\s\S]*第六条/);
  fireEvent.change(within(terms).getByRole('combobox'), { target: { value: 'en' } });
  expect(await screen.findByRole('dialog', { name: 'Terms of Use' })).toHaveAttribute('lang', 'en');
  fireEvent.click(within(terms).getByRole('button', { name: 'Close legal document' }));
  expect(dialog).toHaveAccessibleName('使用条款与隐私说明');
  fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'en' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Privacy Notice' }));
  const privacy = await screen.findByRole('dialog', { name: 'Privacy Notice' });
  expect(privacy.querySelector('.markdown-content')?.textContent).toMatch(/Privacy Notice/i);
  expect(within(privacy).getAllByRole('table')).toHaveLength(2);
  fireEvent.click(within(privacy).getByRole('button', { name: 'Close legal document' }));
  expect(api.acknowledgeLegalDocuments).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('checkbox'));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Acknowledge and continue' }));
  expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument();
  expect(api.acknowledgeLegalDocuments).toHaveBeenCalledOnce();
  expect(api.acknowledgeLegalDocuments).toHaveBeenCalledWith('en');
});

it('exits without saving and keeps the workbench closed', async () => {
  const api = mount(false);
  fireEvent.click(await screen.findByRole('button', { name: '退出' }));
  expect(api.exitBeforeLegalAcknowledgement).toHaveBeenCalledOnce();
  expect(api.acknowledgeLegalDocuments).not.toHaveBeenCalled();
  expect(screen.queryByRole('heading', { name: '工作台' })).not.toBeInTheDocument();
});

it('continues for this launch when the local record cannot be saved', async () => {
  mount(false, false);
  fireEvent.click(await screen.findByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: '确认并继续' }));
  expect(await screen.findByRole('status')).toHaveTextContent('下次启动时会再次提示');
  expect(screen.getByRole('heading', { name: '工作台' })).toBeInTheDocument();
});
