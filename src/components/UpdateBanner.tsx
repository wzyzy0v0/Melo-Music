import React, { useEffect, useState } from 'react';
import { Button } from '@fluentui/react-components';
import { ArrowDownload16Regular, Dismiss16Regular } from '@fluentui/react-icons';
import { openPath, openUrl } from '@tauri-apps/plugin-opener';
import { isTauri } from '../services/api';
import {
  DEFAULT_RELEASES_URL,
  checkLatestRelease,
  dismissUpdateVersion,
  downloadVerifiedUpdate,
  isTrustedReleaseUrl,
  isUpdateVersionDismissed,
  type ReleaseUpdateInfo,
} from '../services/updater';

export const UpdateBanner: React.FC = () => {
  const [info, setInfo] = useState<ReleaseUpdateInfo | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      checkLatestRelease()
        .then((res) => {
          if (cancelled || !res?.hasUpdate) return;
          if (isUpdateVersionDismissed(res.version)) return;
          setInfo(res);
        })
        .catch(() => {});
    }, 3500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  if (!info) return null;

  const safeReleaseUrl = isTrustedReleaseUrl(info.releaseUrl)
    ? info.releaseUrl
    : DEFAULT_RELEASES_URL;

  const openReleasePage = () => {
    if (isTauri()) {
      openUrl(safeReleaseUrl).catch(() => window.open(safeReleaseUrl, '_blank'));
    } else {
      window.open(safeReleaseUrl, '_blank');
    }
  };

  const canDirectVerifiedDownload = Boolean(
    isTauri() && info.downloadUrl && info.assetName && info.expectedSha256
  );

  const handlePrimaryAction = async () => {
    if (!canDirectVerifiedDownload) {
      openReleasePage();
      return;
    }
    setDownloading(true);
    setErrorMsg(null);
    try {
      const verifiedPath = await downloadVerifiedUpdate(info);
      await openPath(verifiedPath);
    } catch (err: any) {
      setErrorMsg(String(err?.message || err || '下载或 SHA256 校验失败'));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="win-update-banner" role="status" aria-live="polite">
      <div className="win-update-banner-head">
        <div>
          <div className="win-update-banner-title">发现新版本 {info.version}</div>
          <div className="win-update-banner-sub">当前版本 v{info.currentVersion}</div>
        </div>
        <button
          type="button"
          className="win-update-banner-close"
          aria-label="关闭更新提示"
          onClick={() => {
            dismissUpdateVersion(info.version);
            setInfo(null);
          }}
        >
          <Dismiss16Regular />
        </button>
      </div>
      {info.notes && <div className="win-update-banner-notes">{info.notes}</div>}
      {errorMsg && (
        <div
          className="win-update-banner-notes"
          style={{ color: '#ef4444', marginTop: 4 }}
        >
          {errorMsg}
        </div>
      )}
      <div className="win-update-banner-actions">
        <Button
          appearance="primary"
          size="small"
          disabled={downloading}
          icon={<ArrowDownload16Regular />}
          onClick={handlePrimaryAction}
        >
          {downloading
            ? '正在下载并校验…'
            : canDirectVerifiedDownload
            ? '下载并校验安装包'
            : '前往 Release 页面'}
        </Button>
        {errorMsg && (
          <Button appearance="secondary" size="small" onClick={openReleasePage}>
            前往 Release 页面
          </Button>
        )}
        <Button
          appearance="subtle"
          size="small"
          disabled={downloading}
          onClick={() => {
            dismissUpdateVersion(info.version);
            setInfo(null);
          }}
        >
          忽略此版本
        </Button>
      </div>
    </div>
  );
};
