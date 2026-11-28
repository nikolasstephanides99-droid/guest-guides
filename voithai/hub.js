// VoithAI hub: profession finder, per-profession demo (chat + call), ROI calculator. Runs after common.js.
Object.assign(I,{
 search:'<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
 steth:'<path d="M5 3v6a5 5 0 0 0 10 0V3"/><path d="M10 14v2a5 5 0 0 0 10 0v-2"/><circle cx="20" cy="12" r="2"/>',
 scissors:'<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>',
 paw:'<circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="4" cy="8" r="2"/><path d="M8 14a4 4 0 0 1 8 0c0 2 2 3 2 5a2 2 0 0 1-2 2c-1.5 0-2.5-1-4-1s-2.5 1-4 1a2 2 0 0 1-2-2c0-2 2-3 2-5z"/>',
 car:'<path d="M5 17H3v-4l2-5h14l2 5v4h-2"/><circle cx="7.5" cy="17.5" r="2"/><circle cx="16.5" cy="17.5" r="2"/><path d="M9.5 17.5h5M3 13h18"/>',
 wrench:'<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
 scale:'<path d="M12 3v18M7 21h10M3 7h18M6 7l-3 7a3 3 0 0 0 6 0zM18 7l-3 7a3 3 0 0 0 6 0z"/>',
 utensils:'<path d="M3 2v7a3 3 0 0 0 3 3v10M9 2v7a3 3 0 0 1-3 3M6 2v7M21 15V2a5 5 0 0 0-5 5v6a2 2 0 0 0 2 2h3zm0 0v7"/>',
 bed:'<path d="M2 4v16M2 8h18a2 2 0 0 1 2 2v10M2 17h20M6 8v9"/>',
 home:'<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
 dumbbell:'<path d="M6.5 6.5v11M17.5 6.5v11M3 9v6M21 9v6M6.5 12h11"/>',
 book:'<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
 phone:'<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.5 2.7.7a2 2 0 0 1 1.7 2z"/>',
 play:'<path d="M8 5v14l11-7z" fill="currentColor"/>',
 pause:'<path d="M7 5h3v14H7zM14 5h3v14h-3z" fill="currentColor"/>'
});
const PR=window.PROFS,byId=Object.fromEntries(PR.map(p=>[p.id,p]));
const QT=[
 {el:"Ιατρεία & Υγεία",en:"Health & clinics",ru:"Медицина",he:"רפואה ובריאות",ids:["medical","dental","physio","vet"]},
 {el:"Αισθητική & Κομμωτήρια",en:"Beauty & hair",ru:"Красота и салоны",he:"יופי ומספרות",ids:["aesth","hair"]},
 {el:"Τεχνικοί & Μάστορες",en:"Tradespeople",ru:"Мастера",he:"בעלי מקצוע",ids:["trades"]},
 {el:"Δικηγόροι & Λογιστές",en:"Lawyers & accountants",ru:"Юристы и бухгалтеры",he:"עורכי דין ורו\"ח",ids:["legal"]},
 {el:"Εστίαση & Τουρισμός",en:"Food & tourism",ru:"Рестораны и туризм",he:"מסעדות ותיירות",ids:["food","stay"]},
 {el:"Real Estate",en:"Real estate",ru:"Недвижимость",he:"נדל\"ן",ids:["estate"]},
 {el:"Συνεργεία",en:"Garages",ru:"Автосервисы",he:"מוסכים",ids:["garage"]},
 {el:"Άλλο επάγγελμα",en:"Other profession",ru:"Другая профессия",he:"מקצוע אחר",ids:["other"]}];
let group=-1;
const norm=s=>String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g,"");
let cur="other",query="";
const $=id=>document.getElementById(id);

function pick(id,scroll){
 cur=id;const p=byId[id];
 for(const l in PAGE){PAGE[l].chat=p[l].chat;PAGE[l].chatName=(id==="other"?PAGE[l].own:p[l].n)+" · VoithAI";}
 const wh=waHref(id);document.querySelectorAll("a.wa").forEach(a=>a.href=wh);
 document.querySelectorAll(".pcard").forEach(b=>b.classList.toggle("on",b.dataset.p===id));
 const dl=$("dlink");
 if(p.link){dl.hidden=false;dl.href=p.link+"?lang="+lang;dl.innerHTML=esc(t("pageLink")+" "+p[lang].n)+ico("arrow");}else dl.hidden=true;
 setTab("chat");playChat();
 if(scroll){const d=$("demo").getBoundingClientRect();if(d.top<60||d.bottom>innerHeight)$("demo").scrollIntoView({behavior:"smooth",block:"center"});}
}
function cards(){
 const q=norm(query.trim());let shown=0;
 const html=PR.map(p=>{const hay=norm(p[lang].n+" "+p.el.n+" "+p.en.n+" "+p.ru.n+" "+p.kw);
  const toks=hay.split(/[^\p{L}\p{N}]+/u).filter(x=>x.length>=3),ws=q.split(/\s+/).filter(w=>w.length>=2);
  const hit=p.id==="other"||(q?ws.some(w=>toks.some(tk=>tk.startsWith(w)||(w.startsWith(tk)&&tk.length>=4))):(group<0||QT[group].ids.includes(p.id)));
  if(hit&&p.id!=="other")shown++;
  return '<div class="card pcard'+(p.id===cur?" on":"")+(hit?"":" hide")+(p.id==="other"?" custom":"")+'" data-p="'+p.id+'"><div class="tile">'+ico(p.ico)+'</div><h3>'+esc(p[lang].n)+'</h3><p>'+esc(p[lang].d)+'</p><div class="pact"><button class="more" data-p="'+p.id+'">'+esc(t("demoBtn"))+ico("arrow")+'</button><a class="btn cwa" target="_blank" rel="noopener" href="'+waHref(p.id)+'"><span class="wi">'+WAICON+'</span>'+esc(t("cardCta"))+'</a></div></div>';}).join("");
 $("cards").innerHTML=html;$("nomatch").hidden=!(q&&!shown);
 return shown;
}
function tags(){$("qtags").innerHTML=QT.map((g,i)=>'<button data-g="'+i+'"'+(i===group?' class="on"':'')+'>'+esc(g[lang])+'</button>').join("");}
function waHref(id){const m=t("waMsg")+(id==="other"?".":": "+byId[id][lang].n+(lang==="he"?" ("+byId[id].en.n+")":""));return "https://wa.me/"+WA+"?text="+encodeURIComponent(m);}

// call tab
const aud=$("aud");let tick;
function setTab(tab){
 const call=tab==="call";$("tChat").classList.toggle("on",!call);$("tCall").classList.toggle("on",call);
 document.querySelector(".screen").classList.toggle("call",call);
 if(!call&&aud&&!aud.paused)aud.pause();
}
let clang="el";
function setClang(l){clang=l;document.querySelectorAll("[data-cl]").forEach(b=>b.classList.toggle("on",b.dataset.cl===l));if(!aud.paused)aud.pause();aud.removeAttribute("src");$("ctime").textContent="00:00";}
const fmt=s=>String(Math.floor(s/60)).padStart(2,"0")+":"+String(Math.floor(s%60)).padStart(2,"0");
$("cplay").onclick=()=>{if(!aud.getAttribute("src"))aud.src="audio/call-"+clang+".mp3";aud.paused?aud.play().catch(()=>{}):aud.pause();};
aud.onplay=()=>{$("cplay").innerHTML=ico("pause");$("wave").classList.add("on");};
aud.onpause=aud.onended=()=>{$("cplay").innerHTML=ico("play");$("wave").classList.remove("on");};
aud.ontimeupdate=()=>$("ctime").textContent=fmt(aud.currentTime);
$("tChat").onclick=()=>{setTab("chat");playChat();};
$("tCall").onclick=()=>setTab("call");
document.querySelectorAll("[data-cl]").forEach(b=>b.onclick=()=>setClang(b.dataset.cl));

// ROI
function roi(){
 const m=+$("rMissed").value,v=+$("rValue").value,c=+$("rConv").value;
 const loc={el:"el-GR",en:"en-GB",ru:"ru-RU",he:"he-IL"}[lang];const eur=n=>"€"+Math.round(n).toLocaleString(loc);
 $("vMissed").textContent=m;$("vValue").textContent=eur(v);$("vConv").textContent=c+"%";
 $("roiSum").innerHTML=esc(eur(m*26*c/100*v))+' <small>'+esc(t("roiPer"))+'</small>';
 $("roiPay").textContent=t("roiPay");
}
["rMissed","rValue","rConv"].forEach(id=>$(id).oninput=roi);

// search + clicks
const qi=$("q");let qt;
qi.oninput=()=>{query=qi.value;if(group>=0){group=-1;tags();}clearTimeout(qt);qt=setTimeout(()=>{cards();if(!query.trim())return;
 const first=document.querySelector(".pcard:not(.hide):not(.custom)");const id=first?first.dataset.p:"other";if(id!==cur)pick(id);},350);};
qi.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();qi.blur();$("demo").scrollIntoView({behavior:"smooth",block:"center"});}};
document.addEventListener("click",e=>{
 const g=e.target.closest("[data-g]");
 if(g){const i=+g.dataset.g;group=group===i?-1:i;query="";qi.value="";tags();cards();pick(group<0?cur:QT[i].ids[0]);return;}
 if(e.target.closest("a"))return;
 const b=e.target.closest("[data-p]");if(b)pick(b.dataset.p,true);});

const baseRender=render;
render=function(){
 baseRender();qi.placeholder=t("searchPh");tags();cards();roi();setClang(lang==="el"?"el":"en");pick(cur);
 document.querySelectorAll("[data-ico]").forEach(e=>e.innerHTML=ico(e.dataset.ico));reveal();
};
render();
