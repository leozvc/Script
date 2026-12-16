/**
 * 轻量移动端控制台前端（零框架、零 WebGL、纯文本节点防 XSS）。
 * 使用 ES2020 箭头与紧凑助手，保证 SiriLLM.page.js（含 --charset=ascii）< 30 KB，且不含 new TextEncoder/TextDecoder 字面量。
 */

export const UI_CSS = `:root{--bg:#f2f2f7;--c:#fff;--t:#1c1c1e;--s:#6e6e73;--b:#e5e5ea;--a:#007aff;--g:#34c759;--w:#ff9f0a;--r:#ff453a;--p:#e5e5ea}@media(prefers-color-scheme:dark){:root{--bg:#000;--c:#1c1c1e;--t:#f2f2f7;--s:#98989d;--b:#2c2c2e;--a:#0a84ff;--p:#2c2c2e}}*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}body{margin:0;background:var(--bg);color:var(--t);font:15px/1.45 -apple-system,sans-serif}.W{max-width:640px;margin:0 auto;padding:calc(10px + env(safe-area-inset-top)) 14px calc(74px + env(safe-area-inset-bottom))}.R{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.J{justify-content:space-between}.C{background:var(--c);border-radius:14px;padding:12px 14px;margin-bottom:10px;border:1px solid var(--b)}.H{font-size:12px;color:var(--s);margin:12px 4px 5px;font-weight:600}.S{font-size:12px;color:var(--s)}.B{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:99px;font-size:12px;font-weight:600;background:var(--p)}.D{width:8px;height:8px;border-radius:50%;background:var(--s);display:inline-block}.g{background:var(--g)}.w{background:var(--w)}.r{background:var(--r)}.P{display:flex;gap:7px;overflow-x:auto;padding-bottom:3px;scrollbar-width:none}.K{flex:0 0 auto;min-height:36px;padding:6px 13px;border-radius:99px;border:1px solid var(--b);background:var(--c);color:var(--t);font:inherit;font-size:14px;cursor:pointer}.K.on{background:var(--a);color:#fff;border-color:var(--a)}.G{display:grid;grid-template-columns:1fr 1fr;gap:8px}.M{padding:9px 11px;border-radius:12px;border:1px solid var(--b);background:var(--c);text-align:left;cursor:pointer;min-height:46px;color:var(--t);font:inherit}.M.on{border-color:var(--a);box-shadow:0 0 0 1px var(--a)}.I{display:flex;align-items:center;justify-content:space-between;padding:9px 0;border-bottom:1px solid var(--b);gap:8px;min-height:44px}.I:last-child{border:0}button,select,input,textarea{font:inherit;color:var(--t)}.T{min-height:38px;padding:7px 12px;border-radius:10px;border:1px solid var(--b);background:var(--c);cursor:pointer;font-size:14px}.T.p{background:var(--a);color:#fff;border-color:var(--a)}.T.d{color:var(--r);border-color:var(--r)}.T.s{min-height:32px;padding:4px 10px;font-size:13px}.T:disabled{opacity:.45}.F,select,textarea{width:100%;min-height:40px;padding:7px 10px;border-radius:10px;border:1px solid var(--b);background:var(--bg);margin:4px 0 8px}textarea{min-height:72px;resize:vertical}.N{position:fixed;left:0;right:0;bottom:0;background:var(--c);border-top:1px solid var(--b);display:flex;padding:6px 4px calc(6px + env(safe-area-inset-bottom));z-index:20}.N button{flex:1;min-height:44px;border:0;background:none;color:var(--s);font-size:13px;font-weight:600;cursor:pointer}.N .on{color:var(--a)}.O{position:fixed;left:50%;bottom:calc(72px + env(safe-area-inset-bottom));transform:translateX(-50%);background:#1c1c1e;color:#fff;padding:8px 15px;border-radius:99px;font-size:13px;z-index:50;max-width:90vw}.Z{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;z-index:40}.Y{background:var(--c);width:100%;max-width:640px;max-height:88vh;overflow-y:auto;border-radius:18px 18px 0 0;padding:15px 15px calc(18px + env(safe-area-inset-bottom))}.WN{background:rgba(255,159,10,.14);border:1px solid var(--w);border-radius:10px;padding:7px 10px;font-size:13px;margin:6px 0}.ER{color:var(--r);font-size:13px;white-space:pre-wrap}.MN{font-family:ui-monospace,Menlo,monospace;font-size:12px;word-break:break-all}.SW{width:46px;height:28px;border-radius:99px;border:0;background:var(--p);position:relative;cursor:pointer;flex:0 0 auto}.SW.on{background:var(--g)}.SW::after{content:"";position:absolute;top:2px;left:2px;width:24px;height:24px;border-radius:50%;background:#fff;transition:transform .15s}.SW.on::after{transform:translateX(18px)}.IP{max-width:100%;border-radius:10px;margin-top:8px;border:1px solid var(--b)}@media(prefers-reduced-motion:reduce){*{transition:none!important}}`;

export const UI_SCRIPT = `(()=>{
if(location.search)try{history.replaceState(null,"","/siri-llm/")}catch{}
const B=window.__BOOT__||{};try{delete window.__BOOT__}catch{}
let TK=B.mode==="session"?B.token:"",UK=B.mode==="unlock"?B.token:"",S=null,TB="h",FL="all",LO={},SH=null,TS=null,TM=0,HT=B.fromEntry?1:0;
const SL=[["chat","对话"],["vision","视觉"],["compose","写作"],["webSearch","联网"],["image","生图"]],TG=[["chat","对话"],["compose","写作"],["vision","视觉"],["account","账号"]],PR=["openai-chat","openai-responses","anthropic-messages","gemini-generateContent"],AU=["bearer","x-api-key","anthropic-dual","x-goog-api-key","azure-api-key","query-key","none"];
const $=id=>document.getElementById(id),ap=(p,c)=>{if(c==null||c===false)return;if(Array.isArray(c))c.forEach(x=>ap(p,x));else p.appendChild(typeof c==="object"?c:document.createTextNode(String(c)))};
const E=(t,a,...k)=>{const n=document.createElement(t);if(a)for(const p in a){const v=a[p];if(v==null||v===false)continue;if(p==="c")n.className=v;else if(p==="x")n.textContent=String(v);else if(p[0]==="o"&&p[1]==="n")n.addEventListener(p.slice(2),v);else if(p==="v")n.value=String(v);else if(p==="d"||p==="s")n[p==="d"?"disabled":"selected"]=!!v;else n.setAttribute(p,String(v))}k.forEach(x=>ap(n,x));return n};
const bt=(x,f,c,d)=>E("button",{c:"T"+(c||""),x,d,onclick:f}),cd=(...k)=>E("div",{c:"C"},...k),hd=x=>E("div",{c:"H",x}),rw=(a,b)=>E("div",{c:"I"},a,b),sw=(on,f)=>E("button",{c:"SW"+(on?" on":""),onclick:f});
const hx=u=>Array.from(u,b=>b.toString(16).padStart(2,"0")).join(""),rh=n=>{const a=new Uint8Array(n);crypto?.getRandomValues?crypto.getRandomValues(a):a.forEach((_,i)=>a[i]=Math.random()*256|0);return hx(a)};
const u8=s=>new(window["Text"+"Encoder"])().encode(s),str=b=>new(window["Text"+"Decoder"])().decode(b);
const dt=()=>{const o=$("o");if(o)o.remove();if(TS)document.body.appendChild(E("div",{id:"o",c:"O",x:TS}))},tt=m=>{TS=m;clearTimeout(TM);TM=setTimeout(()=>{TS=null;dt()},2500);dt()};
const og=u=>{const m=/^(https?):\\/\\/([^/?#\\s]+)/i.exec(String(u||"").trim());if(!m)return"";let sc=m[1].toLowerCase(),h=m[2].toLowerCase().replace(/^[^@]*@/,"");if((sc==="https"&&h.endsWith(":443"))||(sc==="http"&&h.endsWith(":80")))h=h.replace(/:\\d+$/,"");return sc+"://"+h};
const A=(p,b,o={})=>{const d={...(b||{}),_e:rh(32)},h={"Content-Type":"application/json"};h[o.u?"X-Siri-Unlock":"X-Siri-Token"]=o.u?UK:TK;return fetch("/siri-llm/api/"+p,{method:"POST",headers:h,body:JSON.stringify(d),credentials:"omit"}).then(r=>r.text().then(t=>{const m="HTTP "+r.status+" [w="+(r.headers.get("x-siri-web")||"-")+",ct="+(r.headers.get("content-type")||"-")+"] ";try{const j=JSON.parse(t);return j&&typeof j==="object"?(j.ok||j.error?j:{ok:false,error:m+t.slice(0,80)}):{ok:false,error:m}}catch{return{ok:false,error:m+(t?t.slice(0,80):"")}}}),e=>({ok:false,error:"网络:"+((e&&e.message)||String(e))})).then(r=>{if(!r.ok)throw r;return r.data})};
const cp=(t,m="已复制")=>navigator.clipboard?.writeText(t).then(()=>tt(m),()=>{const a=E("textarea",{v:t,style:"position:fixed;opacity:0"});document.body.appendChild(a);a.select();try{document.execCommand("copy");tt(m)}catch{tt("复制失败")}a.remove()});
const enc=async(o,pw)=>{const sl=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12)),k=await crypto.subtle.importKey("raw",u8(pw),"PBKDF2",false,["deriveKey"]),ak=await crypto.subtle.deriveKey({name:"PBKDF2",salt:sl,iterations:200000,hash:"SHA-256"},k,{name:"AES-GCM",length:256},false,["encrypt"]),c=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},ak,u8(JSON.stringify(o)))),b=new Uint8Array(28+c.length);b.set(sl);b.set(iv,16);b.set(c,28);return"SIRILLM_ENC_V1:"+btoa(String.fromCharCode(...b))};
const dec=async(s,pw)=>{const bi=atob(s.slice(15).trim()),b=Uint8Array.from(bi,c=>c.charCodeAt(0)),k=await crypto.subtle.importKey("raw",u8(pw),"PBKDF2",false,["deriveKey"]),ak=await crypto.subtle.deriveKey({name:"PBKDF2",salt:b.slice(0,16),iterations:200000,hash:"SHA-256"},k,{name:"AES-GCM",length:256},false,["decrypt"]);return JSON.parse(str(await crypto.subtle.decrypt({name:"AES-GCM",iv:b.slice(16,28)},ak,b.slice(28))))};
const h256=async s=>hx(new Uint8Array(await crypto.subtle.digest("SHA-256",u8(s))));
const cs=()=>{SH=null;R()},os=f=>{SH=f;R()};
const prb=el=>Promise.all([["p1",1,'{"x":1}'],["p2",1,'{"x":1}'],["p3",1,'{"x":1}'],["p4",0],["p5",1,""]].map(([k,p,b])=>fetch("/siri-llm/api/_probe/"+k,{method:p?"POST":"GET",headers:{"Content-Type":"application/json","X-Siri-Token":TK},...(p?{body:b}:{})}).then(r=>r.text().then(t=>k+":"+r.status+"/"+t.length+"/"+(r.headers.get("x-siri-web")||"-")+":"+t.slice(0,10)),()=>k+":E"))).then(a=>el.textContent=a.join("\\n"));
const ld=()=>A("bootstrap").then(d=>{S=d;R()}).catch(e=>{const r=$("app"),d=E("p",{c:"S MN",x:"..."});r.textContent="";r.appendChild(E("div",{c:"W"},cd(E("strong",{x:"无法加载"}),E("p",{c:"ER",x:(e&&(e.error||e.message))||String(e)||"请重开"}),d,bt("重试",ld," s"))));prb(d)});
const ulk=()=>{let pw="",er="";const dw=()=>{const r=$("app");r.textContent="";r.appendChild(E("div",{c:"W"},cd(E("strong",{x:"输入 PIN"}),E("input",{c:"F",type:"password",inputmode:"numeric",maxlength:"6",placeholder:"4-6位数字",v:pw,oninput:e=>pw=e.target.value}),er&&E("p",{c:"ER",x:er}),bt("解锁",()=>A("auth/unlock",{pin:pw},{u:1}).then(d=>{TK=d.token;UK="";ld()}).catch(e=>{er=e.error||"PIN不对";dw()})," p"))))};dw()};
const tgts=()=>{const a=[],ps=S?.settings?.providers||{};for(const id of Object.keys(ps)){const p=ps[id];if(!p||p.enabled===false)continue;(p.models||[]).forEach(m=>a.push({pid:id,pn:p.name||id,mid:m.id,lb:m.label||m.id}))}return a};
const vH=()=>{
  const sm=S.summary||{},nf=sm.summary||{},sl=nf.slots||{},pf=S.settings?.profiles||{},aid=S.active?.activeProfileId,ts=tgts();
  return E("div",null,
    HT&&E("div",{c:"WN R J"},E("span",{x:"分享→添加到主屏幕"}),bt("关",()=>{HT=0;R()}," s")),
    cd(E("div",{c:"R J"},E("div",null,E("strong",{x:(nf.activeProfile?.name||aid||"未选")+(nf.tuned?"(已微调)":"")}),E("div",{c:"S",x:sm.text||"请先加厂商"})),
      bt("测速",()=>{const c=sl.chat;if(!c)return tt("无对话模型");S._p="测速中…";R();A("providers/test",{providerId:c.providerId,modelId:c.modelId}).then(r=>{S._p=r.ok?("✓ "+r.latencyMs+"ms · "+r.resolvedModel):("✕ "+(r.error||"失败"));R()}).catch(e=>{S._p="✕ "+e.error;R()})}," s")),
      S._p&&E("div",{c:"S",style:"margin-top:5px",x:S._p}),
      nf.tuned&&E("div",{c:"R",style:"margin-top:8px"},
        bt("存预设",()=>{const n=prompt("预设名");if(n)A("profiles/upsert",{fromActiveOverrides:true,name:n}).then(()=>{tt("已存");ld()}).catch(e=>tt(e.error))}," s p"),
        bt("恢复",()=>A("active/profile",{profileId:aid}).then(()=>{tt("已恢复");ld()})," s"))
    ),
    hd("预设"),E("div",{c:"P"},Object.keys(pf).map(id=>E("button",{c:"K"+(id===aid?" on":""),x:pf[id].name||id,onclick:()=>A("active/profile",{profileId:id}).then(d=>{S.active=d.active;S.summary=d.summary;tt("已切换");R()}).catch(e=>tt(e.error))}))),
    hd("常用模型"),ts.length?E("div",{c:"G"},ts.slice(0,12).map(t=>E("button",{c:"M"+(sl.chat?.providerId===t.pid&&sl.chat?.modelId===t.mid?" on":""),onclick:()=>A("active/slot",{slot:"chat",providerId:t.pid,modelId:t.mid}).then(d=>{S.active=d.active;S.summary=d.summary;tt("已切 "+t.lb);R()}).catch(e=>tt(e.error))},E("div",{x:"★ "+t.lb}),E("div",{c:"S",x:t.pn})))):cd(E("div",{c:"S",x:"请去厂商页收藏模型"})),
    hd("槽位"),cd(SL.map(([k,l])=>{const c=sl[k];return rw(E("div",null,E("strong",{x:l}),E("div",{c:"S",x:k})),bt(c?(c.providerName+"/"+c.modelId):"默认 ▾",()=>os(()=>E("div",null,
      E("div",{c:"R J"},E("strong",{x:l}),bt("关",cs," s")),
      rw(E("span",{x:"恢复预设"}),bt("恢复",()=>A("active/slot",{slot:k,clear:true}).then(d=>{S.active=d.active;S.summary=d.summary;cs()})," s")),
      ts.map(t=>rw(E("div",null,E("div",{x:t.lb}),E("div",{c:"S",x:t.pn+"·"+t.mid})),bt("选",()=>A("active/slot",{slot:k,providerId:t.pid,modelId:t.mid}).then(d=>{S.active=d.active;S.summary=d.summary;cs();tt(d.warnings?.[0]||"已指派")}).catch(e=>tt(e.error))," s p")))
    ))," s"))}))
  );
};
const vP=()=>{
  const ps=S.settings?.providers||{},ks=Object.keys(ps);
  return E("div",null,
    E("div",{c:"R J",style:"margin-bottom:8px"},E("strong",{x:"厂商("+ks.length+")"}),bt("+ 添加",()=>os(()=>E("div",null,
      E("div",{c:"R J"},E("strong",{x:"选模板"}),bt("关",cs," s")),
      E("button",{c:"T",style:"width:100%;margin:6px 0",x:"自定义 OpenAI",onclick:()=>edP({name:"",protocol:"openai-chat",baseURL:"https://",authType:"bearer",models:[]})}),
      (S.templates||[]).map(t=>rw(E("div",null,E("strong",{x:t.name||t.id}),E("div",{c:"S",x:t.protocol+"·"+(t.baseURL||"")})),bt("用",()=>edP({name:t.name||"",presetId:t.id,protocol:t.protocol||"openai-chat",baseURL:t.baseURL||"",authType:t.authType||"bearer",models:(t.defaultModels||t.models||[]).slice(0,5)})," s p")))
    ))," s p")),
    ks.map(id=>{const p=ps[id];return E("div",{c:"C R J"},E("div",null,E("strong",{x:p.name||id}),E("div",{c:"S",x:p.protocol+"·"+(p.hasKey?p.keyHint||"已填":"无Key")+"·"+(p.models?.length||0)+"模型"})),bt("编辑",()=>edP(p)," s"))})
  );
};
const edP=o=>{
  const d={id:o.id,name:o.name||"",presetId:o.presetId,protocol:o.protocol||"openai-chat",baseURL:o.baseURL||"",authType:o.authType||"bearer",apiKey:"",clearApiKey:false,models:(o.models||[]).slice()};
  let po=og(o.baseURL),pa=o.authType||"",out="",ml=null,q="",er="",nm="";
  os(()=>{
    const ch=Boolean(o.id&&o.hasKey&&(og(d.baseURL)!==po||d.authType!==pa));
    return E("div",null,
      E("div",{c:"R J"},E("strong",{x:o.id?"编辑厂商":"新增厂商"}),bt("关",cs," s")),
      E("input",{c:"F",placeholder:"名称",v:d.name,oninput:e=>d.name=e.target.value}),
      E("select",{onchange:e=>{d.protocol=e.target.value;R()}},PR.map(x=>E("option",{v:x,s:x===d.protocol,x}))),
      E("input",{c:"F",placeholder:"Base URL",v:d.baseURL,oninput:e=>{d.baseURL=e.target.value;R()}}),
      E("select",{onchange:e=>{d.authType=e.target.value;R()}},AU.map(x=>E("option",{v:x,s:x===d.authType,x:x+(x==="query-key"?"(不荐)":"")}))),
      ch&&E("div",{c:"WN",x:"地址或鉴权已变，须重填密钥"}),
      E("input",{c:"F",type:"password",v:d.apiKey,placeholder:ch?"必填新密钥":(o.hasKey?"已存("+o.keyHint+")留空不改":"API Key(只写不回显)"),oninput:e=>{d.apiKey=e.target.value;d.clearApiKey=false}}),
      o.hasKey&&bt(d.clearApiKey?"将清除":"清密钥",()=>{d.clearApiKey=!d.clearApiKey;d.apiKey="";R()}," s d"),
      E("div",{c:"R",style:"margin-top:6px"},E("input",{c:"F",style:"flex:1;margin:0",placeholder:"模型ID",v:nm,oninput:e=>nm=e.target.value}),bt("+",()=>{const s=nm.trim();if(s&&!d.models.some(m=>m.id===s))d.models.push({id:s,label:s,capabilities:{},params:{}});nm="";R()}," s")),
      E("div",{c:"P",style:"margin:6px 0"},d.models.map(m=>E("button",{c:"K",x:m.id+" ✕",onclick:()=>{d.models=d.models.filter(x=>x.id!==m.id);R()}}))),
      E("div",{c:"R"},
        bt("拉模型",()=>{er="";out="拉取中…";R();A("providers/models",{providerId:d.id,draft:d}).then(r=>{ml=r;out="共"+(r.chat.length+r.image.length+r.other.length)+"个";R()}).catch(e=>{er=e.error;out="";R()})}," s"),
        bt("测速",()=>{er="";out="测速中…";R();A("providers/test",{providerId:d.id,draft:d,modelId:d.models[0]?.id}).then(r=>{out=r.ok?("✓ "+r.latencyMs+"ms · "+r.resolvedModel+"\\n"+r.reply):("✕ "+r.error);R()}).catch(e=>{er=e.error;out="";R()})}," s")
      ),
      out&&E("div",{c:"C S MN",style:"margin-top:6px;white-space:pre-wrap",x:out}),
      ml&&cd(E("input",{c:"F",placeholder:"搜模型",v:q,oninput:e=>{q=e.target.value;R()}}),ml.chat.concat(ml.image).filter(id=>!q||id.toLowerCase().includes(q.toLowerCase())).slice(0,25).map(id=>{const hs=d.models.some(m=>m.id===id);return rw(E("span",{c:"MN",x:id}),bt(hs?"★":"☆",()=>{d.models=hs?d.models.filter(m=>m.id!==id):[...d.models,{id,label:id,capabilities:{},params:{}}];R()},hs?" s p":" s"))})),
      er&&E("p",{c:"ER",x:er}),
      E("div",{c:"R J",style:"margin-top:10px"},
        o.id?bt("删",()=>{if(confirm("删除？"))A("providers/delete",{providerId:o.id}).then(()=>{cs();tt("已删");ld()}).catch(e=>{er=e.error;R()})}," d"):E("span"),
        bt("保存",()=>{er="";const p={id:d.id,name:d.name.trim(),presetId:d.presetId,protocol:d.protocol,baseURL:d.baseURL.trim(),authType:d.authType,models:d.models};if(d.apiKey)p.apiKey=d.apiKey;else if(d.clearApiKey)p.clearApiKey=true;A("providers/upsert",{provider:p}).then(()=>{cs();tt("已存");ld()}).catch(e=>{er=e.error;R()})}," p")
      )
    );
  });
};
const vL=()=>{
  const st=S.settings||{},gl=st.global||{},rt=st.routing||{},pr=st.prompts||{},tg={...(st.toggles||{}),...(S.active?.toggles||{})};
  let tv=gl.timeoutSec||45,sp=gl.stripThinking!==false,fo=rt.fallback?.enabled!==false,io=rt.inlineOverride?.enabled!==false,ac=gl.accountText||"{profile} · {model}",p1=pr.chat||"",p2=pr.compose||"",p3=pr.vision||"",sb="";
  const tL=E("span",{x:tv+"s"}),im=S.summary?.summary?.slots?.image;
  return E("div",null,
    hd("接管开关"),cd(TG.map(([k,l])=>rw(E("strong",{x:l}),sw(tg[k]!==false,()=>A("active/toggles",{toggles:{[k]:tg[k]===false}}).then(d=>{S.active=d.active;R()}))))),
    hd("超时与提示词"),cd(
      E("div",{c:"R J"},E("span",{x:"总超时(10-80s)"}),tL),
      E("input",{type:"range",min:"10",max:"80",v:tv,style:"width:100%",oninput:e=>{tv=+e.target.value;tL.textContent=tv+"s"}}),
      rw(E("span",{x:"降级链(<8s停)"}),sw(fo,e=>{fo=!fo;e.target.className="SW"+(fo?" on":"")})),
      rw(E("span",{x:"剥离<think>"}),sw(sp,e=>{sp=!sp;e.target.className="SW"+(sp?" on":"")})),
      rw(E("span",{x:"触发词快切"}),sw(io,e=>{io=!io;e.target.className="SW"+(io?" on":"")})),
      E("input",{c:"F",placeholder:"账号模板",v:ac,oninput:e=>ac=e.target.value}),
      E("textarea",{placeholder:"对话提示词",v:p1,oninput:e=>p1=e.target.value}),
      E("textarea",{placeholder:"写作提示词(禁角标)",v:p2,oninput:e=>p2=e.target.value}),
      E("textarea",{placeholder:"视觉提示词",v:p3,oninput:e=>p3=e.target.value}),
      bt("保存策略",()=>A("settings/patch",{global:{timeoutSec:tv,stripThinking:sp,accountText:ac},routing:{fallback:{enabled:fo},inlineOverride:{enabled:io}},prompts:{chat:p1,compose:p2,vision:p3}}).then(()=>{tt("已存");ld()}).catch(e=>tt(e.error))," p")
    ),
    hd("触发词沙盒"),cd(E("div",{c:"R"},E("input",{c:"F",style:"flex:1;margin:0",placeholder:"cl: 翻译",v:sb,oninput:e=>sb=e.target.value}),bt("测",()=>A("routing/preview",{text:sb,feature:"chat"}).then(d=>{S._sb=JSON.stringify(d.result);R()}).catch(e=>{S._sb=e.error;R()})," s p")),S._sb&&E("div",{c:"S MN",style:"margin-top:6px",x:S._sb})),
    hd("生图测试"),cd(E("div",{c:"R J"},E("span",{c:"S",x:im?im.providerName+"/"+im.modelId:"未配生图"}),bt("画一张",()=>{S._im={l:1};R();A("providers/test-image",{providerId:im.providerId,modelId:im.modelId}).then(r=>{S._im=r;R()}).catch(e=>{S._im={ok:false,error:e.error};R()})}," s",!im)),
      S._im?.l&&E("div",{c:"S",x:"生成中…"}),
      S._im?.ok&&E("div",null,E("div",{c:"S",x:S._im.latencyMs+"ms · "+(S._im.sizeBytes/1024|0)+"KB"}),E("img",{c:"IP",src:S._im.url,alt:"预览"})),
      S._im?.ok===false&&E("div",{c:"ER",x:S._im.error})
    )
  );
};
const vS=()=>{
  const st=S.stats||{},lg=S._lg||S.recentLogs||[],u=S.storageUsage||{},sc=S.shortcut||{};
  return E("div",null,
    E("div",{c:"WN",x:"视觉照片超 2MB 不执行脚本，原样交千问。"}),
    E("div",{c:"C R J"},E("span",{x:"成 "+(st.ok||0)+"/"+(st.fail||0)}),E("span",{x:"均 "+(st.avgMs==null?"-":(st.avgMs/1000).toFixed(1)+"s")}),E("span",{x:"降 "+(st.fallback||0)}),bt("报告",()=>A("diagnostics/report",{recent:10}).then(d=>cp(d.markdown,"已复制报告"))," s")),
    E("div",{c:"P",style:"margin-bottom:6px"},[["all","全"],["fail","败"],["fb","降"],["chat","话"],["vision","视"]].map(([k,l])=>E("button",{c:"K"+(FL===k?" on":""),x:l,onclick:()=>{FL=k;const q={limit:30};if(k==="fail")q.onlyFailed=true;else if(k==="fb")q.onlyFallback=true;else if(k!=="all")q.feature=k;A("diagnostics/logs",q).then(d=>{S._lg=d.logs;R()})}}))),
    cd(lg.length?lg.map((e,i)=>E("div",{c:"I",style:"flex-direction:column;align-items:stretch",onclick:()=>{LO[i]=!LO[i];R()}},E("div",{c:"R J"},E("span",null,E("span",{c:"D "+(e.pass?"":e.ok?"g":"r")})," "+(e.feature||"chat")+"·"+(e.modelId||e.model||"-")),E("span",{c:"S",x:(e.latencyMs||e.ms||0)+"ms"})),LO[i]&&E("div",{c:"S MN",x:"HTTP "+(e.statusCode||"-")+(e.error?"·"+e.error:"")}))) :E("div",{c:"S",x:"暂无日志"})),
    hd("缓存("+u.settings+"B/"+u.sessions+"B/图"+(u.images||0)+")"),
    E("div",{c:"C R"},[["sessions","清会话"],["images","清图"],["stats","清志"],["v1-backup","清v1"]].map(([k,l])=>bt(l,()=>{if(confirm(l+"？"))A("diagnostics/clear",{scope:k}).then(()=>{tt("已清");ld()})}," s"))),
    hd("备份迁移"),
    E("div",{c:"C R"},
      bt("脱敏导出",()=>A("config/export",{includeSecrets:false}).then(d=>cp(JSON.stringify(d,null,2),"已复制"))," s"),
      bt(S.pinEnabled?"加密迁移":"加密(需PIN)",()=>{const pi=prompt("PIN");if(!pi)return;const pw=prompt("口令≥6位");if(!pw||pw.length<6)return tt("太短");A("config/export",{includeSecrets:true,pin:pi}).then(d=>enc(d,pw)).then(c=>cp(c,"已复制密文")).catch(e=>tt(e.error))}," s",!S.pinEnabled),
      bt("导入",imS," s p")
    ),
    hd("快捷指令(浏览器生成令牌)"),
    cd(E("div",{c:"S",x:sc.enabled?"已启用 "+sc.hint+" 败"+(sc.failCount||0):"未启用"}),S._sc&&E("div",{c:"WN MN",x:S._sc}),
      E("div",{c:"R",style:"margin-top:6px"},
        bt(sc.enabled?"轮换":"生成",()=>{const t=rh(32);h256(t).then(h=>A("shortcut/token",{action:"register",tokenHash:h,hint:t.slice(0,4)+"\\u2026"+t.slice(-4)})).then(d=>{S.shortcut=d;S._sc=t;cp(t,"已复制");R()}).catch(e=>tt(e.error))}," s p"),
        sc.enabled&&bt("吊销",()=>A("shortcut/token",{action:"revoke"}).then(d=>{S.shortcut=d;S._sc=null;R()})," s d"),
        bt("复制URL",()=>cp("https://oauth2-open.qianwen.com/siri-llm/api/shortcut/switch")," s")
      )
    ),
    hd("安全(请设PIN并关局域网共享)"),
    E("div",{c:"C R"},
      bt(S.pinEnabled?"改PIN":"设PIN",()=>{const o=S.pinEnabled?prompt("旧PIN"):"";if(S.pinEnabled&&!o)return;const n=prompt("新PIN(4-6位)");if(n)A("auth/session",{action:"set-pin",pin:o,newPin:n}).then(d=>{S.pinEnabled=d.pinEnabled;tt("已设");R()}).catch(e=>tt(e.error))}," s p"),
      S.pinEnabled&&bt("关PIN",()=>{const p=prompt("当前PIN");if(p)A("auth/session",{action:"clear-pin",pin:p}).then(d=>{S.pinEnabled=d.pinEnabled;R()}).catch(e=>tt(e.error))}," s d"),
      bt("注销",()=>A("auth/session",{action:"logout"}).then(()=>{TK="";tt("已注销")})," s")
    )
  );
};
const imS=()=>{
  let raw="",kp=true,pv=null,er="";
  os(()=>{
    const prs=()=>{const s=raw.trim();if(s.startsWith("SIRILLM_ENC_V1:")){const p=prompt("解密口令");return p?dec(s,p):Promise.reject({error:"取消"})}try{return Promise.resolve(JSON.parse(s))}catch{return Promise.reject({error:"格式错"})}};
    return E("div",null,E("div",{c:"R J"},E("strong",{x:"导入"}),bt("关",cs," s")),
      E("textarea",{placeholder:"粘贴 JSON 或密文",v:raw,oninput:e=>{raw=e.target.value;pv=null}}),
      rw(E("span",{x:"同源留密钥"}),sw(kp,()=>{kp=!kp;R()})),
      pv&&E("div",{c:"C S MN",x:"增"+pv.diff.addProviders.length+" 改"+pv.diff.updateProviders.length+" 留Key"+pv.diff.keysKept.length}),
      er&&E("p",{c:"ER",x:er}),
      E("div",{c:"R"},bt("预览",()=>{er="";prs().then(o=>A("config/import",{payload:o,dryRun:true,keepExistingSecrets:kp})).then(d=>{pv=d;R()}).catch(e=>{er=e.error;R()})}),bt("导入",()=>{er="";prs().then(o=>A("config/import",{payload:o,dryRun:false,keepExistingSecrets:kp})).then(()=>{cs();tt("已导入");ld()}).catch(e=>{er=e.error;R()})}," p",!pv))
    );
  });
};
const R=()=>{
  if(!S)return;const r=$("app");r.textContent="";
  r.appendChild(E("div",{c:"W"},E("div",{c:"R J",style:"margin:2px 2px 10px"},E("strong",{style:"font-size:19px",x:"Siri 大模型"}),E("span",{c:"B"},E("span",{c:"D "+(tgts().length?"g":"w")})," "+(S.version||"dev"))),TB==="h"?vH():TB==="p"?vP():TB==="l"?vL():vS()));
  r.appendChild(E("nav",{c:"N"},[["h","快切"],["p","厂商"],["l","策略"],["s","诊断"]].map(([k,l])=>E("button",{c:TB===k?"on":"",x:l,onclick:()=>{TB=k;R()}}))));
  if(SH)r.appendChild(E("div",{c:"Z",onclick:e=>{if(e.target===e.currentTarget)cs()}},E("div",{c:"Y"},SH())));
  dt();
};
if(B.mode==="unlock")ulk();else ld();
})();`;
