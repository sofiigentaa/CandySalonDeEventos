import React, { useState } from 'react';
import { Lock, LogIn, UserPlus } from 'lucide-react';
import { CalandriaMark } from '../calandria/CalandriaUI.tsx';
import { HechoPor } from './HechoPor.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';

type FormMode = 'login' | 'signup';

const inputClass =
  'w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-pink-500/30 focus:border-pink-500';

export const LoginScreen: React.FC = () => {
  const { logIn, signUp } = useAuth();
  const [mode, setMode] = useState<FormMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [showForgot, setShowForgot] = useState(false);

  const reset = (nextMode: FormMode) => {
    setMode(nextMode);
    setError(null);
    setPassword('');
    setConfirmPassword('');
    setShowForgot(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'signup' && password !== confirmPassword) {
      setError('Las contraseñas no coinciden.');
      return;
    }

    setSending(true);
    try {
      const result = mode === 'signup' ? await signUp(email.trim(), password) : await logIn(email.trim(), password);
      if (result) setError(result);
    } finally {
      setSending(false);
    }
  };

  const title = mode === 'signup' ? 'Crear cuenta' : 'Acceso al sistema';
  const submitLabel = sending ? 'Procesando…' : mode === 'signup' ? 'Crear cuenta y entrar' : 'Ingresar';
  const SubmitIcon = mode === 'signup' ? UserPlus : LogIn;

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl shadow-sm p-7 space-y-5"
        data-testid="login-form"
      >
        <div className="flex flex-col items-center gap-2">
          <CalandriaMark className="w-14 h-16" />
          <div className="font-bold text-xl text-slate-900 tracking-tight">Golondrina</div>
          <p className="text-xs text-slate-500 flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5" />
            {title}
          </p>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-bold text-slate-700">Email</span>
          <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="tu@email.com" className={inputClass} />
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-bold text-slate-700">Contraseña</span>
          <input
            type="password"
            required
            minLength={8}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Mínimo 8 caracteres"
            className={inputClass}
          />
        </label>

        {mode === 'signup' && (
          <label className="block space-y-1.5">
            <span className="text-xs font-bold text-slate-700">Repetir contraseña</span>
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Volvé a escribir la contraseña"
              className={inputClass}
            />
          </label>
        )}

        {error && (
          <p role="alert" className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={sending}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold text-white bg-pink-600 hover:bg-pink-700 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
        >
          <SubmitIcon className="w-4 h-4" />
          {submitLabel}
        </button>

        <div className="flex flex-col items-center gap-2 text-xs">
          {mode === 'login' ? (
            <>
              <button type="button" onClick={() => setShowForgot((v) => !v)} className="font-semibold text-pink-700 hover:text-pink-800 cursor-pointer">
                Olvidé mi contraseña
              </button>
              {showForgot && (
                <p className="text-center text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                  Pedile al administrador del sistema que te restablezca la contraseña: te va a pasar una temporal para que vuelvas a entrar.
                </p>
              )}
              <p className="text-slate-500">
                ¿No tenés cuenta?{' '}
                <button type="button" onClick={() => reset('signup')} className="font-bold text-pink-700 hover:text-pink-800 cursor-pointer">
                  Registrarme
                </button>
              </p>
            </>
          ) : (
            <button type="button" onClick={() => reset('login')} className="font-semibold text-pink-700 hover:text-pink-800 cursor-pointer">
              Volver a iniciar sesión
            </button>
          )}
          <HechoPor className="text-center text-[11px] text-slate-400 mt-2" linkClassName="font-bold text-slate-600 hover:text-pink-700" />
        </div>
      </form>
    </div>
  );
};
