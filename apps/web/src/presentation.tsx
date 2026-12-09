import { useState, type ReactNode } from 'react';
import {
  Button,
  Field,
  Input,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '@fluentui/react-components';
import { Database16Regular, Info16Regular, Open16Regular } from '@fluentui/react-icons';
import type { ManagerActionRequest, ReplyChart, ReplyForm, ReplyPresentation, ReplyTable, ReplyTableCell } from './types';

export type ActionHandler = (action: ManagerActionRequest, label: string) => void;

const formatValue = (value: number, unit: string) =>
  `${Number.isInteger(value) ? value : value.toFixed(1)}${unit === '%' ? '%' : ` ${unit}`}`;

function GaugeChart({ chart }: { chart: Extract<ReplyChart, { kind: 'gauge' }> }) {
  const ratio = chart.max > 0 ? Math.max(0, Math.min(1, chart.value / chart.max)) : 0;
  const arc = Math.PI * 40;
  return (
    <figure className={`reply-chart reply-gauge reply-tone--${chart.tone ?? 'neutral'}`}>
      <figcaption>{chart.title}</figcaption>
      <svg viewBox="0 0 100 58" role="img" aria-label={`${chart.title}: ${formatValue(chart.value, chart.unit)} of ${formatValue(chart.max, chart.unit)}`}>
        <path className="reply-gauge__track" d="M 10 50 A 40 40 0 0 1 90 50" />
        <path className="reply-gauge__value" d="M 10 50 A 40 40 0 0 1 90 50" strokeDasharray={`${arc * ratio} ${arc}`} />
        <text x="50" y="48" textAnchor="middle">
          {formatValue(chart.value, chart.unit)}
        </text>
      </svg>
    </figure>
  );
}

function BarChart({ chart }: { chart: Extract<ReplyChart, { kind: 'bar' }> }) {
  const max = Math.max(1, ...chart.points.map((point) => point.value));
  const summary = chart.points.map((point) => `${point.label} ${formatValue(point.value, chart.unit)}`).join(', ');
  return (
    <figure className="reply-chart">
      <figcaption>{chart.title}</figcaption>
      <div className="reply-bars" role="img" aria-label={`${chart.title}: ${summary}`}>
        {chart.points.map((point) => (
          <div className="reply-bar" key={point.label}>
            <span className="reply-bar__label">{point.label}</span>
            <span className="reply-bar__track">
              <span
                className={`reply-bar__fill reply-tone--${point.tone ?? 'neutral'}`}
                style={{ width: `${(point.value / max) * 100}%` }}
              />
            </span>
            <span className="reply-bar__value">{formatValue(point.value, chart.unit)}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

function StackedChart({ chart }: { chart: Extract<ReplyChart, { kind: 'stacked' }> }) {
  const totals = chart.rows.map((row) => row.values.reduce((sum, value) => sum + value, 0));
  const max = Math.max(1, ...totals);
  const summary = chart.rows
    .map((row) => `${row.label}: ${row.values.map((value, index) => `${chart.series[index]} ${formatValue(value, chart.unit)}`).join(', ')}`)
    .join('; ');
  return (
    <figure className="reply-chart">
      <figcaption>{chart.title}</figcaption>
      <div className="reply-legend" aria-hidden="true">
        {chart.series.map((series, index) => (
          <span key={series}>
            <i className={`reply-series reply-series--${index}`} />
            {series}
          </span>
        ))}
      </div>
      <div className="reply-bars" role="img" aria-label={`${chart.title}. ${summary}`}>
        {chart.rows.map((row, rowIndex) => (
          <div className="reply-bar" key={row.label}>
            <span className="reply-bar__label">{row.label}</span>
            <span className="reply-bar__track">
              {row.values.map((value, index) => (
                <span
                  key={chart.series[index]}
                  className={`reply-bar__fill reply-series--${index}`}
                  style={{ width: `${(value / max) * 100}%` }}
                />
              ))}
            </span>
            <span className="reply-bar__value">{formatValue(totals[rowIndex], chart.unit)}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

function ChartView({ chart }: { chart: ReplyChart }) {
  if (chart.kind === 'gauge') return <GaugeChart chart={chart} />;
  if (chart.kind === 'bar') return <BarChart chart={chart} />;
  return <StackedChart chart={chart} />;
}

function Cell({ cell, busy, onAction }: { cell: ReplyTableCell; busy?: boolean; onAction?: ActionHandler }): ReactNode {
  const action = cell.action;
  if (action && onAction)
    return (
      <Button
        size="small"
        appearance={action.destructive ? 'secondary' : 'primary'}
        aria-label={action.label}
        disabled={busy}
        onClick={() => onAction(action.request, action.label)}
      >
        {cell.text}
      </Button>
    );
  if (cell.url)
    return (
      <a className="reply-link" href={cell.url} target="_blank" rel="noopener noreferrer">
        {cell.text}
        <Open16Regular aria-hidden="true" />
      </a>
    );
  return cell.text;
}

function TableView({ table, busy, onAction }: { table: ReplyTable; busy?: boolean; onAction?: ActionHandler }) {
  return (
    <div className="reply-table">
      <span className="reply-table__title">{table.title}</span>
      <div className="table-scroll">
        <Table aria-label={table.title} size="small">
          <TableHeader>
            <TableRow>
              {table.columns.map((column) => (
                <TableHeaderCell key={column}>{column}</TableHeaderCell>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {table.rows.map((row, rowIndex) => (
              <TableRow key={rowIndex}>
                {row.map((cell, cellIndex) => (
                  <TableCell key={cellIndex}>
                    <Cell cell={cell} busy={busy} onAction={onAction} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function FormView({ form, busy, onAction }: { form: ReplyForm; busy?: boolean; onAction: ActionHandler }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(form.fields.flatMap((field) => (field.value ? [[field.name, field.value]] : [])))
  );
  const set = (name: string, value: string) => setValues((current) => ({ ...current, [name]: value }));
  const missing = form.fields.some((field) => field.required && !values[field.name]);
  return (
    <form
      className="reply-form"
      aria-label={form.title}
      onSubmit={(event) => {
        event.preventDefault();
        onAction({ ...form.fixed, ...values, kind: form.kind }, form.submitLabel);
      }}
    >
      <div className="reply-form__heading">
        <strong>{form.title}</strong>
        {form.description && <span>{form.description}</span>}
      </div>
      <div className="reply-form__fields">
        {form.fields.map((field) => (
          <Field key={field.name} label={field.label} required={field.required} hint={field.placeholder}>
            {field.type === 'choice' ? (
              <Select value={values[field.name] ?? ''} onChange={(_event, data) => set(field.name, data.value)}>
                <option value="">Choose…</option>
                {field.choices?.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                type={field.type}
                value={values[field.name] ?? ''}
                min={field.min}
                max={field.max}
                step={field.type === 'number' ? 'any' : undefined}
                onChange={(_event, data) => set(field.name, data.value)}
              />
            )}
          </Field>
        ))}
      </div>
      <Button type="submit" appearance="primary" disabled={busy || missing}>
        {form.submitLabel}
      </Button>
    </form>
  );
}

/** KPIs, charts, tables and edit forms from the planner's structured answer. */
export function PresentationView({
  presentation,
  busy,
  onAction
}: {
  presentation: ReplyPresentation;
  busy?: boolean;
  onAction?: ActionHandler;
}) {
  return (
    <div className="reply-presentation">
      <div className="reply-presentation__header">
        <div>
          <span className="reply-presentation__eyebrow">Structured planner result</span>
          {presentation.title && <strong className="reply-presentation__title">{presentation.title}</strong>}
        </div>
        {presentation.freshness && (
          <span className="reply-freshness" title={presentation.freshness.detail}>
            <Database16Regular aria-hidden="true" />
            <span>{presentation.freshness.label}</span>
          </span>
        )}
      </div>
      {presentation.status && (
        <div className={`reply-status reply-tone--${presentation.status.tone ?? 'neutral'}`} role="status">
          <span className="reply-status__marker" aria-hidden="true" />
          <span>
            <strong>{presentation.status.label}</strong>
            {presentation.status.detail && <small>{presentation.status.detail}</small>}
          </span>
        </div>
      )}
      {presentation.kpis?.length ? (
        <ul className="reply-kpis" aria-label="Key figures">
          {presentation.kpis.map((kpi) => (
            <li key={kpi.label} className={`reply-kpi reply-tone--${kpi.tone ?? 'neutral'}`}>
              <span>{kpi.label}</span>
              <strong>{kpi.value}</strong>
              {kpi.detail && <small>{kpi.detail}</small>}
            </li>
          ))}
        </ul>
      ) : null}
      {presentation.charts?.length ? (
        <div className="reply-charts">
          {presentation.charts.map((chart, index) => (
            <ChartView key={`${chart.title}-${index}`} chart={chart} />
          ))}
        </div>
      ) : null}
      {presentation.tables?.map((table, index) => (
        <TableView key={`${table.title}-${index}`} table={table} busy={busy} onAction={onAction} />
      ))}
      {onAction && presentation.forms?.map((form) => <FormView key={form.id} form={form} busy={busy} onAction={onAction} />)}
      {presentation.note && (
        <div className="reply-presentation__note">
          <Info16Regular aria-hidden="true" />
          <span>{presentation.note}</span>
        </div>
      )}
    </div>
  );
}
