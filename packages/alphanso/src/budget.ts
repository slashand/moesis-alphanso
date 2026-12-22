import type { BudgetLane, Ledger, Reservation } from './protocol.js';

/** Money is serialized as exact unsigned integer microdollars; simulation only. */
export function quantity(value: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,29})$/.test(value))
    throw new Error('Invalid exact accounting quantity');
  return BigInt(value);
}
const active = (reservation: Reservation) => ['reserved', 'dispatched', 'unknown'].includes(reservation.state);
export function headroom(ledger: Ledger): bigint {
  return quantity(ledger.limit) - quantity(ledger.settled) - Object.values(ledger.reservations)
    .filter(active).reduce((total, reservation) => total + quantity(reservation.maximum), 0n);
}

export function reserve(ledger: Ledger, id: string, taskId: string, lane: BudgetLane, maximum: string): void {
  if (ledger.reservations[id])
    throw new Error('Reservation identity already used');
  const amount = quantity(maximum);
  const verification = quantity(ledger.verificationReserve);
  const repair = quantity(ledger.repairReserve);
  const available = headroom(ledger) - (lane === 'verification' ? 0n : verification) - (lane === 'repair' ? 0n : repair);
  if (amount > available)
    throw new Error('Budget or protected completion reserve exhausted');
  const protection = lane === 'verification' ? verification : lane === 'repair' ? repair : 0n;
  const allocated = amount < protection ? amount : protection;
  if (lane === 'verification')
    ledger.verificationReserve = String(verification - allocated);
  if (lane === 'repair')
    ledger.repairReserve = String(repair - allocated);
  ledger.reservations[id] = { id, taskId, lane, maximum, protectedAllocation: String(allocated), state: 'reserved' };
}

export function reservation(ledger: Ledger, id: string): Reservation {
  const result = ledger.reservations[id];
  if (!result)
    throw new Error('Unknown reservation');
  return result;
}

function restore(ledger: Ledger, entry: Reservation, unused: bigint) {
  const allocated = quantity(entry.protectedAllocation);
  const returned = unused < allocated ? unused : allocated;
  if (entry.lane === 'verification')
    ledger.verificationReserve = String(quantity(ledger.verificationReserve) + returned);
  if (entry.lane === 'repair')
    ledger.repairReserve = String(quantity(ledger.repairReserve) + returned);
}

export function settle(ledger: Ledger, id: string, actual: string): void {
  const entry = reservation(ledger, id);
  const amount = quantity(actual);
  if (entry.state === 'settled' && entry.actual === actual)
    return;
  if (!['dispatched', 'unknown'].includes(entry.state))
    throw new Error('Only dispatched liability can settle');
  if (amount > quantity(entry.maximum))
    throw new Error('Settlement exceeds enforceable maximum; preserve liability for reconciliation');
  restore(ledger, entry, quantity(entry.maximum) - amount);
  ledger.settled = String(quantity(ledger.settled) + amount);
  entry.actual = actual;
  entry.state = 'settled';
}

export function release(ledger: Ledger, id: string): void {
  const entry = reservation(ledger, id);
  if (entry.state !== 'reserved')
    throw new Error('Dispatched or unknown outcome must be reconciled before release');
  restore(ledger, entry, quantity(entry.maximum));
  entry.state = 'released';
}
