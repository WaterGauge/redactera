import { updatesText, sourceNames, UPDATE_DOWNLOAD_MESSAGES, UPDATE_INSTALL_MESSAGES } from '../data/updates.zh-CN';
import { useCallback, useState } from 'react';
import { RELEASES_PAGE_URL, TENCENT_RELEASES_PAGE_URL, type UpdateCheckResult, type UpdateDownload,
  type UpdateDownloadProgress, type UpdateInstallWork } from '../types/updates';

export function useDesktopUpdates() {
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<UpdateDownloadProgress | null>();
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateFeedback, setUpdateFeedback] = useState<{
    notice?: boolean; message?: string; release?: UpdateCheckResult; manualDownload?: string; downloaded?: boolean;
  }>({});

  const offerStartupUpdate = useCallback((release: UpdateCheckResult) => {
    setUpdateFeedback(current => current.release || current.message ? current : { release, notice: true });
  }, []);

  const dismissNotice = () => setUpdateFeedback(current => ({ ...current, notice: false }));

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
    setUpdateFeedback(feedback => ({ ...feedback, message: updatesText.browserFailed,
      manualDownload: download?.source === 'tencent' ? TENCENT_RELEASES_PAGE_URL : RELEASES_PAGE_URL }));
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    setUpdateFeedback({});
    try {
      const result = await window.electronAPI.checkForUpdates();
      if (result.error) {
        setUpdateFeedback({ message: result.error.code === 'UPDATE_NOT_CONFIGURED'
          ? updatesText.notConfigured : updatesText.checkFailed });
      } else if (result.targetStatus === 'incompatible') {
        setUpdateFeedback({ message: updatesText.incompatible });
      } else if (result.targetStatus === 'no-safe-target') {
        setUpdateFeedback({ message: updatesText.noTarget });
      } else if (result.updateAvailable) {
        setUpdateFeedback({ release: result });
      } else if (result.unavailableSources?.length) {
        setUpdateFeedback({ message: updatesText.unavailable(result.unavailableSources.map(source => sourceNames[source])) });
      } else {
        setUpdateFeedback({ message: updatesText.latest(result.currentVersion) });
      }
    } catch {
      setUpdateFeedback({ message: updatesText.checkFailed });
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleDownloadUpdate = async () => {
    setDownloadProgress(null);
    setUpdateFeedback(feedback => ({ ...feedback, downloaded: false, message: undefined }));
    const stop = window.electronAPI.onUpdateDownloadProgress(setDownloadProgress);
    try {
      const status = await window.electronAPI.downloadUpdate();
      setUpdateFeedback(feedback => ({ ...(status === 'check-again' ? {} : feedback),
        message: UPDATE_DOWNLOAD_MESSAGES[status], downloaded: status === 'downloaded' }));
    } catch {
      setUpdateFeedback(feedback => ({ ...feedback, message: UPDATE_DOWNLOAD_MESSAGES.failed }));
    } finally {
      stop();
      setDownloadProgress(undefined);
    }
  };

  const handleInstallUpdate = async (work: UpdateInstallWork) => {
    setInstallingUpdate(true);
    setUpdateFeedback(feedback => ({ ...feedback, message: updatesText.preparingInstall }));
    const status = await window.electronAPI.installUpdate(work).catch(() => 'failed' as const);
    setUpdateFeedback(feedback => ({ ...(status === 'check-again' ? {} : feedback), message: UPDATE_INSTALL_MESSAGES[status] }));
    if (status !== 'closing') setInstallingUpdate(false);
  };

  return {
    updateFeedback, checkingUpdates, downloadingUpdate: downloadProgress !== undefined, downloadProgress, installingUpdate,
    offerStartupUpdate, dismissNotice, handleOpenReleases, handleCheckUpdates, handleDownloadUpdate, handleInstallUpdate,
  };
}
