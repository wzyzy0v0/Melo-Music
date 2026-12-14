import React, { useState } from 'react';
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
      onClick={() => termsAccepted && setTermsModalOpen(false)}
    >
      <div
        className="win-modal-card"
        style={{ width: 'min(600px, calc(100vw - 36px))' }}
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
            maxHeight: 380,
            overflowY: 'auto',
            fontSize: 12.5,
            lineHeight: 1.7,
            color: 'var(--win-text-secondary)',
            padding: '14px 16px',
            borderRadius: 8,
            background: 'var(--win-card-bg)',
            border: '1px solid var(--win-stroke)',
            marginBottom: 14,
          }}
        >
          <p style={{ marginTop: 0 }}>
            <strong>1. 项目定位与非商业性质：</strong>
            Melo 为基于 GNU AGPL-3.0 开源协议发布的免费个人学习项目，仅用于跨平台桌面开发研究与个人本地音频管理，严禁任何个人或机构用于闭源商业盈利、付费分发、捆绑广告或非法传播用途。
          </p>
          <p>
            <strong>2. 零版权资源声明：</strong>
            本软件本身不包含、不内置、不存储、不分发任何受版权保护的音频文件、歌词数据或第三方解析音源脚本，亦不提供任何音频托管、代理破解或绕过数字版权保护（DRM）的功能。
          </p>
          <p>
            <strong>3. 第三方平台与独立性：</strong>
            本软件与网易云音乐、Apple Inc. 等任何第三方音乐服务平台均无隶属、合作或官方授权关系，相关名称及商标归其各自权利人所有。在线播放仅在用户本机直接对接用户自行登录的合法授权服务。
          </p>
          <p>
            <strong>4. 账号凭证本地存储与隐私零收集：</strong>
            登录第三方平台产生的 Cookie、Token 等凭证仅存储在用户本机目录中。本软件不含任何统计 SDK、遥测或数据上传代码，不会收集、上传或共享您的任何个人信息。因使用非官方客户端接口触发的平台风控或账号风险由用户自行承担。
          </p>
          <p>
            <strong>5. 自定义音源脚本（LX 协议）责任自负：</strong>
            本软件仅提供遵循公开事件协议的通用脚本运行沙箱，不自带、不推荐、不审核任何第三方音源脚本。用户自行导入的任何脚本，其合法性、安全性与版权合规性均由脚本作者及用户自行承担，与本软件开发者无关。
          </p>
          <p>
            <strong>6. 支持正版与 24 小时删除提示：</strong>
            请尊重音乐创作者与版权方的劳动成果，支持正版音乐服务。若因学习测试通过本软件缓存或下载了任何受版权保护的内容，请于 24 小时内彻底删除，严禁二次传播或商用。
          </p>
          <p>
            <strong>7. 开源许可与第三方组件：</strong>
            本软件遵循 GNU AGPL-3.0 许可证开源，集成的第三方开源组件（Tauri、Fluent UI、AMLL、NeteaseCloudMusicApiEnhanced、lofty、windows-rs 等）各自遵循其原始开源协议。任何基于本项目的二次分发或网络服务部署均须遵循 AGPL-3.0 开源义务。
          </p>
          <p>
            <strong>8. 侵权响应与地域合规：</strong>
            用户须严格遵守所在国家/地区的著作权法及平台服务条款。如权利人认为本项目存在任何无意侵权内容，请通过 GitHub 联系维护者，我们将第一时间核实处理或下架。
          </p>
          <p style={{ marginBottom: 0 }}>
            <strong>9. 无担保与免责限制：</strong>
            本软件按“现状 (AS IS)”提供，不附带任何明示或暗示担保。在法律允许的最大范围内，开发者不对因使用本软件、第三方脚本或平台接口变动引发的数据丢失、账号异常或任何直接/间接损失承担责任。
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
