import { describe, expect, it, vi } from 'vitest';
import { makePlanningSource } from './syncSnapshot.js';

describe('the planning snapshot: doctors still owed', () => {
  const build = (owed: ReturnType<typeof vi.fn>) =>
    makePlanningSource({
      deadlines: { today: async () => '2026-11-18' },
      daily: { execute: async () => [] },
      monthly: { execute: async () => [] },
      offDays: { list: async () => [], leaves: async () => [] },
      users: { namePeople: async () => [] },
      owed,
    } as never);

  it('carries the owed doctors for today, read at pull time rather than from a stored plan', async () => {
    const owed = vi.fn(async () => [{ doctorId: 'd1', carriedFrom: '2026-11-17' }]);
    const snap = await build(owed).snapshot('u1');
    expect(owed).toHaveBeenCalledWith('u1', '2026-11-18');
    expect(snap).toMatchObject({ today: '2026-11-18', owedDoctors: [{ doctorId: 'd1', carriedFrom: '2026-11-17' }] });
  });

  it('is an empty list when nothing is owed', async () => {
    expect((await build(vi.fn(async () => [])).snapshot('u1') as { owedDoctors: unknown[] }).owedDoctors).toEqual([]);
  });
});

describe("the planning snapshot: a manager's planned doctors (2026-12-01)", () => {
  const plan = (planDate: string, doctorIds: string[]) => ({
    id: `p-${planDate}`, planDate, workingType: 'FIELD_WORK', dayKind: 'NORMAL', workWith: [], routeIds: [], doctors: doctorIds.map((doctorId) => ({ doctorId, carriedFrom: null })),
    remarks: null, revision: 1, status: 'APPROVED', approval: null, submitDeadline: new Date('2026-11-18T00:00:00Z'),
  });
  const build = (planDoctors?: ReturnType<typeof vi.fn>, owed: Array<{ doctorId: string; carriedFrom: string }> = []) =>
    makePlanningSource({
      deadlines: { today: async () => '2026-11-18' },
      daily: { execute: async () => [plan('2026-11-17', ['old']), plan('2026-11-18', ['d1', 'd2']), plan('2026-11-19', ['next'])] },
      monthly: { execute: async () => [] },
      offDays: { list: async () => [], leaves: async () => [] },
      users: { namePeople: async () => [] },
      owed: async () => owed,
      ...(planDoctors ? { planDoctors } : {}),
    } as never);
  const card = { id: 'd1', name: 'Dr One' };

  it("asks for today's plan doctors and the owed ones, once each, and carries what comes back", async () => {
    const planDoctors = vi.fn(async () => [card]);
    const snap = await build(planDoctors, [{ doctorId: 'd2', carriedFrom: '2026-11-10' }, { doctorId: 'd3', carriedFrom: '2026-11-11' }]).snapshot('zsm');
    expect(planDoctors).toHaveBeenCalledWith('zsm', ['d1', 'd2', 'd3']);
    expect((snap as { planDoctors?: unknown }).planDoctors).toEqual([card]);
  });

  it('leaves the field out for an MR (null) and with no lookup wired, so their pull is unchanged', async () => {
    expect('planDoctors' in ((await build(vi.fn(async () => null)).snapshot('mr')) as object)).toBe(false);
    expect('planDoctors' in ((await build().snapshot('mr')) as object)).toBe(false);
  });
});
