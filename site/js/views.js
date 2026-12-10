/* Are&Be · registo das visitas às páginas públicas (sem notificações). Aparece na plataforma em Marketing → Visitas às páginas.
   Não conta a equipa com sessão iniciada na plataforma. O mesmo browser na mesma página só volta a contar ao fim de 5 minutos.
   Uso: <script src="/js/views.js" data-page="nome-da-pagina" defer></script> */
(function(){
  try{
    if(window.__AREBE_VIEWS) return; window.__AREBE_VIEWS = 1;
    var C = window.ARE_BE_CONFIG && window.ARE_BE_CONFIG.SUPABASE_URL ? window.ARE_BE_CONFIG : { SUPABASE_URL: 'https://frnpnrfmcifsicvggkoz.supabase.co', SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZybnBucmZtY2lmc2ljdmdna296Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE1NDk3NzMsImV4cCI6MjEwNzEyNTc3M30.oO5hhLtW35HohJhX1mZLLoAnKrAYoqDGhzacDnMAcFI' };
    var team = false; try{ team = Object.keys(localStorage).some(function(k){ return /^sb-.+-auth-token$/.test(k); }); }catch(e){}
    if(team || /[?&](pdf|print|preview)=/i.test(location.search)) return;
    var me = document.currentScript, page = (me && me.getAttribute('data-page')) || (location.pathname.split('/').pop() || '').replace(/\.html$/i, '').toLowerCase();
    if(!page || page === 'index') return;
    var q = new URLSearchParams(location.search), par = {}, keys = ['t','e','p','n','vaga','pedido','tipo','campanha','origem','utm_source','utm_medium','utm_campaign','ecra','porta'];
    keys.forEach(function(k){ var v = q.get(k); if(v) par[k] = v.slice(0, 80); });
    var vid = ''; try{ vid = localStorage.getItem('arebe_vid') || ''; if(!vid){ vid = (window.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()); localStorage.setItem('arebe_vid', vid); } }catch(e){}
    var ref = ''; try{ ref = document.referrer && new URL(document.referrer).host !== location.host ? document.referrer.slice(0, 300) : ''; }catch(e){}
    fetch(C.SUPABASE_URL.replace(/[/]$/, '') + '/rest/v1/rpc/log_page_view', { method: 'POST', keepalive: true,
      headers: { apikey: C.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + C.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_page: page, p_params: Object.keys(par).length ? par : null, p_ua: navigator.userAgent, p_vid: vid || null, p_ref: ref || null }) }).catch(function(){});
  }catch(e){}
})();
