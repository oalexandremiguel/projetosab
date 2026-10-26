/* Are&Be · medição de visitas e origem dos contactos
   - guarda a origem da visita (utm_*, gclid, fbclid) durante 90 dias e passa-a para o formulário de contacto e para o assunto dos emails
   - Meta Pixel e Google tag só carregam depois de o visitante aceitar (banner de cookies)
   - os IDs são definidos na plataforma: Marketing → Links e medição
   Uso noutras páginas: <script src="https://projetosab.areandbe.pt/track.js"></script> */
(function(){
  if(window.__AREBE_TRACK) return; window.__AREBE_TRACK = 1;
  var CFG = window.ARE_BE_CONFIG && window.ARE_BE_CONFIG.SUPABASE_URL ? window.ARE_BE_CONFIG : { SUPABASE_URL: 'https://frnpnrfmcifsicvggkoz.supabase.co', SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZybnBucmZtY2lmc2ljdmdna296Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE1NDk3NzMsImV4cCI6MjEwNzEyNTc3M30.oO5hhLtW35HohJhX1mZLLoAnKrAYoqDGhzacDnMAcFI' };
  var get = function(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } };
  var set = function(k, v){ try{ localStorage.setItem(k, v); }catch(e){} };
  // 1) origem da visita
  var q = new URLSearchParams(location.search), o = {}, keys = ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','gclid','fbclid'];
  keys.forEach(function(k){ var v = q.get(k); if(v) o[k] = v.slice(0, 120); });
  var pageKey = location.host + location.pathname + (q.get('t') ? '?t=' + q.get('t') : '');
  if(Object.keys(o).length){ o.ts = Date.now(); o.landing = location.host + location.pathname; o.page = pageKey; set('arebe_origin', JSON.stringify(o)); }
  var origin = null; try{ origin = JSON.parse(get('arebe_origin') || 'null'); if(origin && Date.now() - origin.ts > 90 * 864e5) origin = null; }catch(e){}
  var src = function(x){ if(!x) return ''; var s = (x.utm_source || '').toLowerCase(); if(s === 'brevo' || s === 'sendinblue') s = 'newsletter'; if(!s) s = x.gclid ? 'google-ads' : x.fbclid ? 'meta' : ''; return s; };
  var label = function(x){ return [src(x), x && x.utm_campaign].filter(Boolean).join(' / '); };
  window.AREBE_ORIGIN = origin; window.AREBE_ORIGIN_LABEL = label(origin);
  // 2) a origem segue nos links (formulário de contacto, outras páginas Are&Be) e no assunto dos emails
  function decorate(root){
    if(!origin) return;
    (root.querySelectorAll ? root : document).querySelectorAll('a[href]').forEach(function(a){
      if(a.dataset.arebeOrig) return; var h = a.getAttribute('href') || '';
      try{
        if(/^mailto:/i.test(h)){
          // no assunto do email só entra a origem da página onde a pessoa chegou pelo link com utm (não a de outra campanha vista antes)
          if(origin.page !== pageKey){ a.dataset.arebeOrig = 1; return; }
          var i = h.indexOf('?'), base = i < 0 ? h : h.slice(0, i), p = new URLSearchParams(i < 0 ? '' : h.slice(i + 1));
          var sub = p.get('subject') || ''; if(sub.indexOf(' · via ') < 0 && label(origin)) p.set('subject', (sub ? sub + ' · ' : '') + 'via ' + label(origin));
          a.setAttribute('href', base + '?' + p.toString().replace(/\+/g, '%20')); a.dataset.arebeOrig = 1; return;
        }
        var u = new URL(h, location.href);
        if(!/(^|\.)areandbe\.pt$/.test(u.hostname) && u.hostname !== location.hostname) return;
        if(u.searchParams.get('utm_source')) return;
        keys.forEach(function(k){ if(origin[k]) u.searchParams.set(k, origin[k]); });
        a.setAttribute('href', u.toString()); a.dataset.arebeOrig = 1;
      }catch(e){}
    });
  }
  var timer = null;
  var run = function(){ clearTimeout(timer); timer = setTimeout(function(){ decorate(document); }, 120); };
  if(document.readyState !== 'loading') run(); else document.addEventListener('DOMContentLoaded', run);
  try{ new MutationObserver(run).observe(document.documentElement, { childList: true, subtree: true }); }catch(e){}
  // 3) pixels, só com consentimento
  var T = null, loaded = false;
  function load(t){
    if(loaded) return; loaded = true;
    if(t.ga4 || t.gads){
      var s = document.createElement('script'); s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(t.ga4 || t.gads); document.head.appendChild(s);
      window.dataLayer = window.dataLayer || []; window.gtag = function(){ window.dataLayer.push(arguments); };
      window.gtag('js', new Date()); if(t.ga4) window.gtag('config', t.ga4); if(t.gads) window.gtag('config', t.gads);
    }
    if(t.meta){
      !function(f,b,e,v,n,t2,s2){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t2=b.createElement(e);t2.async=!0;t2.src=v;s2=b.getElementsByTagName(e)[0];s2.parentNode.insertBefore(t2,s2)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
      window.fbq('init', t.meta); window.fbq('track', 'PageView');
    }
  }
  window.arebeLead = function(name){
    try{ if(window.fbq) window.fbq('track', 'Lead', { content_name: name || document.title }); }catch(e){}
    try{ if(window.gtag){ window.gtag('event', 'generate_lead', { source: src(origin) || 'direto' }); if(T && T.gads && T.gadsLead) window.gtag('event', 'conversion', { send_to: T.gads + '/' + T.gadsLead }); } }catch(e){}
  };
  document.addEventListener('click', function(e){
    var a = e.target.closest && e.target.closest('a[href]'); if(!a) return; var h = a.getAttribute('href') || '';
    if(/^(mailto:|tel:)/i.test(h) || /reuniao(\.html)?|wa\.me\/|contacto\.areandbe\.pt|contacto\.html/i.test(h)) window.arebeLead(a.textContent.trim().slice(0, 60));
  }, true);
  function banner(t){
    if(document.getElementById('arebe-cookies')) return;
    var d = document.createElement('div'); d.id = 'arebe-cookies'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Cookies');
    d.innerHTML = '<p>Usamos cookies para medir as visitas e mostrar anúncios da Are&amp;Be a quem já nos conhece. Aceitas?</p><div><button type="button" data-v="no">Recusar</button><button type="button" data-v="yes" class="y">Aceitar</button></div>';
    var st = document.createElement('style');
    st.textContent = '#arebe-cookies{position:fixed;left:16px;right:16px;bottom:16px;z-index:2147483000;max-width:560px;margin:0 auto;background:#121215;color:#F7F5F0;border:1px solid rgba(247,245,240,.16);border-radius:16px;padding:16px 18px;display:flex;gap:14px;align-items:center;flex-wrap:wrap;font:14px/1.45 "Work Sans",system-ui,sans-serif;box-shadow:0 20px 40px rgba(0,0,0,.45)}#arebe-cookies p{margin:0;flex:1 1 260px}#arebe-cookies div{display:flex;gap:8px}#arebe-cookies button{border-radius:99px;padding:9px 16px;font:600 13px system-ui,sans-serif;cursor:pointer;border:1px solid rgba(247,245,240,.3);background:transparent;color:#F7F5F0}#arebe-cookies button.y{background:#FCCB00;color:#08080a;border-color:#FCCB00}@media print{#arebe-cookies{display:none}}';
    document.head.appendChild(st); document.body.appendChild(d);
    d.addEventListener('click', function(e){ var v = e.target.dataset && e.target.dataset.v; if(!v) return; set('arebe_consent', v); d.remove(); if(v === 'yes') load(t); });
  }
  window.arebeCookies = function(){ set('arebe_consent', ''); if(T) banner(T); };
  var start = function(){
    fetch(CFG.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/rpc/get_tracking', { method: 'POST', headers: { apikey: CFG.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + CFG.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' }, body: '{}' })
      .then(function(r){ return r.ok ? r.json() : null; }).then(function(t){
        if(!t || (!t.meta && !t.ga4 && !t.gads)) return; T = t;
        var c = get('arebe_consent'); if(c === 'yes') load(t); else if(c !== 'no') banner(t);
      }).catch(function(){});
  };
  if(document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
