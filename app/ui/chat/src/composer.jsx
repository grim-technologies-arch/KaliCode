import {useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import {createPortal,flushSync} from "react-dom";
import PromptBar from "./bits/PromptBar";
import VoicePill from "./bits/VoicePill";
import ContextMeter from "./bits/ContextMeter";
import MentionDeck from "./bits/MentionDeck";
import SourceStack from "./bits/SourceStack";
import "./composer.css";

const icon=(name,size=16)=><svg aria-hidden="true" width={size} height={size}><use href={"#i-"+name}/></svg>;
const inputValue=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set;

// PromptBar owns its textarea. Feed restored drafts and dictated text through its input handler.
function write(input,text) {
  if(!input || input.value===text) return;
  inputValue.call(input,text);
  input.dispatchEvent(new Event("input",{bubbles:true}));
}
function sourceItems(files,text) {
  const rows=files.map(f=>({
    title:f.name, publisher:f.voice?"Voice note":f.mime || "Attachment",
    href:"#attachment-"+f.id, icon:icon(f.voice?"wave":f.mime?.startsWith("image/")?"image":"file",14),
    color:"#404044",excerpt:(f.size<1024?f.size+" B":(f.size/1024).toFixed(1)+" KB")+" · "+(f.uri?"Attached to this draft":"Reading file")
  }));
  for(const raw of new Set(text.match(/https?:\/\/[^\s<>"']+/gi) || [])){
    if(rows.length>=24) break;
    try {
      const url=new URL(raw.replace(/[.,;!?)]+$/,""));
      if(url.username || url.password) continue;
      rows.push({title:url.hostname,publisher:"Link",href:url.href,excerpt:url.href,color:"#414145",icon:icon("globe",15)});
    } catch { /* Ignore incomplete links while typing. */ }
  }
  return rows;
}
const estimate=text=>Math.ceil(text.length/4);
const count=n=>Number.isSafeInteger(n)&&n>=0?n:null;
function contextUsage(messages,model,text) {
  const parts=[];
  const row=(label,tokens,color)=>{if(tokens) parts.push({label,tokens,color});};
  const last=messages.findLastIndex(m=>m?.type==="assistant" && (m.tokens || m.usage));
  const recent=messages[last];
  const t=recent?.tokens ?? recent?.usage;
  const total=count(t?.total) ?? count(t?.total_tokens) ?? count(t?.totalTokens);
  const input=count(t?.input) ?? count(t?.input_tokens) ?? count(t?.inputTokens);
  const output=count(t?.output) ?? count(t?.output_tokens) ?? count(t?.outputTokens);
  const reported=total ?? (input!=null && output!=null ? input+output+(count(t?.cache?.read)||0)+(count(t?.cache?.write)||0) : null);
  row("Reported usage",reported,"#e1e1e4");
  let chars=0,tools=0;
  for(const m of messages.slice(reported==null?0:last+1)){
    chars+=m?.text?.length || 0;
    if(Array.isArray(m?.content)) for(const p of m.content) {
      if(p?.type==="tool") tools+=JSON.stringify(p.state || {}).length;
      else chars+=p?.text?.length || 0;
    }
  }
  row("Messages · estimate",Math.ceil(chars/4),"#b6b6be");
  row("Tools · estimate",Math.ceil(tools/4),"#909097");
  row("Draft · estimate",estimate(text),"#787880");
  const limit=[model?.limit?.context,model?.limits?.context,model?.contextWindow,model?.context_length,model?.contextLimit,model?.context].find(x=>count(x)>0);
  return {parts,limit,total:parts.reduce((n,p)=>n+p.tokens,0),estimated:!!(chars||tools||text.length||reported==null)};
}

function Usage({data,model,files}) {
  const key="ch.contextLimit."+JSON.stringify([model?.providerID,model?.modelID || model?.id]);
  const [manual,setManual]=useState(()=>Number(localStorage.getItem(key))||0);
  const limit=data.limit || manual;
  return <>
    {limit>0 ? <ContextMeter limit={limit} items={data.parts.length?data.parts:[{label:"Draft",tokens:0,color:"#ccc"}]}
      defaultOpen title={data.estimated?"Estimated context":"Reported context"} radius={12} width={310} duration={200}
      surfaceColor="transparent" color="#ededee"/> :
      <p>{data.total.toLocaleString()} {data.estimated?"estimated":"reported"} tokens. No model limit reported.</p>}
    {!data.limit && <form className="context-config" onSubmit={e=>{
      e.preventDefault(); const n=e.currentTarget.elements.capacity.valueAsNumber;
      if(n>0){localStorage.setItem(key,String(n));setManual(n);}
    }}>
      <label>Context limit<input name="capacity" type="number" min="1" max="100000000" required defaultValue={manual||""} placeholder="Tokens"/></label>
      <button type="submit">Set limit</button>
    </form>}
    <small>{data.estimated?"Estimates use roughly four characters per token. ":""}
      {files.length?"Pending files are excluded. ":""}{!data.limit && manual>0?"Using your saved limit.":""}</small>
  </>;
}

function Composer({api,data}) {
  const {agents,models,model,efforts,agent,files,busy,sending,messages,autoAllow}=data;
  const root=useRef(null);
  const [toolbar,setToolbar]=useState(null);
  const [panel,setPanel]=useState("");
  const [text,setText]=useState("");
  const [voice,setVoice]=useState(false);
  const [voiceKey,resetVoice]=useState(0);
  const draft=useRef("");
  const input=()=>root.current?.querySelector(".prompt-bar__input");
  const modelKey=model?.modelID || model?.id || "";
  const sources=useMemo(()=>sourceItems(files,text),[files,text]);
  const isHome=()=>!document.querySelector("#welcome").classList.contains("hidden");
  const focus=()=>input()?.focus({preventScroll:true});
  const change=value=>{draft.current=value;setText(value);};
  const put=value=>{change(value);write(input(),value);};
  const append=value=>put([input()?.value.trimEnd(),value].filter(Boolean).join(" "));
  const mentionIds=agents.filter(a=>text.split(/\s+/).includes("@"+a.key)).map(a=>a.key);
  const primary=agents.filter(a=>a.mode!=="subagent");
  const open=name=>{
    if((name==="agent" || name==="mention") && panel!==name) void api.refreshAgents();
    if(name==="model") {
      setPanel("");
      const trigger=root.current.querySelector('[aria-label="Choose model"]');
      if(!trigger) return api.warn("No models are available yet.");
      focus();trigger.click();return;
    }
    setPanel(p=>p===name?"":name);
  };
  useLayoutEffect(()=>{
    const ta=input();
    ta.id="prompt";
    root.current.querySelector(".prompt-bar__tool").id="btn-plus";
    root.current.querySelector(".prompt-bar__send").id="btn-send";
    const pick=root.current.querySelector('[aria-label="Choose model"]');
    if(pick) pick.id="btn-model";
    setToolbar(root.current.querySelector(".prompt-bar__bar"));
    if(draft.current) queueMicrotask(()=>write(input(),draft.current));
  },[modelKey]);
  // The menu and the toolbar are siblings in PromptBar. Anchor each menu to its
  // own button as model names, agent labels and optional effort controls change.
  useLayoutEffect(()=>{
    if(!toolbar) return;
    const host=root.current;
    const position=()=>{
      const bounds=host.getBoundingClientRect();
      for(const button of toolbar.children){
        const key=button.id==="btn-model"?"model":button.id==="btn-agent"?"agent":
          button.matches('[aria-label="Choose effort"]')?"effort":null;
        if(key) host.style.setProperty("--"+key+"-right",Math.max(0,bounds.right-button.getBoundingClientRect().right)+"px");
      }
    };
    const resize=new ResizeObserver(position);
    resize.observe(host);
    for(const child of toolbar.children) resize.observe(child);
    position();
    return ()=>resize.disconnect();
  },[toolbar,voiceKey,efforts.length]);
  useLayoutEffect(()=>{
    api.controller={focus,open,clearDraft:()=>put(""),insertText:append,escape:()=>{
      if(panel){setPanel("");focus();return true;}
      if(voice){api.endVoice("escape");setVoice(false);resetVoice(v=>v+1);return true;}
      return false;
    }};
  });
  useEffect(()=>{
    if(!panel) return;
    const close=e=>{
      if(!root.current?.querySelector(".composer-panel")?.contains(e.target) && !e.target.closest("[data-panel]")) setPanel("");
    };
    document.addEventListener("pointerdown",close);
    if(panel==="mention") root.current.querySelector(".mention-deck__input")?.click();
    if(panel==="agent") root.current.querySelector(".agent-choice[aria-pressed=true]")?.focus();
    return ()=>document.removeEventListener("pointerdown",close);
  },[panel]);

  // The upstream picker only publishes its model on send. Map clicks and keyboard selections
  // to the same ordered model list so effort options and session settings update immediately.
  function modelPick(option) {
    if(!option?.closest('[data-kind="model"]'))return;
    const rows=Array.from(option.parentElement.querySelectorAll('[role="option"]'));
    const id=models[rows.indexOf(option)]?.key;
    if(id && id!==modelKey) queueMicrotask(()=>api.pickModel(id));
  }
  function onKey(e){
    if(e.nativeEvent.isComposing || e.shiftKey || !["Enter","Tab"].includes(e.key))return;
    if(e.target!==input()) return;
    const selected=root.current.querySelector('.prompt-bar__row[aria-selected="true"]');
    if(selected){
      modelPick(selected);
      queueMicrotask(()=>change(input()?.value || ""));
    }
    if(e.key==="Enter" && !busy && !text.trim() && files.length && !root.current.querySelector(".prompt-bar__menu")){
      e.preventDefault();e.stopPropagation();submit("");
    }
  }
  async function submit(value,meta){
    const saved=input()?.value || value;
    change("");
    let ok=false;
    try {
      if(voice) api.warn("Finish recording before sending.");
      else if(!sending) {
        if(meta?.model?.key && meta.model.key!==modelKey) await api.pickModel(meta.model.key);
        ok=await api.send(value);
      }
    } finally {
      // PromptBar clears synchronously. Preserve both the failed draft and any newer edits.
      if(!ok && saved) setTimeout(()=>{
        const current=input()?.value || "";
        if(current!==saved) put(saved+(current?"\n"+current:""));
      },0);
    }
  }
  function toggle(name,label,glyph) {
    return <button type="button" className="compose-action" data-panel={name} title={label} aria-label={label}
      aria-expanded={panel===name} onClick={()=>open(name)}>{glyph}</button>;
  }
  useEffect(()=>{
    if(panel==="sources" && !sources.length)setPanel("");
  },[panel,sources.length]);
  const fileOnly=!busy && files.length>0 && !text.trim();
  const reading=useMemo(()=>contextUsage(messages,model,text),[messages,model,text]);
  const pct=reading.limit? Math.min(100,100*reading.total/reading.limit):null;
  const controls=toolbar && createPortal(<>
    <button type="button" id="btn-agent" data-panel="agent" className="compose-action" aria-label="Choose agent"
      aria-expanded={panel==="agent"} onClick={()=>open("agent")}>
      <span>{agents.find(a=>a.key===agent)?.name || agent || "Agent"}</span><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path fill="currentColor" d="M1 3h8L5 7.5Z"/></svg>
    </button>
    <button id="btn-autoallow" className="compose-action" type="button" aria-pressed={autoAllow}
      aria-label="Auto-allow tool calls" title={autoAllow?"Auto accept is on · Click to disable":"Auto accept is off · Click to allow tool calls"} onClick={api.toggleAllow}>{icon("bolt",15)}<span>Auto accept</span></button>
    <div className="compose-accessories">
      {sources.length>0 && toggle("sources","Inspect draft sources",<>{icon("file",15)}{sources.length}</>)}
      {toggle("mention","Mention agents",<span className="at-symbol">@</span>)}
      {toggle("context","Context usage",<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        {[4,6,9,12].map((height,i)=><rect key={i} x={1+3.3*i} y={13-height} width={2} height={height} rx=".65"
          fill="currentColor" opacity={pct == null ? .85 : i*25 < pct ? 1 : .35}/>)}
      </svg>)}
    </div>
    <VoicePill key={voiceKey} reactive="mic" size={28} reach={2} background="#29292c" iconColor="#a5a5ad" disabled={sending}
      ariaLabel={voice?"Stop and attach voice note":"Record voice note"}
      onStart={()=>{setPanel("");setVoice(true);api.startVoice().then(ok=>{if(ok===false){setVoice(false);resetVoice(k=>k+1);}});}}
      onStop={({reason})=>{setVoice(false);api.endVoice(reason);}}/>
    {fileOnly && <button className="file-submit" type="button" disabled={sending || voice || files.some(f=>!f.uri)}
      aria-label="Send attachments" onClick={()=>submit("")}>{icon("send",18)}</button>}
  </>,toolbar);
  return <div className="composer-root" ref={root} onKeyDownCapture={onKey}
    onClickCapture={e=>modelPick(e.target.closest(".prompt-bar__row"))}
    onInput={e=>{if(e.target===input())change(e.target.value);}}
    onClick={e=>{
      if(e.target.closest(".prompt-bar__row")) queueMicrotask(()=>change(input()?.value || ""));
    }}>
    <PromptBar key={modelKey} models={models} defaultModel={modelKey} efforts={efforts} defaultEffort={data.effort}
      onEffortChange={api.setEffort} commands={data.commands} busy={busy}
      sources={data.sources.map(s=>({...s,icon:icon(s.icon.slice(2))}))}
      placeholder={voice?"Recording voice note…":busy?"Queue a follow-up — Enter sends it when this turn ends…":"Describe what to build, or type / for commands"}
      onSend={submit} onAttach={api.attach} onStop={api.stop}
      width={800} background="#1a1a1c" color="#eeeeef" menuBackground="#222224"
      radius={22} sparkColor="#c9c9cd" sparkBoost={0} tilt={3} morphDuration={185}/>
    {controls}
    {panel && <div role="dialog" aria-label={panel} className={"composer-panel panel-"+panel}>
      {panel==="agent" && (primary.length ? primary.map(a=><button type="button" className="agent-choice"
        key={a.key} title={a.description ? a.name+" · "+a.description : a.name} aria-description={a.description} aria-pressed={agent===a.key} onClick={()=>{setPanel("");api.pickAgent(a.key);}}>
        {icon("agents")}<span>{a.name}</span>{agent===a.key && icon("check")}
      </button>):<p>No agents are connected.</p>)}
      {panel==="context" && <Usage key={modelKey} data={reading} model={model} files={files}/>}
      {panel==="mention" && (agents.length?<MentionDeck ariaLabel="Mention agents" placeholder="Search agents"
        side={isHome()?"bottom":"top"} width={212} showType={false} radius={9} accent="#ccccce" background="#232325"
        items={agents.map(a=>({id:a.key,name:a.key,type:"agent"}))} value={mentionIds}
        maxItems={Math.max(agents.length,1)} onChange={ids=>{
          const keep=new Set(ids);
          const next=text.replace(/(^|\s)@([\w@./-]+)(?=\s|$)/g,(token,space,id)=>mentionIds.includes(id)&&!keep.has(id)?space:token);
          const added=ids.find(id=>!mentionIds.includes(id));
          put(added?[next.trimEnd(),"@"+added+" "].filter(Boolean).join(" "):next);
        }}/>:<p>No agents are connected.</p>)}
      {panel==="sources" && <div onClick={e=>{
        const href=e.target.closest("a")?.getAttribute("href");
        if(!href?.startsWith("#attachment-"))return;
        e.preventDefault();
        const id=href.slice("#attachment-".length);
        const file=files.find(f=>f.id===id);
        setPanel("");
        api.inspect(file);
      }}>
        <SourceStack sources={sources} defaultOpen label="Draft sources" iconSize={24} width={308} radius={10}
          duration={210} surfaceColor="transparent" color="#eee"/>
      </div>}
    </div>}
  </div>;
}

window.mountComposer=(host,api)=>{
  const root=createRoot(host);
  function sync(){root.render(<Composer api={api} data={api.snapshot()}/>);}
  flushSync(sync);
  return {sync,focus:()=>api.controller.focus(),clearDraft:()=>api.controller.clearDraft(),
    insertText:text=>api.controller.insertText(text),open:name=>api.controller.open(name),escape:()=>api.controller.escape()};
};

