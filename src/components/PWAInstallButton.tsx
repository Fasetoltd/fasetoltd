import React, { useState } from 'react';
import { Download, PlusSquare, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import { VELVORA_LOGO_PATH } from '../types/pos.ts';

interface PWAInstallButtonProps {
  variant?: 'header' | 'sidebar' | 'card';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'header' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const buttonClasses =
    variant === 'header'
      ? 'h-9 lg:h-10 px-3 lg:px-3.5 rounded-lg border border-[#6B1E33]/25 bg-[#F8EFF1] hover:bg-[#F1DFE4] text-[#6B1E33] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer'
      : variant === 'sidebar'
        ? 'w-full h-10 px-3 rounded-lg border border-[#6B1E33]/25 bg-[#F8EFF1] hover:bg-[#F1DFE4] text-[#6B1E33] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer'
        : 'w-full h-10 px-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4] hover:bg-[#F3ECE7] text-[#2B1D1B] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer';

  if (isInstallable) {
    return (
      <button type="button" onClick={install} className={buttonClasses}>
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={buttonClasses}
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>Install App</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[#2B1D1B]/50 backdrop-blur-[2px] p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white border border-[#E9DFD9] p-6 shadow-xl">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <img
                    src={VELVORA_LOGO_PATH}
                    alt="VelVora mark"
                    className="w-8 h-8 shrink-0"
                  />
                  <div>
                    <h3 className="font-display text-xl font-semibold text-[#2B1D1B] leading-tight">
                      Install VelVora POS
                    </h3>
                    <p className="text-xs text-[#6E5A56] mt-0.5">iPhone &amp; iPad Safari</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close install instructions"
                  className="w-8 h-8 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <ol className="mt-5 space-y-3 text-sm text-[#2B1D1B]">
                <li className="flex items-start gap-3">
                  <span className="w-6 h-6 rounded-md bg-[#F8EFF1] text-[#6B1E33] text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <span className="leading-relaxed">
                    Tap the{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-[#6B1E33]">
                      <Share className="w-3.5 h-3.5" />
                      Share
                    </span>{' '}
                    button in Safari&apos;s toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="w-6 h-6 rounded-md bg-[#F8EFF1] text-[#6B1E33] text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <span className="leading-relaxed">
                    Scroll down and tap{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-[#6B1E33]">
                      <PlusSquare className="w-3.5 h-3.5" />
                      Add to Home Screen
                    </span>
                    .
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="w-6 h-6 rounded-md bg-[#F8EFF1] text-[#6B1E33] text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                    3
                  </span>
                  <span className="leading-relaxed">
                    Tap <strong>Add</strong> to launch VelVora POS full-screen from your Home Screen.
                  </span>
                </li>
              </ol>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-6 w-full h-10 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                Got It
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
