import { useEffect, useRef } from 'react';
import { ago, category, duration, isOpen, LOW_BATTERY, shortId, STATUSES, waitLevel } from './labels.js';

/** The SOS list in W2, in the order the operator chose (most urgent first by default). */
export default function SosList({ sos, loaded, now, arrived, focusedId, onSelect, emptyHint, filtered }) {
  const focusedRef = useRef(null);
  useEffect(() => focusedRef.current?.scrollIntoView({ block: 'nearest' }), [focusedId]);

  if (!loaded) {
    return (
      <ul className="sos-list" aria-busy="true">
        {[0, 1, 2, 3].map((i) => (
          <li key={i} className="skeleton-row">
            <span className="skeleton skeleton-badge" />
            <span className="skeleton-lines">
              <span className="skeleton" style={{ width: '60%' }} />
              <span className="skeleton" style={{ width: '40%' }} />
            </span>
          </li>
        ))}
      </ul>
    );
  }
  if (sos.length === 0) {
    return (
      <div className="empty">
        <span className="material-symbols-outlined empty-icon" aria-hidden="true">{filtered ? 'filter_alt_off' : 'task_alt'}</span>
        <p>{filtered ? 'No SOS match these filters.' : `No ${emptyHint.toLowerCase()} SOS${emptyHint === 'Open' ? ' right now' : ''}.`}</p>
        <p className="muted small">{filtered ? 'Clear the search or category chips to see more.' : 'New SOS appear here as soon as a gateway phone uploads them.'}</p>
      </div>
    );
  }
  return (
    <ul className="sos-list">
      {sos.map((s) => {
        const c = category(s.category);
        const status = STATUSES[s.status] ?? { label: s.status, tone: 'closed' };
        const expired = isOpen(s) && s.expiresAt < now;
        const waiting = s.status === 'NEW' && !expired ? now - s.createdAt : null;
        const lowBattery = isOpen(s) && s.battery != null && s.battery < LOW_BATTERY;
        return (
          <li key={s.id} ref={focusedId === s.id ? focusedRef : null}>
            <button
              className={`sos-row ${s.status === 'NEW' ? 'is-new' : ''} ${arrived.has(s.id) ? 'just-arrived' : ''} ${focusedId === s.id ? 'is-focused' : ''} ${isOpen(s) ? '' : 'is-closed'}`}
              style={{ '--cat': c.color }}
              onClick={() => onSelect(s.id)}
            >
              <span className="cat-badge" style={{ background: c.color }} aria-hidden="true">
                <span className="material-symbols-outlined" aria-hidden="true">{c.icon}</span>
              </span>
              <span className="sos-row-main">
                <span className="sos-row-title">
                  {c.label}
                  <span className="people">
                    <span className="material-symbols-outlined" aria-hidden="true">group</span>
                    {s.people}
                  </span>
                  {s.isTest && <span className="tag tag-test">TEST</span>}
                </span>
                <span className="sos-row-meta muted">
                  {ago(s.createdAt, now)} · {s.nodeId}
                  {s.minHops != null && ` · ${s.minHops} ${s.minHops === 1 ? 'hop' : 'hops'}`}
                </span>
                <span className="row-icons">
                  {s.lat == null && (
                    <span className="mini mini-muted" title="No GPS location: list only">
                      <span className="material-symbols-outlined" aria-hidden="true">location_off</span> No location
                    </span>
                  )}
                  {lowBattery && (
                    <span className="mini mini-warn" title="Phone battery is low: it may switch off soon">
                      <span className="material-symbols-outlined" aria-hidden="true">battery_alert</span> {s.battery}%
                    </span>
                  )}
                  {s.smsEscalated && (
                    <span className="mini" title="Also texted to the rescue team">
                      <span className="material-symbols-outlined" aria-hidden="true">sms</span> SMS
                    </span>
                  )}
                </span>
              </span>
              <span className="sos-row-side">
                {waiting != null ? (
                  <span className={`wait wait-${waitLevel(waiting)}`} title="Waiting for a first answer">
                    <span className="material-symbols-outlined" aria-hidden="true">timer</span>
                    {duration(waiting)}
                  </span>
                ) : (
                  <span className={`pill pill-${status.tone}`}>{status.label}</span>
                )}
                {expired ? <span className="tag">expired</span> : <span className="mono muted small">{shortId(s.id)}</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
