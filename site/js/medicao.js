/* Are&Be · medição das páginas públicas (pixel da Meta) só com consentimento (RGPD).
   Uso: <script src="/js/medicao.js" data-pixels="ID1,ID2" data-tema="auditorio|areandbe" defer></script>
   Eventos: window.abTrack('Lead', { content_name: '…' }) — ficam em espera até haver consentimento e são descartados se a pessoa recusar. */
(function(){
  var me = document.currentScript, ids = String(me && me.dataset.pixels || '').split(',').map(function(s){ return s.trim(); }).filter(Boolean);
  var tema = me && me.dataset.tema === 'auditorio' ? 'auditorio' : 'areandbe', KEY = 'ab_consent_v1', fila = [], ligado = false;
  var get = function(){ try{ return localStorage.getItem(KEY); }catch(e){ return null; } };
  var set = function(v){ try{ localStorage.setItem(KEY, v); }catch(e){} };
  function liga(){
    if(ligado || !ids.length) return; ligado = true;
    !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
    ids.forEach(function(id){ window.fbq('init', id); });
    window.fbq('track', 'PageView');
    fila.splice(0).forEach(function(a){ window.fbq('track', a[0], a[1] || {}); });
  }
  window.abTrack = function(ev, params){ if(ligado) window.fbq('track', ev, params || {}); else if(get() !== 'nao') fila.push([ev, params]); };
  function banner(){
    var c = tema === 'auditorio' ? { bg: '#00285A', tx: '#fff', ac: '#FBC108', ink: '#00285A' } : { bg: '#16161a', tx: '#F7F5F0', ac: '#FCCB00', ink: '#08080a' };
    var d = document.createElement('div');
    d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Cookies');
    d.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;max-width:520px;margin:0 auto;background:' + c.bg + ';color:' + c.tx + ';border:1px solid rgba(255,255,255,.2);border-radius:8px;padding:16px 16px 14px;font:500 14px/1.45 Montserrat,system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.35)';
    d.innerHTML = '<p style="margin:0 0 12px">Usamos cookies para medir as visitas e mostrar anúncios mais relevantes. Pode aceitar ou recusar. <a href="' + (tema === 'auditorio' ? '/privacidade-auditorio.html' : '/privacidade.html') + '" style="color:' + c.tx + '">Saber mais</a></p>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" data-v="sim" style="flex:1;min-height:44px;border:0;border-radius:4px;background:' + c.ac + ';color:' + c.ink + ';font:800 13px Montserrat,sans-serif;text-transform:uppercase;letter-spacing:.05em;cursor:pointer">Aceitar</button>'
      + '<button type="button" data-v="nao" style="flex:1;min-height:44px;border:1px solid ' + c.tx + ';border-radius:4px;background:transparent;color:' + c.tx + ';font:800 13px Montserrat,sans-serif;text-transform:uppercase;letter-spacing:.05em;cursor:pointer">Recusar</button></div>';
    d.addEventListener('click', function(e){ var b = e.target.closest('button[data-v]'); if(!b) return; set(b.dataset.v); d.remove(); if(b.dataset.v === 'sim') liga(); else fila = []; });
    document.body.appendChild(d);
  }
  var v = get();
  if(v === 'sim') liga();
  else if(v !== 'nao' && ids.length){ if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', banner); else banner(); }
})();
