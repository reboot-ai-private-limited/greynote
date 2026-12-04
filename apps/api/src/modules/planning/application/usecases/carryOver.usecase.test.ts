import { beforeEach, describe, expect, it } from 'vitest';
import { Clock, planningKit } from './planningTestKit.js';

const MR = 'mr-1';
const ROUTE = 'route-1';

describe('doctor list and carry-over', () => {
  let kit: ReturnType<typeof planningKit>;

  /** An approved field-work plan on `date` listing `doctorIds`. */
  const approvedDay = async (date: string, doctorIds: string[]) => {
    const plan = await kit.dailyPlans.save(MR, date, { workingType: 'FIELD_WORK', dayKind: 'NORMAL', workWith: [], routeIds: [ROUTE], remarks: null }, null);
    await kit.setDoctors.execute(MR, date, doctorIds);
    await kit.approvals.submit({ kind: 'DAILY_PLAN', recordId: plan!.id, submitterId: MR });
    kit.approvals.setStatus('DAILY_PLAN', plan!.id, 'APPROVED');
  };

  beforeEach(() => {
    kit = planningKit(new Clock(new Date('2026-10-12T04:00:00Z')));
    kit.doctors.set(MR, ['d1', 'd2', 'd3', 'd4', 'd5'].map((id) => ({ id, routeId: ROUTE })));
  });

  it('carries uncalled doctors to the next day, tagged with the day they were planned', async () => {
    await approvedDay('2026-10-05', ['d1', 'd2', 'd3', 'd4', 'd5']);
    kit.calls.push({ userId: MR, doctorId: 'd1', date: '2026-10-05' }, { userId: MR, doctorId: 'd2', date: '2026-10-05' }, { userId: MR, doctorId: 'd3', date: '2026-10-05' });
    expect(await kit.carryOver.pending(MR, '2026-10-06')).toEqual([
      { doctorId: 'd4', carriedFrom: '2026-10-05' },
      { doctorId: 'd5', carriedFrom: '2026-10-05' },
    ]);
  });

  it('keeps the original day when a carried doctor is missed again, and drops them once called', async () => {
    await approvedDay('2026-10-05', ['d4']);
    await approvedDay('2026-10-06', []);
    expect(await kit.carryOver.pending(MR, '2026-10-07')).toEqual([{ doctorId: 'd4', carriedFrom: '2026-10-05' }]);
    kit.calls.push({ userId: MR, doctorId: 'd4', date: '2026-10-06' });
    expect(await kit.carryOver.pending(MR, '2026-10-07')).toEqual([]);
  });

  it('owes a doctor planned again after their last call — an earlier call does not settle a later plan (2026-11-28)', async () => {
    await approvedDay('2026-10-01', ['d1', 'd2']);
    kit.calls.push({ userId: MR, doctorId: 'd1', date: '2026-10-01' }, { userId: MR, doctorId: 'd2', date: '2026-10-01' });
    await approvedDay('2026-10-05', ['d1', 'd2']);
    kit.calls.push({ userId: MR, doctorId: 'd2', date: '2026-10-05' });
    await approvedDay('2026-10-06', ['d1']);
    // d1: called 1 Oct, planned 5 and 6 Oct, not called since → owed since 5 Oct. d2: called on 5 Oct, its last planned day → settled.
    expect(await kit.carryOver.pending(MR, '2026-10-07')).toEqual([{ doctorId: 'd1', carriedFrom: '2026-10-05' }]);
    kit.calls.push({ userId: MR, doctorId: 'd1', date: '2026-10-06' });
    expect(await kit.carryOver.pending(MR, '2026-10-07')).toEqual([]);
  });

  it('a call after the last planned day settles the doctor; one before a later plan does not', async () => {
    await approvedDay('2026-10-02', ['d3']);
    kit.calls.push({ userId: MR, doctorId: 'd3', date: '2026-10-03' });
    expect(await kit.carryOver.pending(MR, '2026-10-05')).toEqual([]);
    await approvedDay('2026-10-05', ['d3']);
    expect(await kit.carryOver.pending(MR, '2026-10-06')).toEqual([{ doctorId: 'd3', carriedFrom: '2026-10-05' }]);
  });

  it('adds owed doctors to the list and refuses doctors off the day’s routes', async () => {
    await approvedDay('2026-10-05', ['d4']);
    await kit.dailyPlans.save(MR, '2026-10-06', { workingType: 'FIELD_WORK', dayKind: 'NORMAL', workWith: [], routeIds: [ROUTE], remarks: null }, null);
    const plan = await kit.setDoctors.execute(MR, '2026-10-06', ['d1']);
    expect(plan.doctors).toEqual([{ doctorId: 'd4', carriedFrom: '2026-10-05' }, { doctorId: 'd1', carriedFrom: null }]);
    kit.doctors.set(MR, [{ id: 'd9', routeId: 'other-route' }]);
    await expect(kit.setDoctors.execute(MR, '2026-10-06', ['d9'])).rejects.toThrow();
  });

  it('offers the doctors at the place a day ends back home from, not the home place (2026-12-04)', async () => {
    kit.doctors.set(MR, [
      { id: 'gtk-doc', routeId: ROUTE, placeId: 'gtk' },
      { id: 'slg-doc', routeId: ROUTE, placeId: 'slg' },
    ]);
    const body = { workingType: 'FIELD_WORK' as const, dayKind: 'NORMAL' as const, workWith: [], routeIds: [ROUTE], fromPlaceId: 'gtk', toPlaceId: 'slg', remarks: null };
    // Gangtok → Siliguri, working at Gangtok: Gangtok doctors only.
    await kit.dailyPlans.save(MR, '2026-10-06', { ...body, workAt: 'FROM' }, null);
    expect((await kit.setDoctors.execute(MR, '2026-10-06', ['gtk-doc'])).doctors).toEqual([{ doctorId: 'gtk-doc', carriedFrom: null }]);
    await expect(kit.setDoctors.execute(MR, '2026-10-06', ['slg-doc'])).rejects.toThrow(/not at the place this day works at/);
    // The same From → To without a choice works at To, as before.
    await kit.dailyPlans.save(MR, '2026-10-07', body, null);
    expect((await kit.setDoctors.execute(MR, '2026-10-07', ['slg-doc'])).doctors).toEqual([{ doctorId: 'slg-doc', carriedFrom: null }]);
    await expect(kit.setDoctors.execute(MR, '2026-10-07', ['gtk-doc'])).rejects.toThrow();
  });

  it('stops carrying at month end by default, after N days when set, and never when forever', async () => {
    await approvedDay('2026-09-29', ['d1']);
    expect(await kit.carryOver.pending(MR, '2026-10-01')).toEqual([]);
    kit.config.values.CALL_CARRY_OVER_DAYS = '5';
    expect(await kit.carryOver.pending(MR, '2026-10-03')).toEqual([{ doctorId: 'd1', carriedFrom: '2026-09-29' }]);
    expect(await kit.carryOver.pending(MR, '2026-10-05')).toEqual([]);
    kit.config.values.CALL_CARRY_OVER_FOREVER = 'true';
    expect(await kit.carryOver.pending(MR, '2026-10-20')).toEqual([{ doctorId: 'd1', carriedFrom: '2026-09-29' }]);
  });
});
