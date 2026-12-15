// Runs every domain test in order. Each test file runs when imported and throws on failure.
const FILES = ['./test-detector.mjs', './test-reconcile.mjs', './test-provenance.mjs', './test-apply.mjs', './test-hostile.mjs', './test-dashboard.mjs', './test-jira.mjs', './test-evaluate.mjs', './test-plots.mjs', './test-wording.mjs', './test-review.mjs',
  './test-amplifies.mjs', './test-steps.mjs', './test-text.mjs', './test-copy.mjs', './test-limits.mjs'];

let passed = 0;
for (const f of FILES) {
  try {
    await import(f);
    passed += 1;
  } catch (err) {
    console.error(`\nFAILED: ${f}\n`, err);
    console.log(`${passed}/${FILES.length} test files passed. FAILED at ${f}`);
    process.exit(1);
  }
}
console.log(`\n${passed}/${FILES.length} test files passed.`);
