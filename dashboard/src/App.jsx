import { useEffect, useState } from 'react';
import { api } from './api.js';
import LiveOps from './LiveOps.jsx';
import Login from './Login.jsx';
import Results from './Results.jsx';

/** W1 until an operator is signed in, then W2/W3, or W4 at #results. */
export default function App() {
  const [operator, setOperator] = useState(undefined); // undefined: still checking the session
  const [page, setPage] = useState(() => location.hash);
  const theme = useTheme();

  useEffect(() => {
    api.me().then(setOperator, () => setOperator(null));
  }, []);

  useEffect(() => {
    const onHash = () => setPage(location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (operator === undefined) return <div className="splash">Loading…</div>;
  if (!operator) return <Login onSignedIn={setOperator} />;
  if (page === '#results') return <Results />;
  return (
    <LiveOps
      operator={operator}
      theme={theme.value}
      onToggleTheme={theme.toggle}
      onSignedOut={() => setOperator(null)}
      onLogout={() => api.logout().finally(() => setOperator(null))}
    />
  );
}

/** Light or dark: the operator's choice if they made one, else the system setting. */
function useTheme() {
  const [media] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)'));
  const [chosen, setChosen] = useState(() => {
    try {
      return localStorage.getItem('resqmesh.theme');
    } catch {
      return null;
    }
  });
  const [system, setSystem] = useState(() => (media?.matches ? 'dark' : 'light'));
  useEffect(() => {
    if (!media) return;
    const onChange = (e) => setSystem(e.matches ? 'dark' : 'light');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [media]);
  const value = chosen === 'light' || chosen === 'dark' ? chosen : system;
  useEffect(() => {
    document.documentElement.dataset.theme = value;
  }, [value]);
  const toggle = () => {
    const next = value === 'dark' ? 'light' : 'dark';
    setChosen(next);
    try {
      localStorage.setItem('resqmesh.theme', next);
    } catch {
      // private window
    }
  };
  return { value, toggle };
}
