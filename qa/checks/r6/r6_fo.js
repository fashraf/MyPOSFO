/* Round 6 (HR + sector operations, 2 Jan 2027): front-end acceptance checks on the demo build.
   Each key is one sanity ID; every value says what was seen, so the report can show the evidence. */
async () => {
  const out = {};
  const F = await import('/src/types/finance.ts');
  const Pay = await import('/src/services/payrollService.ts');
  const Ind = await import('/src/features/help/industries.tsx');
  const Menu = await import('/src/config/menuByType.ts');
  const Sales = await import('/src/types/sales.ts');
  const Inv = await import('/src/services/inventoryService.ts');
  const L = await import('/src/services/ledgerReconcile.ts');
  const C = Pay.commissionService;
  const safe = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = { error: String(e && e.message || e) }; } };

  /* R6-MAJ-01: fixed SAR 5 per item × 2 = 10; after the server renumbers the sale, a return still takes it back. */
  await safe('commission', async () => {
    const wasOn = C.settings().enabled;
    await C.setEnabled(true, 'QA');
    const rule = await C.saveRule({ userIds: ['qa-r6'], basis: 'fixed', value: 500, itemIds: ['qa-r6-item'], status: 'active' });
    const fixed2 = F.commissionForH(rule, 5000, 2);
    await C.recordForSale({ saleId: 'qa-local-1', invoiceNumber: 'T1', userId: 'qa-r6', lines: [{ itemId: 'qa-r6-item', nameAr: 'x', nameEn: 'x', grossH: 5000, units: 2 }] });
    C.relabelSale('qa-local-1', '9001', '9001');
    C.reverseForSale({ saleId: '9001', reason: 'return', share: () => 1 });
    const mine = (await C.list('qa-r6')).filter((e) => e.saleId === '9001');
    /* R6-MAJ-02: switched off → nothing earned; a rule with history is deactivated, an unused one deleted. */
    await C.setEnabled(false, 'QA');
    const off = await C.recordForSale({ saleId: 'qa-off', invoiceNumber: 'T2', userId: 'qa-r6', lines: [{ itemId: 'qa-r6-item', nameAr: 'x', nameEn: 'x', grossH: 5000, units: 1 }] });
    const used = await C.removeRule(rule.id);
    const spare = await C.saveRule({ userIds: ['qa-r6'], basis: 'fixed', value: 100, itemIds: ['qa-none'], status: 'active' });
    const unused = await C.removeRule(spare.id);
    await C.setEnabled(wasOn, 'QA');
    return { fixed2, earned: mine.filter((e) => e.amountH > 0).map((e) => e.amountH), net: mine.reduce((n, e) => n + e.amountH, 0), offEntries: off.length, used, unused };
  });

  /* R6-MAJ-03: what Ayn saved as free text becomes the canonical type; a barber still requires "Served by". */
  await safe('types', async () => ({
    barberShop: Ind.canonicalBusinessType('Barber shop'), arSalon: Ind.canonicalBusinessType('صالون نسائي'), dry: Ind.canonicalBusinessType('Dry cleaning'),
    unknown: Ind.canonicalBusinessType('Space travel'), servedBy: Menu.checkoutDefaults('Barber shop').servedBy, laundryCustomer: Menu.checkoutDefaults('Laundry & ironing').customer,
  }));

  /* R6-MAJ-05: payroll with no saved pay uses 0 (never a placeholder) and flags it; a draft survives a reload of the module. */
  await safe('payroll', async () => {
    const P = Pay.payrollService;
    const lines = await P.draft({ period: '2099-01', staff: [{ userId: 'qa-np', nameAr: 'x', nameEn: 'x', baseSalaryH: 0, noProfile: true }] });
    await P.saveDraft('2099-01', lines, 'QA');
    const back = P.savedDraft('2099-01');
    await P.discardDraft('2099-01');
    return { base: lines[0] && lines[0].baseSalaryH, noProfile: lines[0] && lines[0].noProfile, kept: Boolean(back && back.lines.length === 1) };
  });

  /* R6-MAJ-08: no VAT on a supplier receipt when the vendor has no VAT number (unless chosen). */
  await safe('vat', async () => ({ noTrn: Inv.purchaseVatRate(undefined, ''), withTrn: Inv.purchaseVatRate(undefined, '300000000000003'), forcedNone: Inv.purchaseVatRate('none', '300000000000003') }));

  /* R6-MAJ-09: kg quantities keep their decimals; whole units stay whole; 0 never sneaks in. */
  await safe('qty', async () => ({ half: Sales.normaliseQuantity(0.5, 'kg'), oneHalf: Sales.normaliseQuantity(1.5, 'kg'), piece: Sales.normaliseQuantity(1.5, undefined), zero: Sales.normaliseQuantity(0, 'kg'),
    gross: Sales.lineGrossH({ unitPriceH: 1999, quantity: 0.5, discountH: 0 }) }));

  /* R6-MAJ-10: no invented person in posted records (the source no longer names one). */
  await safe('actor', async () => {
    const files = ['/src/pages/InventoryPage.tsx', '/src/pages/VendorsPage.tsx', '/src/pages/CustomersPage.tsx', '/src/pages/inventory/RestockPage.tsx'];
    const hits = [];
    for (const f of files) { const t = await (await fetch(f)).text(); if (t.includes('Ahmed Ali')) hits.push(f); }
    return { hits };
  });

  /* R6-MAJ-11: an entry the till posted under its own id (server numbers equal the till's on a new business) still
     matches its sale — not 16 false "unmatched" documents — and a truly unknown entry is still reported. */
  await safe('recon', async () => {
    const t = '2027-01-01T20:00:00.000Z';
    const sale = (id, total) => ({ id, invoiceNumber: id, status: 'completed', soldAt: t, subtotalH: total, taxH: 0, totalH: total, payments: [{ method: 'cash', amountH: total }], lines: [] });
    const entry = (ref, sid, total) => ({ id: 'e' + ref, reference: 'JE-' + ref, kind: 'sale', sourceReference: ref, sourceId: sid, description: 'Sale ' + ref, postedAt: t, createdAt: t, updatedAt: t,
      lines: [{ accountCode: '1000', debitH: total, creditH: 0 }, { accountCode: '4100', debitH: 0, creditH: total }], reversesEntryId: null, reversedByEntryId: null, actor: 'QA', branchId: null });
    const s = { sales: [sale('6', 2500), sale('7', 1000)], notes: [], entries: [entry('6', 'sal_local_6', 2500), entry('7', '7', 1000), entry('99', 'sal_ghost', 777)] };
    const plan = L.planFrom(s);
    return { missingDocs: plan.filter((p) => p.kind === 'missing' && !p.entryId).map((p) => p.document), relinks: plan.filter((p) => p.kind === 'relink').map((p) => p.document),
      strays: plan.filter((p) => p.kind === 'missing' && p.entryId).map((p) => p.document) };
  });
  return out;
}
