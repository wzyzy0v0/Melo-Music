import React, { useEffect, useState } from 'react';
import { Button } from '@fluentui/react-components';
import { ArrowDownload16Regular, Dismiss16Regular } from '@fluentui/react-icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { isTauri } from '../services/api';
import {
  checkLatestRelease,
  dismissUpdateVersion,
  isUpdateVersionDismissed,
  type ReleaseUpdateInfo,
} from '../services/updater';

export const UpdateBanner: React.FC = () => {
  const [info, setInfo] = useState<ReleaseUpdateInfo | null>(null);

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

  const openTarget = (url: string) => {
    if (isTauri()) {
      openUrl(url).catch(() => window.open(url, '_blank'));
    } else {
      window.open(url, '_blank');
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
      <div className="win-update-banner-actions">
        <Button
          appearance="primary"
          size="small"
          icon={<ArrowDownload16Regular />}
          onClick={() => openTarget(info.downloadUrl || info.releaseUrl)}
        >
          {info.downloadUrl ? '下载安装包' : '查看更新'}
        </Button>
        <Button
          appearance="subtle"
          size="small"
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
