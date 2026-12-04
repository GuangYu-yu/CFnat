import React from 'react';
import { CloudOff, PlayCircle, Zap } from 'lucide-react';
import type { IpInfo, StatusData } from '../types';

interface InfoPanelProps {
  status: StatusData | null;
  connected: boolean;
  forceVertical?: boolean;
  panelWidth: number;
  panelHeight: number;
}

function getDelayColor(delay: number): string {
  if (delay <= 0) return 'var(--text-muted)';
  if (delay < 100) return 'var(--color-ok)';
  if (delay < 300) return 'var(--color-warn)';
  return 'var(--color-danger)';
}

function getLossColor(loss: number): string {
  if (loss < 0.01) return 'var(--color-ok)';
  if (loss < 0.05) return 'var(--color-warn)';
  return 'var(--color-danger)';
}

interface IpListCardProps {
  title: string;
  variant: 'primary' | 'backup';
  ips: IpInfo[];
  stickySet: Set<string>;
}

const IpListCard: React.FC<IpListCardProps> = ({ title, variant, ips, stickySet }) => {
  return (
    <div className="ip-list-card">
      <div className={`ip-list-header ${variant}`}>{title}</div>
      <div className="ip-table-header">
        <span>IP</span>
        <span className="right">延迟</span>
        <span className="right">丢包</span>
        <span className="right">采样</span>
      </div>
      <div className="ip-table-body">
        {ips.length === 0 ? (
          <div className="ip-empty">暂无数据</div>
        ) : (
          ips.map((item) => {
            const isSticky = stickySet.has(item.ip);
            return (
              <div className={`ip-row${isSticky ? ' sticky' : ''}`} key={item.ip}>
                <div className="ip-cell-main">
                  <div className="ip-addr-line">
                    {isSticky && (
                      <Zap
                        size={13}
                        color="var(--color-accent-light)"
                        fill="var(--color-accent-light)"
                      />
                    )}
                    <span>{item.ip}</span>
                  </div>
                  {item.colo && (
                    <div className={`ip-colo${isSticky ? ' indented' : ''}`}>{item.colo}</div>
                  )}
                </div>
                <span
                  className="ip-metric tabular-nums"
                  style={{ color: getDelayColor(item.delay) }}
                >
                  {item.delay > 0 ? `${Math.round(item.delay)}ms` : '-'}
                </span>
                <span
                  className="ip-metric tabular-nums"
                  style={{ color: getLossColor(item.loss) }}
                >
                  {(item.loss * 100).toFixed(1)}%
                </span>
                <span className="ip-samples tabular-nums">{item.samples}</span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export const InfoPanel: React.FC<InfoPanelProps> = ({
  status,
  connected,
  forceVertical = false,
  panelWidth,
  panelHeight,
}) => {
  if (!connected) {
    return (
      <div className="info-panel">
        <div className="info-empty-state">
          <CloudOff size={64} color="var(--text-muted)" strokeWidth={1.5} />
          <div className="info-empty-title">后端已断开</div>
          <div className="info-empty-sub">正在自动重连...</div>
        </div>
      </div>
    );
  }

  if (!status) {
    return (
      <div className="info-panel">
        <div className="info-empty-state">
          <div className="spinner-lg" />
        </div>
      </div>
    );
  }

  if (!status.running) {
    return (
      <div className="info-panel">
        <div className="info-empty-state">
          <PlayCircle size={64} color="var(--text-muted)" strokeWidth={1.5} />
          <div className="info-empty-title">等待启动</div>
          <div className="info-empty-sub">点击&quot;启动&quot;来运行</div>
        </div>
      </div>
    );
  }

  const stickySet = new Set(status.sticky_ips);
  const canFitTwo = panelWidth >= 640 && !forceVertical;
  const layoutClass = canFitTwo
    ? 'side-by-side'
    : panelHeight >= 400
      ? 'vertical-split'
      : 'scrollable';

  return (
    <div className="info-panel">
      <div className={`info-lists-container ${layoutClass}`}>
        <IpListCard
          title="负载均衡"
          variant="primary"
          ips={status.primary_ips}
          stickySet={stickySet}
        />
        <IpListCard
          title="备选列表"
          variant="backup"
          ips={status.backup_ips}
          stickySet={stickySet}
        />
      </div>
    </div>
  );
};
