import "./eye";
import "./sidebar";
import "./composer";
import { memo, useState, useRef, useEffect, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import hljs from "highlight.js/lib/common";
import lua from "highlight.js/lib/languages/lua";
import powershell from "highlight.js/lib/languages/powershell";
import CallChip from "./bits/CallChip";
import LatticeLoader from "./bits/LatticeLoader";
import SpringCheck from "./bits/SpringCheck";
import StatusMark from "./bits/StatusMark";
import "./chat.css";

hljs.registerLanguage("lua", lua);
hljs.registerAliases("luau", {languageName:"lua"});
hljs.registerLanguage("powershell", powershell);
const done = "#a8c9b7";
const failed = "#f29b96";
const duration = (start,end) => start && end >= start
  ? (end-start < 1000 ? (end-start)+" ms" : ((end-start)/1000).toFixed(1)+"s") : "";

function Icon({name,size=15}) {
  return <svg width={size} height={size} aria-hidden="true"><use href={"#i-"+name}/></svg>;
}

function Copy({text,label="Copy",compact=false}) {
  const [result,setResult] = useState("");
  const timeout = useRef();
  useEffect(()=>()=>clearTimeout(timeout.current),[]);
  return <button type="button" className="copy-action" aria-label={result || label} title={result || label}
    onClick={async()=>{
      try { await navigator.clipboard.writeText(text); setResult("Copied"); }
      catch { setResult("Copy failed"); }
      clearTimeout(timeout.current);
      timeout.current=setTimeout(()=>setResult(""),1600);
    }}>
    <Icon name={result==="Copied"?"check":"copy"}/>
    {(!compact || result) && <span aria-live="polite">{result || "Copy"}</span>}
  </button>;
}

function CodeBlock({node}) {
  const code = node.children[0];
  const text = String(code.children[0]?.value ?? "").replace(/\n$/,"");
  const lang = code.properties.className?.find(c=>c.startsWith("language-"))?.slice(9).toLowerCase() || "text";
  const [wrap,setWrap]=useState(false);
  // Only the highlighter's escaped output goes through innerHTML.
  const markup=useMemo(()=> {
    if(text.length>64000 || !hljs.getLanguage(lang)) return null;
    try { return {__html:hljs.highlight(text,{language:lang,ignoreIllegals:true}).value}; }
    catch { return null; }
  },[text,lang]);
  return <section className="source-block">
    <header>
      <Icon name="terminal" size={16}/><strong>{lang}</strong>
      <button type="button" aria-pressed={wrap} title="Wrap long lines" onClick={()=>setWrap(!wrap)}>Wrap</button>
      <Copy text={text} label="Copy code"/>
    </header>
    <pre tabIndex={0} className={wrap?"wrapped":""}>{markup
      ? <code dangerouslySetInnerHTML={markup}/> : <code>{text}</code>}</pre>
  </section>;
}

const components={
  pre:CodeBlock,
  a:({href,children})=>/^https?:\/\//i.test(href || "") ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : children,
  img:({alt})=><span>{alt}</span>,
  table:({children})=><div className="table-scroll"><table>{children}</table></div>,
  input:({checked})=><SpringCheck checked={!!checked} disabled label="" ariaLabel={checked?"Completed task":"Pending task"}
    boxSize={15} boxRadius={4} color="#ccc" fillColor="#c6c8ca" strike="none"/>
};
const RichText=memo(function RichText({text}){
  return <div className="prose"><Markdown remarkPlugins={[gfm]} components={components}>{text}</Markdown></div>;
});

function Loader({label,start}) {
  const [now,setNow]=useState(Date.now);
  const fallback=useRef(now);
  useEffect(()=>{
    const id=setInterval(()=>setNow(Date.now()),100);
    return ()=>clearInterval(id);
  },[]);
  return <LatticeLoader label={label} elapsed={Math.max(0,now-(start||fallback.current))/1000}
    cellSize={3.6} gap={1.5} fontSize={13} color="#bdbdc2" pattern="orbit"/>;
}

function Thought({part,active,end}) {
  const [open,setOpen]=useState(false);
  const elapsed=duration(part.time?.created,part.time?.completed || end);
  return <div className="thought">
    <button className="detail-toggle" type="button" aria-expanded={open} disabled={!part.text}
      onClick={()=>setOpen(!open)}>
      {active ? <Loader label="Thinking" start={part.time?.created}/> :
        <><Icon name="sparkle"/><span>{elapsed?"Thought for "+elapsed:"Thought"}</span></>}
      {part.text && <Icon name="chevron" size={12}/>}
    </button>
    {open && <div className="thought-content"><RichText text={part.text}/></div>}
  </div>;
}

function Tool({part:p,helpers,active}) {
  const [open,setOpen]=useState(false);
  const state=p.state || {};
  const status=({completed:"done",done:"done",failed:"error",error:"error",pending:"idle",queued:"idle",cancelled:"error"})[state.status]
    || (active?"running":"idle");
  const name=p.name || p.tool || "Tool";
  const arg=helpers.toolArg(p);
  const start=p.time?.ran || p.time?.created || state.time?.start;
  const end=p.time?.completed || state.time?.end;
  const error=typeof state.error==="string"?state.error:[state.error?.type,state.error?.message].filter(Boolean).join(": ");
  const output=Array.isArray(state.content)?state.content.map(c=>typeof c==="string"?c:c?.text).filter(Boolean).join("\n")
    : typeof state.content==="string"?state.content:typeof state.output==="string"?state.output:"";
  const input=state.input && Object.keys(state.input).length ? JSON.stringify(state.input,null,2) : "";
  const expandable=!!(input||output||error);
  return <div className="tool-row" data-state={status}>
    <button type="button" className="tool-toggle" disabled={!expandable} aria-expanded={expandable?open:undefined}
      onClick={()=>setOpen(!open)} title={[name,arg].join(" ")}>
      <CallChip name={name} argument={arg} status={status} icon={<Icon name={helpers.toolKind(name)} size={16}/>}
        size={33} radius={7} surfaceColor="transparent" color="#d3d3d6" progressColor="#aaaaaf"
        progressOpacity={.1} doneColor={done} errorColor={failed} washOpacity={.075} shake={2}
        showTimer={status==="running"}/>
      {status!=="running" && <time>{status==="idle"?(active?"Queued":"Stopped"):status==="error"?"Failed":duration(start,end)}</time>}
      {expandable && <Icon name="chevron" size={12}/>}
    </button>
    {open && <div className="tool-details">
      {input && <Output title="Input" text={input}/>}
      {error && <Output title="Error" text={error}/>}
      {output && <Output title="Output" text={output}/>}
    </div>}
  </div>;
}

function Output({title,text}) {
  const [full,setFull]=useState(false);
  return <section className="result" data-kind={title}>
    <header>{title}<Copy label={"Copy "+title.toLowerCase()} text={text} compact/></header>
    <pre tabIndex={0}>{full?text:text.slice(0,12000)}</pre>
    {text.length>12000 && <button type="button" onClick={()=>setFull(!full)}>{full?"Show less":"Show all"}</button>}
  </section>;
}

function Assistant({message:m,active,helpers}) {
  const parts=Array.isArray(m.content)?m.content.filter(Boolean):[];
  const answer=parts.filter(p=>p.type==="text").map(p=>p.text).join("\n\n");
  const last=parts.filter(p=>["text","reasoning","tool"].includes(p.type)).at(-1);
  const live=active && !m.time?.completed && !m.finish && !m.error;
  return <article className="reply">
    <header className="reply-meta">
      <StatusMark status={m.error?"failed":live?"running":"done"} size={15} doneColor="#b7b7bd" errorColor={failed}/>
      <strong>{m.agent || "Assistant"}</strong>
      {m.model?.id && <span>{m.model.id}</span>}
      {m.model?.variant && <span>{m.model.variant}</span>}
      <time>{duration(m.time?.created,m.time?.completed)}</time>
    </header>
    {parts.map((p,i)=>{
      const key=p.id || p.type+i;
      if(p.type==="text" && p.text) return <RichText key={key} text={p.text}/>;
      if(p.type==="reasoning") return <Thought key={key} part={p} active={live && p===last && !p.time?.completed}
        end={parts[i+1]?.time?.created || m.time?.completed}/>;
      if(p.type==="tool") return <Tool key={key} part={p} helpers={helpers} active={live}/>;
      return null;
    })}
    {m.error && m.error.type!=="provider.free-limit" && <div className="err-line">{m.error.message || m.error.type || "Request failed"}</div>}
    {live && !(last?.type==="tool" && !last.time?.completed && !["completed","done","failed","error"].includes(last.state?.status)) && !(last?.type==="reasoning" && !last.time?.completed)
      && <Loader label={answer?"Writing":"Working"} start={m.time?.created}/>}
    {!live && answer && <footer><Copy text={answer} label="Copy response" compact/></footer>}
  </article>;
}

function Thread({messages,busy,since,helpers}) {
  if(!messages.length && !busy) return <p className="empty-thread">Send a message to start this session.</p>;
  const tail=messages.at(-1);
  return <>{messages.map((m,index)=>{
    if(!m) return null;
    const key=m.id || m.type+":"+index;
    if(m.type==="assistant") return <Assistant key={key} message={m} helpers={helpers} active={busy && index===messages.length-1}/>;
    if(m.type==="user") return <article key={key} className="request">
      <div className="request-body">
        {m.text && <div>{m.text}</div>}
        {m.files?.length>0 && Array.isArray(m.files) && <div className="msg-user-files"
          dangerouslySetInnerHTML={{__html:m.files.map(helpers.userFileHtml).join("")}}/>}
      </div>
      {m.text && <Copy text={m.text} label="Copy message" compact/>}
    </article>;
    if(m.type==="idle" && m.outcome==="failed" && m.error?.type==="provider.free-limit")
      return <div key={key} dangerouslySetInnerHTML={{__html:helpers.limitCardHtml(m.error,m.time?.created)}}/>;
    if(m.type==="idle" && m.outcome==="failed") return <div key={key} className="err-line">{m.error?.message || m.error?.type || "Turn failed"}</div>;
    if(m.type==="idle" && m.outcome==="interrupted") return <div key={key} className="sys-line">Interrupted</div>;
    if(m.type==="synthetic" || m.type==="compaction") return <div key={key} className="sys-line">
      {m.type==="compaction"?"Compaction · "+(m.status||""):m.description || String(m.text||"").slice(0,120)}
    </div>;
    return null;
  })}
  {busy && (tail?.type!=="assistant" || tail.time?.completed || tail.finish) && !tail?.error && <Loader label="Working" start={since}/>}
  </>;
}

// The shell owns navigation, data fetching and the composer. React owns only these two roots.
const transcript=createRoot(document.getElementById("messages"));
const indicator=createRoot(document.getElementById("engine-chip"));
window.chatView={
  clear(){flushSync(()=>transcript.render(null));},
  render(props){flushSync(()=>transcript.render(<Thread key={props.session} {...props}/>));},
  status(status,label){
    indicator.render(<><StatusMark status={status} size={14} doneColor={done} errorColor={failed}/><span>{label}</span></>);
  }
};

