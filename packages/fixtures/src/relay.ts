/** Relay seed data: Team Phoenix plus four teams in the engineering network. Mirrors the Relay reference demo. */
import type {
  Calendar,
  Member,
  Network,
  Requirement,
  Story,
  TeamCalendar,
  TeamInfo,
  Weekday,
  Workspace
} from '@planner/domain/relay';

const workingDates = (start: string, end: string, holidays: string[], weekdays: Weekday[] = [1, 2, 3, 4, 5]) => {
  const out: string[] = [];
  for (
    let day = new Date(`${start}T12:00:00Z`);
    day.toISOString().slice(0, 10) <= end;
    day.setUTCDate(day.getUTCDate() + 1)
  ) {
    const iso = day.toISOString().slice(0, 10);
    const weekday = (((day.getUTCDay() + 6) % 7) + 1) as Weekday;
    if (weekdays.includes(weekday) && !holidays.includes(iso)) out.push(iso);
  }
  return out;
};

const REFERENCE_AS_OF = '2026-12-10';
export const RELAY_AS_OF = REFERENCE_AS_OF;

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const shiftDate = (date: string, offsetDays: number) => {
  const shifted = new Date(`${date}T12:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + offsetDays);
  return isoDay(shifted);
};
const offsetFromReference = (asOf: string) => {
  const milliseconds = new Date(`${asOf}T12:00:00Z`).getTime() - new Date(`${REFERENCE_AS_OF}T12:00:00Z`).getTime();
  return Math.round(milliseconds / 86_400_000);
};

export const relayCalendar: Calendar = {
  sprints: [
    { id: 43, name: 'Sprint 43', start: '2026-12-10', end: '2026-12-23' },
    { id: 44, name: 'Sprint 44', start: '2026-12-24', end: '2027-01-06' },
    { id: 45, name: 'Sprint 45', start: '2027-01-07', end: '2027-01-20' }
  ],
  holidays: ['2026-12-25', '2027-01-01'],
  workingWeekdays: [1, 2, 3, 4, 5],
  defaultLocation: 'IN',
  // Illustrative public holidays; production calendars come from Workday.
  locations: {
    IN: { name: 'India · Pune', holidays: ['2026-12-25', '2027-01-01', '2027-01-26'] },
    UK: { name: 'United Kingdom · London', holidays: ['2026-12-25', '2026-12-28', '2027-01-01'] },
    US: { name: 'United States · Austin', holidays: ['2026-12-25', '2027-01-01', '2027-01-18'] }
  }
};

/** A demo calendar with the same sprint shape, moved so the reference snapshot (10 Dec) becomes `asOf`. */
export function createRelayCalendar(asOf = REFERENCE_AS_OF): Calendar {
  const offset = offsetFromReference(asOf);
  if (offset === 0) return structuredClone(relayCalendar);
  return {
    ...structuredClone(relayCalendar),
    sprints: relayCalendar.sprints.map((sprint) => ({
      ...sprint,
      start: shiftDate(sprint.start, offset),
      end: shiftDate(sprint.end, offset)
    }))
  };
}

/** Team working-time defaults: Nova works from the UK and Vega from the US; the rest from India. */
const TEAM_CALENDARS: Record<string, TeamCalendar> = {
  phoenix: { location: 'IN', hoursPerDay: 8, workingWeekdays: [1, 2, 3, 4, 5] },
  orion: { location: 'IN', hoursPerDay: 8, workingWeekdays: [1, 2, 3, 4, 5] },
  atlas: { location: 'IN', hoursPerDay: 8, workingWeekdays: [1, 2, 3, 4, 5] },
  nova: { location: 'UK', hoursPerDay: 8, workingWeekdays: [1, 2, 3, 4, 5] },
  vega: { location: 'US', hoursPerDay: 8, workingWeekdays: [1, 2, 3, 4, 5] }
};

/** Atlas's last engineer works part-time: Monday to Thursday, 6 hours a day. */
const PART_TIME: Record<string, { work: number; weekdays: Weekday[] }> = {
  'atlas-10': { work: 6, weekdays: [1, 2, 3, 4] }
};

const holidaysOf = (teamId: string) =>
  relayCalendar.locations?.[TEAM_CALENDARS[teamId]?.location ?? 'IN']?.holidays ?? relayCalendar.holidays;

export const relayTeams: TeamInfo[] = [
  {
    id: 'phoenix',
    name: 'Phoenix',
    module: 'Forecast collaboration',
    color: '#7564d9',
    initials: 'PH',
    manager: 'Alex Morgan'
  },
  {
    id: 'orion',
    name: 'Orion',
    module: 'Commerce experience',
    color: '#147d83',
    initials: 'OR',
    manager: 'Rhea Malhotra'
  },
  {
    id: 'atlas',
    name: 'Atlas',
    module: 'Platform services',
    color: '#4674ca',
    initials: 'AT',
    manager: 'Karan Bhatia'
  },
  {
    id: 'nova',
    name: 'Nova',
    module: 'Order orchestration',
    color: '#bd7950',
    initials: 'NO',
    manager: 'Farah Siddiqui'
  },
  { id: 'vega', name: 'Vega', module: 'Inventory services', color: '#b65c88', initials: 'VE', manager: 'Imran Qureshi' }
];

const story = (
  id: string,
  requirementId: string,
  title: string,
  estimate: number,
  skill: string,
  assigneeId: string | null,
  dependsOn: string[] = [],
  sprintId: number | null = 43
): Story => ({
  id,
  requirementId,
  title,
  estimate,
  skill,
  assigneeId,
  dependsOn,
  type: 'Story',
  sprintId,
  imported: true,
  published: false,
  status: 'To do',
  logged: 0,
  acceptance: 'Implementation reviewed; acceptance tests pass.',
  description: '',
  subtasks: [],
  jiraSprintId: sprintId,
  jiraAssigneeId: assigneeId
});

function phoenix(): Workspace {
  const member = (id: string, name: string, role: string, skills: string[], color: string): Member => ({
    id,
    name,
    role,
    skills,
    work: 8,
    color,
    leave: []
  });
  const execution: Record<string, Partial<Story>> = {
    'API-311': { status: 'In progress', logged: 8, remaining: 28 },
    'API-312': { status: 'Closed', logged: 10, remaining: 0, closedOn: '2026-12-10' },
    'API-313': { status: 'To do', logged: 0, remaining: 24 },
    'CAP-421': { status: 'In progress', logged: 10, remaining: 26 },
    'CAP-422': { status: 'To do', logged: 0, remaining: 24 },
    'CAP-423': { status: 'To do', logged: 0, remaining: 18 },
    'MOB-181': { status: 'In review', logged: 8, remaining: 16 },
    'MOB-182': {
      status: 'Blocked',
      logged: 4,
      remaining: 8,
      readyOn: '2026-12-11',
      blocker: 'Waiting for session API response contract',
      blockerOwnerId: 'arjun',
      blockerItemId: 'API-311'
    }
  };
  const stories: Story[] = [
    story('API-311', 'AHA-102', 'Service validation rules', 36, 'API', 'arjun'),
    story('API-312', 'AHA-102', 'Error response mapping', 12, 'API', 'dev'),
    story('API-313', 'AHA-102', 'API regression coverage', 24, 'QA', 'neha', ['API-311', 'API-312']),
    story('CAP-421', 'AHA-103', 'Capacity filters & UI', 36, 'React', 'rohan'),
    story('CAP-422', 'AHA-103', 'Capacity query optimization', 24, 'SQL', 'dev'),
    story('CAP-423', 'AHA-103', 'Reporting regression', 18, 'QA', 'neha', ['CAP-422', 'CAP-421']),
    {
      ...story('MOB-181', 'AHA-104', 'Offline stability fixes', 24, 'Mobile', 'maya'),
      subtasks: [{ id: 'MOB-183', title: 'Resolve offline crash', effort: 24, type: 'Bug' as const }]
    },
    {
      ...story('MOB-182', 'AHA-104', 'Session reliability', 12, 'API', 'priya'),
      subtasks: [{ id: 'MOB-184', title: 'Session retry fix', effort: 12, type: 'Bug' as const }]
    }
  ].map((entry) => ({ ...entry, ...execution[entry.id] }));
  return {
    teamId: 'phoenix',
    teamName: 'Phoenix',
    module: 'Forecast collaboration',
    asOf: RELAY_AS_OF,
    reserve: 25,
    calendar: TEAM_CALENDARS.phoenix,
    stage: 'Draft',
    goal: 'Deliver API validation and capacity reporting while protecting mobile stability.',
    history: [],
    members: [
      member('maya', 'Maya Shah', 'Mobile engineer', ['Mobile', 'React'], '#7c60d5'),
      member('arjun', 'Arjun Rao', 'Backend engineer', ['API', 'Java'], '#3175bc'),
      member('neha', 'Neha Patil', 'QA engineer', ['QA'], '#d47b45'),
      member('rohan', 'Rohan Mehta', 'Frontend engineer', ['React', 'SQL'], '#168b86'),
      member('priya', 'Priya Nair', 'Full-stack engineer', ['Mobile', 'API'], '#c65c87'),
      member('dev', 'Dev Kulkarni', 'Data engineer', ['SQL', 'API'], '#5f77a0')
    ],
    requirements: [
      {
        id: 'AHA-101',
        jira: 'MOB-200',
        title: 'Offline forecast collaboration',
        priority: 'P1',
        target: '2027-01-15',
        color: '#7463e9',
        description:
          'Enable forecast editing when a Collaborator mobile user loses connectivity. Preserve local changes, synchronize safely after reconnect, and clearly communicate offline status.',
        criteria: [
          'Forecasts are available offline after initial sync.',
          'Edits are queued locally and synchronized on reconnect.',
          'Retries are bounded and offline state is clearly visible.'
        ],
        status: 'New'
      },
      {
        id: 'AHA-102',
        jira: 'API-310',
        title: 'API validation framework',
        priority: 'P1',
        target: '2026-12-24',
        color: '#2588cf',
        description: 'Standardize service validation and error handling.',
        criteria: ['Validation errors are consistent.', 'Regression checks pass.'],
        status: 'Planned',
        startSprint: 43,
        targetSprint: 44
      },
      {
        id: 'AHA-103',
        jira: 'CAP-420',
        title: 'Capacity reporting changes',
        priority: 'P2',
        target: '2026-12-29',
        color: '#18a58a',
        description: 'Improve resource capacity reports and filters.',
        criteria: ['New filters return accurate results.'],
        status: 'Planned',
        startSprint: 43,
        targetSprint: 44
      },
      {
        id: 'AHA-104',
        jira: 'MOB-180',
        title: 'Mobile stability carry-over',
        priority: 'P1',
        target: '2026-12-23',
        color: '#d7903c',
        description: 'Complete unfinished stability fixes from the previous sprint.',
        criteria: ['Existing regression cases pass.'],
        status: 'Planned',
        startSprint: 43,
        targetSprint: 43
      }
    ],
    stories
  };
}

const NAMES: Record<string, string[]> = {
  orion: [
    'Aditi Sharma',
    'Kunal Joshi',
    'Ishaan Desai',
    'Meera Iyer',
    'Kabir Shah',
    'Ananya Bose',
    'Vikram Singh',
    'Riya Kapoor',
    'Nikhil Rao',
    'Sara Khan'
  ],
  atlas: [
    'Aarav Sethi',
    'Diya Menon',
    'Siddharth Jain',
    'Tara Das',
    'Om Patil',
    'Sana Ali',
    'Vivaan Gupta',
    'Ira Verma',
    'Yash Kulkarni',
    'Mira Roy'
  ],
  nova: ['Aditya Sen', 'Naina Kapoor'],
  vega: ['Kavya Reddy']
};

const TITLES: Record<string, string[]> = {
  orion: [
    'Catalog search API',
    'Pricing rules service',
    'Checkout integration',
    'Returns API',
    'Commerce event stream',
    'Catalog filters',
    'Pricing preview UI',
    'Checkout UI',
    'Returns dashboard',
    'Storefront accessibility'
  ],
  atlas: [
    'Java identity service',
    'Java event processor',
    'Java policy engine',
    'Java audit pipeline',
    'Java integration gateway',
    'Admin console',
    'Service health UI',
    'Policy editor',
    'Audit dashboard',
    'Integration portal'
  ],
  nova: ['Order state API', 'Order exception workbench'],
  vega: ['Inventory reservation service']
};

const EPIC_TITLES: Record<string, string> = {
  orion: 'Commerce improvements',
  atlas: 'Platform modernization',
  nova: 'Order orchestration',
  vega: 'Inventory Java services'
};

/**
 * Network teams. Orion has 4 engineers with no work (shareable), Atlas has small draft items it can consolidate,
 * and Nova and Vega have more scope than people from Sprint 44.
 */
function networkTeam(info: TeamInfo): Workspace {
  const names = NAMES[info.id] ?? [];
  const members: Member[] = names.map((name, index) => {
    const skill =
      info.id === 'vega'
        ? 'Backend'
        : info.id === 'nova'
          ? index === 0
            ? 'Backend'
            : 'Frontend'
          : index < 5
            ? 'Backend'
            : 'Frontend';
    const special = skill === 'Backend' ? (info.id === 'orion' ? 'Node.js' : 'Java') : 'React';
    const id = `${info.id}-${index + 1}`;
    const partTime = PART_TIME[id] as (typeof PART_TIME)[string] | undefined;
    return {
      id,
      name,
      role: `${skill} engineer`,
      skills: [skill, special],
      leave: [],
      color: info.color,
      work: partTime?.work ?? 8,
      ...(partTime ? { weekdays: partTime.weekdays } : {})
    };
  });
  const requirements: Requirement[] = [];
  const stories: Story[] = [];
  for (const sprint of relayCalendar.sprints) {
    const requirementId = `${info.id.toUpperCase()}-${sprint.id}`;
    requirements.push({
      id: requirementId,
      jira: `${info.initials}-${sprint.id}00`,
      title: `${EPIC_TITLES[info.id]} · S${sprint.id}`,
      priority: 'P1',
      target: sprint.end,
      color: info.color,
      description: `${EPIC_TITLES[info.id]} scope for ${sprint.name}.`,
      criteria: ['Sprint scope delivered.'],
      status: 'Planned',
      startSprint: sprint.id,
      targetSprint: sprint.id
    });
    // Seed work fills each engineer's productive hours exactly, using the team's own holidays.
    const days = workingDates(sprint.start, sprint.end, holidaysOf(info.id)).filter((day) => day >= RELAY_AS_OF).length;
    const full = days * 6;
    members.forEach((member, index) => {
      if (info.id === 'orion' && [3, 4, 8, 9].includes(index)) return;
      const partTime = PART_TIME[member.id] as (typeof PART_TIME)[string] | undefined;
      const chunks = partTime
        ? sprint.id === 44
          ? [4, 4, 4, 5]
          : [5, 5, 5, 6]
        : info.id === 'atlas'
          ? sprint.id === 44
            ? [8, 8, 9, 9]
            : [10, 10, 11, 11]
          : [full];
      chunks.forEach((estimate, part) => {
        const imported = info.id !== 'atlas' || sprint.id === 43;
        stories.push({
          id: `${requirementId}-${index + 1}-${part + 1}`,
          requirementId,
          title: `${TITLES[info.id]?.[index] ?? 'Delivery work'}${info.id === 'atlas' ? ` · ${['design', 'implementation', 'integration', 'validation'][part]}` : ''}`,
          estimate,
          remaining: estimate,
          skill: info.id === 'atlas' && index < 5 ? 'Java' : member.skills[0],
          assigneeId: member.id,
          sprintId: sprint.id,
          dependsOn: [],
          type: 'Story',
          status: 'To do',
          imported,
          published: false,
          logged: 0,
          acceptance: 'Sprint scope delivered.',
          description: '',
          subtasks: [],
          jiraSprintId: imported ? sprint.id : null,
          jiraAssigneeId: imported ? member.id : null
        });
      });
    });
    if (sprint.id !== 43 && (info.id === 'nova' || info.id === 'vega')) {
      for (const skill of info.id === 'nova' ? ['Backend', 'Frontend'] : ['Java']) {
        stories.push({
          id: `${requirementId}-EX-${skill}`,
          requirementId,
          title: `${skill} delivery scope · additional commitment`,
          estimate: full,
          remaining: full,
          skill,
          assigneeId: null,
          sprintId: sprint.id,
          dependsOn: [],
          type: 'Story',
          status: 'To do',
          imported: false,
          published: false,
          logged: 0,
          acceptance: 'Committed customer scope delivered.',
          description: '',
          subtasks: []
        });
      }
    }
  }
  return {
    teamId: info.id,
    teamName: info.name,
    module: info.module,
    asOf: RELAY_AS_OF,
    members,
    requirements,
    stories,
    reserve: 25,
    calendar: TEAM_CALENDARS[info.id],
    stage: 'Draft',
    goal: `${EPIC_TITLES[info.id]} for Release 27.1.`,
    history: []
  };
}

function createRelayNetworkSeed(): Network {
  return {
    teams: relayTeams,
    workspaces: Object.fromEntries(
      relayTeams.map((info) => [info.id, info.id === 'phoenix' ? phoenix() : networkTeam(info)])
    ),
    requests: [
      {
        id: 'REQ-101',
        teamId: 'nova',
        skill: 'Backend',
        count: 1,
        pct: 100,
        from: 44,
        to: 45,
        priority: 'P1',
        reason: 'Order API integration and fulfilment rules',
        createdBy: 'Farah Siddiqui'
      },
      {
        id: 'REQ-102',
        teamId: 'nova',
        skill: 'Frontend',
        count: 1,
        pct: 100,
        from: 44,
        to: 45,
        priority: 'P1',
        reason: 'Order workbench and exception workflows',
        createdBy: 'Farah Siddiqui'
      },
      {
        id: 'REQ-103',
        teamId: 'vega',
        skill: 'Java',
        count: 1,
        pct: 100,
        from: 44,
        to: 45,
        priority: 'P1',
        reason: 'Inventory service modernization; Java expertise required',
        createdBy: 'Imran Qureshi'
      }
    ],
    proposals: [],
    loans: [],
    next: 104
  };
}

/**
 * Keep the reference fixture deterministic for tests, or move the whole delivery timeline
 * so its 10 Dec snapshot becomes `asOf`. Public holidays remain real dates; only story,
 * requirement and sprint-relative dates move.
 */
export function createRelayNetwork(asOf = REFERENCE_AS_OF): Network {
  const network = createRelayNetworkSeed();
  const offset = offsetFromReference(asOf);
  if (offset === 0) return network;
  for (const ws of Object.values(network.workspaces)) {
    ws.asOf = asOf;
    for (const member of ws.members) {
      member.leave = member.leave.map((leave) => ({
        ...leave,
        start: shiftDate(leave.start, offset),
        end: shiftDate(leave.end, offset)
      }));
    }
    for (const req of ws.requirements) req.target = shiftDate(req.target, offset);
    for (const story of ws.stories) {
      if (story.closedOn) story.closedOn = shiftDate(story.closedOn, offset);
      if (story.readyOn) story.readyOn = shiftDate(story.readyOn, offset);
    }
  }
  return network;
}
