// Small wording helpers shared by the domain code and the page.

// "1 report", "2 reports", "0 reports". Pass an irregular plural as the third argument ("person", "people").
// Never produces "report(s)". A count that is not a number is printed as it is, with the plural form.
export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}
