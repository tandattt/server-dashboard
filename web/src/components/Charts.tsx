import React from 'react';

interface GaugeProps {
  label: string;
  value: number;
  unit?: string;
  subtitle?: string;
  footer?: string;
  warnAt?: number;
  critAt?: number;
  max?: number;
}

export const RadialGauge: React.FC<GaugeProps> = ({
  label,
  value,
  unit = '%',
  subtitle,
  footer,
  warnAt = 75,
  critAt = 90,
  max = 100,
}) => {
  const pct = Math.min(100, Math.max(0, (value / max) * 100));
  const radius = 38;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (pct / 100) * circumference;

  let strokeColor = '#06b6d4'; // cyan-500
  let badgeClass = 'text-cyan-400 bg-cyan-500/10 border-cyan-500/20';
  if (value >= critAt) {
    strokeColor = '#f43f5e'; // rose-500
    badgeClass = 'text-rose-400 bg-rose-500/10 border-rose-500/20';
  } else if (value >= warnAt) {
    strokeColor = '#f59e0b'; // amber-500
    badgeClass = 'text-amber-400 bg-amber-500/10 border-amber-500/20';
  }

  return (
    <div className="bg-slate-900/75 border border-slate-800/90 rounded-2xl p-4 flex items-center gap-4 shadow-lg shadow-black/20">
      <div className="relative w-24 h-24 shrink-0 flex items-center justify-center">
        <svg className="w-24 h-24 -rotate-90" viewBox="0 0 96 96">
          <circle
            cx="48"
            cy="48"
            r={radius}
            fill="none"
            stroke="rgba(51, 65, 85, 0.45)"
            strokeWidth="8"
          />
          <circle
            cx="48"
            cy="48"
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className="transition-all duration-500 ease-out"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-lg font-bold text-slate-100 leading-none">
            {value.toFixed(1)}
            <span className="text-xs text-slate-400 ml-0.5">{unit}</span>
          </span>
        </div>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</span>
          <span className={`text-[11px] px-2 py-0.5 rounded-full border font-medium ${badgeClass}`}>
            {value >= critAt ? 'Cao' : value >= warnAt ? 'Cảnh báo' : 'Ổn định'}
          </span>
        </div>
        {subtitle && <div className="text-sm font-medium text-slate-200 mt-1.5 truncate">{subtitle}</div>}
        {footer && <div className="text-xs text-slate-400 mt-1 truncate">{footer}</div>}
      </div>
    </div>
  );
};

export interface SeriesConfig {
  key: string;
  label: string;
  color: string;
}

interface AreaChartProps {
  title: string;
  subtitle?: string;
  data: Record<string, any>[];
  series: SeriesConfig[];
  maxY?: number;
  valueFormatter?: (v: number) => string;
}

export const MultiAreaChart: React.FC<AreaChartProps> = ({
  title,
  subtitle,
  data,
  series,
  maxY,
  valueFormatter = (v) => `${v.toFixed(1)}%`,
}) => {
  const width = 600;
  const height = 165;
  const padLeft = 8;
  const padRight = 8;
  const padTop = 10;
  const padBottom = 10;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  let computedMax = maxY ?? 0;
  if (!maxY) {
    for (const d of data) {
      for (const s of series) {
        const val = Number(d[s.key] || 0);
        if (val > computedMax) computedMax = val;
      }
    }
    if (computedMax <= 0) computedMax = 100;
    else computedMax = computedMax * 1.15;
  }

  const latest = data.length > 0 ? data[data.length - 1] : null;

  const buildPath = (key: string): { line: string; area: string } => {
    if (data.length === 0) return { line: '', area: '' };
    const pts = data.map((d, idx) => {
      const x =
        data.length === 1
          ? padLeft + plotW
          : padLeft + (idx / (data.length - 1)) * plotW;
      const val = Math.max(0, Number(d[key] || 0));
      const ratio = Math.min(1, val / computedMax);
      const y = padTop + plotH - ratio * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const line = `M ${pts.join(' L ')}`;
    const firstX = data.length === 1 ? padLeft + plotW : padLeft;
    const lastX = padLeft + plotW;
    const bottomY = padTop + plotH;
    const area = `${line} L ${lastX},${bottomY} L ${firstX},${bottomY} Z`;
    return { line, area };
  };

  return (
    <div className="bg-slate-900/75 border border-slate-800/90 rounded-2xl p-4 shadow-lg shadow-black/20">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">{title}</h3>
          {subtitle && <p className="text-xs text-slate-400">{subtitle}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {series.map((s) => (
            <div key={s.key} className="flex items-center gap-1.5 text-xs">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: s.color }} />
              <span className="text-slate-400">{s.label}:</span>
              <span className="font-mono font-semibold text-slate-100">
                {latest ? valueFormatter(Number(latest[s.key] || 0)) : '--'}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="relative w-full h-40">
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="w-full h-full overflow-visible">
          <defs>
            {series.map((s) => (
              <linearGradient key={s.key} id={`grad-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity="0.28" />
                <stop offset="100%" stopColor={s.color} stopOpacity="0.01" />
              </linearGradient>
            ))}
          </defs>

          {[0.25, 0.5, 0.75].map((r) => (
            <line
              key={r}
              x1={padLeft}
              x2={width - padRight}
              y1={padTop + plotH * r}
              y2={padTop + plotH * r}
              stroke="rgba(51, 65, 85, 0.4)"
              strokeDasharray="4 4"
              strokeWidth="1"
            />
          ))}

          {series.map((s) => {
            const { line, area } = buildPath(s.key);
            if (!line) return null;
            return (
              <g key={s.key}>
                <path d={area} fill={`url(#grad-${s.key})`} />
                <path d={line} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
