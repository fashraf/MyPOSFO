/* Round 8 (v1.19 interim review, 2 Jan 2027): service-level checks and fixtures for the UI steps.
   Demo build only (isolated browser data); nothing here reaches a real business. */
async () => {
  for (let i = 0; i < 80 && !window.__pos; i++) await new Promise((r) => setTimeout(r, 100));
  const P = window.__pos;
  const out = {};
  const safe = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = { error: String((e && e.message) || e) }; } };
  const Pay = await import('/src/services/payrollService.ts');
  /* The app's own instance (a direct import can be a second copy of the module after a hot reload). */
  const K = P.kitchenService;
  const C = Pay.commissionService;
  const tag = String(Date.now()).slice(-6);
  const me = await P.userService.current();
  const branchId = me.defaultBranchId || (me.branchIds || [])[0] || null;
  const actor = { id: 'qa', name: 'QA', permissions: P.ALL_PERMISSIONS };
  if (!(await P.restaurantSessionService.status(branchId)).open) await P.restaurantSessionService.open({ branchId, openingBalanceH: 0, idempotencyKey: crypto.randomUUID() }, actor);
  const session = (await P.restaurantSessionService.status(branchId)).session;
  const items = (await P.catalogService.posItems()).filter((i) => i.priceH > 0 && i.kind === 'product' && !i.trackInventory && !(i.modifierGroups || []).some((g) => g.required));
  const it = items[0];
  const sell = async (qty = 1, method = 'cash', customerId = null) => {
    const l = [{ id: 'l' + Math.random().toString(36).slice(2, 8), itemId: it.id, kind: it.kind, nameAr: it.nameAr, nameEn: it.nameEn, quantity: qty, unitPriceH: it.priceH, unitCostH: it.costH || 0, discountH: 0 }];
    for (const t of [it.priceH * qty, Math.round(it.priceH * qty * 1.15)]) {
      try { return await P.salesService.commit({ branchId, lines: l, payments: [{ method, amountH: t }], customerId, discountH: 0, tenderedH: method === 'cash' ? t : null, cashierName: 'QA', orderType: 'takeaway', kitchenRoute: 'collection', idempotencyKey: crypto.randomUUID() }); } catch (e) { /* other tax mode */ }
    }
    throw new Error('sale refused');
  };
  const ticketFor = (sale) => K.createFromSale({ orderNumber: sale.invoiceNumber, customerName: 'QA', totalH: sale.totalH, orderType: 'takeaway', ticketNo: sale.orderNo, startAs: 'open',
    items: sale.lines.map((l) => ({ productId: l.itemId, nameAr: l.nameAr, nameEn: l.nameEn, quantity: l.quantity, note: '' })) });
  const returnAll = (sale, qty) => P.returnsService.issue({ saleId: sale.id, lines: sale.lines.map((l) => ({ saleLineId: l.id, quantity: qty ?? l.quantity })), reason: 'changed_mind', note: '', refundMethod: 'cash', issuedBy: 'QA' });

  /* Fixture for R8-MAJ-01 (UI): a staff-only person to edit one field at a time. */
  await safe('staff', async () => {
    const u = await P.userService.create({ firstName: 'QA', lastName: 'R8 ' + tag, nameAr: 'QA R8 ' + tag, nameEn: 'QA R8 ' + tag, username: '', email: '', phone: '', address: 'Old street 1',
      employeeId: String(880000 + Number(tag.slice(-4))), roleId: '', defaultBranchId: branchId, branchIds: [branchId], status: 'active', extraPermissions: [], deniedPermissions: [],
      accessExpiresAt: null, ticketReference: null, mustChangePassword: false, loginEnabled: false, nationality: 'SA', jobTitle: 'Presser', joinedAt: null, documents: [] });
    return { id: u.id };
  });

  /* R8-MAJ-02: the dashboard's gross profit moves by exactly the waste posted (same basis as Profit and loss). */
  await safe('gross', async () => {
    const before = (await P.salesService.analytics(7, branchId)).grossProfitH;
    await P.ledgerService.post({ kind: 'stock_adjustment', sourceReference: 'QA-R8-WASTE-' + tag, sourceId: null, description: 'QA R8 waste', actor: 'QA', branchId: null,
      lines: [{ accountCode: '5100', debitH: 700, creditH: 0, memo: 'Waste' }, { accountCode: '1200', debitH: 0, creditH: 700, memo: 'Inventory' }] });
    const after = (await P.salesService.analytics(7, branchId)).grossProfitH;
    return { moved: before - after };
  });

  /* Fixture for R8-MAJ-03 (UI): a customer holding SAR 10 credit (paid 10 on a credit invoice, then it was cancelled). */
  await safe('credit', async () => {
    const cust = await P.customerService.create({ nameAr: 'عميل ' + tag, nameEn: 'QA R8 Credit ' + tag, phone: '05' + tag.padStart(8, '0'), email: '', creditLimitH: 100000, openingBalanceH: 0 });
    const sale = await sell(1, 'credit', cust.id);
    await P.customerService.recordPayment({ customerId: cust.id, amountH: 1000, method: 'cash', note: 'QA R8', receivedBy: 'QA', branchId, cashTo: 'cash_box' });
    await P.salesService.voidSale(sale.id, 'QA R8', 'QA', 'customer_changed_mind');
    return { name: cust.nameEn, balance: (await P.customerService.get(cust.id)).balanceH };
  });

  /* R8-MAJ-04: a fully returned order leaves the queue; a partial return lowers what is left; neither blocks closing. */
  await safe('tickets', async () => {
    const pendingBefore = (await P.restaurantSessionService.summary(session.id)).pendingOrders;
    const full = await sell(2); await ticketFor(full); await returnAll(full);
    const pendingFull = (await P.restaurantSessionService.summary(session.id)).pendingOrders;
    const part = await sell(2); await ticketFor(part); await returnAll(part, 1);
    const list = await K.list();
    const tf = list.find((t) => t.orderNumber === full.invoiceNumber);
    const tp = list.find((t) => t.orderNumber === part.invoiceNumber);
    const pendingAfter = (await P.restaurantSessionService.summary(session.id)).pendingOrders;
    /* Fully returned: nothing left to do (+0). Partly returned: 1 still to hand over, so it still counts (+1). */
    return { full: tf && [tf.status, tf.cancelReason], partQty: tp && tp.items.map((i) => i.quantity), fullAdded: pendingFull - pendingBefore, partAdded: pendingAfter - pendingFull };
  });

  /* R8-MAJ-05: a saved draft whose commission was reversed afterwards is flagged and cannot be paid. */
  await safe('payroll', async () => {
    const wasOn = C.settings().enabled; await C.setEnabled(true, 'QA');
    const rule = await C.saveRule({ userIds: ['qa-r8'], basis: 'fixed', value: 500, itemIds: [it.id], status: 'active' });
    const sale = await sell(1);
    await C.recordForSale({ saleId: sale.id, invoiceNumber: sale.invoiceNumber, userId: 'qa-r8', lines: [{ itemId: it.id, nameAr: 'x', nameEn: 'x', grossH: it.priceH, units: 1, userId: 'qa-r8' }] });
    const period = new Date().toISOString().slice(0, 7);
    const lines = [{ userId: 'qa-r8', nameAr: 'x', nameEn: 'QA R8', baseSalaryH: 100000, allowancesH: 0, commissionH: 500, deductionsH: 0, netPayH: 100500 }];
    const fresh = (await Pay.payrollService.staleness(period, lines)).filter((r) => r.userId === 'qa-r8').length;
    C.reverseForSale({ saleId: sale.id, reason: 'return', share: () => 1 });
    const stale = (await Pay.payrollService.staleness(period, lines)).filter((r) => r.userId === 'qa-r8');
    let refused = null;
    try { await Pay.payrollService.pay({ period: '2099-12', lines: [{ ...lines[0], commissionH: 999 }], paidOn: '2099-12-31', actor: 'QA' }); } catch (e) { refused = e.code || String(e.message); }
    await C.removeRule(rule.id); await C.setEnabled(wasOn, 'QA');
    return { freshStale: fresh, stale: stale.map((r) => [r.draftH, r.nowH]), refused };
  });

  /* R8-MAJ-06: order states never overlap (still active + fully returned + cancelled = orders); an order on account
     shows what is due at pickup. */
  await safe('states', async () => {
    const s = await P.restaurantSessionService.summary(session.id);
    const cust = await P.customerService.create({ nameAr: 'عميل ' + tag + 'b', nameEn: 'QA R8 Due ' + tag, phone: '05' + (tag + '9').padStart(8, '0'), email: '', creditLimitH: 100000, openingBalanceH: 0 });
    const sale = await sell(1, 'credit', cust.id); await ticketFor(sale);
    const tk = (await K.list()).find((t) => String(t.orderNumber) === String(sale.invoiceNumber)); if (tk) await K.setStatus(tk.id, 'ready');
    return { orders: s.orders, parts: (s.activeOrders ?? 0) + (s.fullyReturned ?? 0) + s.cancelled, dueInvoice: sale.invoiceNumber, dueH: sale.totalH };
  });

  /* Fixture for R8-MAJ-07 (UI): one invoice with two commission lines, then reversed. Invoices 1, reversals 2. */
  await safe('commission', async () => {
    const wasOn = C.settings().enabled; await C.setEnabled(true, 'QA');
    const rule = await C.saveRule({ userIds: ['qa-r8c'], basis: 'fixed', value: 300, itemIds: [it.id], status: 'active' });
    const sale = await sell(2);
    await C.recordForSale({ saleId: sale.id, invoiceNumber: sale.invoiceNumber, userId: 'qa-r8c', lines: [
      { itemId: it.id, nameAr: 'x', nameEn: 'x', grossH: it.priceH, units: 1, userId: 'qa-r8c' }, { itemId: it.id, nameAr: 'x', nameEn: 'x', grossH: it.priceH, units: 1, userId: 'qa-r8c' }] });
    C.reverseForSale({ saleId: sale.id, reason: 'return', share: () => 1 });
    await C.removeRule(rule.id); await C.setEnabled(wasOn, 'QA');
    return { userId: 'qa-r8c' };
  });
  /* R8-MAJ-08: a return stored with only its total (made by the app or the API) still has a net and VAT on screen. */
  await safe('note', async () => {
    const H = await import('/src/services/hybrid/serverCore.ts');
    const a = H.completeNote({ noteNumber: 'x', totalH: 1150 }, { totalH: 2300, taxH: 300 });
    const b = H.completeNote({ noteNumber: 'y', totalH: 1150, taxH: 150 }, null);
    const c = H.completeNote({ noteNumber: 'z', totalH: 1150, subtotalH: 1000, taxH: 150 }, null);
    return { a: [a.subtotalH, a.taxH], b: [b.subtotalH, b.taxH], c: [c.subtotalH, c.taxH] };
  });
  return out;
}
