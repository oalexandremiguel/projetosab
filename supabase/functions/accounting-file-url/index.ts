import { createClient } from 'npm:@supabase/supabase-js@2';
// Links temporários para ficheiros internos (contabilidade, anexos de tickets, ficheiros de projetos).
// upload: true → link para carregar um ficheiro novo na contabilidade (não substitui ficheiros existentes). Protegido pela chave interna.
const BUCKETS = ['contabilidade', 'tickets', 'project-files'];
Deno.serve(async (req) => {
  try {
    const { key, path, bucket, upload } = await req.json();
    const b = bucket || 'contabilidade';
    const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: s } = await sb.from('app_secrets').select('value').eq('name', 'mail_draft_key').single();
    if (!s || !key || key !== s.value) return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    if (!BUCKETS.includes(b) || typeof path !== 'string' || path.includes('..')) return new Response(JSON.stringify({ error: 'bad path' }), { status: 400 });
    if (upload) {
      if (b !== 'contabilidade') return new Response(JSON.stringify({ error: 'upload only to contabilidade' }), { status: 400 });
      const { data, error } = await sb.storage.from(b).createSignedUploadUrl(path);
      if (error) return new Response(JSON.stringify({ error: error.message }), { status: 400 });
      return new Response(JSON.stringify({ url: data.signedUrl, path: data.path }), { headers: { 'Content-Type': 'application/json' } });
    }
    const { data, error } = await sb.storage.from(b).createSignedUrl(path, 300);
    if (error) return new Response(JSON.stringify({ error: error.message }), { status: 400 });
    return new Response(JSON.stringify({ url: data.signedUrl }), { headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
});
