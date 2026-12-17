// Are&Be · Plataforma interna — envio de faturas pelos fornecedores (link privado de cada fornecedor)
// Para serviços de projetos antigos que ainda não estão na plataforma (ou sem pedido de fatura criado).
// GET  ?t=<token> → nome do fornecedor e faturas já enviadas por este link
// POST multipart (t, project, service_date, invoice_number, invoice_date, amount_net, vat_rate, withholding_rate, paid, notes, file)
//      → cria um pagamento a fornecedor "A aguardar fatura" com a fatura anexada, para a equipa validar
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
const SOURCE = "link_fornecedor";
const safeName = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "fatura";
const numPt = (v: FormDataEntryValue | null) => { const s = String(v ?? "").trim().replace(/\s/g, "").replace(/[.](?=\d{3}([.,]|$))/g, "").replace(",", "."); const n = Number(s); return Number.isFinite(n) ? n : NaN; };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  try {
    const url = new URL(req.url);
    let token = url.searchParams.get("t") || "";
    let form: FormData | null = null;
    if (req.method === "POST") { form = await req.formData(); token = String(form.get("t") || token); }
    if (!UUID.test(token)) return json({ error: "Link inválido." }, 404);
    const { data: s } = await admin.from("suppliers").select("id,name,upload_enabled,default_vat_rate,default_withholding").eq("upload_token", token).maybeSingle();
    if (!s || !s.upload_enabled) return json({ error: "Este link não está ativo. Pede um novo à Are&Be." }, 404);

    const list = async () => {
      const { data } = await admin.from("supplier_payments").select("id,description,invoice_number,invoice_date,total,status,invoice_uploaded_at")
        .eq("supplier_id", s.id).eq("source", SOURCE).order("invoice_uploaded_at", { ascending: false }).limit(50);
      return (data || []).map((x: any) => ({ ...x, description: String(x.description || "").replace(/^Projeto antigo · /, "") }));
    };
    if (req.method === "GET") return json({ name: s.name, vat: Number(s.default_vat_rate ?? 23), withholding: Number(s.default_withholding ?? 0), submissions: await list() });

    const f = form!;
    const since = new Date(Date.now() - 86400000).toISOString();
    const { count } = await admin.from("supplier_payments").select("id", { count: "exact", head: true }).eq("supplier_id", s.id).eq("source", SOURCE).gte("invoice_uploaded_at", since);
    if ((count || 0) >= 40) return json({ error: "Muitos envios hoje. Tenta amanhã ou fala com a Are&Be." }, 429);

    const project = String(f.get("project") || "").trim().slice(0, 200);
    const invNo = String(f.get("invoice_number") || "").trim().slice(0, 60);
    const invDate = String(f.get("invoice_date") || "");
    const svcDate = String(f.get("service_date") || "");
    const net = numPt(f.get("amount_net"));
    const vat = numPt(f.get("vat_rate")), wh = numPt(f.get("withholding_rate"));
    const paid = String(f.get("paid") || "") === "sim";
    const notes = String(f.get("notes") || "").trim().slice(0, 1000);
    const file = f.get("file");
    if (!project) return json({ error: "Indica o projeto ou evento." }, 400);
    if (!invNo) return json({ error: "Indica o número da fatura." }, 400);
    if (!DATE.test(invDate)) return json({ error: "Indica a data da fatura." }, 400);
    if (!(net > 0) || net > 1e6) return json({ error: "Indica o valor sem IVA." }, 400);
    if (!(vat >= 0 && vat <= 23)) return json({ error: "Escolhe a taxa de IVA." }, 400);
    if (!(wh >= 0 && wh <= 50)) return json({ error: "Escolhe a retenção na fonte." }, 400);
    if (!(file instanceof File) || !file.size) return json({ error: "Junta o PDF ou a fotografia da fatura." }, 400);
    if (file.size > MAX_BYTES) return json({ error: "A fatura tem mais de 20 MB." }, 400);
    if (file.type && !OK_TYPES.test(file.type)) return json({ error: "Envia a fatura em PDF ou imagem." }, 400);
    const { data: dup } = await admin.from("supplier_payments").select("id").eq("supplier_id", s.id).ilike("invoice_number", invNo).limit(1);
    if (dup?.length) return json({ error: `A fatura ${invNo} já foi registada. Se for outra, confirma o número.` }, 400);

    const path = `fornecedores/${s.id}/${invDate.slice(0, 7)}/${Date.now()}-${safeName(file.name)}`;
    const up = await admin.storage.from("contabilidade").upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
    if (up.error) return json({ error: "Não foi possível guardar o ficheiro. Tenta novamente." }, 500);
    const now = new Date().toISOString();
    const { error } = await admin.from("supplier_payments").insert({
      supplier_id: s.id, project_id: null, description: `Projeto antigo · ${project}`.slice(0, 250),
      amount_net: Math.round(net * 100) / 100, vat_rate: vat, withholding_rate: wh,
      status: "aguardar_fatura", invoice_requested_at: now.slice(0, 10), invoice_number: invNo, invoice_date: invDate,
      invoice_path: path, invoice_uploaded_at: now, source: SOURCE, planned_manual: true,
      notes: [`Enviada pelo fornecedor pelo link de faturas a ${now.slice(0, 10)}.`, svcDate && DATE.test(svcDate) ? `Data do serviço: ${svcDate}.` : "",
        paid ? "O fornecedor indica que esta fatura JÁ FOI PAGA pela Are&Be." : "O fornecedor indica que esta fatura está POR PAGAR.", notes ? `Nota do fornecedor: ${notes}` : ""].filter(Boolean).join("\n"),
    });
    if (error) { await admin.storage.from("contabilidade").remove([path]); return json({ error: "Não foi possível registar a fatura." }, 500); }
    const { data: admins } = await admin.from("profiles").select("id").eq("status", "ativo").eq("role", "admin");
    if (admins?.length) await admin.from("notifications").insert(admins.map((a: any) => ({ user_id: a.id, kind: "fornecedor", title: `Fatura recebida · ${s.name}`,
      body: `${project} · fatura ${invNo}${paid ? " (já paga, segundo o fornecedor)" : ""}. Validem em Financeiro › Fornecedores.`, url: "#/financeiro" })));
    return json({ ok: true, submissions: await list() });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
