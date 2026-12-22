import { createHash } from 'node:crypto';
import { decodeEngineeringIntentCorrection } from './engineering-intent.js';

/** Exact canonical saved-interpretation reference. Null denotes automatic interpretation;
 * neither a reference nor a developer correction grants execution or accepts evidence.
 */
export function taskIntentCorrectionReference(correction: unknown): string | null {
  return correction === undefined || correction === null ? null :
    createHash('sha256').update(JSON.stringify(decodeEngineeringIntentCorrection(correction))).digest('hex');
}
