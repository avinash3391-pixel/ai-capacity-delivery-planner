import pptxgenModule from 'pptxgenjs';
import type { DeliveryPlan, ValidatedAssessment } from '@planner/domain';
import { formatDisplayDate, formatHours } from '@planner/planning';

// The package ships CommonJS-style typings but an ESM default export; normalise both shapes
// (NodeNext sees `{ default: class }`, bundler resolution sees the class itself).
type PptxModule = typeof pptxgenModule;
type PptxClass = PptxModule extends { default: infer Class } ? Class : PptxModule;
const PptxGenJS = ((pptxgenModule as unknown as { default?: unknown }).default ?? pptxgenModule) as PptxClass;
type Slide = ReturnType<InstanceType<typeof PptxGenJS>['addSlide']>;

const csvCell = (value: unknown) => {
  const text = value === undefined || value === null ? '' : String(value);
  // Prefix formula-like cells so spreadsheet apps do not execute them (CSV injection).
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function planToCsv(plan: DeliveryPlan): string {
  const rows: unknown[][] = [
    [
      'work_item_id',
      'assignee',
      'epic_work',
      'priority',
      'target_date',
      'start_date',
      'finish_date',
      'scheduled_hours',
      'unscheduled_hours',
      'late',
      'waiting_on'
    ]
  ];
  for (const item of plan.schedule?.items ?? []) {
    rows.push([
      item.workItemId,
      item.employeeName,
      item.isEpicWork,
      item.priority,
      item.targetDate,
      item.startDate,
      item.finishDate,
      item.scheduledHours,
      item.unscheduledHours,
      item.isLate,
      item.waitingOn.join(' ')
    ]);
  }
  return `${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

const verdictLabel = {
  FEASIBLE: 'FEASIBLE',
  AT_RISK: 'AT RISK',
  NOT_FEASIBLE: 'NOT FEASIBLE',
  NOT_ENOUGH_DATA: 'NOT ENOUGH CURRENT DATA'
} as const;

/** Three-slide executive summary: decision, capacity and skills, recovery options. */
export async function assessmentToPptx(assessment: ValidatedAssessment): Promise<Buffer> {
  const { plan, capacity, schedule, dates } = assessment.evidence;
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  deck.title = `${plan.teamName} delivery assessment`;
  const title = (slide: Slide, text: string) =>
    slide.addText(text, { x: 0.5, y: 0.3, w: 12.3, h: 0.7, fontSize: 26, bold: true, color: '1F3864' });
  const bullets = (slide: Slide, lines: string[], y = 1.3) =>
    slide.addText(
      lines.map((text) => ({ text, options: { bullet: true, breakLine: true } })),
      { x: 0.6, y, w: 12, h: 5.5, fontSize: 16, valign: 'top' }
    );

  const decision = deck.addSlide();
  title(decision, `Decision: ${verdictLabel[assessment.verdict]}`);
  bullets(decision, [
    assessment.reason,
    `As of ${formatDisplayDate(dates.asOfDate)}; target ${formatDisplayDate(plan.targetDate)}`,
    `Earliest calculable completion: ${schedule.earliestCompletionDate ? formatDisplayDate(schedule.earliestCompletionDate) : 'not determinable'}`,
    ...(schedule.criticalPath.length ? [`Driven by: ${schedule.criticalPath.join(' -> ')}`] : []),
    'Deterministic projection from recorded data; not a delivery probability.'
  ]);

  const capacitySlide = deck.addSlide();
  title(capacitySlide, 'Capacity and skills');
  bullets(capacitySlide, [
    `Available for epic work: ${capacity.formula}`,
    `Epic remaining effort: ${formatHours(capacity.requiredHours)}; skill-aware shortfall ${formatHours(capacity.skillShortfallHours)}`,
    ...plan.feasibility.groups.map(
      (group) =>
        `${group.key}: ${formatHours(group.demandHours)} needed, ${group.shortfallHours > 0 ? `${formatHours(group.shortfallHours)} short` : 'covered'}`
    )
  ]);

  const recovery = deck.addSlide();
  title(recovery, 'Recovery options');
  bullets(
    recovery,
    plan.recommendations.length
      ? plan.recommendations.slice(0, 6).map((entry) => `${entry.title}: ${entry.impact} Trade-off: ${entry.tradeOff}`)
      : ['No action needed: the plan meets the target with the recorded data.']
  );

  return (await deck.write({ outputType: 'nodebuffer' })) as Buffer;
}
