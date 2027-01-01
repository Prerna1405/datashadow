import { CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import type { RiskLevel } from '../types.ts';

interface RiskLabelProps {
  level: RiskLevel;
  size?: 'sm' | 'md';
}

export function RiskLabel({ level, size = 'sm' }: RiskLabelProps) {
  const isLg = size === 'md';
  const iconCls = isLg ? 'h-4 w-4 shrink-0' : 'h-3.5 w-3.5 shrink-0';
  const textCls = isLg ? 'text-sm font-semibold' : 'text-xs font-medium';

  if (level === 'High') {
    return (
      <span className={`inline-flex items-center gap-1.5 text-red-700 whitespace-nowrap shrink-0 ${textCls}`}>
        <ShieldAlert className={iconCls} aria-hidden="true" />
        High risk
      </span>
    );
  }

  if (level === 'Medium') {
    return (
      <span className={`inline-flex items-center gap-1.5 text-amber-700 whitespace-nowrap shrink-0 ${textCls}`}>
        <Info className={iconCls} aria-hidden="true" />
        Medium risk
      </span>
    );
  }

  return (
    <span className={`inline-flex items-center gap-1.5 text-emerald-700 whitespace-nowrap shrink-0 ${textCls}`}>
      <CheckCircle2 className={iconCls} aria-hidden="true" />
      Low risk
    </span>
  );
}
