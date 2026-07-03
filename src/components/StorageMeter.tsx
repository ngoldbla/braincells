'use client';

import { useEffect, useState } from 'react';
import { getStorageEstimate } from '@/lib/duckdb/engine';
import type { StorageEstimate } from '@/lib/duckdb/types';
import { formatBytes } from '@/lib/format';

export function StorageMeter({ refreshToken }: { refreshToken: number }) {
  const [estimate, setEstimate] = useState<StorageEstimate | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshToken deliberately re-polls the estimate
  useEffect(() => {
    getStorageEstimate().then(setEstimate, () => setEstimate(null));
  }, [refreshToken]);

  if (!estimate || estimate.usageBytes === null) return null;
  const pct =
    estimate.quotaBytes && estimate.quotaBytes > 0
      ? Math.min(100, (estimate.usageBytes / estimate.quotaBytes) * 100)
      : null;

  return (
    <div className="text-sm text-stone-500">
      <div className="flex items-center gap-2">
        <span>
          Browser storage: {formatBytes(estimate.usageBytes)}
          {estimate.quotaBytes ? ` of ${formatBytes(estimate.quotaBytes)}` : ''}
        </span>
        {estimate.persisted === false && (
          <span
            className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800"
            title="The browser has not granted persistent storage; it may evict data under storage pressure. Download backups regularly."
          >
            eviction possible
          </span>
        )}
      </div>
      {pct !== null && (
        <div className="mt-1 h-1.5 w-64 overflow-hidden rounded bg-stone-200">
          <div
            className="h-full rounded bg-stone-500"
            style={{ width: `${Math.max(1, pct)}%` }}
          />
        </div>
      )}
    </div>
  );
}
