import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TestSettings as SettingsModal } from '../../__tests__/renderSettings';
import { DEFAULT_SETTINGS } from '../../types/settings';

// Mock electron API
const mockElectronAPI = {
  getSettings: vi.fn().mockResolvedValue(DEFAULT_SETTINGS),
  getVersionInfo: vi.fn().mockResolvedValue({
    currentVersion: '1.2.1-beta.3',
    entries: [
      { version: 'v1.0.0', publishedAt: '2026-02-27', markdown: '首个正式发布版本' },
      { version: 'v1.2.1-beta.3', publishedAt: '2026-04-01', markdown: '新增更新与版本模块、五档打码范围，并收敛 CI 到 macOS / Windows。' },
    ],
  }),
  checkForUpdates: vi.fn().mockResolvedValue({
    updateAvailable: false,
    currentVersion: '1.2.1-beta.3',
    latestVersion: '1.2.1-beta.3',
  }),
  openReleasePage: vi.fn().mockResolvedValue({ success: true }),
  openDocumentLink: vi.fn().mockResolvedValue(true),
  getLegalState: vi.fn().mockResolvedValue({ acknowledged: true, languagePreference: 'system', systemLanguage: 'zh-Hans' }),
  saveLegalLanguagePreference: vi.fn().mockResolvedValue(true),
  saveSettings: vi.fn().mockResolvedValue({ success: true }),
  selectLogFolder: vi.fn().mockResolvedValue({ success: false }),
  validateBaidu: vi.fn().mockResolvedValue({ valid: true }),
};

(global as any).window = {
  electronAPI: mockElectronAPI,
};

describe('SettingsModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([0, 0.2, 0.731, 1])('preserves historical fuzzy threshold %s when other settings change', async threshold => {
    mockElectronAPI.getSettings.mockResolvedValueOnce({ ...DEFAULT_SETTINGS,
      fuzzy_match_enabled: true, fuzzy_match_threshold: threshold });
    render(<SettingsModal initialPage="rules" onClose={vi.fn()} />);
    const slider = await screen.findByLabelText('最低相似度');
    expect(Number((slider as HTMLInputElement).value)).toBe(threshold);
    fireEvent.change(screen.getByLabelText('遮盖范围'), { target: { value: '3' } });
    await act(async () => { fireEvent.click(screen.getByText('保存')); });
    await vi.waitFor(() => expect(mockElectronAPI.saveSettings).toHaveBeenCalledWith(expect.objectContaining({
      fuzzy_match_threshold: threshold,
    }), false));
  });

  it('returns to the normal threshold steps only on deliberate adjustment', async () => {
    mockElectronAPI.getSettings.mockResolvedValueOnce({ ...DEFAULT_SETTINGS,
      fuzzy_match_enabled: true, fuzzy_match_threshold: 0.2 });
    render(<SettingsModal initialPage="rules" onClose={vi.fn()} />);
    const slider = await screen.findByLabelText('最低相似度');
    expect(screen.getByText(/调整后最低为 50%/)).toBeInTheDocument();
    fireEvent.change(slider, { target: { value: '0.83' } });
    expect(Number((slider as HTMLInputElement).value)).toBe(0.85);
    expect(screen.queryByText(/调整后最低为 50%/)).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByText('保存')); });
    await vi.waitFor(() => expect(mockElectronAPI.saveSettings).toHaveBeenCalledWith(expect.objectContaining({
      fuzzy_match_threshold: 0.85,
    }), false));
  });

  it('应该渲染设置对话框', async () => {
    const mockOnClose = vi.fn();
    render(<SettingsModal onClose={mockOnClose} />);

    expect(await screen.findByText('设置')).toBeInTheDocument();
  });

  it('应该显示 OCR 模式选项', async () => {
    const mockOnClose = vi.fn();
    render(<SettingsModal onClose={mockOnClose} />);

    expect(await screen.findByText('本地识别')).toBeInTheDocument();
    expect(screen.getByText('PaddleOCR 服务')).toBeInTheDocument();
    expect(screen.getByText('百度 OCR')).toBeInTheDocument();
  });

  it('defaults to local OCR and explains original-content transfer only when a cloud service is chosen', async () => {
    render(<SettingsModal onClose={vi.fn()} />);
    await screen.findByText('在本机识别，不上传文档');
    await vi.waitFor(() => expect(mockElectronAPI.getSettings).toHaveBeenCalled());
    const provider = screen.getByLabelText('识别方式');
    expect(provider).toHaveValue('local');
    expect(screen.queryByText('云端识别发生在打码前。数据如何使用、保存和删除，由服务方决定。')).not.toBeInTheDocument();

    fireEvent.change(provider, { target: { value: 'paddle' } });
    expect(provider).toHaveAccessibleDescription(
      '将含打码前原文的 PDF 副本上传至配置的服务 云端识别发生在打码前。数据如何使用、保存和删除，由服务方决定。'
    );
    expect(screen.getByText('将含打码前原文的 PDF 副本上传至配置的服务')).toBeInTheDocument();
    expect(screen.getByLabelText('服务地址（HTTPS）')).toBeInTheDocument();

    fireEvent.change(provider, { target: { value: 'baidu' } });
    expect(screen.getByText('将打码前的页面图像上传至百度 OCR')).toBeInTheDocument();
    expect(mockElectronAPI.validateBaidu).not.toHaveBeenCalled();

    fireEvent.change(provider, { target: { value: 'local' } });
    expect(provider).toHaveAccessibleDescription('在本机识别，不上传文档');
    expect(screen.queryByText('云端识别发生在打码前。数据如何使用、保存和删除，由服务方决定。')).not.toBeInTheDocument();
  });

  it.each([['baidu', '整行', 'line'], ['paddle', '整段', 'paragraph']])(
    'requires an explicit scope for %s when the previous scope is unavailable', async (mode, label, scope) => {
      await act(async () => { render(<SettingsModal onClose={vi.fn()} />); });
      fireEvent.change(screen.getByLabelText('识别方式'), { target: { value: mode } });
      expect(screen.getByText('保存')).toBeDisabled();
      fireEvent.click(screen.getByText('请重新选择遮盖范围'));
      const choice = screen.getByRole('button', { name: label });
      expect(choice).toHaveAttribute('aria-pressed', 'false');
      expect(document.querySelectorAll('.scope-label-btn')).toHaveLength(1);
      fireEvent.click(choice);
      await act(async () => { fireEvent.click(screen.getByText('保存')); });
      expect(mockElectronAPI.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ ocr_mode: mode, redaction_scope: scope }), false, true);
    });

  it('应该渲染更新与版本区域和完整更新日志', async () => {
    const mockOnClose = vi.fn();
    render(<SettingsModal onClose={mockOnClose} />);

    fireEvent.click(await screen.findByText('更新'));
    expect(screen.getByText('当前版本')).toBeInTheDocument();
    expect(mockElectronAPI.getVersionInfo).toHaveBeenCalled();
    expect(screen.getByText(/^v1\.0\.0/).closest('details')).not.toHaveAttribute('open');
    expect(await screen.findByText('页隐 1.2.1-beta.3')).toBeInTheDocument();
    expect(screen.getByText('新增更新与版本模块、五档打码范围，并收敛 CI 到 macOS / Windows。')).toBeInTheDocument();
  });

  it('应该允许调整遮盖范围并在保存时提交', async () => {
    const mockOnClose = vi.fn();
    render(<SettingsModal initialPage="rules" onClose={mockOnClose} />);

    const slider = await screen.findByLabelText('遮盖范围');
    expect(slider).toHaveAttribute('aria-valuetext', '常规');
    fireEvent.change(slider, { target: { value: '4' } });
    expect(slider).toHaveAttribute('aria-valuetext', '整段');

    await act(async () => { fireEvent.click(screen.getByText('保存')); });

    await vi.waitFor(() => {
      expect(mockElectronAPI.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          redaction_scope: 'paragraph',
        }), false
      );
    });
  });

  it('应该支持检查更新并按 Markdown 显示新版本详情', async () => {
    const guide = 'https://github.com/WaterGauge/redactera/blob/v2.1.1/docs/public/installation.md';
    mockElectronAPI.checkForUpdates.mockResolvedValueOnce({
      updateAvailable: true,
      currentVersion: '1.2.1-beta.3',
      latestVersion: '1.2.1',
      releaseNotes: `### 修复\n\n- 稳定性与性能优化\n\n下载 \`Redactera-1.2.1-arm64.dmg\`。参阅[安装与升级指南](${guide})。`,
    });

    const mockOnClose = vi.fn();
    render(<SettingsModal onClose={mockOnClose} />);

    fireEvent.click(await screen.findByText('更新'));
    await act(async () => {
      fireEvent.click(screen.getByText('检查更新'));
    });

    await vi.waitFor(() => {
      expect(mockElectronAPI.checkForUpdates).toHaveBeenCalledWith();
    });

    expect((await screen.findAllByText('发现新版本：v1.2.1')).length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: '修复', level: 3 })).toBeInTheDocument();
    expect(screen.getByText('稳定性与性能优化', { selector: 'li' })).toBeInTheDocument();
    expect(screen.getByText('Redactera-1.2.1-arm64.dmg', { selector: 'code' })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: '安装与升级指南' })); });
    expect(mockElectronAPI.openDocumentLink).toHaveBeenCalledWith(guide);
  });

  it('在线检查失败时也应保留更新日志并可打开下载页面', async () => {
    mockElectronAPI.checkForUpdates.mockRejectedValueOnce(new Error('offline'));

    const mockOnClose = vi.fn();
    render(<SettingsModal onClose={mockOnClose} />);

    fireEvent.click(await screen.findByText('更新'));
    await act(async () => {
      fireEvent.click(screen.getByText('检查更新'));
    });

    expect(await screen.findByText('无法确认是否有新版本')).toBeInTheDocument();
    expect(screen.getByText(/^v1\.0\.0/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('手动下载更新（GitHub）'));
    await vi.waitFor(() => {
      expect(mockElectronAPI.openReleasePage).toHaveBeenCalled();
    });
  });

  it('应该在点击关闭按钮时调用 onClose', async () => {
    const mockOnClose = vi.fn();
    render(<SettingsModal onClose={mockOnClose} />);

    await screen.findByText('设置');
    const closeButton = screen.getByRole('button', { name: '关闭设置' });
    fireEvent.click(closeButton);

    expect(mockOnClose).toHaveBeenCalled();
  });

  it('应该在点击取消按钮时调用 onClose', async () => {
    const mockOnClose = vi.fn();
    render(<SettingsModal onClose={mockOnClose} />);

    await screen.findByText('设置');
    const cancelButton = screen.getByText('取消');
    fireEvent.click(cancelButton);

    expect(mockOnClose).toHaveBeenCalled();
  });

  it('关于与法律仅在其他分类有待保存修改时提供保存操作', async () => {
    const mockOnClose = vi.fn();
    render(<SettingsModal onClose={mockOnClose} />);

    await screen.findByText('设置');
    expect(screen.getByText('保存')).toBeDisabled();
    fireEvent.click(screen.getByText('关于与法律'));
    expect(screen.queryByText('保存')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '关闭' })).toBeEnabled();
    fireEvent.click(screen.getByText('通用与外观'));
    fireEvent.change(screen.getByLabelText('主题'), { target: { value: 'dark' } });
    fireEvent.click(screen.getByText('关于与法律'));
    const saveButton = screen.getByText('保存');
    expect(saveButton).toBeEnabled();
    await act(async () => { fireEvent.click(saveButton); });

    await vi.waitFor(() => {
      expect(mockElectronAPI.saveSettings).toHaveBeenCalled();
      expect(mockOnClose).toHaveBeenCalled();
    });
  });
});
