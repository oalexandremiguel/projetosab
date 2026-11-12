// Are&Be · Plataforma interna — notificações push (Web Push, VAPID, encriptação aes128gcm / RFC 8291)
// Ações: public_key (qualquer pessoa) · test (utilizador autenticado) · flush e digest (só chamadas internas com segredo)
// Dias úteis: ao sábado e ao domingo não se envia nada. Os avisos do fim de semana ficam na plataforma (sino) e
// seguem num só alerta na segunda-feira às 9h, com o resumo do dia.
// As chaves VAPID são geradas na primeira utilização e guardadas na tabela privada push_config.
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-push-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const enc = new TextEncoder();
const NUL = String.fromCharCode(0);
const b64u = (buf: ArrayBuffer | Uint8Array) => {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};
const unb64u = (s: string) => {
  const t = s.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(t); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, len * 8));
}

export async function encryptPayload(payload: Uint8Array, p256dh: string, authSecret: string) {
  const uaPublic = unb64u(p256dh), auth = unb64u(authSecret);
  const local = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode("WebPush: info" + NUL), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm" + NUL), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce" + NUL), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

export async function vapidAuth(endpoint: string, publicKey: string, privateJwk: JsonWebKey, subject: string) {
  const aud = new URL(endpoint).origin;
  const header = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${header}.${claims}`));
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${publicKey}`;
}

export async function newVapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { publicKey: b64u(await crypto.subtle.exportKey("raw", kp.publicKey)), privateJwk: await crypto.subtle.exportKey("jwk", kp.privateKey) };
}

// hora de Lisboa: data, hora e dia da semana (1 = segunda … 7 = domingo)
export function lisbonNow(now = new Date()) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" })
    .formatToParts(now).reduce((o: any, x) => (o[x.type] = x.value, o), {});
  const dow = ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as any)[p.weekday];
  return { today: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, dow, weekend: dow > 5 };
}

// ---------------------------------------------------------------------------------------------
if (typeof Deno !== "undefined") Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const SUBJECT = "mailto:hello@areandbe.pt";
  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action;

    const { data: cfg0 } = await admin.from("push_config").select("*").eq("id", 1).single();
    let cfg = cfg0;
    if (!cfg?.vapid_public) {
      const k = await newVapidKeys();
      const { data } = await admin.from("push_config").update({ vapid_public: k.publicKey, vapid_private: k.privateJwk, updated_at: new Date().toISOString() })
        .eq("id", 1).is("vapid_public", null).select().maybeSingle();
      cfg = data || (await admin.from("push_config").select("*").eq("id", 1).single()).data;
    }

    if (action === "public_key") return json({ publicKey: cfg.vapid_public });

    const sendTo = async (userIds: string[] | null, notes: { id?: string; user_id: string; title: string; body?: string; url?: string; kind: string }[]) => {
      if (!notes.length) return { sent: 0, failed: 0 };
      const users = [...new Set(notes.map((n) => n.user_id))];
      const { data: subs } = await admin.from("push_subscriptions").select("*").in("user_id", userIds || users);
      const { data: profs } = await admin.from("profiles").select("id,notif_prefs,status").in("id", users);
      const prefOk = (uid: string, kind: string) => {
        const p = (profs || []).find((x: any) => x.id === uid);
        if (!p || p.status !== "ativo") return false;
        return (p.notif_prefs || {})[kind] !== false;
      };
      let sent = 0, failed = 0;
      for (const n of notes) {
        if (!prefOk(n.user_id, n.kind)) continue;
        const payload = enc.encode(JSON.stringify({ title: n.title, body: n.body || "", url: n.url || "#/hoje", tag: n.id || n.kind }));
        for (const s of (subs || []).filter((x: any) => x.user_id === n.user_id)) {
          try {
            const r = await fetch(s.endpoint, {
              method: "POST",
              headers: {
                Authorization: await vapidAuth(s.endpoint, cfg.vapid_public, cfg.vapid_private, SUBJECT),
                "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: n.kind === "approval" ? "high" : "normal",
              },
              body: await encryptPayload(payload, s.p256dh, s.auth),
            });
            if (r.status === 404 || r.status === 410) { await admin.from("push_subscriptions").delete().eq("id", s.id); failed++; }
            else if (!r.ok) { failed++; console.log("push falhou", r.status, await r.text()); }
            else { sent++; await admin.from("push_subscriptions").update({ last_ok_at: new Date().toISOString() }).eq("id", s.id); }
          } catch (e) { failed++; console.log("push erro", String(e)); }
        }
      }
      return { sent, failed };
    };

    // Teste pedido pelo próprio utilizador
    if (action === "test") {
      const auth = req.headers.get("Authorization") || "";
      const { data: u } = await admin.auth.getUser(auth.replace("Bearer ", ""));
      if (!u?.user) return json({ error: "Sessão inválida." }, 401);
      const r = await sendTo([u.user.id], [{ user_id: u.user.id, kind: "test", title: "Notificações ativas ✓", body: "É assim que vais receber os avisos da plataforma Are&Be.", url: "#/hoje" }]);
      if (!r.sent) return json({ error: r.failed ? "O dispositivo não aceitou a notificação. Desativa e volta a ativar." : "Este dispositivo ainda não está registado." }, 400);
      return json({ ok: true, ...r });
    }

    // Chamadas internas (base de dados / agendamento)
    if (req.headers.get("x-push-secret") !== cfg.hook_secret) return json({ error: "Sem acesso." }, 401);

    if (action === "flush") {
      if (lisbonNow().weekend && !body.force) return json({ ok: true, skipped: "fim de semana" });
      // só os avisos recentes; os que esperaram pelo fim de semana seguem no resumo das 9h (ação digest)
      const { data: pend } = await admin.from("notifications").select("*").is("sent_at", null).gte("created_at", new Date(Date.now() - 2 * 3600e3).toISOString()).order("created_at").limit(200);
      if (!pend?.length) return json({ ok: true, sent: 0 });
      await admin.from("notifications").update({ sent_at: new Date().toISOString() }).in("id", pend.map((n: any) => n.id));
      return json({ ok: true, ...(await sendTo(null, pend)) });
    }

    if (action === "digest") {
      const { today, hour, dow, weekend } = lisbonNow();
      if (weekend && !body.force) return json({ ok: true, skipped: "fim de semana" });
      if (hour !== 9 && !body.force) return json({ ok: true, skipped: `hora ${hour}` });
      if (cfg.last_digest_date === today && !body.force) return json({ ok: true, skipped: "já enviado hoje" });
      await admin.from("push_config").update({ last_digest_date: today }).eq("id", 1);
      // à sexta-feira, o "próximo dia" é segunda (as tarefas do fim de semana também entram)
      const nextDays = dow === 5 ? 3 : 1, nextLbl = dow === 5 ? "para segunda" : "para amanhã";
      const tomorrow = new Date(Date.parse(today + "T12:00:00Z") + nextDays * 864e5).toISOString().slice(0, 10);
      const { data: people } = await admin.from("profiles").select("id,status").eq("status", "ativo");
      const { data: tasks } = await admin.from("tasks").select("id,title,due_date,assignee_id,assign_all,status").neq("status", "feito").is("week_closed_at", null).not("due_date", "is", null).lte("due_date", tomorrow);
      const { data: deals } = await admin.from("deals").select("id,name,next_step,next_step_date,owner_id,owner_all,stage").not("next_step_date", "is", null).lte("next_step_date", today)
        .in("stage", ["por_contactar", "contactado", "follow_up", "em_conversa", "reuniao_agendada", "proposta", "negociacao"]);
      const rows: any[] = [];
      for (const p of people || []) {
        const mine = (tasks || []).filter((t: any) => t.assign_all || t.assignee_id === p.id);
        const late = mine.filter((t: any) => t.due_date < today).length, tod = mine.filter((t: any) => t.due_date === today).length, tom = mine.filter((t: any) => t.due_date > today && t.due_date <= tomorrow).length;
        const myDeals = (deals || []).filter((d: any) => d.owner_all || d.owner_id === p.id);
        const parts: string[] = [];
        const tw = (n: number) => `${n} tarefa${n > 1 ? "s" : ""}`;
        if (late) parts.push(`${tw(late)} em atraso`);
        if (tod) parts.push(`${parts.length ? tod : tw(tod)} para hoje`);
        if (tom) parts.push(`${parts.length ? tom : tw(tom)} ${nextLbl}`);
        if (parts.length) rows.push({ user_id: p.id, kind: "digest", title: "Bom dia! As tuas tarefas", body: parts.join(" · ") + (mine[0] ? ` — ${mine.sort((a: any, b: any) => a.due_date.localeCompare(b.due_date))[0].title}` : ""), url: "#/tarefas" });
        if (myDeals.length) rows.push({ user_id: p.id, kind: "crm", title: "CRM · próximos passos", body: `${myDeals.length} oportunidade${myDeals.length > 1 ? "s" : ""} com próximo passo para hoje — ${myDeals[0].name}`, url: "#/crm" });
      }
      // avisos que ficaram por enviar no fim de semana: marcados como enviados e resumidos num só alerta por pessoa
      const { data: held } = await admin.from("notifications").select("id,user_id,title").is("sent_at", null).lt("created_at", new Date(Date.now() - 3600e3).toISOString()).order("created_at").limit(500);
      if (held?.length) {
        await admin.from("notifications").update({ sent_at: new Date().toISOString() }).in("id", held.map((n: any) => n.id));
        for (const uid of [...new Set(held.map((n: any) => n.user_id))]) {
          const list = held.filter((n: any) => n.user_id === uid), titles = [...new Set(list.map((n: any) => n.title))];
          rows.push({ user_id: uid, kind: "digest", title: `${dow === 1 ? "Do fim de semana" : "Avisos por ver"}: ${list.length} aviso${list.length > 1 ? "s" : ""}`, body: titles.slice(0, 3).join(" · ") + (titles.length > 3 ? ` · e mais ${titles.length - 3}` : ""), url: "#/hoje" });
        }
      }
      if (rows.length) await admin.from("notifications").insert(rows); // o trigger da tabela trata do envio
      return json({ ok: true, digests: rows.length });
    }

    return json({ error: "Ação desconhecida." }, 400);
  } catch (e) {
    console.log("erro", String(e));
    return json({ error: "Erro inesperado." }, 500);
  }
});
