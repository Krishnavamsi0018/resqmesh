import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, subscribe } from './api.js';
import { CATEGORIES, category, duration, isOpen, toCsv, waitLevel } from './labels.js';
import SosDetail from './SosDetail.jsx';
import SosList from './SosList.jsx';
import SosMap from './SosMap.jsx';

const VIEWS = {
  open: { label: 'Open', test: isOpen },
  closed: { label: 'Closed', test: (s) => !isOpen(s) },
  all: { label: 'All', test: () => true },
};

const SORTS = {
  urgent: { label: 'Most urgent', fn: null }, // the server's order: unanswered first, then newest
  waiting: { label: 'Waiting longest', fn: (a, b) => Number(isOpen(b)) - Number(isOpen(a)) || a.createdAt - b.createdAt },
  newest: { label: 'Newest', fn: (a, b) => b.createdAt - a.createdAt },
  people: { label: 'Most people', fn: (a, b) => b.people - a.people || b.createdAt - a.createdAt },
};

const resolvedToday = (s) => s.status === 'RESOLVED' && new Date(s.updatedAt ?? s.createdAt).toDateString() === new Date().toDateString();

/** What clicking a top-bar number shows in the list. */
const STAT_FILTERS = {
  NEW: { label: 'New, not answered yet', view: 'open', test: (s) => s.status === 'NEW' },
  IN_PROGRESS: { label: 'In progress', view: 'open', test: (s) => s.status === 'IN_PROGRESS' },
  RESOLVED_TODAY: { label: 'Resolved today', view: 'closed', test: resolvedToday },
};

const SHORTCUTS = [
  ['J / ↓', 'Next SOS'],
  ['K / ↑', 'Previous SOS'],
  ['/', 'Search'],
  ['R', 'Write a reply'],
  ['F', 'Show all SOS on the map'],
  ['Esc', 'Back to the list'],
  ['?', 'Show or hide this help'],
];

/** W2 (live map and list) with W3 (detail) opening in the side panel. */
export default function LiveOps({ operator, onLogout, onSignedOut, theme, onToggleTheme }) {
  const [sos, setSos] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [view, setView] = useState('open');
  const [categories, setCategories] = useState(() => new Set());
  const [query, setQuery] = useState('');
  const [statFilter, setStatFilter] = useState(null);
  const [sort, setSort] = useState(() => readPref('sort', 'urgent'));
  const [showTest, setShowTest] = useState(() => readPref('showTest', true));
  const [sound, setSound] = useState(() => readPref('sound', true));
  const [notify, setNotify] = useState(() => readPref('notify', false) && notificationsAllowed());
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [live, setLive] = useState('connecting');
  const [now, setNow] = useState(Date.now());
  const [arrived, setArrived] = useState(() => new Set()); // SOS that arrived while this page was open
  const [fitSignal, setFitSignal] = useState(0);
  const [help, setHelp] = useState(false);

  const searchRef = useRef(null);
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const showTestRef = useRef(showTest);
  showTestRef.current = showTest;

  const handleError = useCallback(
    (err) => {
      if (err.status === 401) onSignedOut();
      else setLoadError(err.message);
    },
    [onSignedOut],
  );

  const loadList = useCallback(async () => {
    try {
      setSos(await api.list({ test: showTestRef.current }));
      setLoadError(null);
      setLoaded(true);
    } catch (err) {
      handleError(err);
    }
  }, [handleError]);

  const loadDetail = useCallback(
    async (id) => {
      try {
        const found = await api.get(id);
        if (selectedRef.current === id) setDetail(found);
      } catch (err) {
        if (err.status === 404 && selectedRef.current === id) setSelectedId(null);
        else handleError(err);
      }
    },
    [handleError],
  );

  // The list, again whenever the test toggle changes, and once a minute as a safety net.
  useEffect(() => {
    loadList();
    const timer = setInterval(loadList, 60_000);
    return () => clearInterval(timer);
  }, [loadList, showTest]);

  const select = useCallback((id) => {
    setSelectedId(id);
    setArrived((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  // Live updates: refresh what changed, at most a few times a second.
  useEffect(() => {
    let pending = null;
    let wasDown = false;
    const close = subscribe(
      (name, data) => {
        if (name === 'sos.new') {
          setArrived((prev) => new Set(prev).add(data.id));
          if (soundRef.current) beep();
          if (notifyRef.current && document.hidden) desktopAlert(data.id, select);
        }
        const id = data.sosId ?? data.id;
        if (id === selectedRef.current) loadDetail(id);
        clearTimeout(pending);
        pending = setTimeout(loadList, 250);
      },
      (state) => {
        setLive(state);
        if (state === 'reconnecting') {
          wasDown = true;
          api.me().catch((err) => err.status === 401 && onSignedOut());
        } else if (wasDown) {
          wasDown = false;
          loadList(); // catch up on anything missed while disconnected
          if (selectedRef.current) loadDetail(selectedRef.current);
        }
      },
    );
    return () => {
      clearTimeout(pending);
      close();
    };
  }, [loadList, loadDetail, onSignedOut, select]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setDetail(null);
    if (selectedId) loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const stats = useMemo(() => {
    const open = sos.filter(isOpen);
    const waitingNew = sos.filter((s) => s.status === 'NEW' && s.expiresAt >= now);
    const oldest = waitingNew.reduce((min, s) => Math.min(min, s.createdAt), Infinity);
    return {
      new: sos.filter((s) => s.status === 'NEW').length,
      progress: sos.filter((s) => s.status === 'IN_PROGRESS').length,
      people: open.reduce((sum, s) => sum + s.people, 0),
      longest: oldest === Infinity ? null : now - oldest,
      resolved: sos.filter(resolvedToday).length,
      oldestId: waitingNew.find((s) => s.createdAt === oldest)?.id ?? null,
    };
  }, [sos, now]);

  useEffect(() => {
    document.title = stats.new ? `(${stats.new}) New SOS · ResQMesh` : 'ResQMesh Control Room';
  }, [stats.new]);

  // Category counts for the chips follow the Open/Closed/All view.
  const inView = useMemo(() => sos.filter((s) => VIEWS[view].test(s)), [sos, view]);
  const catCounts = useMemo(() => {
    const counts = {};
    for (const s of inView) counts[s.category] = (counts[s.category] ?? 0) + 1;
    return counts;
  }, [inView]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = inView.filter(
      (s) =>
        (!statFilter || STAT_FILTERS[statFilter].test(s)) &&
        (categories.size === 0 || categories.has(s.category)) &&
        (!q || s.id.toLowerCase().startsWith(q) || s.nodeId.toLowerCase().includes(q) || category(s.category).label.toLowerCase().includes(q)),
    );
    return SORTS[sort].fn ? [...list].sort(SORTS[sort].fn) : list;
  }, [inView, categories, query, sort, statFilter]);

  // Keyboard shortcuts, ignored while typing in a field.
  const shownRef = useRef(shown);
  shownRef.current = shown;
  useEffect(() => {
    const onKey = (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (e.key === 'Escape') {
        if (typing) e.target.blur();
        else if (help) setHelp(false);
        else setSelectedId(null);
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      const list = shownRef.current;
      const at = list.findIndex((s) => s.id === selectedRef.current);
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (list.length) select(list[Math.min(at + 1, list.length - 1)].id);
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (list.length) select(list[Math.max(at - 1, 0)].id);
      } else if (e.key === '/') {
        e.preventDefault();
        setSelectedId(null);
        setTimeout(() => searchRef.current?.focus(), 0);
      } else if (e.key === 'r' && selectedRef.current) {
        e.preventDefault();
        document.getElementById('reply-message')?.focus();
      } else if (e.key === 'f') {
        setFitSignal((n) => n + 1);
      } else if (e.key === '?') {
        setHelp((h) => !h);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [help, select]);

  const toggleCategory = (code) =>
    setCategories((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });

  const changeShowTest = (value) => {
    setShowTest(value);
    writePref('showTest', value);
  };
  const changeSound = (value) => {
    setSound(value);
    writePref('sound', value);
  };
  const changeSort = (value) => {
    setSort(value);
    writePref('sort', value);
  };
  const changeNotify = async () => {
    if (notify) {
      setNotify(false);
      writePref('notify', false);
      return;
    }
    if (!('Notification' in window)) return alert('This browser cannot show desktop notifications.');
    const permission = await Notification.requestPermission();
    const ok = permission === 'granted';
    setNotify(ok);
    writePref('notify', ok);
    if (!ok) alert('Notifications are blocked for this site. Allow them in the browser settings to get alerts.');
  };

  const exportCsv = () => {
    const blob = new Blob([toCsv(shown)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `resqmesh-sos-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const afterChange = () => {
    loadList();
    if (selectedRef.current) loadDetail(selectedRef.current);
  };

  const filtered = categories.size > 0 || query.trim() !== '' || statFilter != null;

  // The top-bar numbers are shortcuts into the list.
  const showStat = (key) => {
    setSelectedId(null);
    if (statFilter === key) {
      setStatFilter(null);
      return;
    }
    setStatFilter(key);
    setView(STAT_FILTERS[key].view);
  };
  const showPeople = () => {
    setSelectedId(null);
    setStatFilter(null);
    setView('open');
    changeSort('people');
  };
  const showLongest = () => {
    if (!stats.oldestId) return;
    setStatFilter(null);
    setView('open');
    select(stats.oldestId);
  };

  return (
    <div className="ops">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">SOS</span>
          <div className="brand-text">
            <strong>ResQMesh</strong>
            <span className="brand-sub">Control room</span>
          </div>
        </div>
        <div className="stats" aria-label="Summary">
          <Stat
            icon="notification_important"
            value={stats.new}
            label="New"
            tone={stats.new > 0 ? 'alert' : 'new'}
            active={statFilter === 'NEW'}
            onClick={() => showStat('NEW')}
            hint="Show only new, unanswered SOS"
          />
          <Stat
            icon="pending_actions"
            value={stats.progress}
            label="In progress"
            tone="progress"
            active={statFilter === 'IN_PROGRESS'}
            onClick={() => showStat('IN_PROGRESS')}
            hint="Show only SOS a team is working on"
          />
          <Stat
            icon="groups"
            value={stats.people}
            label="People waiting"
            active={view === 'open' && sort === 'people' && !statFilter && !selectedId}
            onClick={showPeople}
            hint="Open SOS, biggest groups first"
          />
          <Stat
            icon="timer"
            value={stats.longest == null ? '—' : duration(stats.longest)}
            label="Longest wait"
            tone={stats.longest == null ? '' : `wait-${waitLevel(stats.longest)}`}
            active={selectedId != null && selectedId === stats.oldestId}
            onClick={showLongest}
            disabled={!stats.oldestId}
            hint="Open the SOS that has waited longest"
          />
          <Stat
            icon="task_alt"
            value={stats.resolved}
            label="Resolved today"
            tone="done"
            active={statFilter === 'RESOLVED_TODAY'}
            onClick={() => showStat('RESOLVED_TODAY')}
            hint="Show SOS resolved today"
          />
        </div>
        <div className="topbar-right">
          <span className={`live live-${live}`} title={live === 'live' ? 'Receiving updates as they happen' : 'Connection lost, reconnecting'}>
            <span className="live-dot" />
            {live === 'live' ? 'Live' : live === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
          </span>
          <button className="icon-btn" onClick={() => changeSound(!sound)} title={sound ? 'Alert sound on' : 'Alert sound off'} aria-pressed={sound}>
            <span className="material-symbols-outlined" aria-hidden="true">{sound ? 'volume_up' : 'volume_off'}</span>
          </button>
          <button className="icon-btn" onClick={changeNotify} title={notify ? 'Desktop alerts on (when this tab is in the background)' : 'Turn on desktop alerts'} aria-pressed={notify}>
            <span className="material-symbols-outlined" aria-hidden="true">{notify ? 'notifications_active' : 'notifications_off'}</span>
          </button>
          <button className="icon-btn" onClick={onToggleTheme} title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
            <span className="material-symbols-outlined" aria-hidden="true">{theme === 'dark' ? 'light_mode' : 'dark_mode'}</span>
          </button>
          <button className="icon-btn keys-btn" onClick={() => setHelp(true)} title="Keyboard shortcuts (?)">
            <span className="material-symbols-outlined" aria-hidden="true">keyboard</span>
          </button>
          <a className="icon-btn" href="#results" title="Experiment results">
            <span className="material-symbols-outlined" aria-hidden="true">monitoring</span>
          </a>
          <span className="operator" title={operator.email}>
            <span className="avatar" aria-hidden="true">{initials(operator.name)}</span>
            <span className="operator-name">{operator.name}</span>
          </span>
          <button className="btn btn-quiet" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className="panel">
          {selectedId ? (
            <SosDetail
              id={selectedId}
              sos={detail}
              all={sos}
              now={now}
              operator={operator}
              onBack={() => setSelectedId(null)}
              onSelect={select}
              onChanged={afterChange}
              onError={handleError}
            />
          ) : (
            <>
              <div className="filters">
                <div className="search">
                  <span className="material-symbols-outlined" aria-hidden="true">search</span>
                  <input ref={searchRef} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search ID, phone or category" aria-label="Search SOS" />
                  <kbd>/</kbd>
                </div>
                <div className="segmented" role="tablist" aria-label="Which SOS">
                  {Object.entries(VIEWS).map(([key, v]) => (
                    <button
                      key={key}
                      role="tab"
                      aria-selected={view === key}
                      className={view === key ? 'on' : ''}
                      onClick={() => {
                        setView(key);
                        setStatFilter(null);
                      }}
                    >
                      {v.label}
                      <span className="seg-count">{sos.filter(v.test).length}</span>
                    </button>
                  ))}
                </div>
                <div className="chips" aria-label="Categories">
                  {Object.entries(CATEGORIES).map(([code, c]) => (
                    <button
                      key={code}
                      className={`chip ${categories.has(code) ? 'on' : ''}`}
                      style={{ '--cat': c.color }}
                      aria-pressed={categories.has(code)}
                      onClick={() => toggleCategory(code)}
                    >
                      <span className="material-symbols-outlined" aria-hidden="true">{c.icon}</span>
                      {c.label}
                      {catCounts[code] ? <span className="chip-count">{catCounts[code]}</span> : null}
                    </button>
                  ))}
                </div>
                <div className="list-tools">
                  <label className="sort">
                    <span className="material-symbols-outlined" aria-hidden="true">sort</span>
                    <select value={sort} onChange={(e) => changeSort(e.target.value)} aria-label="Sort SOS">
                      {Object.entries(SORTS).map(([key, s]) => (
                        <option key={key} value={key}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={showTest} onChange={(e) => changeShowTest(e.target.checked)} />
                    Test SOS
                  </label>
                  <button className="btn btn-small" onClick={exportCsv} disabled={shown.length === 0} title="Download the SOS in this list as a spreadsheet (CSV)">
                    <span className="material-symbols-outlined" aria-hidden="true">download</span> CSV
                  </button>
                </div>
                {filtered && (
                  <div className="filter-note small muted">
                    <span>
                      {statFilter && <span className="filter-tag">{STAT_FILTERS[statFilter].label}</span>}
                      Showing {shown.length} of {inView.length}
                    </span>
                    <button
                      className="link-btn"
                      onClick={() => {
                        setQuery('');
                        setCategories(new Set());
                        setStatFilter(null);
                      }}
                    >
                      Clear filters
                    </button>
                  </div>
                )}
              </div>
              {loadError && <p className="error banner">Could not load SOS: {loadError}</p>}
              <SosList sos={shown} loaded={loaded} now={now} arrived={arrived} focusedId={selectedId} onSelect={select} emptyHint={VIEWS[view].label} filtered={filtered} />
            </>
          )}
        </aside>
        <section className="map-area" aria-label="Map">
          <SosMap sos={shown} selected={detail ?? sos.find((s) => s.id === selectedId)} onSelect={select} fitSignal={fitSignal} />
        </section>
      </div>

      {help && (
        <div className="modal-backdrop" onClick={() => setHelp(false)}>
          <div className="modal" role="dialog" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Keyboard shortcuts</h2>
              <button className="icon-btn" onClick={() => setHelp(false)} aria-label="Close">
                <span className="material-symbols-outlined" aria-hidden="true">close</span>
              </button>
            </div>
            <dl className="shortcuts">
              {SHORTCUTS.map(([k, label]) => (
                <div key={k}>
                  <dt>
                    {k.split(' / ').map((part, i) => (
                      <span key={part}>
                        {i > 0 && ' or '}
                        <kbd>{part}</kbd>
                      </span>
                    ))}
                  </dt>
                  <dd>{label}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ icon, value, label, tone, active, onClick, disabled, hint }) {
  return (
    <button
      type="button"
      className={`stat-card ${tone ? `stat-${tone}` : ''} ${active ? 'is-active' : ''}`}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      title={hint}
    >
      <span className="material-symbols-outlined stat-icon" aria-hidden="true">{icon}</span>
      <span className="stat-text">
        <span className="stat-num">{value}</span>
        <span className="stat-lbl">{label}</span>
      </span>
    </button>
  );
}

const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || 'OP';

const notificationsAllowed = () => 'Notification' in window && Notification.permission === 'granted';

/** A desktop notification for a new SOS while the operator is in another tab or window. */
async function desktopAlert(id, select) {
  try {
    const s = await api.get(id);
    const c = category(s.category);
    const n = new Notification(`New SOS: ${c.label}, ${s.people === 1 ? '1 person' : `${s.people} people`}`, {
      body: `From phone ${s.nodeId}${s.lat == null ? ' · no location' : ''}. Click to open.`,
      tag: id,
      requireInteraction: true,
    });
    n.onclick = () => {
      window.focus();
      select(id);
      n.close();
    };
  } catch {
    // the alert sound and tab title still announce it
  }
}

function readPref(key, fallback) {
  try {
    const value = localStorage.getItem(`resqmesh.${key}`);
    if (value == null) return fallback;
    return typeof fallback === 'boolean' ? value === 'true' : value in SORTS ? value : fallback;
  } catch {
    return fallback;
  }
}

function writePref(key, value) {
  try {
    localStorage.setItem(`resqmesh.${key}`, String(value));
  } catch {
    // private window: the choice lasts until reload
  }
}

/** Two short tones for a new SOS. Browsers allow sound once the operator has clicked the page. */
function beep() {
  try {
    const ctx = new AudioContext();
    [0, 0.25].forEach((start) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + start);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + start);
      osc.stop(ctx.currentTime + start + 0.2);
    });
    setTimeout(() => ctx.close(), 1000);
  } catch {
    // no audio available
  }
}
