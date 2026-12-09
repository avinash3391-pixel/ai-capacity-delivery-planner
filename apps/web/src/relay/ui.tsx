import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Member, Weekday } from './types';

const PATHS: Record<string, string> = {
  logo: '<path d="M4 15l6-10h5l-3 6h8l-6 8H9l3-4z"/>',
  overview:
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  plan: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11M15 9v11"/>',
  team: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87M15 3.2a4 4 0 0 1 0 7.6"/><circle cx="9" cy="7" r="4"/>',
  ai: '<path d="M12 2l2.5 6.5L21 11l-6.5 2.5L12 20l-2.5-6.5L3 11l6.5-2.5L12 2zM19 3v4M17 5h4M4 17v4M2 19h4"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/><circle cx="12" cy="12" r="8"/>',
  chevron: '<path d="M9 18l6-6-6-6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5 9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  chart: '<path d="M3 3v18h18M7 15l4-4 4 3 5-7"/>',
  alert:
    '<path d="M10.3 4.2L2.8 17.5A2 2 0 0 0 4.5 20h15a2 2 0 0 0 1.7-2.5L13.7 4.2a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
  arrow: '<path d="M5 12h14M12 5l7 7-7 7"/>',
  check: '<path d="M5 12l4 4L19 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M12 20h9M16 4l4 4L8 20H4v-4L16 4z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M16 16l5 5"/>',
  send: '<path d="M22 2L9 15M22 2l-7 20-6-7-7-6 20-7z"/>',
  bug: '<rect x="8" y="6" width="8" height="13" rx="4"/><path d="M9 5L7 2M15 5l2-3M3 8l5 2M16 10l5-2M3 14h5M16 14h5M4 20l5-3M15 17l5 3"/>',
  story: '<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7"/>',
  expand: '<path d="M6 9l6 6 6-6"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5M5 7a8 8 0 0 1 14 0M19 17a8 8 0 0 1-14 0"/>',
  shield: '<path d="M12 2l9 4v6c0 5-4 8-9 10-5-2-9-5-9-10V6l9-4zM8 12l3 3 5-6"/>',
  upload: '<path d="M12 16V3M7 8l5-5 5 5M4 15v6h16v-6"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-7M3 4v6h6M12 7v5l3 2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  roadmap:
    '<path d="M3 6h7M3 12h12M3 18h9"/><circle cx="14" cy="6" r="2"/><circle cx="19" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>'
};

export function Icon({ name, size = 17 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: PATHS[name] ?? PATHS.story }}
    />
  );
}

export const fmt = (iso?: string | null) =>
  iso
    ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
    : '—';
export const range = (sprint: { start: string; end: string }) => `${fmt(sprint.start)} – ${fmt(sprint.end)}`;
export const pct = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) : 0);
export const initials = (name: string) =>
  name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('');

const PILL: Record<string, string> = {
  'On track': 'green',
  'At risk': 'amber',
  'Not planned': 'gray',
  'Needs planning': 'amber',
  Published: 'green',
  Approved: 'blue',
  Draft: 'purple',
  P1: 'p1',
  P2: 'p2',
  P3: 'gray',
  Feasible: 'green',
  Closed: 'green',
  'In progress': 'blue',
  'In review': 'purple',
  Blocked: 'amber',
  'To do': 'gray',
  Open: 'blue',
  'In review ': 'amber',
  Filled: 'green',
  'Partially filled': 'purple',
  Cancelled: 'gray',
  Declined: 'gray',
  Requested: 'amber',
  'Donor approved': 'blue',
  Active: 'green',
  Returned: 'gray'
};

export function Pill({ children, tone }: { children: ReactNode; tone?: string }) {
  const key = typeof children === 'string' ? children : '';
  return <span className={`pill ${tone ?? PILL[key] ?? 'gray'}`}>{children}</span>;
}

export function Btn({
  children,
  onClick,
  kind = '',
  icon,
  disabled,
  type = 'button',
  title
}: {
  children: ReactNode;
  onClick?: () => void;
  kind?: '' | 'primary' | 'ghost' | 'ai' | 'danger';
  icon?: string;
  disabled?: boolean;
  type?: 'button' | 'submit';
  title?: string;
}) {
  return (
    <button type={type} className={`btn ${kind}`} onClick={onClick} disabled={disabled} title={title}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

/** Hover or keyboard-focus help that explains what a number means and how it is calculated. */
export function Info({ text }: { text: string }) {
  return (
    <span className="info-tip" tabIndex={0} role="img" aria-label={text} data-tip={text}>
      <Icon name="info" size={13} />
    </span>
  );
}

export function Panel({
  title,
  sub,
  action,
  children,
  id
}: {
  title: ReactNode;
  sub?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className="panel" aria-labelledby={id}>
      <div className="panel-head">
        <div>
          <h2 id={id}>{title}</h2>
          {sub && <p className="section-note">{sub}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Kpi({
  label,
  value,
  foot,
  icon,
  tip
}: {
  label: string;
  value: ReactNode;
  foot: ReactNode;
  icon: string;
  tip?: string;
}) {
  return (
    <div className="panel kpi">
      <div className="kpi-top">
        <span className="kpi-label">
          {label}
          {tip && <Info text={tip} />}
        </span>
        <span className="kpi-icon">
          <Icon name={icon} size={16} />
        </span>
      </div>
      <div className="kpi-value">{value}</div>
      <div className="kpi-foot">{foot}</div>
    </div>
  );
}

export function Bar({ value, color = '#5b7de8', label }: { value: number; color?: string; label: string }) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div
      className="bar-track"
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className="bar-fill" style={{ width: `${clamped}%`, background: color }} />
    </div>
  );
}

export function Avatar({ member }: { member?: Pick<Member, 'name' | 'color'> | null }) {
  return member ? (
    <span className="avatar" style={{ background: member.color }} title={member.name}>
      {initials(member.name)}
    </span>
  ) : (
    <span className="avatar" style={{ background: '#a5afc1' }} aria-hidden="true">
      ?
    </span>
  );
}

export function Person({ member, sub }: { member?: Pick<Member, 'name' | 'color' | 'role'> | null; sub?: ReactNode }) {
  return (
    <div className="person">
      <Avatar member={member} />
      <div>
        <strong>{member?.name ?? 'Unassigned'}</strong>
        <small>{sub ?? member?.role ?? 'Needs allocation'}</small>
      </div>
    </div>
  );
}

export function Masked({
  person,
  sub
}: {
  person: { name: string | null; alias: string; role: string; color: string };
  sub?: ReactNode;
}) {
  return person.name ? (
    <Person member={{ name: person.name, color: person.color, role: person.role }} sub={sub} />
  ) : (
    <div className="person">
      <span className="avatar avatar-masked" title="Identity shared once the owning manager approves">
        <Icon name="lock" size={14} />
      </span>
      <div>
        <strong>{person.alias}</strong>
        <small>{sub ?? `${person.role} · name shared after approval`}</small>
      </div>
    </div>
  );
}

export function Tabs<T extends string>({
  items,
  current,
  onChange
}: {
  items: [T, string][];
  current: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {items.map(([id, label]) => (
        <button
          key={id}
          role="tab"
          aria-selected={current === id}
          className={`tab ${current === id ? 'active' : ''}`}
          onClick={() => onChange(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function Heading({
  eyebrow,
  title,
  sub,
  actions
}: {
  eyebrow: string;
  title: string;
  sub: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="heading">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="hero-sub">{sub}</p>
      </div>
      <div className="row">{actions}</div>
    </div>
  );
}

export function Dialog({
  title,
  children,
  footer,
  wide,
  onClose
}: {
  title: string;
  children: ReactNode;
  footer: ReactNode;
  wide?: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.dialog-close)')?.focus();
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close.current();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, []);
  return (
    <div className="modal-bg" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section ref={ref} className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="dialog-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn dialog-close" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        <div className="dialog-foot">{footer}</div>
      </section>
    </div>
  );
}

const ToastContext = createContext<(message: string, tone?: 'ok' | 'error') => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'error' }>();
  const timer = useRef<number | undefined>(undefined);
  const show = useCallback((message: string, tone: 'ok' | 'error' = 'ok') => {
    window.clearTimeout(timer.current);
    setToast({ message, tone });
    timer.current = window.setTimeout(() => setToast(undefined), 3500);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div role="status" aria-live="polite">
        {toast && (
          <div className={`toast ${toast.tone === 'error' ? 'toast-error' : ''}`}>
            <Icon name={toast.tone === 'error' ? 'alert' : 'check'} /> {toast.message}
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.');

export function Loading({ label = 'Loading planning data…' }: { label?: string }) {
  return (
    <div className="empty" role="status">
      <p>{label}</p>
    </div>
  );
}

export function Field({ label, children, full }: { label: ReactNode; children: ReactNode; full?: boolean }) {
  return (
    <label className={full ? 'full' : undefined}>
      {label}
      {children}
    </label>
  );
}

/** A labelled group for controls that bring their own labels (e.g. checkboxes). */
export function FieldGroup({ label, children, full }: { label: ReactNode; children: ReactNode; full?: boolean }) {
  return (
    <div className={`form-field${full ? ' full' : ''}`}>
      <span>{label}</span>
      {children}
    </div>
  );
}

export const WEEKDAYS: [Weekday, string][] = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [7, 'Sun']
];

/** "Mon–Fri" for a run of three or more days, otherwise "Mon, Wed". */
export const weekdayText = (days: Weekday[]) => {
  const sorted = [...days].sort((a, b) => a - b);
  const label = (day: Weekday) => WEEKDAYS[day - 1][1];
  const run = sorted.every((day, index) => index === 0 || day === sorted[index - 1] + 1);
  return run && sorted.length > 2
    ? `${label(sorted[0])}–${label(sorted[sorted.length - 1])}`
    : sorted.map(label).join(', ');
};

/** Checkbox row for choosing working weekdays. */
export function WeekdayPicker({
  value,
  onChange,
  disabled
}: {
  value: Weekday[];
  onChange: (days: Weekday[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="weekday-picker" role="group" aria-label="Working days">
      {WEEKDAYS.map(([day, label]) => (
        <label key={day} className={value.includes(day) ? 'on' : undefined}>
          <input
            type="checkbox"
            checked={value.includes(day)}
            disabled={disabled}
            onChange={(event) =>
              onChange(
                event.target.checked ? [...value, day].sort((a, b) => a - b) : value.filter((entry) => entry !== day)
              )
            }
          />
          {label}
        </label>
      ))}
    </div>
  );
}
