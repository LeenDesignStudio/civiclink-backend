import type { Db } from '../../db/prisma.js';

export interface SeatInput {
  officeId: string;
  officialId: string;
  status: 'ELECTED' | 'APPOINTED' | 'ACTING';
  termStart: Date | null;
  termEnd: Date | null;
}

function dateOnly(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

function sameDay(left: Date | null, right: Date | null): boolean {
  if (!left || !right) return left === right;
  return left.toISOString().slice(0, 10) === right.toISOString().slice(0, 10);
}

/**
 * Puts a person in a seat without breaking the seat's history.
 *
 * - A term that starts in the future does not replace the incumbent: it is stored as an incoming
 *   (not current) term, and the incumbent's term is given that start as its end (outgoing).
 * - A term that has begun (or has no start on record) becomes current; the previous holder's term
 *   ends, and an incoming term for this person is promoted rather than duplicated.
 * - One person is one record: when they take a new seat, their current term in any other seat ends.
 *   Their record moves, it is not copied.
 *
 * Run it inside a transaction. Returns whether anything changed.
 */
export async function seatOfficial(db: Db, input: SeatInput, now: Date): Promise<boolean> {
  const { officeId, officialId, status, termStart, termEnd } = input;
  const today = dateOnly(now);
  const current = await db.officeTerm.findFirst({ where: { officeId, isCurrent: true } });
  const future = termStart !== null && termStart.getTime() > now.getTime();

  if (current && current.officialId === officialId) {
    const laterTerm =
      future &&
      termStart !== null &&
      (current.termStart === null || termStart.getTime() > current.termStart.getTime()) &&
      !sameDay(current.termStart, termStart);
    if (laterTerm) {
      // Re-elected incumbent: keep the current term and store the next one as waiting.
      const incoming = await db.officeTerm.findFirst({
        where: { officeId, officialId, isCurrent: false, termStart },
      });
      let changed = false;
      if (!incoming) {
        await db.officeTerm.create({
          data: { officeId, officialId, status, isCurrent: false, termStart, termEnd },
        });
        changed = true;
      } else if (!sameDay(incoming.termEnd, termEnd) || incoming.status !== status) {
        await db.officeTerm.update({ where: { id: incoming.id }, data: { status, termEnd } });
        changed = true;
      }
      if (!current.termEnd || current.termEnd.getTime() > termStart.getTime()) {
        await db.officeTerm.update({ where: { id: current.id }, data: { termEnd: termStart } });
        changed = true;
      }
      return changed;
    }
    const sameStart = termStart === null || sameDay(current.termStart, termStart);
    const sameEnd = termEnd === null || sameDay(current.termEnd, termEnd);
    if (sameStart && sameEnd && current.status === status) return false;
    await db.officeTerm.update({
      where: { id: current.id },
      data: {
        status,
        ...(termStart ? { termStart } : {}),
        ...(termEnd ? { termEnd } : {}),
      },
    });
    return true;
  }

  if (future && current) {
    // Official-elect: keep the incumbent until the new term legally begins.
    const incoming = await db.officeTerm.findFirst({
      where: { officeId, officialId, isCurrent: false, termStart },
    });
    let changed = false;
    if (!incoming) {
      await db.officeTerm.create({
        data: { officeId, officialId, status, isCurrent: false, termStart, termEnd },
      });
      changed = true;
    } else if (!sameDay(incoming.termEnd, termEnd) || incoming.status !== status) {
      await db.officeTerm.update({ where: { id: incoming.id }, data: { status, termEnd } });
      changed = true;
    }
    if (!current.termEnd || current.termEnd.getTime() > termStart.getTime()) {
      await db.officeTerm.update({ where: { id: current.id }, data: { termEnd: termStart } });
      changed = true;
    }
    return changed;
  }

  // The new term has begun (or its start is unknown): it becomes current.
  const endOfPrevious = termStart && !future ? termStart : today;
  if (current) {
    await db.officeTerm.update({
      where: { id: current.id },
      data: { isCurrent: false, termEnd: current.termEnd && current.termEnd <= endOfPrevious ? current.termEnd : endOfPrevious },
    });
  }
  if (!future) {
    await db.officeTerm.updateMany({
      where: { officialId, isCurrent: true, officeId: { not: officeId } },
      data: { isCurrent: false, termEnd: endOfPrevious },
    });
  }
  // An incoming term stored earlier for this start date is the same term: promote it.
  const waiting = termStart
    ? await db.officeTerm.findFirst({ where: { officeId, officialId, isCurrent: false, termStart } })
    : null;
  if (waiting) {
    await db.officeTerm.update({
      where: { id: waiting.id },
      data: { isCurrent: true, status, ...(termEnd ? { termEnd } : {}) },
    });
  } else {
    await db.officeTerm.create({
      data: { officeId, officialId, status, isCurrent: true, termStart, termEnd },
    });
  }
  return true;
}

/** Whether `next` was stored as the successor of `current`: current ends the day next begins. */
export function isSuccessor(
  current: { termStart: Date | null; termEnd: Date | null },
  next: { termStart: Date | null },
): boolean {
  if (!next.termStart || !current.termEnd || !sameDay(current.termEnd, next.termStart)) return false;
  return !current.termStart || next.termStart.getTime() > current.termStart.getTime();
}

/**
 * Makes current every incoming term whose start has passed, ending the incumbent's term.
 */
export async function promoteDueTerms(db: Db, now: Date): Promise<number> {
  const due = await db.officeTerm.findMany({
    where: {
      isCurrent: false,
      termStart: { lte: now, gt: new Date(now.getTime() - 400 * 24 * 60 * 60 * 1000) },
      OR: [{ termEnd: null }, { termEnd: { gt: now } }],
      office: { status: 'ACTIVE' },
      official: { status: 'ACTIVE' },
    },
    select: { officeId: true, officialId: true, status: true, termStart: true, termEnd: true },
  });
  let promoted = 0;
  for (const term of due) {
    const current = await db.officeTerm.findFirst({ where: { officeId: term.officeId, isCurrent: true } });
    if (!current || current.officialId === term.officialId) continue;
    // Only a successor stored by seatOfficial: the incumbent's term was given the successor's start
    // as its end. Other non-current terms (history, seats renumbered by a source) are left alone.
    if (!isSuccessor(current, term)) continue;
    if (await seatOfficial(db, { ...term, status: term.status }, now)) promoted += 1;
  }
  return promoted;
}
