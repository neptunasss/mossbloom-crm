'use strict';

// What a document says about itself, found by plain text rules. Nothing in a
// document is ever treated as an instruction.
const fold = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

async function pdfText(buffer) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(pdf, { mergePages: true });
  return text;
}

// 1 234,56 · 1.234,56 · 1,234.56 · 12.99; never part of a longer number or date
const MONEY = /(?<![\d.,])(\d{1,3}(?:[ \u00a0.,]\d{3})+|\d+)[.,](\d{2})(?![\d]|[.,]\d)/g;

function amounts(text) {
  const found = new Set();
  for (const [, whole, cents] of text.matchAll(MONEY)) {
    const value = Number(whole.replace(/\D/g, '')) * 100 + Number(cents);
    if (value > 0 && value < 1e10) found.add(value);
  }
  return [...found];
}

function read(text) {
  const folded = fold(text);
  const number = text.match(/(?:serija\s+[A-Z]{1,6}\s*(?:nr\.?|numeris)|s[aą]skait[a-ząčęėįšųūž ]{0,30}(?:nr\.?|numeris)|invoice\s*(?:no\.?|number|#)|\bnr\.)\s*[:#]?\s*([A-Z]{0,8}[ -]?\d[\w\/-]{1,30})/i)?.[1]?.trim() || '';
  return {
    amounts: amounts(text),
    number,
    proforma: /isankstin|pro ?forma/.test(folded),
    invoice: /saskaita|faktura|invoice|receipt|kvitas|credit note|kreditin/.test(folded),
  };
}

module.exports = { pdfText, amounts, read, fold };
