import React from 'react';
import type { BatchRow, KpiFilterKey } from '../types';

interface KpiBarProps {
  rows: BatchRow[];
  activeFilter: KpiFilterKey;
  onSelectFilter: (filter: KpiFilterKey) => void;
  embedded?: boolean;
}

export interface KpiSummary {
  totalRows: number;
  uniqueMsts: number;
  activeCount: number;
  highRiskCount: number;
  suspendedCount: number;
  unverifiedCount: number;
  mismatchCount: number;
  invalidOrNotFoundCount: number;
  cacheCount: number;
  networkErrorCount: number;
}

export function computeKpiSummary(rows: BatchRow[]): KpiSummary {
  const uniqueSet = new Set<string>();
  let activeCount = 0;
  let highRiskCount = 0;
  let suspendedCount = 0;
  let unverifiedCount = 0;
  let mismatchCount = 0;
  let invalidOrNotFoundCount = 0;
  let cacheCount = 0;
  let networkErrorCount = 0;

  for (const row of rows) {
    if (row.lookupKey) uniqueSet.add(row.lookupKey);
    if (row.fromCache) cacheCount += 1;
    if (row.isNameMismatch) mismatchCount += 1;
    if (row.lookupState === 'LOI') networkErrorCount += 1;

    if (row.validationStatus === 'SAI_CAU_TRUC') {
      invalidOrNotFoundCount += 1;
      continue;
    }

    const risk = row.result?.mucDoRuiRo;
    if (risk === 'HOAT_DONG') activeCount += 1;
    else if (risk === 'RUI_RO_CAO') highRiskCount += 1;
    else if (risk === 'TAM_NGUNG') suspendedCount += 1;
    else if (risk === 'CHUA_XAC_THUC') unverifiedCount += 1;
    else if (risk === 'KHONG_TIM_THAY') invalidOrNotFoundCount += 1;
  }

  return {
    totalRows: rows.length,
    uniqueMsts: uniqueSet.size,
    activeCount,
    highRiskCount,
    suspendedCount,
    unverifiedCount,
    mismatchCount,
    invalidOrNotFoundCount,
    cacheCount,
    networkErrorCount,
  };
}

export const KpiBar: React.FC<KpiBarProps> = ({
  rows,
  activeFilter,
  onSelectFilter,
  embedded = false,
}) => {
  const stats = computeKpiSummary(rows);

  const metrics: Array<{
    key: KpiFilterKey;
    label: string;
    value: number;
    valueColor: string;
    activeAccent: string;
  }> = [
    {
      key: 'ALL',
      label: 'Tất cả',
      value: stats.totalRows,
      valueColor: 'text-slate-900',
      activeAccent: 'border-b-slate-900 bg-slate-50',
    },
    {
      key: 'HOAT_DONG',
      label: 'Đang hoạt động',
      value: stats.activeCount,
      valueColor: 'text-emerald-700',
      activeAccent: 'border-b-emerald-600 bg-emerald-50/50',
    },
    {
      key: 'RUI_RO_CAO',
      label: 'Rủi ro cao',
      value: stats.highRiskCount,
      valueColor: 'text-red-700',
      activeAccent: 'border-b-red-600 bg-red-50/55',
    },
    {
      key: 'TAM_NGUNG',
      label: 'Tạm ngừng',
      value: stats.suspendedCount,
      valueColor: 'text-amber-700',
      activeAccent: 'border-b-amber-600 bg-amber-50/55',
    },
    {
      key: 'CHUA_XAC_THUC',
      label: 'Chưa xác thực',
      value: stats.unverifiedCount,
      valueColor: 'text-sky-700',
      activeAccent: 'border-b-sky-600 bg-sky-50/55',
    },
    {
      key: 'LECH_TEN',
      label: 'Lệch tên',
      value: stats.mismatchCount,
      valueColor: 'text-orange-700',
      activeAccent: 'border-b-orange-600 bg-orange-50/55',
    },
    {
      key: 'SAI_HOAC_KHONG_THAY',
      label: 'Sai CT / K.thấy',
      value: stats.invalidOrNotFoundCount,
      valueColor: 'text-slate-700',
      activeAccent: 'border-b-slate-700 bg-slate-100/70',
    },
    {
      key: 'FROM_CACHE',
      label: 'Từ Cache',
      value: stats.cacheCount,
      valueColor: 'text-blue-700',
      activeAccent: 'border-b-blue-600 bg-blue-50/55',
    },
  ];

  if (stats.networkErrorCount > 0 || activeFilter === 'LOI_MANG') {
    metrics.push({
      key: 'LOI_MANG',
      label: 'Lỗi mạng',
      value: stats.networkErrorCount,
      valueColor: 'text-rose-700',
      activeAccent: 'border-b-rose-600 bg-rose-50/55',
    });
  }

  const gridColsClass =
    metrics.length >= 9
      ? 'grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-9'
      : 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-8';

  const content = (
    <div className={`grid ${gridColsClass} divide-x divide-y lg:divide-y-0 divide-slate-200`}>
      {metrics.map((m) => {
        const isActive = activeFilter === m.key;
        const isZero = m.value === 0 && m.key !== 'ALL';

        return (
          <button
            key={m.key}
            type="button"
            aria-pressed={isActive}
            onClick={() =>
              onSelectFilter(isActive && m.key !== 'ALL' ? 'ALL' : m.key)
            }
            className={`px-3 py-2.5 sm:px-3.5 text-left transition-colors min-w-0 border-b-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 ${
              isActive
                ? m.activeAccent
                : 'border-b-transparent bg-white hover:bg-slate-50'
            }`}
          >
            <div
              className={`text-[11px] font-medium truncate ${
                isActive ? 'text-slate-900 font-semibold' : 'text-slate-500'
              }`}
            >
              {m.label}
            </div>
            <div
              className={`mt-0.5 text-base sm:text-lg font-bold font-mono tabular-nums ${
                isZero ? 'text-slate-300' : m.valueColor
              }`}
            >
              {m.value}
            </div>
          </button>
        );
      })}
    </div>
  );

  if (embedded) {
    return <div className="border-b border-slate-200">{content}</div>;
  }

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      {content}
    </div>
  );
};
