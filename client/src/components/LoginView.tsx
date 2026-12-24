import React, { useState } from 'react';
import { Lock, User, ArrowRight, Loader2 } from 'lucide-react';
import { Button } from './ui/Controls';
import { BrandMark } from './BrandMark';
import { api } from '../api';
import type { AdminUser } from '../types';

interface LoginViewProps {
  onLoginSuccess: (user: AdminUser) => void;
}

export const LoginView: React.FC<LoginViewProps> = ({ onLoginSuccess }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [totpRequired, setTotpRequired] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const res = await api.login(
        username.trim(),
        password,
        totpRequired && !useRecovery ? code : undefined,
        totpRequired && useRecovery ? code : undefined,
      );
      if ('totp_required' in res) {
        setTotpRequired(true);
        return;
      }
      onLoginSuccess(res.user);
    } catch (err: any) {
      setError(err.message || 'Неверный логин или пароль');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="signin min-h-dvh bg-page flex flex-col lg:flex-row items-center justify-center p-4 gap-5 lg:gap-10">
      <div className="w-full max-w-sm shadow-pop bg-card border border-line rounded-2xl p-5 sm:p-7 relative overflow-hidden">
        {/* Логотип */}
        <div className="flex flex-col items-center text-center mb-7">
          <BrandMark className="size-14" />
          <h1 className="mt-3 text-3xl font-semibold tracking-tight">Velafall</h1>
          <p className="text-sm text-muted mt-1">Управление серверами и плагинами</p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="p-3 bg-bad-soft border border-line rounded-xl text-bad text-xs text-center animate-in fade-in">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="login-username" className="block text-xs font-medium text-muted mb-1.5">
              Имя пользователя
            </label>
            <div className="relative">
              <input
                id="login-username"
                type="text"
                required
                autoComplete="username"
                autoFocus
                placeholder="admin"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full bg-paper border border-line rounded-xl pl-10 pr-4 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm font-sans"
              />
              <User className="w-4 h-4 text-faint absolute left-3.5 top-3" />
            </div>
          </div>

          <div>
            <label htmlFor="login-password" className="block text-xs font-medium text-muted mb-1.5">
              Пароль администратора
            </label>
            <div className="relative">
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full bg-paper border border-line rounded-xl pl-10 pr-4 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm font-sans"
              />
              <Lock className="w-4 h-4 text-faint absolute left-3.5 top-3" />
            </div>
          </div>

          {totpRequired && (
            <div>
              <label htmlFor="login-code" className="block text-xs font-medium text-muted mb-1.5">
                {useRecovery ? 'Код восстановления' : 'Код из приложения-аутентификатора'}
              </label>
              <input
                id="login-code"
                type="text"
                required
                autoFocus
                aria-label={useRecovery ? 'Код восстановления' : 'Код из приложения-аутентификатора'}
                autoComplete="one-time-code"
                inputMode={useRecovery ? 'text' : 'numeric'}
                maxLength={useRecovery ? 32 : 6}
                value={code}
                onChange={(e) => setCode(e.target.value.trim())}
                className="w-full bg-paper border border-line rounded-xl px-4 py-2.5 text-ink focus:outline-none focus:border-brand text-sm text-center tracking-widest font-mono"
              />
              <button
                type="button"
                onClick={() => { setUseRecovery(!useRecovery); setCode(''); setError(null); }}
                className="mt-2 text-xs text-muted hover:text-ink"
              >
                {useRecovery ? 'Ввести код из приложения' : 'Использовать код восстановления'}
              </button>
            </div>
          )}

          <Button tone="primary" aria-busy={loading}
            type="submit"
            disabled={loading}
            className="w-full mt-2"
          >
            {loading ? (
              <><Loader2 className="w-4 h-4 animate-spin" /> Проверяем…</>
            ) : (
              <>
                <span>Войти в панель</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </Button>
        </form>

      </div>
    </div>
  );
};
