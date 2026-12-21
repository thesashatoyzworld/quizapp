// «Кусок из поиска»: материал кабинета открывается сразу на нужном месте.
//
// Ссылка из «Материалов» несёт ?open=<slug>&t=<секунды>&q=<запрос>.
// Раздел (созвоны, разборы, нейронки, курс) получает HTML конспекта и перед
// показом пропускает его через withMoment():
//   - плеер Kinescope стартует с t (параметр embed ?t=, видео не режется);
//   - в конспекте подсвечивается секция: по таймкодам (.ts/.tc), ближайшая
//     не позже t; если таймкодов нет (уроки курса), по словам запроса;
//   - над секцией плашка «Кусок из поиска» и кнопка «▶ Смотреть с 12:40».
// Файл без приватного содержимого: только клиентский код.

export interface Moment {
  /** секунда записи, null = без времени */
  t: number | null;
  /** запрос, по словам которого ищем секцию, если таймкодов нет */
  q: string;
  /** откуда пришли: подпись плашки */
  from: 'search' | 'need';
}

export function readMoment(): Moment {
  const p = new URLSearchParams(window.location.search);
  const raw = p.get('t');
  const t = raw && /^\d{1,5}$/.test(raw) ? Number(raw) : null;
  return { t, q: (p.get('q') ?? '').slice(0, 160), from: p.get('from') === 'need' ? 'need' : 'search' };
}

export function hasMoment(m: Moment | null): m is Moment {
  return !!m && (m.t !== null || !!m.q);
}

export function fmtTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const z = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${z(m)}:${z(s)}` : `${z(m)}:${z(s)}`;
}

const CSS = `<style>
  section.km-hit{position:relative;background:rgba(224,123,26,.09) !important;
    border-left:4px solid #e07b1a !important;box-shadow:0 0 0 3px rgba(224,123,26,.16) !important;
    scroll-margin-top:12px}
  .km-label{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
    margin:0 0 12px;font-family:inherit}
  .km-tag{font-size:12px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:#c4620f}
  .km-play{appearance:none;border:none;cursor:pointer;background:#e07b1a;color:#fff;font:inherit;
    font-size:13.5px;font-weight:800;padding:8px 13px;border-radius:999px;line-height:1.1;
    font-variant-numeric:tabular-nums}
  .km-play:active{transform:translateY(1px)}
</style>`;

// Plain ES5: runs inside the konspekt iframe, no bundler helpers there.
const SCRIPT = `(function(M){
  function secs(a,b,c){return c!==undefined&&c!==''?(+a)*3600+(+b)*60+(+c):(+a)*60+(+b);}
  function z(n){return (n<10?'0':'')+n;}
  function fmt(n){var h=Math.floor(n/3600),m=Math.floor(n%3600/60),s=n%60;return h?h+':'+z(m)+':'+z(s):z(m)+':'+z(s);}
  function norm(s){return String(s).toLowerCase().replace(/ё/g,'е');}
  function stems(q){
    var ws=norm(q).split(/[^a-zа-я0-9]+/),out=[];
    for(var i=0;i<ws.length;i++){var w=ws[i];if(w.length<4)continue;
      var st=w.length<=5?w.slice(0,Math.max(3,w.length-1)):w.slice(0,Math.max(4,w.length-2));
      if(out.indexOf(st)<0)out.push(st);}
    return out;
  }
  function byTime(list){
    if(M.t===null)return null;
    var best=null,bestT=-1,re=/(\\d{1,2}):(\\d{2})(?::(\\d{2}))?/g;
    for(var i=0;i<list.length;i++){
      var els=list[i].querySelectorAll('.ts,.tc');
      for(var j=0;j<els.length;j++){
        var txt=els[j].textContent||'',m;re.lastIndex=0;
        while((m=re.exec(txt))!==null){var v=secs(m[1],m[2],m[3]);
          if(v<=M.t+5&&v>=bestT){bestT=v;best=list[i];}}
      }
    }
    return best;
  }
  function byWords(list){
    var st=stems(M.q);if(!st.length)return null;
    var best=null,bestN=0;
    for(var i=0;i<list.length;i++){
      // Разные слова запроса весят больше, чем повторы одного.
      var ws=norm(list[i].textContent||'').split(/[^a-zа-я0-9]+/),n=0;
      for(var k=0;k<st.length;k++){
        var c=0;for(var j=0;j<ws.length;j++){if(ws[j].indexOf(st[k])===0)c++;}
        if(c)n+=10+Math.min(c,9);
      }
      if(n>bestN){bestN=n;best=list[i];}
    }
    return best;
  }
  function player(){return document.querySelector('iframe[src*="kinescope.io/embed"]');}
  function playFrom(){
    var f=player();if(!f)return;
    var src=f.getAttribute('src').replace(/[?&](t|autoplay)=[^&]*/g,'');
    src+=(src.indexOf('?')<0?'?':'&')+'t='+M.t+'&autoplay=1';
    f.setAttribute('src',src);
    var box=f.parentElement||f;box.scrollIntoView({block:'center',behavior:'smooth'});
  }
  var hit=null,touched=false;
  function scrollTo(){if(hit&&!touched){var y=hit.getBoundingClientRect().top+window.pageYOffset-12;window.scrollTo(0,Math.max(0,y));}}
  function run(){
    var list=[].slice.call(document.querySelectorAll('section'));
    if(!list.length)return;
    hit=byTime(list)||byWords(list);
    if(!hit)return;
    hit.className+=' km-hit';
    // У секций урока нет своих полей: без них текст липнет к полосе.
    if(parseFloat(getComputedStyle(hit).paddingLeft)<10){hit.style.padding='14px 16px';hit.style.borderRadius='12px';}
    var lab=document.createElement('div');lab.className='km-label';
    var tag=document.createElement('span');tag.className='km-tag';
    tag.textContent=M.from==='need'?'Про твой шаг':'Кусок из поиска';lab.appendChild(tag);
    if(M.t!==null&&player()){
      var b=document.createElement('button');b.type='button';b.className='km-play';
      b.textContent='\\u25B6 Смотреть с '+fmt(M.t);b.onclick=playFrom;lab.appendChild(b);
    }
    hit.insertBefore(lab,hit.firstChild);
    scrollTo();
    // Шрифты и картинки двигают вёрстку: доводим, пока человек сам не листал.
    setTimeout(scrollTo,350);
    ['wheel','touchstart','keydown'].forEach(function(ev){window.addEventListener(ev,function(){touched=true;},{once:true,passive:true});});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run);else run();
  window.addEventListener('load',function(){setTimeout(scrollTo,50);});
})`;

/** HTML конспекта → тот же HTML, открытый на куске m. */
export function withMoment(html: string, m: Moment | null): string {
  if (!hasMoment(m)) return html;
  let out = html;
  if (m.t !== null) {
    const t = m.t;
    out = out.replace(/(kinescope\.io\/embed\/[^"'?\s<>]+\?)([^"'\s<>]*)/g,
      (_all, head: string, query: string) => `${head}${query.replace(/(^|&)t=\d+/, '')}${query ? '&' : ''}t=${t}`);
  }
  const payload = JSON.stringify({ t: m.t, q: m.q, from: m.from }).replace(/</g, '\\u003c');
  const inject = `${CSS}<script>${SCRIPT}(${payload});</script>`;
  const at = out.lastIndexOf('</body>');
  return at < 0 ? out + inject : out.slice(0, at) + inject + out.slice(at);
}

/** Ссылка на кусок: href материала + время и запрос. */
export function momentHref(href: string, s: number | undefined, q: string, from: Moment['from'] = 'search'): string {
  const p = new URLSearchParams();
  if (s !== undefined) p.set('t', String(s));
  if (q) p.set('q', q.slice(0, 160));
  if (from === 'need') p.set('from', 'need');
  const extra = p.toString();
  if (!extra) return href;
  return `${href}${href.includes('?') ? '&' : '?'}${extra}`;
}
