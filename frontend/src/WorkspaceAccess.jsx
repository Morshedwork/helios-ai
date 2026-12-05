import React, {useRef, useState} from 'react';
import {ArrowLeft, ArrowRight, ArrowUpRight, Eye, EyeOff, MapPin, Sun} from 'lucide-react';
import './workspace-access.css';

const modeCopy = {
  login: {
    title: 'Sign in',
    subtitle: 'Open your saved energy workspace.',
    submit: 'Sign in',
    pending: 'Signing in…',
    alternate: 'Need a workspace?',
    switchLabel: 'Create an account',
  },
  register: {
    title: 'Create an account',
    subtitle: 'Start your own workspace with the Setagaya solar survey.',
    submit: 'Create account',
    pending: 'Creating account…',
    alternate: 'Have an account?',
    switchLabel: 'Sign in',
  },
};

export default function WorkspaceAccess({onAuthenticate, onDemo, session}) {
  const [mode, setMode] = useState('login');
  const [username, setUsername] = useState(session?.user?.username ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(null);
  const [error, setError] = useState(null);
  const activeRequest = useRef(false);
  const copy = modeCopy[mode];

  async function run(action, request) {
    if (activeRequest.current) return;
    activeRequest.current = true;
    setError(null);
    setPending(action);
    try {
      await request();
    } catch (failure) {
      setError({action, message: failure instanceof Error ? failure.message : 'The workspace could not open. Try again.'});
    } finally {
      activeRequest.current = false;
      setPending(null);
    }
  }

  function switchMode() {
    setMode(mode === 'login' ? 'register' : 'login');
    setPassword('');
    setShowPassword(false);
    setError(null);
  }

  function submit(event) {
    event.preventDefault();
    run('credentials', () => onAuthenticate(mode, {username: username.trim(), password}));
  }

  return <main className="workspace-access">
    <header className="workspace-access-header">
      <a className="workspace-access-brand" href="#home" aria-label="Helios home"><Sun size={26} strokeWidth={1.75} aria-hidden="true"/>Helios</a>
      <a className="workspace-access-back" href="#home"><ArrowLeft size={15} aria-hidden="true"/>Back to home</a>
    </header>
    <div className="workspace-access-layout">
      <section className="workspace-access-entry" aria-labelledby="workspace-access-heading">
        <div className="workspace-access-entry-content">
          <h1 id="workspace-access-heading">{copy.title}</h1>
          <p className="workspace-access-intro">{copy.subtitle}</p>
          <form className="workspace-access-form" onSubmit={submit} aria-busy={pending === 'credentials' || undefined}>
            <label htmlFor="workspace-access-username">Username</label>
            <input id="workspace-access-username" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false}
              minLength={3} maxLength={32} pattern={'[A-Za-z0-9_.\\-]{3,32}'} required value={username}
              aria-describedby={mode === 'register' ? 'workspace-access-username-hint' : undefined}
              disabled={Boolean(pending)} onChange={event => setUsername(event.target.value)}/>
            {mode === 'register' && <p id="workspace-access-username-hint" className="workspace-access-hint">Use 3–32 letters, numbers, dots, underscores, or hyphens.</p>}

            <label htmlFor="workspace-access-password">Password</label>
            <div className="workspace-access-password">
              <input id="workspace-access-password" name="password" type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'} minLength={8} maxLength={128}
                required value={password} aria-describedby={mode === 'register' ? 'workspace-access-password-hint' : undefined}
                disabled={Boolean(pending)} onChange={event => setPassword(event.target.value)}/>
              <button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-controls="workspace-access-password"
                className="workspace-access-password-toggle" disabled={Boolean(pending)} onClick={() => setShowPassword(value => !value)}>
                {showPassword ? <EyeOff size={18} aria-hidden="true"/> : <Eye size={18} aria-hidden="true"/>}
              </button>
            </div>
            {mode === 'register' && <p id="workspace-access-password-hint" className="workspace-access-hint">Use at least 8 characters.</p>}
            <button className="workspace-access-submit" type="submit" disabled={Boolean(pending)}>
              {pending === 'credentials' ? copy.pending : copy.submit}<ArrowRight size={17} aria-hidden="true"/>
            </button>
            {error?.action === 'credentials' && <p className="workspace-access-error" role="alert">{error.message}</p>}
          </form>
          <p className="workspace-access-mode">{copy.alternate} <button type="button" onClick={switchMode} disabled={Boolean(pending)}>{copy.switchLabel}</button></p>
          <div className="workspace-access-demo">
            <div>
              <h2>Try Helios for free</h2>
              <p>Explore the 3D solar survey, energy dashboard, and agent workflow as a guest.</p>
            </div>
            <button type="button" onClick={() => run('demo', onDemo)} disabled={Boolean(pending)}>
              {pending === 'demo' ? 'Opening demo…' : 'Try free demo'}<ArrowUpRight size={16} aria-hidden="true"/>
            </button>
          </div>
          {error?.action === 'demo' && <p className="workspace-access-error" role="alert">{error.message}</p>}
          <span className="workspace-access-live" role="status">{pending === 'credentials' ? copy.pending : pending === 'demo' ? 'Opening the free demo…' : ''}</span>
        </div>
      </section>
      <figure className="workspace-access-scene">
        <img src="/assets/setagaya-gsi-aerial.jpg" width="512" height="512" alt="Aerial view of the surveyed Setagaya neighborhood"/>
        <figcaption>
          <div>
            <p className="workspace-access-place"><MapPin size={15} aria-hidden="true"/>Setagaya, Tokyo</p>
            <p className="workspace-access-scene-summary">Explore rooftop solar on a mapped house.</p>
          </div>
          <a href="https://maps.gsi.go.jp/" target="_blank" rel="noreferrer">Aerial imagery from GSI<ArrowUpRight size={13} aria-hidden="true"/></a>
        </figcaption>
      </figure>
    </div>
  </main>;
}
