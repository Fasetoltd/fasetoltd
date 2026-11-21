import React, { useState } from 'react';
import { Eye, EyeOff, Lock, MapPin, Phone, ShieldCheck, User } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import { VELVORA_LOGO_PATH } from '../types/pos.ts';
import type { AuthUser } from '../types/pos.ts';

interface AuthScreenProps {
  needsSetup: boolean;
  envPasscodeActive: boolean;
  storeInfo: {
    storeName: string;
    tagline: string;
    address: string;
    phone: string;
  };
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthScreen({
  needsSetup,
  envPasscodeActive,
  storeInfo,
  onAuthenticated,
}: AuthScreenProps) {
  const [username, setUsername] = useState(needsSetup ? 'admin' : '');
  const [displayName, setDisplayName] = useState('VelVora Owner');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (needsSetup && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const endpoint = needsSetup ? '/api/auth/setup' : '/api/auth/login';
      const body = needsSetup
        ? { username, displayName, password }
        : { username, password };

      const res = await apiRequest<{ token: string; user: AuthUser }>(endpoint, {
        method: 'POST',
        body,
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#FAF7F4] flex flex-col justify-between px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex-1 flex items-center justify-center">
        <div className="w-full max-w-[440px] bg-white border border-[#E9DFD9] rounded-2xl p-6 sm:p-8">
          {/* Official VelVora Mark & Identity */}
          <div className="flex flex-col items-center text-center pb-6 border-b border-[#E9DFD9]">
            <img
              src={VELVORA_LOGO_PATH}
              alt="VelVora mark"
              className="w-16 h-16 mb-3"
            />
            <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-[#2B1D1B]">
              {storeInfo.storeName}
            </h1>
            <p className="text-sm text-[#6E5A56] mt-1">{storeInfo.tagline}</p>
            <div className="mt-3 flex flex-col items-center gap-1 text-xs text-[#6E5A56]">
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#6B1E33] shrink-0" />
                <span>{storeInfo.address}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[#2B1D1B]">
                <Phone className="w-3.5 h-3.5 text-[#6B1E33] shrink-0" />
                <span>{storeInfo.phone}</span>
              </span>
            </div>
          </div>

          {/* Form Header */}
          <div className="pt-6 pb-4">
            <h2 className="font-display text-2xl font-semibold text-[#2B1D1B]">
              {needsSetup ? 'Create Owner Admin Account' : 'Staff Sign In'}
            </h2>
            <p className="text-sm text-[#6E5A56] mt-1">
              {needsSetup
                ? 'Set your primary Admin credentials to unlock VelVora POS and add Salesperson accounts.'
                : envPasscodeActive
                  ? 'Sign in with your Admin or Salesperson username and password.'
                  : 'Enter your assigned username and password to open your register.'}
            </p>
          </div>

          {error && (
            <div className="mb-4 px-3.5 py-2.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#B91C1C]">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {needsSetup && (
              <div>
                <label className="block text-xs font-medium text-[#6E5A56] mb-1.5">
                  Owner Display Name
                </label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="VelVora Owner"
                  className="w-full h-11 px-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-sm text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33] focus:bg-white transition-colors"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[#6E5A56] mb-1.5">
                Username
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-[#6E5A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-sm text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33] focus:bg-white transition-colors"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#6E5A56] mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#6E5A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={needsSetup ? 6 : 1}
                  autoComplete={needsSetup ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={needsSetup ? 'Minimum 6 characters' : 'Enter password'}
                  className="w-full h-11 pl-10 pr-11 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-sm text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33] focus:bg-white transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B]"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {needsSetup && (
              <div>
                <label className="block text-xs font-medium text-[#6E5A56] mb-1.5">
                  Confirm Password
                </label>
                <div className="relative">
                  <ShieldCheck className="w-4 h-4 text-[#6E5A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-sm text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33] focus:bg-white transition-colors"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full h-11 rounded-lg bg-[#6B1E33] hover:bg-[#541627] active:scale-[0.99] text-white text-sm font-semibold transition-all disabled:opacity-60 cursor-pointer"
            >
              {loading
                ? needsSetup
                  ? 'Creating Owner Account...'
                  : 'Signing In...'
                : needsSetup
                  ? 'Claim Admin Account & Open POS'
                  : 'Sign In to VelVora POS'}
            </button>
          </form>
        </div>
      </div>

      <footer className="text-center text-xs text-[#6E5A56] pt-6">
        {storeInfo.storeName} Point of Sale · {storeInfo.address}
      </footer>
    </div>
  );
}
