import React, { useEffect, useState } from 'react';
import { CloudUpload, RefreshCw, WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';
import { getOfflineSyncState, subscribeOfflineSync } from '../lib/offlineSync.ts';

interface OfflineIndicatorProps {
  onManualSync?: () => void;
}

export const OfflineIndicator: React.FC<OfflineIndicatorProps> = ({ onManualSync }) => {
  const isOnline = useOnlineStatus();
  const [syncState, setSyncState] = useState(() => getOfflineSyncState());

  useEffect(() => {
    const update = () => setSyncState(getOfflineSyncState());
    update();
    return subscribeOfflineSync(update);
  }, []);

  if (isOnline && !syncState.syncing && syncState.pendingCount === 0) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 lg:bottom-4 left-4 z-[65] flex items-center gap-2.5 rounded-lg bg-[#2B1D1B] border border-[#6B1E33]/50 px-3.5 py-2 text-xs font-medium text-[#FAF7F4] shadow-lg print:hidden"
    >
      {!isOnline ? (
        <>
          <WifiOff className="w-3.5 h-3.5 text-[#E8A5B2] shrink-0" />
          <span>
            Offline Mode — Saving locally
            {syncState.pendingCount > 0
              ? ` (${syncState.pendingCount} pending sync)`
              : ''}
          </span>
        </>
      ) : syncState.syncing ? (
        <>
          <RefreshCw className="w-3.5 h-3.5 text-[#E8A5B2] animate-spin shrink-0" />
          <span>
            Syncing {syncState.pendingCount} offline record{syncState.pendingCount === 1 ? '' : 's'} to database...
          </span>
        </>
      ) : (
        <>
          <CloudUpload className="w-3.5 h-3.5 text-[#E8A5B2] shrink-0" />
          <span>
            {syncState.pendingCount} offline record{syncState.pendingCount === 1 ? '' : 's'} ready to sync
          </span>
          {onManualSync && (
            <button
              type="button"
              onClick={onManualSync}
              className="ml-1 px-2 py-0.5 rounded bg-[#6B1E33] hover:bg-[#541627] text-white text-[11px] font-semibold cursor-pointer"
            >
              Sync Now
            </button>
          )}
        </>
      )}
    </div>
  );
};
