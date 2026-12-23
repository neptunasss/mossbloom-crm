'use strict';

// Pairs spreadsheet rows with stored records without relying on row numbers.
// Each pass is stricter than the next; every row and record is used at most once,
// so identical rows stay as separate records and re-syncing changes nothing.
function matchRows(rows, records, passes) {
  const pairs = [];
  const freeRows = new Set(rows);
  const freeRecords = new Set(records);
  for (const pass of passes) {
    for (const row of [...freeRows]) {
      let best = null;
      let bestScore = Infinity;
      for (const rec of freeRecords) {
        const score = pass(row, rec);
        if (score !== false && Number(score) < bestScore) { best = rec; bestScore = Number(score); }
      }
      if (best) {
        pairs.push([row, best]);
        freeRows.delete(row);
        freeRecords.delete(best);
      }
    }
  }
  return { pairs, newRows: [...freeRows], orphans: [...freeRecords] };
}

module.exports = { matchRows };
