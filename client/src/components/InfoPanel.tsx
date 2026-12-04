import React from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Download,
  Layers,
  PauseCircle,
  Pin,
  PlayCircle,
  Scale,
  XCircle,
} from 'lucide-react';
import type { IpInfo, StatusData } from '../types';

interface InfoPanelProps {
  status: StatusData | null;
  tlsPort: number;
  greenThreshold: number;
  redThreshold: number;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onNotify: (message: string) => void;
}

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getDelayClass(delay: number, green: number, red: number): string {
  if (delay <= 0) return '';
  if (delay <= green) return 'dg';
  if (delay <= red) return 'dw';
  return 'dd';
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

interface IpTableProps {
  title: string;
  icon: React.ReactNode;
  target: number;
  ips: IpInfo[];
  stickySet: Set<string>;
  greenThreshold: number;
  redThreshold: number;
  onExport: () => void;
}

const IpTableCard: React.FC<IpTableProps> = ({
  title,
  icon,
  target,
  ips,
  stickySet,
  greenThreshold,
  redThreshold,
  onExport,
}) => (
  <div className="ipl">
    <div className="iplh">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {icon}
          <span>{title}</span>
        </span>
        <button
          type="button"
          className="bic"
          style={{ padding: '3px 10px', fontSize: 12 }}
          onClick={onExport}
        >
          <Download size={12} />
          <span>导出</span>
        </button>
      </div>
      <span className="tabular-nums" style={{ color: 'var(--t2)', fontSize: 13 }}>
        目标 {target}
      </span>
    </div>
    <div className="ipt-scroll">
      <table className="ipt">
        <thead>
          <tr>
            <th>IP/数据中心</th>
            <th>延迟</th>
            <th>丢包</th>
            <th>采样</th>
          </tr>
        </thead>
        <tbody>
          {ips.length === 0 ? (
            <tr>
              <td colSpan={4} style={{ textAlign: 'center', padding: 16, color: 'var(--t2)' }}>
                暂无数据
              </td>
            </tr>
          ) : (
            ips.map((item) => {
              const isSticky = stickySet.has(item.ip);
              const delayCls = getDelayClass(item.delay, greenThreshold, redThreshold);
              return (
                <tr className={isSticky ? 'sticky' : undefined} key={item.ip}>
                  <td>
                    {item.ip}
                    {item.colo ? ` [${item.colo}]` : ''}
                  </td>
                  <td className={`${delayCls} tabular-nums`}>
                    {item.delay > 0 ? `${Math.round(item.delay)}ms` : '-'}
                  </td>
                  <td className="tabular-nums">{((item.loss || 0) * 100).toFixed(1)}%</td>
                  <td className="tabular-nums">{item.samples}</td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  </div>
);

export const InfoPanel: React.FC<InfoPanelProps> = ({
  status,
  tlsPort,
  greenThreshold,
  redThreshold,
  collapsed,
  onToggleCollapse,
  onNotify,
}) => {
  const running = status?.running ?? false;
  const stickyIps = status?.sticky_ips ?? [];
  const stickySet = new Set(stickyIps);
  const primaryIps = status?.primary_ips ?? [];
  const backupIps = status?.backup_ips ?? [];

  const handleExport = async (ips: IpInfo[], label: string) => {
    if (ips.length === 0) {
      onNotify(`${label}列表为空`);
      return;
    }
    const content = ips
      .map((i) => `${i.ip}:${tlsPort}${i.colo ? `#${i.colo}` : ''}`)
      .join('\n');
    const ok = await copyText(content);
    onNotify(ok ? `${ips.length}个IP已复制` : '复制失败');
  };

  return (
    <div className={`card${collapsed ? ' collapsed' : ''}`}>
      <div className="chd" onClick={onToggleCollapse}>
        <span className="chd-title">
          <Activity size={16} className="chd-icon" />
          <span>实时状态</span>
        </span>
        <span className={`stb ${running ? 'st-run' : 'st-stop'}`}>
          {running ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
          <span>{running ? '运行中' : '已停止'}</span>
        </span>
      </div>

      {!collapsed && (
        <>
          <div className="sg">
            <div className="si">
              <div className="sil">运行时间</div>
              <div className="siv tabular-nums">{formatUptime(status?.uptime_secs ?? 0)}</div>
            </div>
            <div className="si">
              <div className="sil">下次检查</div>
              <div className="siv tabular-nums">{status?.next_health_check ?? 0}s</div>
            </div>
            <div className="si">
              <div className="sil">主队列</div>
              <div className="siv tabular-nums">
                {status?.primary_count ?? 0}/{status?.primary_target ?? 0}
              </div>
            </div>
            <div className="si">
              <div className="sil">备选队列</div>
              <div className="siv tabular-nums">
                {status?.backup_count ?? 0}/{status?.backup_target ?? 0}
              </div>
            </div>
            <div className="si">
              <div className="sil">Sticky</div>
              <div className="siv tabular-nums">{stickyIps.length}</div>
            </div>
            <div className="si">
              <div className="sil">检查间隔</div>
              <div className="siv tabular-nums">{status?.health_check_interval ?? 25}s</div>
            </div>
          </div>

          <div className="ipp">
            <IpTableCard
              title="负载均衡"
              icon={<Scale size={14} color="var(--sc)" />}
              target={status?.primary_target ?? 0}
              ips={primaryIps}
              stickySet={stickySet}
              greenThreshold={greenThreshold}
              redThreshold={redThreshold}
              onExport={() => void handleExport(primaryIps, '主')}
            />
            <IpTableCard
              title="备选列表"
              icon={<Layers size={14} color="var(--ac)" />}
              target={status?.backup_target ?? 0}
              ips={backupIps}
              stickySet={stickySet}
              greenThreshold={greenThreshold}
              redThreshold={redThreshold}
              onExport={() => void handleExport(backupIps, '备选')}
            />
          </div>

          <div className="legend-bar">
            <span className="legend-item">
              <Pin size={13} color="var(--pp)" />
              <span>Sticky</span>
            </span>
            <span className="legend-item">
              <CheckCircle2 size={13} color="var(--gn)" />
              <span>≤{greenThreshold}ms</span>
            </span>
            <span className="legend-item">
              <AlertCircle size={13} color="var(--wn)" />
              <span>≤{redThreshold}ms</span>
            </span>
            <span className="legend-item">
              <XCircle size={13} color="var(--dg)" />
              <span>&gt;{redThreshold}ms</span>
            </span>
          </div>
        </>
      )}
    </div>
  );
};
