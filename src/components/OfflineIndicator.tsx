import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 lg:bottom-4 left-4 z-[65] flex items-center gap-2 rounded-lg bg-[#2B1D1B] border border-[#6B1E33]/40 px-3.5 py-2 text-xs font-medium text-[#FAF7F4] shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 text-[#E8A5B2] shrink-0" />
      <span>Offline Mode — Reconnect to sync sales and inventory.</span>
    </div>
  );
};
