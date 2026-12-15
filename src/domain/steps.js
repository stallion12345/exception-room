// "Suggested next steps": exactly 3 short GENERAL HANDLING steps for each storage problem.
// They are shown on alert cards and in the Jira issue description, always with the label below.
//
// Content rules (checked by test-steps.mjs):
//   - handling only: move, inspect, separate, prioritise, check, agree a time with the buyer;
//   - no chemicals, no doses, no treatments, no diagnoses (the test scans for them).
// The app is decision support from human observations. It does not know what is wrong with the produce, so it
// never says. The wording below is a DRAFT for the product owner to review.
import { CATEGORIES } from './apply.js';

export const CHECKLIST_TITLE = 'Suggested next steps';
export const CHECKLIST_LABEL = 'General handling checklist, not agronomic advice. Confirm with your extension officer.';

// Keys are the storage problems in CATEGORIES (src/domain/apply.js).
export const NEXT_STEPS = Object.freeze({
  heat: Object.freeze([
    'Move the lot to shade or a ventilated area.',
    'Inspect a sample for soft or overripe produce.',
    'Separate any damaged produce.',
  ]),
  delay: Object.freeze([
    'Prioritise this lot for dispatch or sale.',
    'Check its condition when it arrives.',
    'Agree a revised delivery time with the buyer.',
  ]),
  rejection: Object.freeze([
    'Ask the buyer for the specific reason.',
    'Inspect and regrade the remaining produce.',
    'Keep rejected produce apart.',
  ]),
  moisture: Object.freeze([
    'Spread or ventilate the produce so it dries.',
    'Check for mould or soft spots.',
    'Avoid stacking wet produce.',
  ]),
  damage: Object.freeze([
    'Sort and separate damaged produce.',
    'Handle gently and avoid overfilled crates.',
    'Inspect a sample of the rest.',
  ]),
});

// Used for any problem name the app does not know (never an error, never empty).
const GENERIC_STEPS = Object.freeze([
  'Inspect a sample of the lot.',
  'Separate any damaged produce.',
  'Prioritise this lot for dispatch or sale.',
]);

// A fresh copy, so no caller can change the shared lists.
export function stepsFor(category) {
  const known = typeof category === 'string' && CATEGORIES.includes(category);
  return [...(known ? NEXT_STEPS[category] : GENERIC_STEPS)];
}
