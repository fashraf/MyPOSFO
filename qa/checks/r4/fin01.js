async () => {
  const R = await import('/src/services/ledgerReconcile.ts');
  const riy = (d, t, s = 0) => new Date(Date.parse(`2026-12-${d}T${t}:00+03:00`) + s * 1000).toISOString();
  const H = (sar) => Math.round(sar * 100);
  const mk = (n, when, pays, status = 'completed') => {
    const total = pays.reduce((a, p) => a + p[1], 0); const tax = Math.round(total * 15 / 115);
    return { id: 'sal_' + n, invoiceNumber: String(n), soldAt: when, status, totalH: total, subtotalH: total - tax, taxH: tax,
      payments: pays.map(([method, amountH]) => ({ method, amountH })), lines: [], voidedAt: status === 'voided' ? when : null, updatedAt: when };
  };
  const plan = [
    [1, riy(24, '03:03'), [['card', H(25)]], '17'], [2, riy(27, '14:44'), [['card', H(25)]], '17'], [3, riy(28, '18:13'), [['cash', H(25)]], '17'],
    [4, riy(28, '21:32', 5), [['card', H(25)]], '12'], [5, riy(28, '21:32', 40), [['cash', H(25)]], '16'], [6, riy(28, '21:34'), [['card', H(5)], ['cash', H(20)]], '17'],
    [7, riy(28, '23:18'), [['cash', H(25)]], '12'], [8, riy(28, '23:19'), [['cash', H(25)]], '16'], [9, riy(28, '23:20'), [['cash', H(25)]], '17'],
    [10, riy(28, '23:21'), [['cash', H(25)]], '10'], [11, riy(28, '23:22'), [['cash', H(25)]], '11'], [12, riy(28, '23:24'), [['cash', H(25)]], '12'],
    [13, riy(29, '10:00'), [['card', H(20)]], '13'], [14, riy(29, '11:00'), [['card', H(20)]], '14'], [15, riy(29, '12:00'), [['cash', H(15)]], '15'],
    [16, riy(29, '13:00'), [['card', H(20)]], '16'], [17, riy(29, '14:00'), [['card', H(15)]], '17'],
  ];
  const sales = plan.map(([n, w, p]) => mk(n, w, p));
  sales.push(mk(18, riy(30, '22:23'), [['cash', H(40)]], 'voided'));
  const lines = (x) => { const L = []; const by = (m) => x.payments.filter((p) => p.method === m).reduce((a, p) => a + p.amountH, 0);
    if (by('cash')) L.push({ accountCode: '1000', debitH: by('cash'), creditH: 0 }); if (by('card')) L.push({ accountCode: '1150', debitH: by('card'), creditH: 0 });
    L.push({ accountCode: '4100', debitH: 0, creditH: x.subtotalH }); L.push({ accountCode: '2100', debitH: 0, creditH: x.taxH }); return L; };
  const entries = plan.map(([n, w, p, src], i) => ({ id: 'jrn_' + (1001 + i), reference: 'JE-' + (1001 + i), kind: 'sale', sourceReference: src, sourceId: null,
    postedAt: new Date(Date.parse(w) + (i % 3 === 0 ? -1000 : 1000)).toISOString(), lines: lines(sales[i]), description: 'Sale', reversesEntryId: null }));
  entries.push({ id: 'jrn_1018', reference: 'JE-1018', kind: 'sale', sourceReference: '18', sourceId: null, postedAt: sales[17].soldAt, lines: lines(sales[17]), description: 'Sale' });
  entries.push({ id: 'jrn_1019', reference: 'JE-1019', kind: 'void', sourceReference: '18', sourceId: null, postedAt: riy(30, '22:24'),
    lines: lines(sales[17]).map((l) => ({ ...l, debitH: l.creditH, creditH: l.debitH })), description: 'Cancel sale 18' });
  const state = { entries, sales, notes: [] };
  const p1 = R.planFrom(state);
  const relinks = p1.filter((i) => i.kind === 'relink').map((i) => i.entryId.replace('jrn_', 'JE-') + '→' + i.document);
  const review = p1.filter((i) => i.kind !== 'relink').map((i) => i.document + ': ' + i.detail.slice(0, 80));
  const t1 = R.revenueFrom(state);
  /* apply as the repair does: metadata only */
  const fixed = { ...state, entries: entries.map((e) => { const r = p1.find((i) => i.kind === 'relink' && i.entryId === e.id); const x = r && sales.find((y) => y.invoiceNumber === r.document); return x ? { ...e, sourceReference: x.invoiceNumber, sourceId: x.id } : e; }) };
  const p2 = R.planFrom(fixed);
  const bal = (es) => es.reduce((a, e) => a + e.lines.reduce((m, l) => m + l.debitH - l.creditH, 0), 0);
  const acct = (es, c) => es.reduce((a, e) => a + e.lines.filter((l) => l.accountCode === c).reduce((m, l) => m + l.debitH - l.creditH, 0), 0);
  /* a genuinely ambiguous pair: two cash 25 sales in the same second, entries naming neither */
  const amb = { sales: [mk(901, riy(30, '10:00'), [['cash', H(25)]]), mk(902, riy(30, '10:00'), [['cash', H(25)]])], notes: [],
    entries: [0, 1].map((k) => ({ id: 'jrn_a' + k, reference: 'JE-A' + k, kind: 'sale', sourceReference: 'T' + k, sourceId: null, postedAt: riy(30, '10:00', 1), lines: lines(mk(1, '', [['cash', H(25)]])), description: '' })) };
  const pa = R.planFrom(amb);
  return { relinks, review, totals: t1, second: p2.length, balanced: bal(entries) === 0 && bal(fixed.entries) === 0,
    accountsSame: ['1000', '1150', '4100', '2100'].every((c) => acct(entries, c) === acct(fixed.entries, c)),
    keep1012: !p1.some((i) => i.entryId === 'jrn_1012'), ambiguousHeld: pa.filter((i) => i.kind === 'relink').length === 0 && pa.length > 0, amb: pa.map((i) => i.kind + ' ' + i.document) };
}
