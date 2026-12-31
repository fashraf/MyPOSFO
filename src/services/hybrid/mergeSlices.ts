/**
 * R3-01 (root cause of "documents with no entry of their own"): when two devices saved the same module at the same
 * moment, the second device threw its own change away and reloaded the server copy. A journal entry, a cash movement
 * or a customer posted on that device was simply lost.
 *
 * Now the second device merges: what it changed since its last sync (base → local) is replayed on top of what the
 * other device saved (base → server), and the result is saved again. Records with an `id` are merged one by one, so
 * two devices adding entries both keep theirs. When both changed the very same field, the other device's value wins
 * (it was saved first), except numbers both devices increased: both increases are kept, so a counter never hands out
 * a number twice from here on and a running total keeps both additions.
 */

type Json = unknown;

/** Fields that count or hold a running quantity: both devices' changes add up. Any other value is never summed. */
const COUNTER = /(sequence|seq|next|counter|count|onhand|quantity|qty|balance|stock)$/i;

const isObj = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);
const hasIds = (v: Json): v is { id: string }[] =>
  Array.isArray(v) && v.length > 0 && v.every((x) => isObj(x) && (typeof x.id === 'string' || typeof x.id === 'number'));

function mergeById(base: Json, local: { id: string }[], server: { id: string }[]): Json[] {
  const key = (x: { id: string | number }) => String(x.id);
  const b = new Map((Array.isArray(base) ? (base as { id: string }[]) : []).filter(isObj).map((x) => [key(x), x]));
  const l = new Map(local.map((x) => [key(x), x]));
  const s = new Map(server.map((x) => [key(x), x]));
  const out: Json[] = [];
  const seen = new Set<string>();
  /* Server order first (it was saved first), then what only this device added, in this device's order. */
  for (const x of [...server, ...local]) {
    const id = key(x);
    if (seen.has(id)) continue;
    seen.add(id);
    const inB = b.has(id), inL = l.has(id), inS = s.has(id);
    if (inL && inS) out.push(merge(b.get(id), l.get(id), s.get(id)));
    else if (inS && !inL) {
      /* This device deleted it: keep it deleted unless the other device changed it meanwhile. */
      if (inB && same(b.get(id), s.get(id))) continue;
      out.push(s.get(id));
    } else if (inL && !inS) {
      /* The other device deleted it: keep it deleted unless this device changed it. A record new on this device is kept. */
      if (inB && same(b.get(id), l.get(id))) continue;
      out.push(l.get(id));
    }
  }
  return out;
}

/** Three-way merge of one module: `base` is what this device last synced, `local` what it holds now, `server` the newer copy. */
export function merge(base: Json, local: Json, server: Json, key = ''): Json {
  if (same(local, base)) return server;
  /* Numbers both devices increased (counters, running totals): keep both increases — checked before "same value",
     because two devices taking the same next number is exactly the case that must not collapse into one. */
  if (typeof local === 'number' && typeof server === 'number' && typeof base === 'number' && COUNTER.test(key) && local !== base && server !== base) {
    return local + server - base;
  }
  if (same(server, base) || same(server, local)) return local;
  if (isObj(local) && isObj(server)) {
    const b = isObj(base) ? base : {};
    const out: Record<string, Json> = {};
    for (const k of new Set([...Object.keys(server), ...Object.keys(local)])) {
      if (!(k in local)) { if (!(k in b) || !same(b[k], server[k])) out[k] = server[k]; continue; }
      if (!(k in server)) { if (!(k in b) || !same(b[k], local[k])) out[k] = local[k]; continue; }
      out[k] = merge(b[k], local[k], server[k], k);
    }
    return out;
  }
  if ((hasIds(local) || hasIds(server)) && Array.isArray(local) && Array.isArray(server)) {
    const ok = (a: unknown[]) => a.every((x) => isObj(x) && x.id != null);
    if (ok(local) && ok(server)) return mergeById(base, local as { id: string }[], server as { id: string }[]);
  }
  /* Both changed the same value: the copy saved first wins. */
  return server;
}

/** Merge one module; the ledger also gets fresh references for entries both devices numbered the same (JE-1018 twice). */
export function mergeSlice(name: string, base: Json, local: Json, server: Json): Json {
  const merged = merge(base, local, server);
  if (name !== 'ledger' || !isObj(merged) || !isObj(server) || !Array.isArray(merged.entries) || !Array.isArray(server.entries)) return merged;
  const serverIds = new Set((server.entries as { id: string }[]).map((e) => e.id));
  const taken = new Set((server.entries as { reference?: string }[]).map((e) => e.reference));
  const num = (r?: string) => Number(/^JE-(\d+)$/.exec(r ?? '')?.[1] ?? 0);
  let top = Math.max(1000, ...(merged.entries as { reference?: string }[]).map((e) => num(e.reference)));
  const entries = (merged.entries as { id: string; reference?: string }[]).map((e) =>
    !serverIds.has(e.id) && taken.has(e.reference) ? { ...e, reference: `JE-${++top}` } : e);
  return { ...merged, entries, sequence: top };
}
