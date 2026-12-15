import React, { useEffect, useState } from 'react';
import { Button, Checkbox } from '@fluentui/react-components';
import { Dismiss16Regular, ShieldCheckmark20Regular } from '@fluentui/react-icons';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri, quitApp } from '../services/api';
import { usePlayerStore } from '../store/playerStore';

export const TermsModal: React.FC = () => {
  const termsAccepted = usePlayerStore((s) => s.termsAccepted);
  const termsModalOpen = usePlayerStore((s) => s.termsModalOpen);
  const acceptTerms = usePlayerStore((s) => s.acceptTerms);
  const setTermsModalOpen = usePlayerStore((s) => s.setTermsModalOpen);
  const [checked, setChecked] = useState(termsAccepted);

  useEffect(() => {
    setChecked(termsAccepted);
  }, [termsAccepted, termsModalOpen]);

  // Block Escape / shortcut dismissal while user has not accepted mandatory terms
  useEffect(() => {
    if (!termsModalOpen || termsAccepted) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [termsModalOpen, termsAccepted]);

  if (!termsModalOpen) return null;

  const handleDecline = () => {
    if (termsAccepted) {
      setTermsModalOpen(false);
    } else if (isTauri()) {
      quitApp().catch(() => getCurrentWindow().close().catch(() => {}));
    }
  };

  return (
    <div
      className="win-modal-backdrop"
      style={{ zIndex: 9999 }}
      onClick={() => termsAccepted && setTermsModalOpen(false)}
    >
      <div
        className="win-modal-card"
        style={{ width: 'min(620px, calc(100vw - 36px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 16 }}>
            <ShieldCheckmark20Regular style={{ color: 'var(--win-accent)' }} />
            <span>Melo 免责声明与使用协议</span>
          </div>
          {termsAccepted && (
            <Button
              appearance="subtle"
              size="small"
              icon={<Dismiss16Regular />}
              onClick={() => setTermsModalOpen(false)}
            />
          )}
        </div>

        <div
          style={{
            maxHeight: 390,
            overflowY: 'auto',
            fontSize: 12.5,
            lineHeight: 1.72,
            color: 'var(--win-text-secondary)',
            padding: '14px 16px',
            borderRadius: 8,
            background: 'var(--win-card-bg)',
            border: '1px solid var(--win-stroke)',
            marginBottom: 14,
            userSelect: 'text',
          }}
        >
          <p style={{ marginTop: 0 }}>
            <strong>1. 项目定位与非营利声明：</strong>
            Melo 为遵循 GNU AGPL-3.0 开源协议发布的免费个人学习工具，仅用于桌面技术研究与个人曲库管理，<strong>不以营利为目的，不接受任何形式的捐赠、打赏、广告植入或商业合作</strong>。严禁任何个人或机构冒充官方、隐瞒源码闭源商用或欺诈性收费倒卖。
          </p>
          <p>
            <strong>2. 零版权托管与自有账号边界：</strong>
            本软件本身不包含、不存储、不托管、不分发任何受版权保护的音频文件、歌词数据或第三方音源脚本，不提供任何音频中转、破解或绕过 DRM / 付费墙功能。所有第三方在线平台接口均仅在用户本机直接作用于用户自有账号；私有云（Navidrome / WebDAV）仅直连用户自建服务器，曲库权属由用户自行负责。
          </p>
          <p>
            <strong>3. 国内法规与反不正当竞争合规：</strong>
            使用本软件须严格遵守《中华人民共和国著作权法》《信息网络传播权保护条例》《中华人民共和国反不正当竞争法》《中华人民共和国网络安全法》及各平台用户协议。<strong>严禁利用本软件搭建面向不特定公众的音乐传播或代理服务，严禁屏蔽平台广告、绕过会员鉴权、批量恶意抓取或破坏商业平台正常经营秩序。</strong>
          </p>
          <p>
            <strong>4. 非官方隶属与商标声明：</strong>
            本项目与网易云音乐、QQ 音乐、Apple Inc. 及其他任何音乐服务商均无隶属、授权、合作或赞助关系，相关名称及商标归各自权利人所有。因第三方平台接口变动或风控导致的账号异常与功能不可用，由用户自行承担风险。
          </p>
          <p>
            <strong>5. 账号凭证本地加密与零遥测：</strong>
            登录凭证与私有云密码均经 <strong>Windows DPAPI + AES-256-GCM 加密</strong>后仅保存在本机用户目录下（且目录权限收紧为仅当前用户读写），软件不含任何统计 SDK、遥测或后台数据上报代码。
          </p>
          <p>
            <strong>6. 自定义音源脚本（LX 协议）与本地 AI 模型：</strong>
            LX 模块仅为通用脚本运行环境，本软件不自带、不推荐、不审核任何第三方脚本，导入脚本产生的全部法律与安全责任由脚本作者及使用者自负。可选 Ultra 音轨分离组件（Demucs / beat_this / uv）不随安装包内置，仅在用户主动操作时从上游开源仓库按需拉取，并全程离线本地运行、不上传用户音频。
          </p>
          <p>
            <strong>7. 支持正版与 24 小时测试缓存清理：</strong>
            请尊重音乐创作者与版权方权益，支持正版音乐服务。若因学习测试通过本软件缓存或下载了任何受版权保护的音频或歌词文件，请务必于 <strong>24 小时内彻底删除</strong>，严禁二次传播或商用。
          </p>
          <p style={{ marginBottom: 0 }}>
            <strong>8. 侵权响应与无担保免责：</strong>
            本软件按“现状 (AS IS)”提供，不附带任何明示或暗示担保，开发者不对使用本软件引发的任何直接或间接损失承担责任。如版权方认为本项目存在无意侵权，请携带权属证明通过 GitHub Issue 或 Security Advisory 联系，我们将在核实后第一时间配合移除或调整。
          </p>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          {!termsAccepted ? (
            <Checkbox
              checked={checked}
              onChange={(_, d) => setChecked(Boolean(d.checked))}
              label="我已完整阅读并同意以上全部免责条款"
            />
          ) : (
            <span style={{ fontSize: 12, color: 'var(--win-text-tertiary)' }}>
              完整条款见项目根目录 DISCLAIMER.md 与 LICENSE
            </span>
          )}

          <div style={{ display: 'flex', gap: 8 }}>
            {!termsAccepted && (
              <Button appearance="secondary" onClick={handleDecline}>
                不同意并退出
              </Button>
            )}
            <Button
              appearance="primary"
              disabled={!termsAccepted && !checked}
              onClick={acceptTerms}
            >
              {termsAccepted ? '关闭' : '同意并继续'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
