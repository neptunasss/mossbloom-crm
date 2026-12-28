// The one pricing formula, used by the server (require) and the browser. All money is without VAT.
(function (api) {
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.PricingMath = api;
})((() => {
  const MOSS = { kupstines: 'Kupstinės samanos', misrios: 'Mišrios samanos', plokscios: 'Plokščios samanos', elnines: 'Elninės samanos' };
  const RATES = { frame_per_m: 'Rėmas, € už perimetro metrą', backing_per_m2: 'Pagrindas, € už m²', labour_per_hour: 'Darbas, € už valandą', other_per_piece: 'Kitos išlaidos, € vienetui' };
  const SCENARIOS = [40, 50, 60, 70];

  const num = v => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : 0; };
  const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const priceAt = (cost, margin) => (margin < 100 ? round2(cost / (1 - margin / 100)) : null);

  function dimensions(spec) {
    if (spec.shape === 'round') {
      const r = num(spec.radius) || num(spec.diameter) / 2;
      return { area: Math.PI * (r / 100) ** 2, perimeter: 2 * Math.PI * r / 100 };
    }
    if (spec.shape === 'rect') {
      const w = num(spec.width) / 100, h = num(spec.height) / 100;
      return { area: w * h, perimeter: w && h ? 2 * (w + h) : 0 };
    }
    // a free shape is given by its area; its edge length cannot be worked out from that
    return { area: num(spec.area), perimeter: num(spec.perimeter) };
  }

  /**
   * settings.materials and settings.rates hold { price, verified }.
   * A needed price that is not set is reported in `missing`, never guessed.
   */
  function calculate(spec, settings) {
    const { area, perimeter } = dimensions(spec);
    const lines = [];
    const missing = [];
    const add = (label, amount, rate) => {
      if (!amount) return;
      if (!rate || !num(rate.price)) missing.push(label);
      else lines.push({ label, amount: round2(amount * num(rate.price)), verified: !!rate.verified });
    };
    const moss = (spec.moss || []).filter(m => num(m.pct));
    const coverage = moss.reduce((n, m) => n + num(m.pct), 0);
    for (const m of moss) add(MOSS[m.type] || m.type, area * num(m.pct) / 100, settings.materials?.[m.type]);
    const rates = settings.rates || {};
    if (num(spec.frame_cost)) lines.push({ label: 'Rėmas (įvesta ranka)', amount: round2(num(spec.frame_cost)), verified: false });
    else add('Rėmas', perimeter, rates.frame_per_m);
    // the backing is part of the price only once it has one; the frame is always needed
    if (num(rates.backing_per_m2?.price)) add('Pagrindas', area, rates.backing_per_m2);
    add('Darbas', num(spec.labour_hours), rates.labour_per_hour);
    if (num(rates.other_per_piece?.price)) add('Kitos išlaidos', 1, rates.other_per_piece);
    if (num(spec.extra_cost)) lines.push({ label: 'Papildoma', amount: round2(num(spec.extra_cost)), verified: false });

    const errors = [];
    if (!area) errors.push('Įveskite matmenis');
    if (!coverage) errors.push('Nurodykite samanų padengimą');
    if (coverage > 100) errors.push('Samanų padengimas viršija 100 %');

    const quantity = Math.max(1, Math.round(num(spec.quantity)) || 1);
    const cost = round2(lines.reduce((n, l) => n + l.amount, 0));
    const complete = !errors.length && !missing.length;
    let price = null;
    if (spec.price_mode === 'manual') price = num(spec.price) || null;
    else if (complete && spec.price_mode === 'markup') price = round2(cost * (1 + num(spec.markup) / 100));
    else if (complete) price = priceAt(cost, num(spec.margin) || num(settings.target_margin) || 60);

    const vatRate = settings.vat_rate ?? 21;
    const net = price == null ? null : round2(price * quantity);
    return {
      area: Math.round(area * 10000) / 10000, perimeter: round2(perimeter), coverage, quantity, lines, missing, errors,
      cost, estimated: lines.some(l => !l.verified), price,
      margin: price && complete ? Math.round((price - cost) / price * 1000) / 10 : null,
      profit: price != null && complete ? round2((price - cost) * quantity) : null,
      net, vat: net == null ? null : round2(net * vatRate / 100), gross: net == null ? null : round2(net * (1 + vatRate / 100)),
      scenarios: complete ? SCENARIOS.map(m => ({ margin: m, price: priceAt(cost, m), gross: round2(priceAt(cost, m) * (1 + vatRate / 100)) })) : [],
    };
  }

  return { calculate, MOSS, RATES, SCENARIOS };
})());
