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
    <div className="text-sm text-muted">
      <div className="flex items-center gap-2">
        <span>
          Browser storage: {formatBytes(estimate.usageBytes)}
          {estimate.quotaBytes ? ` of ${formatBytes(estimate.quotaBytes)}` : ''}
        </span>
        {estimate.persisted === false && (
          <span className="rounded-xs bg-signature-yellow px-1.5 py-0.5 text-xs font-medium text-[#181d26]">
            eviction possible
          </span>
        )}
      </div>
      {estimate.persisted === false && (
        // Visible (not a title-only tooltip): touch and screen-reader users
        // need this warning too.
        <p className="mt-1 max-w-md text-xs">
          The browser hasn't granted persistent storage, so it may evict data under
          storage pressure. Download backups regularly.
        </p>
      )}
      {pct !== null && (
        <div className="mt-1.5 h-1.5 w-64 overflow-hidden rounded-full bg-surface-strong">
          <div
            className="h-full rounded-full bg-muted"
            style={{ width: `${Math.max(1, pct)}%` }}
          />
        </div>
      )}
    </div>
  );
}
