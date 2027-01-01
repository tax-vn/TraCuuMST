import React from 'react';
import type { BatchRow, KpiFilterKey } from '../types';

interface KpiBarProps {
  rows: BatchRow[];
  activeFilter: KpiFilterKey;
  onSelectFilter: (filter: KpiFilterKey) => void;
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
}) => {
  const stats = computeKpiSummary(rows);

  const metrics: Array<{
    key: KpiFilterKey | 'UNIQUE_INFO';
    label: string;
    value: number;
    valueColor: string;
    clickable: boolean;
  }> = [
    {
      key: 'ALL',
      label: 'Tổng dòng',
      value: stats.totalRows,
      valueColor: 'text-slate-900',
      clickable: true,
    },
    {
      key: 'UNIQUE_INFO',
      label: 'MST duy nhất',
      value: stats.uniqueMsts,
      valueColor: 'text-slate-800',
      clickable: false,
    },
    {
      key: 'HOAT_DONG',
      label: 'Đang hoạt động',
      value: stats.activeCount,
      valueColor: 'text-emerald-700',
      clickable: true,
    },
    {
      key: 'RUI_RO_CAO',
      label: 'Rủi ro cao',
      value: stats.highRiskCount,
      valueColor: 'text-red-700',
      clickable: true,
    },
    {
      key: 'TAM_NGUNG',
      label: 'Tạm ngừng',
      value: stats.suspendedCount,
      valueColor: 'text-amber-700',
      clickable: true,
    },
    {
      key: 'CHUA_XAC_THUC',
      label: 'Chưa xác thực',
      value: stats.unverifiedCount,
      valueColor: 'text-sky-700',
      clickable: true,
    },
    {
      key: 'LECH_TEN',
      label: 'Lệch tên',
      value: stats.mismatchCount,
      valueColor: 'text-orange-700',
      clickable: true,
    },
    {
      key: 'SAI_HOAC_KHONG_THAY',
      label: 'Sai CT / K.thấy',
      value: stats.invalidOrNotFoundCount,
      valueColor: 'text-slate-700',
      clickable: true,
    },
    {
      key: 'FROM_CACHE',
      label: 'Từ Cache',
      value: stats.cacheCount,
      valueColor: 'text-blue-700',
      clickable: true,
    },
  ];

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-9 divide-x divide-y lg:divide-y-0 divide-slate-200">
        {metrics.map((m) => {
          const isActive = m.clickable && activeFilter === m.key;
          if (!m.clickable) {
            return (
              <div key={m.key} className="px-3 py-2.5 sm:px-3.5 sm:py-3 bg-slate-50/40 min-w-0">
                <div className="text-[11px] font-medium text-slate-500 truncate">
                  {m.label}
                </div>
                <div
                  className={`mt-1 text-lg sm:text-xl font-bold font-mono tabular-nums ${m.valueColor}`}
                >
                  {m.value}
                </div>
              </div>
            );
          }

          return (
            <button
              key={m.key}
              type="button"
              onClick={() =>
                onSelectFilter(
                  isActive && m.key !== 'ALL' ? 'ALL' : (m.key as KpiFilterKey),
                )
              }
              className={`min-h-[60px] px-3 py-2.5 sm:px-3.5 sm:py-3 text-left transition-colors min-w-0 cursor-pointer ${
                isActive
                  ? 'bg-blue-50/80 ring-1 ring-inset ring-blue-600'
                  : 'bg-white hover:bg-slate-50'
              }`}
            >
              <div
                className={`text-[11px] font-medium truncate ${
                  isActive ? 'text-blue-800' : 'text-slate-500'
                }`}
              >
                {m.label}
              </div>
              <div
                className={`mt-1 text-lg sm:text-xl font-bold font-mono tabular-nums ${m.valueColor}`}
              >
                {m.value}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};
