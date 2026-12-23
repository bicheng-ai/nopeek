// Who could open what in the recorded testnet run. record.json has the payments; what is written by hand here is only what
// each role was able to decrypt, and test/roles.test.ts checks every line of it against the evidence file.
import record from '../record.json' with { type: 'json' };

export const ROLES = ['outsider', 'vendor', 'auditor', 'owner'] as const;
export type Role = (typeof ROLES)[number];
export type Payment = (typeof record.payments)[number];
export type State =
  | 'once' // owner: paid at once
  | 'held' // owner: held, then paid
  | 'over' // owner: over a limit, 0 moved
  | 'vetoed' // public, so everyone is told
  | 'shared' // auditor: the owner shared it
  | 'unshared' // auditor: never shared, and never tried
  | 'refused' // tried, and the access list said no
  | 'came' // vendor: arrived at once
  | 'later' // vendor: arrived at release
  | 'nothing' // vendor: got 0
  | 'unrecorded' // vendor: it may read this one, but the run has no line for it
  | 'untried'; // outsider: not tried in this run

const TRIED_BY_AUDITOR = [5]; // refusals[10]
const NOT_RECORDED_FOR_VENDOR = [10]; // only its release was checked (0), not what arrived at once
const TRIED_BY_OUTSIDER = 9; // the first nine, refusals[19] to [36]

/** What this role is shown of a payment. No amount means it stays encrypted for this role. */
export function sight(role: Role, p: Payment): { amount: bigint | null; state: State } {
  const accepted = BigInt(p.accepted);
  const vetoed = p.outcome === 'vetoed';
  switch (role) {
    case 'owner':
      return {
        amount: accepted,
        state: vetoed ? 'vetoed' : p.outcome === 'instant' ? 'once' : p.outcome === 'released' ? 'held' : 'over',
      };
    case 'auditor':
      if (record.auditor.payments.includes(p.index)) return { amount: accepted, state: 'shared' };
      return { amount: null, state: vetoed ? 'vetoed' : TRIED_BY_AUDITOR.includes(p.index) ? 'refused' : 'unshared' };
    case 'vendor':
      if (NOT_RECORDED_FOR_VENDOR.includes(p.index)) return { amount: null, state: 'unrecorded' };
      if (vetoed) return { amount: 0n, state: 'vetoed' };
      return { amount: accepted, state: !accepted ? 'nothing' : p.outcome === 'instant' ? 'came' : 'later' };
    case 'outsider':
      return { amount: null, state: vetoed ? 'vetoed' : p.index < TRIED_BY_OUTSIDER ? 'refused' : 'untried' };
  }
}

/** The totals each role could open, and after which payment: the auditor's are the snapshot the owner shared. */
export const BUDGET: Record<Role, { left: bigint; spent: bigint; after: number } | null> = {
  owner: { after: 12, left: 181473325n, spent: 118650132n }, // checks[74], [75]
  auditor: { after: 9, left: 245473422n, spent: 54650035n }, // checks[70], [71]
  vendor: null, // refusals[4]
  outsider: null, // refusals[13], [14]
};
export const share = (left: bigint) => Number(left) / Number(record.funded.amount);

/** cUSDC units as people write them: two decimals, cut. */
export const digits = (units: bigint) =>
  units ? `${units / 1_000_000n}.${String((units % 1_000_000n) / 10_000n).padStart(2, '0')}` : '0';
