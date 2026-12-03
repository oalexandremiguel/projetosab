// Are&Be · Plataforma interna — Moloni ON (faturação). Só administradores (sessão) ou o cron (chave interna em app_secrets).
// A chave do Moloni está no secret MOLONI_API_KEY (formato apik:<id>:<segredo>) e nunca sai desta função.
//
// Fase 1 (ligação e leitura, não cria nem emite nada):
//   POST { action: 'check' }   → empresa(s), séries, formas de pagamento, impostos e artigos; grava moloni_config
//                                 (empresa se só houver uma) e moloni_payment_methods.
//   POST { action: 'schema' }  → nomes das queries/mutations da API ligadas a documentos, clientes, artigos, SAF-T e PDF,
//                                 para confirmar como emitir rascunhos, exportar o SAF-T e descarregar PDFs.
//   POST { action: 'products', search? } → artigos do Moloni (para ligar às categorias em moloni_products).
// Fase 2 (a seguir, depois de confirmados os nomes): draft, issue, receipt, credit_note, saft_export, process_queue, sync, ocr.
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const API = "https://api.molonion.pt/v1";

async function gql(query: string, variables: Record<string, unknown> = {}) {
  const key = Deno.env.get("MOLONI_API_KEY");
  if (!key) throw new Error("Falta o secret MOLONI_API_KEY nas Edge Functions.");
  const r = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, variables }),
  });
  const txt = await r.text();
  let body: any;
  try { body = JSON.parse(txt); } catch { throw new Error(`Moloni respondeu ${r.status}: ${txt.slice(0, 300)}`); }
  if (r.status === 401) throw new Error("Chave do Moloni recusada (401). Confirma o MOLONI_API_KEY.");
  if (body.errors?.length) throw new Error("Moloni: " + body.errors.map((e: any) => e.message).join(" · "));
  return body.data;
}

// Tenta uma query; devolve { ok, data } ou { ok:false, error } sem rebentar o resto do check
async function tryGql(query: string, variables: Record<string, unknown> = {}) {
  try { return { ok: true, data: await gql(query, variables) }; }
  catch (e) { return { ok: false, error: (e as Error).message }; }
}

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

async function check() {
  const out: Record<string, unknown> = {};
  const companies = await tryGql(`query { companies { errors { field msg } data { companyId name vat } } }`);
  out.companies = companies;
  const list: any[] = (companies as any).data?.companies?.data || [];
  const { data: cfg } = await admin.from("moloni_config").select("*").eq("id", 1).maybeSingle();
  let companyId: number | null = cfg?.company_id ?? (list.length === 1 ? list[0].companyId : null);
  if (!companyId) {
    await admin.from("moloni_config").update({ last_check: new Date().toISOString(), last_error: "Escolher a empresa (há várias ou nenhuma)." }).eq("id", 1);
    return { ...out, needs_company: true };
  }
  out.company_id = companyId;
  const v = { c: companyId };
  out.paymentMethods = await tryGql(`query($c:Int!){ paymentMethods(companyId:$c){ errors { field msg } data { paymentMethodId name isDefault } } }`, v);
  out.taxes = await tryGql(`query($c:Int!){ taxes(companyId:$c){ errors { field msg } data { taxId name type value isDefault } } }`, v);
  out.documentTypes = await tryGql(`query { documentTypes(options:{defaultLanguageId:1}){ data { documentTypeId apiCode saftDocCode title } } }`);
  out.documentSets = await tryGql(`query($c:Int!){ documentSets(companyId:$c){ errors { field msg } data { documentSetId name isDefault } } }`, v);
  out.products = await tryGql(`query($c:Int!){ products(companyId:$c){ errors { field msg } data { productId name reference type price } } }`, v);

  const pms: any[] = (out.paymentMethods as any).data?.paymentMethods?.data || [];
  if (pms.length) {
    await admin.from("moloni_payment_methods").upsert(
      pms.map((p) => ({ moloni_payment_method_id: p.paymentMethodId, name: p.name, active: true, synced_at: new Date().toISOString() })),
      { onConflict: "moloni_payment_method_id" },
    );
  }
  const errors = Object.entries(out).filter(([, x]: any) => x && x.ok === false).map(([k, x]: any) => `${k}: ${x.error}`);
  await admin.from("moloni_config").update({
    company_id: companyId,
    connected_at: cfg?.connected_at ?? new Date().toISOString(),
    last_check: new Date().toISOString(),
    last_error: errors.length ? errors.join(" | ").slice(0, 1000) : null,
  }).eq("id", 1);
  return out;
}

async function schema() {
  const d = await gql(`query { __schema { queryType { fields { name args { name } } } mutationType { fields { name args { name } } } } }`);
  const re = /invoice|receipt|credit|document|saft|pdf|customer|product|payment|company|companies|close|email|mail/i;
  const pick = (fs: any[]) => fs.filter((f) => re.test(f.name)).map((f) => `${f.name}(${f.args.map((a: any) => a.name).join(", ")})`);
  return { queries: pick(d.__schema.queryType.fields), mutations: pick(d.__schema.mutationType?.fields || []) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {};
  try { body = await req.json(); } catch { /* vazio */ }
  if (!(await isAllowed(req, body))) return json({ error: "Sem permissão." }, 403);
  try {
    switch (body.action) {
      case "check": return json(await check());
      case "schema": return json(await schema());
      case "products": {
        const { data: cfg } = await admin.from("moloni_config").select("company_id").eq("id", 1).maybeSingle();
        if (!cfg?.company_id) return json({ error: "Corre primeiro o check." }, 400);
        return json(await gql(`query($c:Int!){ products(companyId:$c){ errors { field msg } data { productId name reference type price } } }`, { c: cfg.company_id }));
      }
      case "sync": case "saft_export": case "process_queue":
        // Fase 2: ainda não implementado. Fica registado para não falhar em silêncio quando o cron correr.
        await admin.from("moloni_config").update({ last_error: `Ação '${body.action}' ainda não implementada (fase 2).`, last_check: new Date().toISOString() }).eq("id", 1);
        return json({ ok: false, pending: body.action });
      default: return json({ error: "Ação desconhecida." }, 400);
    }
  } catch (e) {
    await admin.from("moloni_config").update({ last_error: (e as Error).message.slice(0, 1000), last_check: new Date().toISOString() }).eq("id", 1);
    return json({ error: (e as Error).message }, 500);
  }
});
