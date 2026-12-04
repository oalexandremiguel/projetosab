// Are&Be · Plataforma interna — Recebimentos de clientes a partir dos SAF-T guardados na Contabilidade mensal.
// Os SAF-T (Moloni, Centralgest, Moloni ON) trazem os recibos (<Payments>) com as faturas que cada um liquida.
//   POST { action: 'scan' }             → recibos encontrados e faturas liquidadas (só leitura)
//   POST { action: 'apply' }            → marca como recebidas as vendas do Financeiro e os recebimentos dos projetos dessas faturas
// Só administradores (sessão) ou chamadas internas (chave em app_secrets). Não apaga nada.
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

async function isAllowed(req: Request, body: any) {
  if (body?.key) {
    const { data } = await admin.from("app_secrets").select("value").eq("name", "moloni_internal_key").maybeSingle();
    return !!data?.value && data.value === body.key;
  }
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return false;
  const { data: u } = await admin.auth.getUser(jwt);
  if (!u?.user) return false;
  const { data: p } = await admin.from("profiles").select("role,status").eq("id", u.user.id).maybeSingle();
  return p?.role === "admin" && p?.status === "ativo";
}

// "FT 26A/3", "26 AB/10", "FT A2026/12" → "26A/3", "26AB/10", "A2026/12"
export const invKey = (v: string) => String(v || "").toUpperCase().replace(/^(FT|FR|FS|NC|ND|RG|RC)\s+/, "").replace(/\s+/g, "");

async function scan() {
  const { data: docs } = await admin.from("accounting_docs").select("month,name,path,meta").eq("kind", "saft");
  const g = (b: string, k: string) => (b.match(new RegExp(`<(?:\\w+:)?${k}>([^<]*)<`)) || [])[1] || "";
  const paid = new Map<string, { date: string; receipt: string; amount: number; file: string }>();
  const files: any[] = [];
  for (const d of docs || []) {
    const dl = await admin.storage.from("contabilidade").download(d.path); if (dl.error || !dl.data) continue;
    const txt = new TextDecoder("windows-1252").decode(new Uint8Array(await dl.data.arrayBuffer()));
    if (/BilheteiraOnline/i.test(g(txt, "ProductID"))) continue;
    const pays = txt.split(/<(?:\w+:)?Payment>/).slice(1);
    let n = 0;
    for (const p of pays) {
      const st = g(p, "PaymentStatus") || "N"; if (st === "A") continue;
      const date = g(p, "PaymentDate") || g(p, "TransactionDate"), ref = g(p, "PaymentRefNo");
      for (const l of p.split(/<(?:\w+:)?Line>/).slice(1)) {
        const on = g(l, "OriginatingON"); if (!on) continue;
        const amt = Number(g(l, "CreditAmount")) || Number(g(l, "DebitAmount")) || 0;
        const k = invKey(on), prev = paid.get(k);
        paid.set(k, { date: prev && prev.date > date ? prev.date : date, receipt: ref, amount: (prev?.amount || 0) + amt, file: d.name }); n++;
      }
    }
    files.push({ month: d.month, file: d.name, receipts: pays.length, lines: n });
  }
  return { paid, files };
}

async function apply() {
  const { paid, files } = await scan();
  const { data: sales } = await admin.from("fin_entries").select("id,invoice_number,paid,total,notes").eq("kind", "venda");
  const marked: any[] = [];
  for (const e of sales || []) {
    if (e.paid || !e.invoice_number) continue;
    const p = paid.get(invKey(e.invoice_number)); if (!p) continue;
    const { error } = await admin.from("fin_entries").update({ paid: true, due_date: null, notes: `${e.notes ? e.notes + " · " : ""}Recebido a ${p.date} (${p.receipt})` }).eq("id", e.id);
    if (!error) marked.push({ no: e.invoice_number, date: p.date, receipt: p.receipt });
  }
  const { data: cps } = await admin.from("client_payments").select("id,invoice_number,status").eq("status", "faturado");
  const cpMarked: any[] = [];
  for (const c of cps || []) {
    const p = c.invoice_number ? paid.get(invKey(c.invoice_number)) : null; if (!p) continue;
    const { error } = await admin.from("client_payments").update({ status: "recebido", received_at: p.date }).eq("id", c.id);
    if (!error) cpMarked.push({ no: c.invoice_number, date: p.date });
  }
  return { files, receipts_found: paid.size, sales_marked: marked, project_payments_marked: cpMarked };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {}; try { body = await req.json(); } catch { /* */ }
  if (!(await isAllowed(req, body))) return json({ error: "Sem permissão." }, 403);
  try {
    if (body.action === "scan") { const r = await scan(); return json({ ok: true, files: r.files, paid: Object.fromEntries(r.paid) }); }
    if (body.action === "apply") return json({ ok: true, ...(await apply()) });
    return json({ error: "Ação desconhecida." }, 400);
  } catch (e) { return json({ error: (e as Error).message }, 500); }
});
