import { Icon } from './Icon';
import { imageExport } from '../data/document.zh-CN';
import React, { useState } from 'react';
import type { AppSettings } from '../types/settings';
import { ModalDialog } from './ModalDialog';

export type ExportDpi = AppSettings['export_dpi'];
export type ExportOptions = { format: 'pdf' } | { format: 'png_zip'; dpi: ExportDpi };

export function ExportDialog({ fileName, defaultDpi, onClose, onConfirm }: {
  fileName: string;
  defaultDpi: ExportDpi;
  onClose: () => void;
  onConfirm: (options: ExportOptions) => void;
}) {
  const [dpi, setDpi] = useState<ExportDpi>(defaultDpi);
  return <ModalDialog className="export-dialog" labelledBy="export-title" describedBy="export-description" onDismiss={onClose}>
    <div className="drawer-header"><h2 id="export-title" className="drawer-title" tabIndex={-1}>{imageExport.title}</h2>
      <button type="button" className="drawer-close" aria-label={imageExport.close} onClick={onClose}><Icon name="close"/></button></div>
    <div className="export-dialog-body">
      <p id="export-description">{imageExport.description}</p><p className="export-file-name">{fileName}</p>
      <fieldset className="export-format" aria-describedby="image-export-dpi-help"><legend>{imageExport.quality}</legend>
        <div className="image-dpi-options">
          {([150, 200, 300] as const).map(value => <label key={value} className={`radio-option${dpi === value ? ' selected' : ''}`}>
            <input type="radio" name="image-export-dpi" value={value} checked={dpi === value} onChange={() => setDpi(value)} /><span>{value} DPI</span>
          </label>)}
        </div>
        <p id="image-export-dpi-help" className="form-help-text">{imageExport.help}</p>
      </fieldset>
    </div>
    <div className="drawer-footer"><button type="button" className="btn-drawer-cancel" onClick={onClose}>{imageExport.cancel}</button>
      <button type="button" data-testid="export-png-button" className="btn-drawer-save" onClick={() => onConfirm({ format: 'png_zip', dpi })}>{imageExport.save}</button></div>
  </ModalDialog>;
}
