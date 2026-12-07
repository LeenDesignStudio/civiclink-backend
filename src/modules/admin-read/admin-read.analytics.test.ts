import { describe, expect, it } from 'vitest';
import { adoptionSeries, growthSeries, monthKeys, percentChange } from './admin-read.analytics.js';

describe('dashboard analytics shaping', () => {
  const now = new Date('2026-06-10T15:00:00.000Z');

  it('sums four-day buckets and caps engagement at 100', () => {
    const series = growthSeries(
      [
        {
          day: '2026-05-10',
          newUsers: 2,
          returningUsers: 1,
          newSessions: 3,
          returningSessions: 1,
          lookups: 8,
          follows: 2,
        },
        {
          day: '2026-05-12',
          newUsers: 1,
          returningUsers: 0,
          newSessions: 0,
          returningSessions: 1,
          lookups: 2,
          follows: 0,
        },
        {
          day: '2026-06-10',
          newUsers: 4,
          returningUsers: 5,
          newSessions: 1,
          returningSessions: 0,
          lookups: 9,
          follows: 1,
        },
      ],
      now,
      32,
    );
    expect(series).toHaveLength(8);
    expect(series[0]).toMatchObject({
      label: 'May 10',
      users: 3,
      returningUsers: 1,
      sessions: 3,
      returningSessions: 2,
      engagement: 100,
      returningEngagement: 40,
    });
    expect(series[7]).toMatchObject({
      label: 'Jun 7',
      users: 4,
      returningUsers: 5,
      sessions: 1,
      engagement: 100,
    });
    expect(series[3]?.users).toBe(0);
  });

  it('fills six month labels and hides a percent when the prior window is empty', () => {
    expect(monthKeys(now)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
    expect(adoptionSeries(monthKeys(now), new Map([['2026-06', 4]]), new Map([['2026-01', 1]]))).toEqual([
      { label: 'JAN', created: 0, activated: 1 },
      { label: 'FEB', created: 0, activated: 0 },
      { label: 'MAR', created: 0, activated: 0 },
      { label: 'APR', created: 0, activated: 0 },
      { label: 'MAY', created: 0, activated: 0 },
      { label: 'JUN', created: 4, activated: 0 },
    ]);
    expect(percentChange(15, 10)).toBe(50);
    expect(percentChange(4, 0)).toBeNull();
  });
});
