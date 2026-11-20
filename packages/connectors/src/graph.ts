import { ClientSecretCredential, DefaultAzureCredential, type TokenCredential } from '@azure/identity';
import { ResilientHttpClient } from './http.js';

export interface GraphMeetingLoadConfig {
  tenantId?: string;
  clientId?: string;
  clientSecret?: string;
  credential?: TokenCredential;
  hoursPerWorkday?: number;
  workdayStartHour?: number;
  timeZone?: string;
  http?: ResilientHttpClient;
}

export interface TeamMeetingLoad {
  averageMeetingHoursPerDay: number;
  peopleSampled: number;
  workingDaysSampled: number;
}

const INTERVAL_MINUTES = 30;
const BATCH_SIZE = 20;

/**
 * Team-level meeting load from Microsoft Graph getSchedule availability views.
 * Only busy/free slots are read (no subjects, attendees or locations) and only the team average is returned.
 */
export class GraphMeetingLoadProvider {
  private readonly credential: TokenCredential;
  private readonly http: ResilientHttpClient;

  constructor(private readonly config: GraphMeetingLoadConfig) {
    this.credential =
      config.credential ??
      (config.tenantId && config.clientId && config.clientSecret
        ? new ClientSecretCredential(config.tenantId, config.clientId, config.clientSecret)
        : new DefaultAzureCredential());
    this.http = config.http ?? new ResilientHttpClient({ service: 'Microsoft Graph' });
  }

  async getTeamMeetingLoad(emails: string[], startDate: string, endDate: string): Promise<TeamMeetingLoad> {
    if (!emails.length) return { averageMeetingHoursPerDay: 0, peopleSampled: 0, workingDaysSampled: 0 };
    const token = await this.credential.getToken('https://graph.microsoft.com/.default');
    if (!token) throw new Error('Microsoft Graph token could not be acquired.');
    const startHour = this.config.workdayStartHour ?? 9;
    const hoursPerDay = this.config.hoursPerWorkday ?? 8;
    const slotsPerDay = (hoursPerDay * 60) / INTERVAL_MINUTES;
    const timeZone = this.config.timeZone ?? 'UTC';
    let busySlots = 0;
    let personDays = 0;
    let people = 0;

    for (let index = 0; index < emails.length; index += BATCH_SIZE) {
      const batch = emails.slice(index, index + BATCH_SIZE);
      const response = await this.http.json<{ value?: { availabilityView?: string; error?: unknown }[] }>(
        `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(batch[0])}/calendar/getSchedule`,
        {
          method: 'POST',
          idempotent: true,
          headers: {
            Authorization: `Bearer ${token.token}`,
            'Content-Type': 'application/json',
            Prefer: `outlook.timezone="${timeZone}"`
          },
          body: JSON.stringify({
            schedules: batch,
            startTime: { dateTime: `${startDate}T00:00:00`, timeZone },
            endTime: { dateTime: `${endDate}T23:59:59`, timeZone },
            availabilityViewInterval: INTERVAL_MINUTES
          })
        }
      );
      for (const schedule of response.value ?? []) {
        if (schedule.error || !schedule.availabilityView) continue;
        people++;
        const view = schedule.availabilityView;
        const slotsPerCalendarDay = (24 * 60) / INTERVAL_MINUTES;
        for (let day = 0; day * slotsPerCalendarDay < view.length; day++) {
          const date = new Date(`${startDate}T00:00:00Z`);
          date.setUTCDate(date.getUTCDate() + day);
          if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
          const offset = day * slotsPerCalendarDay + (startHour * 60) / INTERVAL_MINUTES;
          const workingSlots = view.slice(offset, offset + slotsPerDay);
          if (workingSlots.includes('3')) continue;
          personDays++;
          busySlots += [...workingSlots].filter((slot) => slot === '2' || slot === '1').length;
        }
      }
    }
    return {
      averageMeetingHoursPerDay: personDays
        ? Math.round(((busySlots * INTERVAL_MINUTES) / 60 / personDays) * 10) / 10
        : 0,
      peopleSampled: people,
      workingDaysSampled: personDays
    };
  }
}
