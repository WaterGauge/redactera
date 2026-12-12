import { useCallback, useState } from 'react';
import { systemLegalLanguage } from '../types/legal';
import { RELEASES_PAGE_URL, TENCENT_RELEASES_PAGE_URL, type UpdateCheckResult, type UpdateDownload,
  type UpdateDownloadResult, type UpdateInstallResult, type UpdateInstallWork } from '../types/updates';

const UPDATE_SOURCE_NAMES = {
  'zh-Hans': { github: 'GitHub 源', tencent: '腾讯源' },
  en: { github: 'GitHub', tencent: 'Tencent Mirror' },
} as const;

const UPDATE_DOWNLOAD_MESSAGES: Record<UpdateDownloadResult, string> = {
  downloaded: '更新已下载并通过校验。',
  cancelled: '已取消下载。',
  busy: '已有更新正在下载。',
  'check-again': '可用更新已变化，请重新检查后再下载。',
  failed: '下载或校验失败，请重试或打开官方下载页面。',
};

const UPDATE_INSTALL_MESSAGES: Record<UpdateInstallResult, string> = {
  'check-again': '可用更新已变化，请重新检查更新。',
  closing: '正在完成退出，随后将打开安装向导。',
  cancelled: '已取消安装。',
  busy: '正在处理另一次更新操作。',
  'in-use': '另一个 Windows 会话正在使用页隐，请稍后再安装。',
  manual: '请打开安装文件或在浏览器中下载安装包。',
  failed: '无法验证或准备安装，请重新检查更新或在浏览器中下载。',
};

export function useDesktopUpdates() {
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [downloadingUpdate, setDownloadingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateFeedback, setUpdateFeedback] = useState<{
    message?: string; release?: UpdateCheckResult; manualDownload?: string; downloaded?: boolean;
  }>({});

  const offerStartupUpdate = useCallback((release: UpdateCheckResult) => {
    setUpdateFeedback(current => current.release || current.message ? current : { release });
  }, []);

  const sourceNames = UPDATE_SOURCE_NAMES[systemLegalLanguage(navigator.languages)];

  const handleOpenReleases = async (download?: UpdateDownload) => {
    try {
      const result = await (download ? window.electronAPI.openReleasePage(download) : window.electronAPI.openReleasePage());
      if (result.success) {
        setUpdateFeedback(feedback => feedback.manualDownload ? { ...feedback, message: undefined, manualDownload: undefined } : feedback);
        return;
      }
    } catch {
      // Opening the browser can fail at the IPC boundary as well as in Main.
    }
    setUpdateFeedback(feedback => ({ ...feedback, message: '无法打开下载页面，请手动访问下方链接',
      manualDownload: download?.source === 'tencent' ? TENCENT_RELEASES_PAGE_URL : RELEASES_PAGE_URL }));
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    setUpdateFeedback({});
    const failed = '暂无法确认更新。请重试或打开官方下载页面。';
    try {
      const result = await window.electronAPI.checkForUpdates();
      if (result.error) {
        setUpdateFeedback({ message: result.error.code === 'UPDATE_NOT_CONFIGURED'
          ? '暂无法确认更新。可以从官方页面下载。' : failed });
      } else if (result.targetStatus === 'incompatible') {
        setUpdateFeedback({ message: '较新的版本不适用于当前系统。' });
      } else if (result.targetStatus === 'no-safe-target') {
        setUpdateFeedback({ message: '暂时没有适用于当前设备的安全更新。' });
      } else if (result.updateAvailable) {
        setUpdateFeedback({ release: result });
      } else if (result.unavailableSources?.length) {
        const unavailable = result.unavailableSources.map(source => sourceNames[source]).join('、');
        setUpdateFeedback({ message: `${unavailable}暂不可用。可访问的来源暂未发现更新。` });
      } else {
        setUpdateFeedback({ message: `已是当前系统可用的最新版本（v${result.currentVersion}）` });
      }
    } catch {
      setUpdateFeedback({ message: failed });
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleDownloadUpdate = async () => {
    setDownloadingUpdate(true);
    setUpdateFeedback(feedback => ({ ...feedback, downloaded: false, message: '正在准备下载更新。' }));
    const stop = window.electronAPI.onUpdateDownloadProgress(({ source, percent }) => {
      setUpdateFeedback(feedback => ({ ...feedback, message: `正在通过${sourceNames[source]}下载 ${percent}%` }));
    });
    try {
      const status = await window.electronAPI.downloadUpdate();
      setUpdateFeedback(feedback => ({ ...(status === 'check-again' ? {} : feedback),
        message: UPDATE_DOWNLOAD_MESSAGES[status], downloaded: status === 'downloaded' }));
    } catch {
      setUpdateFeedback(feedback => ({ ...feedback, message: UPDATE_DOWNLOAD_MESSAGES.failed }));
    } finally {
      stop();
      setDownloadingUpdate(false);
    }
  };

  const handleInstallUpdate = async (work: UpdateInstallWork) => {
    setInstallingUpdate(true);
    setUpdateFeedback(feedback => ({ ...feedback, message: '正在准备安装。' }));
    const status = await window.electronAPI.installUpdate(work).catch(() => 'failed' as const);
    setUpdateFeedback(feedback => ({ ...(status === 'check-again' ? {} : feedback), message: UPDATE_INSTALL_MESSAGES[status] }));
    if (status !== 'closing') setInstallingUpdate(false);
  };

  return {
    updateFeedback, checkingUpdates, downloadingUpdate, installingUpdate, sourceNames,
    offerStartupUpdate, handleOpenReleases, handleCheckUpdates, handleDownloadUpdate, handleInstallUpdate,
  };
}
