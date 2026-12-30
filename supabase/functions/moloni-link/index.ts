// Are&Be · Plataforma interna — liga à plataforma uma fatura emitida diretamente no Moloni ON (ticket #30).
// Só lê no Moloni: não cria, não emite e não altera documentos. O recibo continua a ser emitido pela função `moloni`
// (receipt_create), depois de a fatura estar ligada. Só administradores (sessão) ou chave interna (app_secrets).
//   POST { action: 'find', client_payment_id } → procura a fatura pelo n.º e devolve o que encontrou (não grava nada)
//   POST { action: 'link', client_payment_id } → o mesmo e grava em moloni_documents + moloni_document_links
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

async function gql(query: string, variables: Record<string, unknown> = {}) {
  const r = await fetch("https://api.molonion.pt/v1", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("MOLONI_API_KEY")}` }, body: JSON.stringify({ query, variables }) });
  const txt = await r.text();
  let b: any; try { b = JSON.parse(txt); } catch { throw new Error(`Moloni respondeu ${r.status}.`); }
  if (b.errors?.length) throw new Error("Moloni: " + b.errors.map((e: any) => e.message).join(" · "));
  return b.data;
}
async function caller(req: Request, body: any): Promise<{ ok: boolean; uid: string | null }> {
  if (body?.key) {
    const { data } = await admin.from("app_secrets").select("value").eq("name", "moloni_internal_key").maybeSingle();
    return { ok: !!data?.value && data.value === body.key, uid: null };
  }
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return { ok: false, uid: null };
  const { data: u } = await admin.auth.getUser(jwt);
  if (!u?.user) return { ok: false, uid: null };
  const { data: p } = await admin.from("profiles").select("role,status").eq("id", u.user.id).maybeSingle();
  return { ok: p?.role === "admin" && p?.status === "ativo", uid: u.user.id };
}

const r2 = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;
const money = (v: number) => v.toFixed(2).replace(".", ",") + " €";
// "26 AB/12", "26AB/12" ou "FT 26AB/12" → série 26AB, número 12
function parseNo(v: unknown) {
  const m = String(v || "").toUpperCase().replace(/\s+/g, "").replace(/^(FT|FR)(?=\d)/, "").match(/^([A-Z0-9]+)\/(\d+)$/);
  return m ? { set: m[1], number: Number(m[2]) } : null;
}
const FIELDS = "documentId number date expirationDate totalValue grossValue taxesValue status documentSetId documentSetName customerId entityName entityVat reconciledValue";

async function findInvoice(cpId: string) {
  const { data: cp } = await admin.from("client_payments").select("*").eq("id", cpId).maybeSingle();
  if (!cp) throw new Error("Recebimento não encontrado.");
  if (!["faturado", "recebido"].includes(cp.status)) throw new Error("Este recebimento ainda não tem fatura.");
  const no = parseNo(cp.invoice_number);
  if (!no) throw new Error(`O n.º de fatura "${cp.invoice_number || ""}" não é de uma série do Moloni (ex.: 26AB/12). Corrige-o no recebimento.`);
  const { data: line } = await admin.from("moloni_lines").select("business_line,document_set_id,document_set_name").eq("document_set_name", no.set).maybeSingle();
  if (!line) throw new Error(`A série ${no.set} não existe nas séries do Moloni ligadas à plataforma.`);
  const { data: cfg } = await admin.from("moloni_config").select("company_id").eq("id", 1).maybeSingle();
  if (!cfg?.company_id) throw new Error("Moloni ainda não ligado.");
  let inv: any = null;
  for (let page = 1; page <= 40 && !inv; page++) {
    const d = await gql(`query($c:Int!,$o:InvoiceOptions){ invoices(companyId:$c, options:$o){ errors { field msg } data { ${FIELDS} } } }`,
      { c: cfg.company_id, o: { filter: [{ field: "documentSetId", comparison: "eq", value: String(line.document_set_id) }], pagination: { page, qty: 50 } } });
    if (d?.invoices?.errors?.length) throw new Error("Moloni: " + d.invoices.errors.map((x: any) => x.msg || x.field).join(" · "));
    const list: any[] = d?.invoices?.data || [];
    inv = list.find((x) => Number(x.number) === no.number && Number(x.documentSetId) === Number(line.document_set_id) && Number(x.status) === 1) || null;
    if (list.length < 50) break;
  }
  if (!inv) throw new Error(`Não encontrei a fatura ${no.set}/${no.number} emitida no Moloni.`);
  const total = r2(inv.totalValue), paid = r2(inv.reconciledValue);
  if (r2(cp.total) > total + 0.01) throw new Error(`O valor não bate certo: a fatura ${no.set}/${no.number} é de ${money(total)} no Moloni e o recebimento é de ${money(r2(cp.total))}. Corrige o recebimento (valor ou IVA) antes de passar o recibo.`);
  return { cp, line, inv, total, paid, open: r2(total - paid), number: `${no.set}/${no.number}` };
}
const view = (f: any) => ({ number: f.number, client_name: f.inv.entityName, nif: f.inv.entityVat, doc_date: String(f.inv.date).slice(0, 10), total: f.total, paid: f.paid, open: f.open, settled: f.open <= 0.01 });

async function link(cpId: string, uid: string | null) {
  const f = await findInvoice(cpId), { cp, inv, line } = f;
  const { data: prj } = await admin.from("projects").select("id,client_id").eq("id", cp.project_id).single();
  let { data: doc } = await admin.from("moloni_documents").select("*").eq("moloni_document_id", inv.documentId).maybeSingle();
  if (doc && (doc.kind !== "fatura" || doc.status !== "emitido")) throw new Error("Esta fatura está anulada ou por emitir na plataforma.");
  if (!doc) {
    const r = await admin.from("moloni_documents").insert({ kind: "fatura", status: "emitido", source: "manual", moloni_document_id: inv.documentId, number: f.number,
      doc_date: String(inv.date).slice(0, 10), due_date: inv.expirationDate ? String(inv.expirationDate).slice(0, 10) : null, client_id: prj?.client_id || null, project_id: prj?.id || null,
      business_line: line.business_line, document_set_id: line.document_set_id, net: r2(inv.grossValue), vat: r2(inv.taxesValue), total: f.total, paid_amount: f.paid,
      payload: { customer_id: inv.customerId, set_name: line.document_set_name, client_name: inv.entityName, nif: inv.entityVat }, issued_at: inv.date, created_by: uid }).select("*").single();
    if (r.error) throw new Error(r.error.message);
    doc = r.data;
  } else if (r2(doc.paid_amount) !== f.paid) {
    await admin.from("moloni_documents").update({ paid_amount: f.paid }).eq("id", doc.id);
  }
  const { data: lk } = await admin.from("moloni_document_links").select("id,client_payment_id,amount").eq("document_id", doc.id);
  if (!(lk || []).some((l: any) => l.client_payment_id === cp.id)) {
    const used = (lk || []).reduce((a: number, l: any) => a + Number(l.amount || 0), 0);
    if (r2(used + Number(cp.total)) > f.total + 0.01) throw new Error(`A fatura ${f.number} já está ligada a outros recebimentos que somam o valor dela.`);
    const r = await admin.from("moloni_document_links").insert({ document_id: doc.id, client_payment_id: cp.id, amount: r2(cp.total) });
    if (r.error) throw new Error(r.error.message);
  }
  // só este recebimento: n.º, datas e ligação. Se já tem recibo no Moloni e está recebido, fica como totalmente recebido.
  const up = await admin.from("client_payments").update({ moloni_invoice_id: doc.id, invoice_number: f.number, invoice_date: doc.doc_date, due_date: doc.due_date || cp.due_date,
    ...(f.open <= 0.01 && cp.status === "recebido" ? { received_amount: r2(cp.total) } : {}) }).eq("id", cp.id);
  if (up.error) throw new Error(up.error.message);
  return { ok: true, document_id: doc.id, ...view(f) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const body: any = await req.json().catch(() => ({}));
  const who = await caller(req, body);
  if (!who.ok) return json({ error: "Sem permissão." }, 403);
  try {
    if (body.action === "find") return json({ ok: true, ...view(await findInvoice(String(body.client_payment_id || ""))) });
    if (body.action === "link") return json(await link(String(body.client_payment_id || ""), who.uid));
    return json({ error: "Ação desconhecida." }, 400);
  } catch (e) { return json({ error: (e as Error).message }, 500); }
});
