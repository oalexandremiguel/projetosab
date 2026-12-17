// Are&Be · Plataforma interna — envio de faturas de fornecedores (link único da Are&Be)
// As faturas ficam na caixa de entrada (supplier_invoice_inbox) "por aprovar". Só depois de aprovadas na plataforma
// passam a pagamento a fornecedor e contam no Financeiro.
// GET  ?t=<token> → valida o link
// POST multipart (t, supplier_name, nif, email, iban, project, service_date, invoice_number, invoice_date,
//                 amount_net, vat_rate, withholding_rate, paid, notes, file)
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BYTES = 20 * 1024 * 1024;
const OK_TYPES = /^(image[/](jpeg|png|webp|heic|heif)|application[/]pdf)$/i;
const safeName = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "fatura";
const numPt = (v: FormDataEntryValue | null) => { const s = String(v ?? "").trim().replace(/\s/g, "").replace(/[.](?=\d{3}([.,]|$))/g, "").replace(",", "."); const n = Number(s); return Number.isFinite(n) ? n : NaN; };
const txt = (f: FormData, k: string, max: number) => String(f.get(k) || "").trim().slice(0, max);
async function sha(s: string) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 32); }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  try {
    const url = new URL(req.url);
    let token = url.searchParams.get("t") || "";
    let form: FormData | null = null;
    if (req.method === "POST") { form = await req.formData(); token = String(form.get("t") || token); }
    if (!UUID.test(token)) return json({ error: "Link inválido." }, 404);
    const { data: co } = await admin.from("company_settings").select("supplier_inbox_token,supplier_inbox_enabled").limit(1).maybeSingle();
    if (!co || !co.supplier_inbox_enabled || String(co.supplier_inbox_token) !== token) return json({ error: "Este link não está ativo. Pede um novo à Are&Be." }, 404);
    if (req.method === "GET") return json({ ok: true });

    const f = form!;
    const ipHash = await sha((req.headers.get("x-forwarded-for") || "").split(",")[0].trim() + "|faturas");
    const since = new Date(Date.now() - 3600000).toISOString();
    const { count } = await admin.from("supplier_invoice_inbox").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash).gte("created_at", since);
    if ((count || 0) >= 25) return json({ error: "Muitos envios na última hora. Tenta mais tarde." }, 429);

    const name = txt(f, "supplier_name", 160), nif = txt(f, "nif", 20).replace(/\s/g, ""), email = txt(f, "email", 160), iban = txt(f, "iban", 40);
    const project = txt(f, "project", 200), invNo = txt(f, "invoice_number", 60), invDate = txt(f, "invoice_date", 10), svcDate = txt(f, "service_date", 10);
    const net = numPt(f.get("amount_net")), vat = numPt(f.get("vat_rate")), wh = numPt(f.get("withholding_rate"));
    const paid = String(f.get("paid") || "") === "sim", notes = txt(f, "notes", 1000);
    const file = f.get("file");
    if (!name) return json({ error: "Indica o teu nome ou o da empresa." }, 400);
    if (!/^\d{9}$/.test(nif)) return json({ error: "Indica o NIF (9 dígitos)." }, 400);
    if (email && !/^[^@\s]+@[^@\s]+[.][^@\s]+$/.test(email)) return json({ error: "O email não parece válido." }, 400);
    if (!project) return json({ error: "Indica o projeto ou evento." }, 400);
    if (!invNo) return json({ error: "Indica o número da fatura." }, 400);
    if (!DATE.test(invDate)) return json({ error: "Indica a data da fatura." }, 400);
    if (!(net > 0) || net > 1e6) return json({ error: "Indica o valor sem IVA." }, 400);
    if (!(vat >= 0 && vat <= 23)) return json({ error: "Escolhe a taxa de IVA." }, 400);
    if (!(wh >= 0 && wh <= 50)) return json({ error: "Escolhe a retenção na fonte." }, 400);
    if (!(file instanceof File) || !file.size) return json({ error: "Junta o PDF ou a fotografia da fatura." }, 400);
    if (file.size > MAX_BYTES) return json({ error: "A fatura tem mais de 20 MB." }, 400);
    if (file.type && !OK_TYPES.test(file.type)) return json({ error: "Envia a fatura em PDF ou imagem." }, 400);
    const { data: dup } = await admin.from("supplier_invoice_inbox").select("id").eq("nif", nif).ilike("invoice_number", invNo).neq("status", "recusada").limit(1);
    if (dup?.length) return json({ error: `A fatura ${invNo} já nos foi enviada. Se for outra, confirma o número.` }, 400);

    const { data: sup } = await admin.from("suppliers").select("id,name").eq("nif", nif).limit(1).maybeSingle();
    if (sup) {
      const { data: d2 } = await admin.from("supplier_payments").select("id").eq("supplier_id", sup.id).ilike("invoice_number", invNo).limit(1);
      if (d2?.length) return json({ error: `A fatura ${invNo} já está registada na Are&Be.` }, 400);
    }
    const path = `fornecedores/caixa/${invDate.slice(0, 7)}/${Date.now()}-${nif}-${safeName(file.name)}`;
    const up = await admin.storage.from("contabilidade").upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
    if (up.error) return json({ error: "Não foi possível guardar o ficheiro. Tenta novamente." }, 500);
    const { error } = await admin.from("supplier_invoice_inbox").insert({
      supplier_name: name, nif, email: email || null, iban: iban || null, project, invoice_number: invNo, invoice_date: invDate,
      service_date: DATE.test(svcDate) ? svcDate : null, amount_net: Math.round(net * 100) / 100, vat_rate: vat, withholding_rate: wh,
      paid, notes: notes || null, file_path: path, file_name: file.name.slice(0, 200), ip_hash: ipHash, supplier_id: sup?.id || null,
    });
    if (error) { await admin.storage.from("contabilidade").remove([path]); return json({ error: "Não foi possível registar a fatura." }, 500); }
    const { data: admins } = await admin.from("profiles").select("id").eq("status", "ativo").eq("role", "admin");
    if (admins?.length) await admin.from("notifications").insert(admins.map((a: any) => ({ user_id: a.id, kind: "fornecedor", title: `Fatura por aprovar · ${name}`,
      body: `${project} · fatura ${invNo}${paid ? " (já paga, segundo o fornecedor)" : ""}. Aprovem em Pagamentos a fornecedores.`, url: "#/pagamentos" })));
    return json({ ok: true });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
