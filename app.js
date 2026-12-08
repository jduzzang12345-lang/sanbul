{
'use strict';
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const store={get(k,d){try{const v=localStorage.getItem('sb-'+k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){try{localStorage.setItem('sb-'+k,JSON.stringify(v))}catch(e){}}};
const NATIVE=window.SanbulApp||null;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cl=(v,a,b)=>Math.max(a,Math.min(b,v));
let toastT;function toast(t){const e=$('#toast');e.hidden=false;e.textContent=t;clearTimeout(toastT);toastT=setTimeout(()=>e.hidden=true,2600)}

/* ── 위치 계산: 국가지점번호(UTM-K, 10m 격자) ── */
function utmk(lat,lon){
  const a=6378137,f=1/298.257222101,e2=f*(2-f),ep2=e2/(1-e2),k0=.9996,R=Math.PI/180,p=lat*R,p0=38*R,l=(lon-127.5)*R;
  const M=q=>a*((1-e2/4-3*e2**2/64-5*e2**3/256)*q-(3*e2/8+3*e2**2/32+45*e2**3/1024)*Math.sin(2*q)+(15*e2**2/256+45*e2**3/1024)*Math.sin(4*q)-(35*e2**3/3072)*Math.sin(6*q));
  const N=a/Math.sqrt(1-e2*Math.sin(p)**2),T=Math.tan(p)**2,C=ep2*Math.cos(p)**2,A=l*Math.cos(p);
  return [1e6+k0*N*(A+(1-T+C)*A**3/6+(5-18*T+T*T+72*C-58*ep2)*A**5/120),
          2e6+k0*(M(p)-M(p0)+N*Math.tan(p)*(A*A/2+(5-T+9*C+4*C*C)*A**4/24+(61-58*T+T*T+600*C-330*ep2)*A**6/720))];
}
function gridNo(lat,lon){
  const [x,y]=utmk(lat,lon),H='가나다라마바사아',xi=Math.floor((x-7e5)/1e5),yi=Math.floor((y-13e5)/1e5);
  if(xi<0||xi>7||yi<0||yi>7)return null;
  const d=v=>String(Math.floor((v%1e5)/10)).padStart(4,'0');
  return `${H[xi]}${H[yi]} ${d(x)} ${d(y)}`;
}
const DIRS=['북','북동','동','남동','남','남서','서','북서'];
function relation(a,b){ // a에서 b까지 방향·거리
  const R=Math.PI/180,p1=a.lat*R,p2=b.lat*R,dl=(b.lon-a.lon)*R;
  const d=2*6371000*Math.asin(Math.sqrt(Math.sin((p2-p1)/2)**2+Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)**2));
  const brg=(Math.atan2(Math.sin(dl)*Math.cos(p2),Math.cos(p1)*Math.sin(p2)-Math.sin(p1)*Math.cos(p2)*Math.cos(dl))/R+360)%360;
  return {d,dir:DIRS[Math.round(brg/45)%8]};
}
const fmtD=m=>m<1000?`약 ${Math.max(10,Math.round(m/10)*10)}m`:`약 ${(m/1000).toFixed(1)}km`;
const ll=p=>`${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
const mapLink=p=>`https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
const shortLink=p=>`https://maps.google.com/?q=${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;

/* ── 위치·주소 ── */
let me=null;const meWaiters=[];
function locate(fresh){
  return new Promise((ok,no)=>{
    if(!navigator.geolocation)return no({code:9});
    navigator.geolocation.getCurrentPosition(p=>{me={lat:p.coords.latitude,lon:p.coords.longitude,acc:p.coords.accuracy||0,at:Date.now()};meWaiters.splice(0).forEach(f=>f());ok(me)},no,{enableHighAccuracy:true,timeout:20000,maximumAge:fresh?0:60000});
  });
}
const addrCache=new Map(),dongCache=new Map();
async function revGeo(p){
  const k=p.lat.toFixed(3)+','+p.lon.toFixed(3);if(addrCache.has(k))return addrCache.get(k);
  const ac=new AbortController(),t=setTimeout(()=>ac.abort(),8000);
  try{const r=await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${p.lat}&longitude=${p.lon}&localityLanguage=ko`,{signal:ac.signal});
    if(!r.ok)return '';const d=await r.json(),parts=[];
    for(const v of [d.principalSubdivision,d.city,d.locality])if(typeof v==='string'&&v&&!parts.includes(v))parts.push(v);
    const s=parts.join(' ');addrCache.set(k,s);if(typeof d.locality==='string')dongCache.set(k,d.locality);return s;
  }catch(e){return ''}finally{clearTimeout(t)}
}

/* ── 자세한 주소 + 가까운 산봉우리 (OpenStreetMap) ──
   지도가 움직이면 이전 조회를 즉시 취소하고, 받는 대로 단계적으로 보여준다.
   ① 앱에 담긴 시·군·구 경계(즉시) → ② 동·읍·면(BigDataCloud) → ③ 자세한 주소·길(Nominatim) → ④ 가까운 산(Overpass, 따로 늦게) */
const placeCache=new Map();
const str=v=>typeof v==='string'&&v.trim()?v.trim():'';
const sleep=(ms,sig)=>new Promise((ok,no)=>{const t=setTimeout(ok,ms);sig&&sig.addEventListener('abort',()=>{clearTimeout(t);no(new Error('abort'))},{once:true})});
async function getJSON(url,ms,sig){const ac=new AbortController(),t=setTimeout(()=>ac.abort(),ms),off=()=>ac.abort();sig&&sig.addEventListener('abort',off,{once:true});
  try{const r=await fetch(url,{signal:ac.signal});return r.ok?await r.json():null}catch(e){return null}finally{clearTimeout(t);sig&&sig.removeEventListener('abort',off)}}
/* Nominatim은 1초에 1번만 허용 → 줄 세워 보내고, 취소된 요청은 보내지 않는다 */
let nmLast=0,nmQ=Promise.resolve();
function nominatim(p,sig){
  const run=nmQ.then(async()=>{if(sig.aborted)return null;const w=nmLast+1100-Date.now();if(w>0){try{await sleep(w,sig)}catch(e){return null}}
    if(sig.aborted)return null;nmLast=Date.now();
    return getJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${p.lat.toFixed(6)}&lon=${p.lon.toFixed(6)}&zoom=18&addressdetails=1&accept-language=ko`,8000,sig)});
  nmQ=run.catch(()=>null);return run;
}
/* 산봉우리는 0.1° 칸 단위로 한 번만 받아 두고 거리 계산은 앱에서 */
const peakTiles=new Map();
function peaksAround(p){
  const ks=[];const tx=Math.floor(p.lon*10),ty=Math.floor(p.lat*10);
  for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){const x=tx+dx,y=ty+dy,cx=(x+.5)/10,cy=(y+.5)/10;
    if(Math.abs(cx-p.lon)<.11&&Math.abs(cy-p.lat)<.1)ks.push([x,y])}
  return Promise.all(ks.map(([x,y])=>{const k=x+','+y;if(peakTiles.has(k))return peakTiles.get(k);
    const q=`[out:json][timeout:12];node[natural=peak][name](${(y/10).toFixed(1)},${(x/10).toFixed(1)},${((y+1)/10).toFixed(1)},${((x+1)/10).toFixed(1)});out 300;`;
    const pr=getJSON('https://overpass-api.de/api/interpreter?data='+encodeURIComponent(q),15000).then(d=>{
      if(!d||!Array.isArray(d.elements)){peakTiles.delete(k);return []}
      return d.elements.filter(e=>typeof e.lat==='number'&&e.tags).map(e=>({lat:e.lat,lon:e.lon,name:str(e.tags['name:ko'])||str(e.tags.name),ele:Math.round(parseFloat(e.tags.ele))||0})).filter(e=>e.name)});
    peakTiles.set(k,pr);return pr})).then(a=>a.flat());
}
function nearestPeak(list,p){let best=null;for(const e of list){const r=relation(e,p);if(r.d<=5000&&(!best||r.d<best.d))best={name:e.name,ele:e.ele,d:r.d,dir:r.dir}}return best}
/* 읍·면·동: 앱에 담긴 행정동 경계(통계청 SGIS)로 인터넷 없이 정확히 찾는다 */
let EMD=null,emdP=null;
function loadEmd(){return emdP||(emdP=fetch('emd.json').then(r=>r.json()).then(d=>{const Q=d.q;
  EMD=d.f.map(f=>({d:f.d,s:f.s,g:f.g,b:f.b,r:f.r.map(a=>{const o=new Int32Array(a.length);let x=a[0],y=a[1];o[0]=x;o[1]=y;for(let i=2;i<a.length;i+=2){x+=a[i];y+=a[i+1];o[i]=x;o[i+1]=y}return o})}));EMD.q=Q;return EMD}).catch(()=>{emdP=null;return null}))}
function pipF(x,y,r){let c=false;const n=r.length;for(let i=0,j=n-2;i<n;j=i,i+=2){const xi=r[i],yi=r[i+1],xj=r[j],yj=r[j+1];if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)c=!c}return c}
async function emdAt(p){const E=await loadEmd();if(!E)return null;const x=p.lon*E.q,y=p.lat*E.q;
  for(const f of E){const b=f.b;if(x<b[0]||x>b[2]||y<b[1]||y>b[3])continue;let c=false;for(const r of f.r)if(pipF(x,y,r))c=!c;if(c)return {sido:f.s,sgg:f.g,dong:f.d}}return null}
const emdTxt=e=>`${e.sido} ${e.sgg} ${e.dong}`;
/* 카카오 주소(지번·도로명): 사용자가 넣은 REST API 키로. 앱(APK)에서는 앱이 직접 요청 */
const KAKAO_BUILTIN='';  /* 배포용 기본 키: APK를 만들 때 build.sh가 채운다 */
const KAKAO_JS='a8651bd5bb0f5f11ed9d07a8a03f8d2c';  /* 웹(아이폰)용 JavaScript 키: 등록한 웹 주소에서만 동작해서 공개돼도 안전. 배포 때 채운다 */
const kakaoKey=()=>store.get('kakao','')||KAKAO_BUILTIN||(KAKAO_JS&&!NATIVE?'js:'+KAKAO_JS:'');
let kSdkP=null;
function kakaoSdk(js){return kSdkP||(kSdkP=new Promise((ok,no)=>{const sc=document.createElement('script');
  sc.src=`https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(js)}&libraries=services&autoload=false`;
  sc.onload=()=>{try{kakao.maps.load(()=>ok(new kakao.maps.services.Geocoder()))}catch(e){no(e)}};sc.onerror=()=>no(new Error('sdk'));document.head.append(sc)}).catch(e=>{kSdkP=null;throw e}))}
function kakaoViaSdk(p,js){return kakaoSdk(js).then(g=>new Promise(ok=>{const t=setTimeout(()=>ok({code:0}),8000);
  g.coord2Address(p.lon,p.lat,(res,st)=>{clearTimeout(t);const S=kakao.maps.services.Status;ok(st===S.OK?{code:200,d:{documents:res}}:st===S.ZERO_RESULT?{code:200,d:{documents:[]}}:{code:500})})})).catch(()=>({code:403}))}
let kakaoState='',kId=0;const kWait=new Map();
window.__kakaoRes=(id,code,body)=>{const f=kWait.get(id);if(f){kWait.delete(id);f(code,body)}};
function kakaoRaw(p,key,sig){if(key.startsWith('js:'))return kakaoViaSdk(p,key.slice(3));return kakaoReq('geo/coord2address',`x=${p.lon.toFixed(6)}&y=${p.lat.toFixed(6)}`,key,sig)}
function kakaoReq(path,q,key,sig){
  if(NATIVE&&(NATIVE.kakaoApi||(NATIVE.kakaoGet&&path==='geo/coord2address')))return new Promise(ok=>{const id=++kId,t=setTimeout(()=>{kWait.delete(id);ok({code:0})},10000);
    kWait.set(id,(code,body)=>{clearTimeout(t);let d=null;try{d=JSON.parse(body)}catch(e){}ok({code,d})});NATIVE.kakaoApi?NATIVE.kakaoApi(id,path,q,key):NATIVE.kakaoGet(id,q,key)});
  const ac=new AbortController(),t=setTimeout(()=>ac.abort(),8000),off=()=>ac.abort();sig&&sig.addEventListener('abort',off,{once:true});
  return fetch(`https://dapi.kakao.com/v2/local/${path}.json?`+q,{headers:{Authorization:'KakaoAK '+key},signal:ac.signal})
    .then(async r=>({code:r.status,d:await r.json().catch(()=>null)})).catch(()=>({code:sig&&sig.aborted?-1:0})).finally(()=>{clearTimeout(t);sig&&sig.removeEventListener('abort',off)});
}
async function kakaoAddr(p,sig,key=kakaoKey()){if(!key)return null;const {code,d}=await kakaoRaw(p,key,sig);if(code===-1)return null;
  kakaoState=code===200?'ok':code===401?'bad':code===403?'off':code===429?'limit':code===0?'net':'err';
  if(code!==200||!d||!Array.isArray(d.documents))return null;if(!d.documents.length)return {none:true};
  const x=d.documents[0],a=x.address,r=x.road_address;
  return {jibun:a?str(a.address_name):'',road:r?[str(r.address_name),str(r.building_name)&&`(${str(r.building_name)})`].filter(Boolean).join(' '):''}}
const KMSG={ok:'연결됨 · 지번·도로명 주소를 알려줘요',bad:'키가 맞지 않아요. REST API 키인지 확인해 주세요.',off:'카카오맵 사용 설정이 꺼져 있거나, 이 웹 주소가 카카오에 등록되지 않았어요.',limit:'오늘 쓸 수 있는 양을 다 썼어요. 내일 다시 됩니다.',net:'카카오에 연결하지 못했어요. 인터넷을 확인해 주세요.',err:'카카오 주소 서비스에 문제가 있어요.'};
function kakaoOpenSt(){const e=$('#kOpenSt');if(e)e.textContent=kakaoKey()?(kakaoState&&kakaoState!=='ok'?'확인 필요':'켜짐'):'꺼짐'}
$('#kOpen').onclick=e=>{e.preventDefault();$('#kKey').value=store.get('kakao','');$('#kKey').placeholder=(KAKAO_BUILTIN||KAKAO_JS)?'앱 기본 키 사용 중 (따로 넣지 않아도 돼요)':'REST API 키 붙여넣기';const st=$('#kSt');st.className='kst';st.textContent=kakaoKey()&&kakaoState?KMSG[kakaoState]||'':'';if(kakaoState==='ok')st.classList.add('ok');else if(kakaoState)st.classList.add('bad');openSheet('#kSheet')};
$('#kDel').onclick=()=>{store.set('kakao','');$('#kKey').value='';kakaoState='';placeCache.clear();officeCache.clear();office=null;const st=$('#kSt');st.className='kst';st.textContent=(KAKAO_BUILTIN||KAKAO_JS)?'내 키를 지웠어요. 앱 기본 키로 계속 알려줘요.':'지웠어요. 읍·면·동까지만 알려줘요.';kakaoOpenSt();refreshPlaces()};
$('#kSave').onclick=async()=>{const key=$('#kKey').value.replace(/\s+/g,'');const st=$('#kSt');st.className='kst';
  if(!/^[0-9a-f]{32}$/i.test(key)){st.classList.add('bad');st.textContent='REST API 키는 영문·숫자 32자예요. 다시 붙여넣어 주세요.';return}
  st.textContent='확인 중…';const k=await kakaoAddr({lat:36.8057,lon:128.6240},null,key);
  if(k){store.set('kakao',key);placeCache.clear();officeCache.clear();office=null;st.classList.add('ok');st.textContent='연결됨 · 예) 영주시청: '+(k.road||k.jibun||'');kakaoOpenSt();refreshPlaces()}
  else{st.classList.add('bad');st.textContent=KMSG[kakaoState]||'확인하지 못했어요.'}};
function refreshPlaces(){if(center1&&$('#m1Addr'))map1Move(center1,true);if(placeFor)loadPlace(placeFor)}
kakaoOpenSt();
/* lookup(p, cb): cb(place, done)를 여러 번 부른다. 돌려받은 함수를 부르면 취소 */
function lookup(p,cb){
  const k=p.lat.toFixed(4)+','+p.lon.toFixed(4),ac=new AbortController(),sig=ac.signal;
  const hit=placeCache.get(k);if(hit){queueMicrotask(()=>{if(!sig.aborted)cb(hit,true)});return()=>ac.abort()}
  const key=kakaoKey(),out={addr:'',rough:true,exact:false,roadAddr:'',road:'',near:'',peak:null,peakDone:false,emdDone:false,roadDone:false,kakaoDone:!key};
  const emit=()=>{if(sig.aborted)return;out.addrDone=out.emdDone&&out.roadDone&&out.kakaoDone;const done=out.addrDone&&out.peakDone;if(done&&out.addr&&!out.rough)placeCache.set(k,{...out});cb({...out},done)};
  /* ① 읍·면·동(앱 자료, 정확) → 없으면(바다·국외) 인터넷 주소로 대신 */
  emdAt(p).then(async e=>{
    if(e){if(!out.exact)out.addr=emdTxt(e);out.rough=false;dongCache.set(p.lat.toFixed(3)+','+p.lon.toFixed(3),e.dong)}
    else{const s=await revGeo(p);if(s&&!out.exact)out.addr=s}
    out.emdDone=true;emit()});
  /* ② 가까운 길·건물 이름만 OpenStreetMap에서 (행정구역 이름은 OSM 것을 쓰지 않는다: 리·동이 틀리게 나오는 경우가 있음) */
  nominatim(p,sig).then(nm=>{
    if(nm&&nm.address){const a=nm.address;out.road=str(a.road);
      const n=str(nm.name),close=+nm.lat&&relation({lat:+nm.lat,lon:+nm.lon},p).d<=300;
      if(n&&close&&nm.addresstype!=='road'&&n!==out.road&&!/(시|군|구|읍|면|동|리|도)$/.test(n))out.near=n}
    out.roadDone=true;emit()});
  /* ③ 카카오(키가 있을 때): 지번·도로명 주소 */
  if(key)kakaoAddr(p,sig,key).then(k=>{if(k&&k.jibun){out.addr=k.jibun;out.exact=true;out.rough=false}if(k&&k.road)out.roadAddr=k.road;out.kakaoDone=true;kakaoOpenSt();emit()});
  peaksAround(p).then(l=>{out.peak=nearestPeak(l,p);out.peakDone=true;emit()});
  return()=>ac.abort();
}
const peakTxt=pk=>!pk?'':pk.d<60?`${pk.name}${pk.ele?`(${pk.ele.toLocaleString()}m)`:''} 정상 부근`:`${pk.name}${pk.ele?`(${pk.ele.toLocaleString()}m)`:''}에서 ${pk.dir}쪽 ${fmtD(pk.d)}`;
const addrTxt=pl=>!pl?'':[pl.addr,pl.near&&`(${pl.near} 근처)`].filter(Boolean).join(' ');
let curPlace=null,placeFor=null,stopPlace=null;
/* 불 위치(또는 내 위치) 주소: 바뀌는 즉시 이전 내용을 지운다 */
function loadPlace(p){
  if(stopPlace)stopPlace();placeFor=p;curPlace=null;renderPlace();renderCall();
  stopPlace=lookup(p,(pl,done)=>{if(placeFor!==p)return;curPlace={...pl,done};renderPlace();renderCall();if(pl.addrDone)updateJur(p)});
}
function renderPlace(){
  const el=$('#fAddr');if(!el)return;const pl=curPlace;
  if(!pl||!pl.addr){el.textContent='주소 찾는 중…';return}
  el.innerHTML='';
  const add=(l,v,c)=>{if(!v)return;const d=document.createElement('div');d.className='kv';const a=document.createElement('span');a.className='rl';a.textContent=l;const b=document.createElement('b');b.textContent=v;if(c)b.style.opacity='.6';d.append(a,b);el.append(d)};
  add('주소',addrTxt(pl),!pl.emdDone&&!pl.exact);if(pl.roadAddr)add('도로명',pl.roadAddr);else add('가까운 길',pl.roadDone?pl.road:'찾는 중…',!pl.roadDone);add('가까운 산',pl.peakDone?peakTxt(pl.peak):'찾는 중…',!pl.peakDone);
  if(!kakaoKey()||(kakaoState&&kakaoState!=='ok')){const h=document.createElement('button');h.type='button';h.className='khint';
    h.textContent=kakaoKey()?'카카오 주소 확인 필요 · '+(KMSG[kakaoState]||''):'번지까지 정확한 주소 보기 (카카오 설정)';h.onclick=()=>$('#kOpen').click();el.append(h)}
}

/* ── 관할 시·군·구 (앱에 담긴 경계 자료, 인터넷 없이 동작) ── */
let SGG=null,PH=null;
async function loadJur(){if(SGG)return;
  try{SGG=await (await fetch('sigungu.json')).json()}catch(e){SGG=[]}
  try{PH=await (await fetch('phones.json')).json()}catch(e){PH={}}}
function pip(x,y,r){let c=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const[xi,yi]=r[i],[xj,yj]=r[j];if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)c=!c}return c}
async function jurisdiction(p){await loadJur();return SGG.filter(f=>f.r.some(r=>pip(p.lon,p.lat,r))).map(f=>({sido:f.s,sgg:f.n}))}
const officeName=j=>j.sgg.split(' ').pop()+'청';
function phoneFor(j,dong){if(!PH)return null;for(const k of [dong&&`${j.sido} ${j.sgg} ${dong}`,`${j.sido} ${j.sgg}`])if(k&&PH[k])return PH[k];return null}
let jur=null;
async function updateJur(p){
  const hits=await jurisdiction(p);if(p!==(fire||me))return;
  const dong=dongCache.get(p.lat.toFixed(3)+','+p.lon.toFixed(3))||'';
  if(!hits.length){jur=null;$('#fJur').textContent='관할: 국내 시·군·구 범위 밖';renderJur();return}
  const j=hits[0];jur={...j,dong,edge:hits.length>1?hits.map(h=>h.sgg).join(' 또는 '):''};
  $('#fJur').textContent=jur.edge?`관할: ${j.sido} ${jur.edge} 경계 부근`:`관할: ${j.sido} ${j.sgg}${dong&&!j.sgg.includes(dong)?' '+dong:''}`;
  renderJur();renderCall();updateOffice(p);
}
/* 관할 읍·면·동 행정복지센터 대표전화: 카카오 장소 정보에 등록된 번호만 쓰고, 없으면 찾기 링크 */
const officeCache=new Map();let office=null;
const OFFICE_RE=/(행정복지센터|주민센터|읍사무소|면사무소|동사무소)$/;
function kakaoPlaces(q,p,key){
  if(key.startsWith('js:'))return kakaoSdk(key.slice(3)).then(()=>new Promise(ok=>{const t=setTimeout(()=>ok({code:0}),8000);
    new kakao.maps.services.Places().keywordSearch(q,(res,st)=>{clearTimeout(t);const S=kakao.maps.services.Status;ok(st===S.OK?{code:200,d:{documents:res}}:st===S.ZERO_RESULT?{code:200,d:{documents:[]}}:{code:500})},
      {location:new kakao.maps.LatLng(p.lat,p.lon),radius:20000,sort:kakao.maps.services.SortBy.DISTANCE})})).catch(()=>({code:403}));
  return kakaoReq('search/keyword',`query=${encodeURIComponent(q)}&x=${p.lon.toFixed(6)}&y=${p.lat.toFixed(6)}&radius=20000&sort=distance`,key);
}
async function findOffice(e,p){
  const k=`${e.sido} ${e.sgg} ${e.dong}`;if(officeCache.has(k))return officeCache.get(k);
  const key=kakaoKey();if(!key)return {status:'nokey'};
  const dn=e.dong.replace(/\s/g,''),city=e.sgg.split(' ')[0];
  for(const q of [`${e.sgg} ${e.dong} 행정복지센터`,`${e.sgg} ${e.dong} ${/읍$/.test(dn)?'읍사무소':/면$/.test(dn)?'면사무소':'주민센터'}`]){
    const {code,d}=await kakaoPlaces(q,p,key);if(code!==200||!d||!Array.isArray(d.documents))return {status:'err'};
    const hit=d.documents.find(x=>{const n=str(x.place_name).replace(/\s/g,'');return n.includes(dn)&&OFFICE_RE.test(n)&&!/(분소|출장소|별관|민원실|센터점)/.test(n)&&str(x.phone)&&str(x.address_name).includes(city)});
    if(hit){const o={status:'ok',name:str(hit.place_name),tel:str(hit.phone)};officeCache.set(k,o);return o}}
  const o={status:'none'};officeCache.set(k,o);return o;
}
async function updateOffice(p){
  const e=await emdAt(p);if(p!==(fire||me))return;
  if(!e){office=null;renderJur();return}
  if(office&&office.key===emdTxt(e)&&office.status!=='err')return;
  office={key:emdTxt(e),sgg:e.sgg,dong:e.dong,status:'loading'};renderJur();
  const o=await findOffice(e,p);if(!office||office.key!==emdTxt(e))return;
  office={...office,...o};renderJur();
}
function renderJur(){
  const c=$('#jCard');if(!jur&&!office){c.innerHTML='';return}
  let h='';
  if(office){const nm=`${office.dong} 행정복지센터`;
    if(office.status==='ok')h+=`<button class="btn full dark col" id="oCall"><span>관할 ${esc(office.name)}에 전화</span><small>${esc(office.tel)}</small></button>`;
    else if(office.status==='loading')h+=`<div class="jbox"><b>관할 ${esc(nm)}</b><span class="note">대표전화 찾는 중…</span></div>`;
    else h+=`<div class="jbox"><b>관할 ${esc(nm)}</b><span class="note">${office.status==='nokey'?'번호를 찾으려면 홈 화면의 정확한 주소 설정이 필요해요.':'대표전화를 찾지 못했어요.'}</span><a class="btn full" href="https://www.google.com/search?q=${encodeURIComponent(office.sgg+' '+nm+' 전화번호')}">${esc(nm)} 전화번호 찾기</a></div>`}
  if(jur){const name=officeName(jur),ph=phoneFor(jur,jur.dong);
    if(ph&&ph.tel)h+=`<button class="btn full col" id="jCall"><span>관할 ${esc(ph.name||name)}에 전화</span><small>${esc(ph.tel)}</small></button>`;
    else h+=`<a class="btn full" href="https://www.google.com/search?q=${encodeURIComponent(`${jur.sido} ${jur.sgg}청 대표전화`)}">관할 ${esc(name)} 대표전화 찾기</a>`}
  h+=`<p class="note">산불은 <b>119 신고가 먼저</b>입니다. 읍·면·동 대표전화는 근무 시간이 아니면 받지 않을 수 있어요.</p>`;
  c.innerHTML=`<div class="jlist">${h}</div>`;
  const oc=$('#oCall');if(oc)oc.onclick=()=>callNow(office.tel.replace(/[^0-9]/g,''));
  const jc=$('#jCall');if(jc){const ph=phoneFor(jur,jur.dong);jc.onclick=()=>callNow(ph.tel)}
}

/* ── 위치 보며 전화 ── */
const KD='공일이삼사오육칠팔구';
const spell=g=>g?g.split(' ').map((w,i)=>i?[...w].map(d=>KD[+d]).join('·'):[...w].join('·')).join('  /  '):'';
function callInfo(){
  const p=fire||me;if(!p)return {title:'산불 신고',body:'위치를 확인하지 못했어요. 주변 표지판이나 등산로 이름을 알려주세요.'};
  const pl=placeFor===p?curPlace:null,g=gridNo(p.lat,p.lon),a=pl&&pl.addr?addrTxt(pl):jur?`${jur.sido} ${jur.edge||jur.sgg}${jur.dong&&!jur.edge?' '+jur.dong:''}`:addrCache.get(p.lat.toFixed(3)+','+p.lon.toFixed(3))||'';
  let rel='';if(fire&&me){const r=relation(me,fire);if(r.d>=30)rel=`제 위치에서 ${r.dir}쪽 ${fmtD(r.d)}`}
  return {title:`산불 신고 위치 ${g||''}`.trim(),body:[g&&'국가지점번호 '+g,a,pl&&(pl.roadAddr?'도로명 '+pl.roadAddr:pl.road&&'가까운 길 '+pl.road),pl&&peakTxt(pl.peak),rel].filter(Boolean).join(' · ')};
}
let wake=null;
function callNow(num){
  const i=callInfo();
  if(NATIVE&&NATIVE.callWithInfo){NATIVE.callWithInfo(num,i.title,i.body);return}
  location.href='tel:'+num;
}
function renderCall(){
  const p=fire||me,g=p?gridNo(p.lat,p.lon):null;
  $('#cGrid').textContent=g||(p?'국내 범위 밖':'위치 찾는 중…');$('#cRead').innerHTML=spell(g).split('  /  ').map(w=>`<span style="white-space:nowrap">${esc(w)}</span>`).join(' / ');
  const a=jur?`${jur.sido} ${jur.edge?jur.edge+' 경계 부근':jur.sgg}${jur.dong&&!jur.edge&&!jur.sgg.includes(jur.dong)?' '+jur.dong:''}`:(p?addrCache.get(p.lat.toFixed(3)+','+p.lon.toFixed(3))||'':'');
  const pl=p&&placeFor===p?curPlace:null,full=pl&&pl.addr?addrTxt(pl):a;
  $('#cAddr').textContent=full?`주소는 ${full}${fire?' 근처입니다.':'입니다.'}`:'';
  const extra=[pl&&(pl.roadAddr?`도로명 주소는 ${pl.roadAddr}입니다.`:pl.road&&`가까운 길은 ${pl.road}입니다.`),pl&&pl.peak&&`${peakTxt(pl.peak)}입니다.`].filter(Boolean).join(' ');
  $('#cPeak').textContent=extra;$('#cPeak').hidden=!extra;
  let rel='';if(fire&&me){const r=relation(me,fire);rel=r.d>=30?`제 위치에서 ${r.dir}쪽으로 ${fmtD(r.d)} 떨어진 곳입니다.`:'제가 있는 곳 바로 근처입니다.'}
  $('#cRel').textContent=rel;$('#cRel').hidden=!rel;
  $('#cCond').textContent=conds.size?[...conds].join(', ')+'.':'';$('#cCond').hidden=!conds.size;
  $('#cWho').textContent=fire?'불 위치':'내 위치';
  $('#cLL').textContent=p?`좌표 ${ll(p)}${me&&!fire?` (오차 약 ${Math.round(me.acc)}m)`:''}`:'';
}
async function updateJurFor(p){const hits=await jurisdiction(p);const dong=dongCache.get(p.lat.toFixed(3)+','+p.lon.toFixed(3))||'';jur=hits.length?{...hits[0],dong,edge:hits.length>1?hits.map(h=>h.sgg).join(' 또는 '):''}:null}

/* ── 지역 ── */
const RC={"서울":[37.566,126.978],"부산":[35.180,129.075],"대구":[35.871,128.601],"인천":[37.456,126.705],"광주":[35.160,126.851],"대전":[36.350,127.385],"울산":[35.539,129.311],"세종":[36.480,127.289],"경기":[37.275,127.009],"강원":[37.885,127.730],"충북":[36.635,127.491],"충남":[36.659,126.673],"전북":[35.820,127.109],"전남":[34.816,126.463],"경북":[36.576,128.505],"경남":[35.238,128.692],"제주":[33.489,126.498]};
let region=store.get('region','내 위치');if(region!=='내 위치'&&!RC[region])region='내 위치';
$('#regList').innerHTML=['내 위치',...Object.keys(RC)].map(r=>`<button data-r="${r}" aria-pressed="${r===region}">${r}</button>`).join('');
$('#regChip').onclick=()=>openSheet('#regSheet');
$('#regList').onclick=e=>{const b=e.target.closest('[data-r]');if(!b)return;region=b.dataset.r;store.set('region',region);
  $$('#regList button').forEach(x=>x.setAttribute('aria-pressed',x===b));closeSheets();loadWeather(true)};

/* ── 날씨·위험도 ── */
const LV=[{n:'낮음',c:'#3e9b5c',t:'불이 잘 붙지 않는 날입니다. 그래도 산에 화기는 가져가지 마세요.'},
 {n:'보통',c:'#d39b1b',t:'마른 낙엽에 불이 붙을 수 있습니다. 산 근처에서 불씨를 만들지 마세요.'},
 {n:'높음',c:'#e8711b',t:'작은 불씨도 빠르게 번집니다. 소각과 취사를 하지 마세요.'},
 {n:'매우 높음',c:'#d9331a',t:'불이 나면 걷잡을 수 없습니다. 입산을 미루고 화기를 멀리하세요.'}];
const riskScore=w=>Math.round(cl((70-w.hum)/55,0,1)*40+cl(w.wind/12,0,1)*30+cl(w.dry/10,0,1)*20+cl(w.temp/30,0,1)*10);
async function getWX(lat,lon){
  const q=new URLSearchParams({latitude:lat,longitude:lon,current:'temperature_2m,relative_humidity_2m,wind_speed_10m',daily:'precipitation_sum',past_days:20,forecast_days:1,wind_speed_unit:'ms',timezone:'Asia/Seoul'});
  const ac=new AbortController(),tm=setTimeout(()=>ac.abort(),12000);
  try{const r=await fetch('https://api.open-meteo.com/v1/forecast?'+q,{signal:ac.signal});if(!r.ok)throw 0;
    const d=await r.json(),c=d.current,rain=d.daily.precipitation_sum;let dry=0;
    for(let i=rain.length-1;i>=0;i--){if(rain[i]!=null&&rain[i]>=1)break;dry++}
    return {hum:+c.relative_humidity_2m,wind:+c.wind_speed_10m,temp:+c.temperature_2m,dry,at:Date.now()};
  }finally{clearTimeout(tm)}
}
let W=null,simOn=false,wxSeq=0;
function setSliders(w){[['sH','hum'],['sW','wind'],['sD','dry'],['sT','temp']].forEach(([id,k])=>$('#'+id).value=w[k])}
function readSliders(){return {hum:+$('#sH').value,wind:+$('#sW').value,dry:+$('#sD').value,temp:+$('#sT').value}}
function renderRisk(w,live){
  const sc=riskScore(w),i=sc<25?0:sc<50?1:sc<72?2:3,L=LV[i];
  $('#lv').textContent=L.n;$('#lv').classList.remove('wait');$('#score').textContent=`위험 점수 ${sc} / 100`;$('#adv').textContent=L.t;
  $('#wT').textContent=Math.round(w.temp);$('#wH').textContent=Math.round(w.hum);$('#wW').textContent=(+w.wind).toFixed(1);$('#wD').textContent=w.dry+'일';
  $('#oH').textContent=Math.round(w.hum)+'%';$('#oW').textContent=(+w.wind).toFixed(1)+' m/s';$('#oD').textContent=w.dry+'일';$('#oT').textContent=Math.round(w.temp)+'℃';
  drawScene(sc/100,i);
}
function drawScene(f,i){
  const mix=(a,b)=>'rgb('+a.map((v,k)=>Math.round(v+(b[k]-v)*f)).join(',')+')';
  const s1=mix([88,150,196],[120,52,40]),s2=mix([200,226,232],[238,150,80]);
  const cx=262,cy=128,r=58,P=a=>[cx-r*Math.cos(a*Math.PI),cy-r*Math.sin(a*Math.PI)];
  const seg=[[0,.25],[.25,.5],[.5,.72],[.72,1]].map((g,k)=>{const[a,b]=[P(g[0]+.008),P(g[1]-.008)];return `<path d="M${a[0]} ${a[1]}A${r} ${r} 0 0 1 ${b[0]} ${b[1]}" stroke="${LV[k].c}" stroke-width="16" fill="none"/>`}).join('');
  const n=P(f),nx=cx+(n[0]-cx)*.8,ny=cy+(n[1]-cy)*.8;
  const tree=(x,y,k,c)=>`<g transform="translate(${x} ${y}) scale(${k})"><rect x="-2" y="-2" width="4" height="9" fill="#3b2617"/><path d="M0-34L12-9H-12Z M0-24L14 1H-14Z" fill="${c}"/><path d="M0-34L12-9H4Z M0-24L14 1H5Z" fill="#0002"/></g>`;
  let trees='';for(let k=0;k<11;k++)trees+=tree(10+k*38+(k%2)*8,248+(k%3)*8,.9+(k%3)*.15,k%2?'#1d5636':'#286a43');
  const smoke=i>=2?`<g fill="#5d544d" opacity="${(f-.35)*1.2}">${[0,1,2].map(k=>`<circle cx="${70+k*26}" cy="${150-k*30}" r="${18+k*10}"/>`).join('')}</g>`:'';
  $('#scene').innerHTML=`<defs><linearGradient id="sk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s1}"/><stop offset="1" stop-color="${s2}"/></linearGradient></defs>
  <rect width="400" height="280" fill="url(#sk)"/>${smoke}
  <path d="M0 210L70 150L120 190L190 120L260 200L330 160L400 200V280H0Z" fill="#4f8462"/><path d="M190 120L260 200H225Z" fill="#0002"/>
  <path d="M0 240Q120 205 230 228T400 222V280H0Z" fill="#245a3a"/>${trees}
  <g><rect x="258" y="128" width="8" height="120" fill="#4a3020"/>
  <rect x="192" y="56" width="140" height="88" rx="12" fill="#fff8e6" stroke="#2e2115" stroke-width="4"/>${seg}
  <line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="#1c1c1c" stroke-width="5" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="7" fill="#1c1c1c"/></g>`;
}
async function loadWeather(force){
  const my=++wxSeq,meta=$('#wxMeta');simOn=false;$('#sim').open=false;
  $('#regName').textContent=region;
  const key='wx-'+region,old=store.get(key,null);
  if(old&&!force&&Date.now()-old.at<18e5){W=old;setSliders(W);renderRisk(W);meta.textContent=metaTxt(W,'실시간');return}
  meta.textContent=region==='내 위치'?'위치 확인 중…':'날씨 불러오는 중…';if(!W){$('#lv').textContent='확인 중';$('#lv').classList.add('wait');$('#score').textContent=''}
  try{
    let c;if(region==='내 위치'){const p=await locate(false);c=[p.lat,p.lon];revGeo(p).then(a=>{if(a&&region==='내 위치'&&my===wxSeq)$('#regName').textContent=a.split(' ').slice(-2).join(' ')})}else c=RC[region];
    if(my!==wxSeq)return;meta.textContent='날씨 불러오는 중…';
    const w=await getWX(c[0],c[1]);if(my!==wxSeq)return;
    W=w;store.set(key,w);setSliders(w);renderRisk(w);meta.textContent=metaTxt(w,'실시간');
  }catch(e){
    if(my!==wxSeq)return;
    if(old){W=old;setSliders(old);renderRisk(old);meta.textContent=metaTxt(old,'저장된 값');return}
    meta.textContent=e&&e.code===1?'위치 권한이 없어요. 오른쪽 위에서 지역을 골라 주세요.':'날씨를 불러오지 못했어요. 인터넷을 확인해 주세요.';
    $('#adv').textContent='날씨를 받으면 위험도를 보여드립니다. 아래 "날씨를 바꿔 위험도 보기"로 직접 넣어볼 수도 있어요.';
    if(!W){const d={hum:45,wind:3,dry:3,temp:10};setSliders(d);drawScene(.3,1);$('#lv').textContent='확인 못 함';$('#lv').classList.add('wait');$('#score').textContent='새로고침을 눌러 다시 시도하세요'}
  }
}
const metaTxt=(w,l)=>`${l} · ${new Date(w.at).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'numeric',minute:'2-digit'})} · Open-Meteo`;
$('#wxRe').onclick=()=>loadWeather(true);
['sH','sW','sD','sT'].forEach(id=>$('#'+id).addEventListener('input',()=>{simOn=true;renderRisk(readSliders());$('#wxMeta').textContent='직접 바꾼 값으로 보는 중';}));
$('#sim').addEventListener('toggle',()=>{if(!$('#sim').open&&simOn&&W){simOn=false;setSliders(W);renderRisk(W);$('#wxMeta').textContent=metaTxt(W,'실시간')}});

/* ── 산불조심기간 ── */
(()=>{const n=new Date(),y=n.getFullYear(),d=new Date(y,n.getMonth(),n.getDate());
  const P=[['봄철',new Date(y,1,1),new Date(y,4,15)],['가을철',new Date(y,10,1),new Date(y,11,15)]],c=P.find(p=>d>=p[1]&&d<=p[2]);
  if(c)$('#season').innerHTML=`<svg class="i" viewBox="0 0 24 24" style="color:var(--flame)"><path d="M12 3c3 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-5 3-7 1 2 2 3 3 3 0-3-1-5 0-7z"/></svg><span>${c[0]} 산불조심기간 · 끝날 때까지 <b>${Math.round((c[2]-d)/864e5)}일</b></span>`;
  else{const nx=P.map(p=>p[1]).find(t=>t>d)||new Date(y+1,1,1);$('#season').textContent=`다음 산불조심기간까지 ${Math.round((nx-d)/864e5)}일`}})();

/* ── 지도 ── */
const TILES={base:['https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}],
  topo:['https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',{maxZoom:17,subdomains:'abc',attribution:'© OpenStreetMap · OpenTopoMap'}]};
function makeMap(id,noteId,topoBtn,meBtn,onMove){
  if(!window.L){$(noteId).hidden=false;$(noteId).textContent='지도를 불러오지 못했어요. 위치 번호는 그대로 계산됩니다.';return null}
  const start=me||{lat:36.35,lon:127.6};
  const m=L.map(id,{zoomControl:false,attributionControl:true}).setView([start.lat,start.lon],me?15:7);
  let layer=null,ok=0,bad=0;
  const setLayer=k=>{if(layer)m.removeLayer(layer);layer=L.tileLayer(...TILES[k]).addTo(m);
    layer.on('tileload',()=>{ok++;$(noteId).hidden=true});layer.on('tileerror',()=>{if(++bad>4&&!ok){$(noteId).hidden=false;$(noteId).textContent='지도 그림을 불러오지 못했어요(인터넷 확인). 위치 번호는 그대로 계산됩니다.'}})};
  setLayer(store.get('topo',false)?'topo':'base');
  const tb=$(topoBtn);tb.classList.toggle('on',store.get('topo',false));tb.setAttribute('aria-pressed',store.get('topo',false));
  tb.onclick=()=>{const t=!store.get('topo',false);store.set('topo',t);tb.classList.toggle('on',t);tb.setAttribute('aria-pressed',t);setLayer(t?'topo':'base')};
  let dot=null;
  const showMe=()=>{if(!me)return;if(dot)dot.remove();dot=L.layerGroup([L.circle([me.lat,me.lon],{radius:me.acc,weight:1,color:'#2b7bd6',fillOpacity:.1}),L.circleMarker([me.lat,me.lon],{radius:7,weight:3,color:'#fff',fillColor:'#2b7bd6',fillOpacity:1})]).addTo(m)};
  $(meBtn).onclick=()=>{toast('내 위치를 찾는 중…');locate(true).then(p=>{showMe();m.setView([p.lat,p.lon],16)}).catch(e=>toast(e&&e.code===1?'위치 권한을 허용해 주세요.':'위치를 찾지 못했어요.'))};
  meWaiters.push(()=>{showMe()});showMe();
  let t;m.on('move',()=>{const c=m.getCenter();onMove({lat:c.lat,lon:c.lng},false)});
  m.on('moveend',()=>{clearTimeout(t);t=setTimeout(()=>{const c=m.getCenter();onMove({lat:c.lat,lon:c.lng},true)},400)});
  m.showMe=showMe;
  return m;
}
let map1=null,map2=null,center1=null;
let stop1=null;
function map1Move(p,end){center1=p;const g=gridNo(p.lat,p.lon);$('#m1Grid').textContent=g||'국내 범위 밖';$('#m1LL').textContent='위도·경도 '+ll(p);
  if(stop1){stop1();stop1=null}
  if(!end){$('#m1Addr').textContent='주소 확인 중…';return}
  stop1=lookup(p,(pl,done)=>{if(center1!==p)return;
    const t=[addrTxt(pl),pl.roadAddr?'도로명 '+pl.roadAddr:pl.road&&'가까운 길 '+pl.road,pl.peakDone?peakTxt(pl.peak):''].filter(Boolean).join(' · ');
    $('#m1Addr').textContent=(t||'주소 확인 중…')+(done?'':' (확인 중…)')})}
$('#m1Report').onclick=()=>{fire=center1?{...center1}:null;go('report')};
$('#m1G').onclick=()=>{if(center1)location.href=mapLink(center1)};
$('#m2G').onclick=()=>{if(fire)location.href=mapLink(fire)};
$('#shCall').onclick=()=>{closeSheets();fire=null;go('call')};

/* ── 신고: 불 위치 → 통화 화면 ── */
let fire=null;const conds=new Set();
const COND=['연기만 보여요','불꽃이 보여요','빠르게 번지고 있어요','사람이 다쳤어요','집·마을 가까이예요','등산로 가까이예요'];
$('#conds').innerHTML=COND.map(c=>`<button aria-pressed="false">${c}</button>`).join('');
$('#conds').onclick=e=>{const b=e.target.closest('button');if(!b)return;const on=b.getAttribute('aria-pressed')!=='true';b.setAttribute('aria-pressed',on);on?conds.add(b.textContent):conds.delete(b.textContent);renderCall()};
function fireMove(p,end){fire=p;const g=gridNo(p.lat,p.lon);$('#fGrid').textContent=g||'국내 범위 밖';relText();if(end){updateJur(p);loadPlace(p)}else if(placeFor){if(stopPlace)stopPlace();placeFor=null;curPlace=null;$('#fAddr').textContent='주소 확인 중…'}}
function relText(){
  if(!me){$('#fRel').textContent='내 위치를 찾는 중… (위치 권한을 허용해 주세요)';return}
  if(!fire){$('#fRel').textContent='';return}
  const r=relation(me,fire);
  $('#fRel').textContent=r.d<30?'지금 표시된 곳은 내 위치입니다.':`내 위치에서 ${r.dir}쪽으로 ${fmtD(r.d)}`;
}
$('#toCall').onclick=()=>go('call');
$('#call119').onclick=()=>{navigator.vibrate&&navigator.vibrate(20);callNow('119')};
$('#cMap').onclick=()=>{if(!fire&&me)fire={...me};go('report')};
$('#cG').onclick=()=>{const p=fire||me;if(p)location.href=mapLink(p)};

/* ── 안전 수칙 ── */
const CHECK=['라이터·성냥·버너 등 화기를 두고 간다','담배를 가져가지 않는다','입산통제구역·폐쇄된 등산로인지 확인했다','산불위험예보를 확인했다','휴대전화를 충분히 충전했다','이 앱의 위치 권한을 켜 두었다','가족에게 산행 경로와 하산 시간을 알렸다','취사·야영은 허용된 장소에서만 한다'];
const G={
  check:{t:'입산 전 점검',s:'산에 가기 전에 확인할 8가지',ic:'<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/>'},
  mountain:{t:'산에서 불이 났을 때',s:'대피 방향과 몸 지키기',ic:'<path d="M3 20l6-10 4 6 3-4 5 8z"/>',steps:[["바람 반대 방향으로 대피","불은 바람을 타고 번집니다. 바람이 불어가는 쪽을 피하세요."],["낮은 곳·이미 탄 곳으로","산불은 위로 빨리 올라갑니다. 이미 타버린 곳, 도로, 바위 지대가 안전합니다."],["불길에 갇히면 엎드리기","얼굴을 가리고 낮게 엎드려 연기를 피하세요. 젖은 수건으로 코와 입을 막으세요."],["119에 위치 알리기","이 앱의 신고 버튼을 누르면 국가지점번호가 바로 나옵니다."]]},
  village:{t:'마을로 번질 때',s:'대피 명령과 집 지키기',ic:'<path d="M3 11l9-7 9 7v9H3z"/>',steps:[["안내 방송·재난문자 따르기","대피 명령이 나오면 바로 지정된 대피 장소로 이동하세요."],["창문·문 닫고 가스 잠그기","불씨가 들어오지 않게 하고 가스 밸브를 잠급니다."],["거동이 불편한 이웃과 함께","노약자와 아이를 먼저 챙기고 이웃에게 알려주세요."],["불이 꺼져도 바로 돌아가지 않기","남은 불씨가 다시 살아날 수 있습니다. 안내가 있을 때 귀가하세요."]]},
  home:{t:'집 근처·농촌에서',s:'소각과 불씨 관리',ic:'<path d="M12 3c3 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-5 3-7 1 2 2 3 3 3 0-3-1-5 0-7z"/>',steps:[["논·밭두렁, 쓰레기 태우지 않기","농부산물은 파쇄하거나 마을 공동 수거를 이용하세요."],["바람 부는 날 불 피우지 않기","건조하고 바람이 강한 날엔 불씨가 멀리 날아갑니다."],["담배꽁초는 끄고 버리기","차창 밖으로 꽁초를 던지지 마세요."],["집 주변 낙엽·마른풀 치우기","집과 산 사이에 탈 것이 없는 공간을 만들어 두세요."]]},
  law:{t:'금지 행위와 처벌',s:'「산림보호법」 요약',ic:'<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',laws:[["산림·산림 인접지역에서 불 피우기","마른 낙엽과 풀에 옮겨붙어 순식간에 번집니다","과태료"],["허가 없이 화기·인화물질 가지고 입산","버너·라이터를 쓰다 실수로 불이 납니다","과태료"],["산림 근처 논·밭두렁, 쓰레기 소각","봄·가을 산불의 큰 원인입니다","과태료"],["실수로 산불을 낸 경우(실화)","부주의도 처벌 대상입니다","3년 이하 징역 또는 3천만원 이하 벌금"],["일부러 산불을 낸 경우(방화)","가장 무거운 산림 범죄입니다","징역형 (남의 산림은 7년 이상)"]]},
  season:{t:'산불조심기간',s:'봄 2.1~5.15 · 가을 11.1~12.15',ic:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'}
};
$('#gMenu').innerHTML=Object.entries(G).map(([k,v])=>`<li><button data-go="guide-${k}"><span class="ic"><svg class="i" viewBox="0 0 24 24">${v.ic}</svg></span><span><b>${v.t}</b><small>${v.s}</small></span><svg class="i chev" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button></li>`).join('');
let chk=store.get('check',{});
function checkHtml(){return `<div class="card stack"><div class="meter"><i id="chkBar"></i></div><b id="chkTxt"></b><ul class="check" id="chkList">${CHECK.map((t,i)=>`<li><label><input type="checkbox" data-c="${i}" ${chk[i]?'checked':''}><span>${t}</span></label></li>`).join('')}</ul><button class="btn" id="chkReset">모두 해제</button></div>`}
function chkProg(){const n=CHECK.filter((_,i)=>chk[i]).length;$('#qCheck').textContent=`${n}/${CHECK.length} 완료`;
  if($('#chkBar')){$('#chkBar').style.width=n/CHECK.length*100+'%';$('#chkTxt').textContent=n===CHECK.length?'모두 준비됐어요. 안전한 산행 되세요.':`${CHECK.length}개 중 ${n}개 확인`}}
function guideBody(k){const v=G[k];if(!v)return '';
  if(k==='check')return checkHtml();
  if(v.steps)return `<div class="card"><ol class="num">${v.steps.map(([b,t])=>`<li><div><b>${b}</b>${t}</div></li>`).join('')}</ol></div>`;
  if(v.laws)return `<div class="law">${v.laws.map(([a,b,c])=>`<div><b>${a}</b><p>${b}</p><span class="pen">${c}</span></div>`).join('')}</div><p class="note">「산림보호법」 기준 요약입니다. 과태료 금액과 세부 기준은 법령·지자체 안내를 확인하세요.</p>`;
  if(k==='season')return `<div class="card stack"><div><b>봄철 산불조심기간</b><br>2월 1일 ~ 5월 15일</div><div><b>가을철 산불조심기간</b><br>11월 1일 ~ 12월 15일</div><p class="note">이 기간에는 입산통제구역이 늘고 산림 인접지역 소각이 더 엄격히 단속됩니다. 지역별 통제 정보는 해당 시·군청과 산림청 안내를 확인하세요.</p></div>`;
}
document.addEventListener('change',e=>{const c=e.target.closest('[data-c]');if(!c)return;chk[c.dataset.c]=c.checked;store.set('check',chk);chkProg()});
document.addEventListener('click',e=>{if(e.target.id==='chkReset'){chk={};store.set('check',chk);$$('[data-c]').forEach(x=>x.checked=false);chkProg()}});
chkProg();

/* ── 시트 ── */
/* 시트: 열면 안으로 초점 이동, Tab은 시트 안에서만, 닫으면 연 버튼으로 초점 복귀 */
const FOC='button:not([hidden]),a[href],input,textarea,[tabindex]:not([tabindex="-1"])';
let sheetOpener=null;
function openSheet(s){const el=$(s);if(!el.classList.contains('on'))sheetOpener=document.activeElement;el.classList.add('on');
  const pressed=el.querySelector('[aria-pressed=true]'),first=pressed||el.querySelector('.pan '+FOC.split(',').join(',.pan '));if(first)requestAnimationFrame(()=>first.focus({preventScroll:true}));if(s==='#sheet'){$('#shGrid').textContent=me?(gridNo(me.lat,me.lon)||'—'):'확인 중';if(!me)locate(false).then(p=>$('#shGrid').textContent=gridNo(p.lat,p.lon)||'—').catch(()=>$('#shGrid').textContent='위치 권한 필요')}}
function closeSheets(restore=true){const open=$$('.sheet.on');if(!open.length)return;open.forEach(x=>x.classList.remove('on'));
  const o=sheetOpener;sheetOpener=null;if(restore&&o&&o.isConnected&&o.offsetParent!==null)o.focus({preventScroll:true})}
$('#fab').onclick=()=>{navigator.vibrate&&navigator.vibrate(12);openSheet('#sheet')};
document.addEventListener('click',e=>{const g=e.target.closest('[data-go]');if(g){if(g.dataset.go==='report')fire=null;closeSheets();go(g.dataset.go);return}if(e.target.closest('[data-close]'))closeSheets()});
addEventListener('keydown',e=>{const sh=$('.sheet.on');if(!sh)return;if(e.key==='Escape'){closeSheets();return}
  if(e.key==='Tab'){const f=[...sh.querySelectorAll(FOC)].filter(x=>x.offsetParent!==null);if(!f.length)return;const a=f[0],z=f[f.length-1];
    if(e.shiftKey&&(document.activeElement===a||!sh.contains(document.activeElement))){e.preventDefault();z.focus()}else if(!e.shiftKey&&(document.activeElement===z||!sh.contains(document.activeElement))){e.preventDefault();a.focus()}}});

/* ── 화면 이동 ── */
const TITLES={home:'산불조심',map:'위치 번호 찾기',report:'불 위치 정하기',call:'119 신고 전화',guide:'안전 수칙'};
function go(n){if(location.hash==='#'+n)route();else location.hash=n}
function route(){
  closeSheets(false);
  let n=location.hash.slice(1)||'home';
  const gk=n.startsWith('guide-')?n.slice(6):null;
  if(gk&&!G[gk])n='guide';
  const scr=gk&&G[gk]?'guide-detail':(['home','map','report','call','guide'].includes(n)?n:'home');
  $$('.screen').forEach(s=>s.classList.toggle('on',s.dataset.s===scr));
  $$('.tabs a').forEach(a=>{const on=a.dataset.t===n||(a.dataset.t==='guide'&&gk&&gk!=='law');a.classList.toggle('on',on);on?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current')});
  const ttl=gk&&G[gk]?G[gk].t:TITLES[scr];$('#title').textContent=ttl;document.title=scr==='home'?'산불조심':ttl+' · 산불조심';
  $('#regChip').hidden=scr!=='home';$('#back').hidden=!(scr==='report'||scr==='call'||scr==='guide-detail');
  document.body.classList.toggle('calling',scr==='call');
  if(wake&&scr!=='call'){wake.release().catch(()=>{});wake=null}
  if(scr==='guide-detail'){$('#gBody').innerHTML=guideBody(gk);chkProg()}
  if(scr==='map'){if(!map1)map1=makeMap('map1','#m1Note','#m1Topo','#m1Me',map1Move);else map1.invalidateSize();
    if(map1&&!center1){const c=map1.getCenter();map1Move({lat:c.lat,lon:c.lng},true)}
    if(!me)locate(false).then(p=>{map1&&map1.setView([p.lat,p.lon],15)}).catch(()=>{})}
  if(scr==='report'){
    const start=fire;
    if(!map2)map2=makeMap('map2','#m2Note','#m2Topo','#m2Me',fireMove);else map2.invalidateSize();
    if(map2){if(start)map2.setView([start.lat,start.lon],16);else if(me)map2.setView([me.lat,me.lon],16);const c=map2.getCenter();fireMove({lat:c.lat,lon:c.lng},true)}
    locate(!me).then(p=>{if(map2){map2.showMe();if(!start)map2.setView([p.lat,p.lon],16)}relText()}).catch(e=>{$('#fRel').textContent=e&&e.code===1?'위치 권한이 꺼져 있어요. 휴대폰 설정에서 허용하면 내 위치와 거리를 함께 알려요.':'내 위치를 찾지 못했어요. 지도를 움직여 불 위치만 정해도 됩니다.'});
  }
  if(scr==='call'){
    renderCall();
    if(navigator.wakeLock&&!wake)navigator.wakeLock.request('screen').then(w=>wake=w).catch(()=>{});
    const p0=fire||me;
    if(p0){if(placeFor!==p0)loadPlace(p0);updateJur(p0)}
    if(!me||!fire)locate(!me).then(p=>{if(!fire){loadPlace(p);updateJur(p)}renderCall()}).catch(e=>{if(!fire){$('#cGrid').textContent='위치 못 찾음';$('#cAddr').textContent=e&&e.code===1?'위치 권한이 꺼져 있어요. 주변 노란 표지판의 번호나 등산로 이름을 말해 주세요.':'GPS가 잡히지 않아요. 주변 표지판 번호나 등산로 이름을 말해 주세요.'}});
  }
  scrollTo(0,0);
}
$('#back').onclick=()=>{if(history.length>1)history.back();else go('home')};
addEventListener('hashchange',route);
if(!NATIVE)$('#callTip').textContent='통화가 연결되면 스피커를 켜고 이 화면을 보며 말하세요. 통화 중에 홈 화면으로 나와 이 앱을 다시 열어도 통화는 이어집니다.';
route();loadWeather(false);

/* ── 설치(웹)·오프라인 ── */
if(!NATIVE){
  const standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone;let deferred=null;
  const shown=()=>!standalone&&!store.get('instX',false);
  addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferred=e;if(shown()){$('#instBtn').hidden=false;$('#install').hidden=false}});
  if(shown()&&/iphone|ipad|ipod/i.test(navigator.userAgent)){$('#instTxt').textContent='설치: Safari 공유 버튼 → "홈 화면에 추가"';$('#install').hidden=false}
  $('#instBtn').onclick=async()=>{if(!deferred)return;deferred.prompt();await deferred.userChoice;deferred=null;$('#install').hidden=true};
  $('#instX').onclick=()=>{$('#install').hidden=true;store.set('instX',true)};
  if('serviceWorker' in navigator&&location.protocol==='https:')addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(()=>{}));
}
}
