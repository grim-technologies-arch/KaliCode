import {createRoot} from "react-dom/client";
import {useEffect,useRef,useState} from "react";
import BranchedMenu from "./bits/BranchedMenu";
import "./sidebar.css";

function Chats({rows,active,select,loading,compact}) {
  const host=useRef(null);
  // Preserve the component's own path animation on clicks. Reset only on outside navigation.
  const current=useRef(active);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    if(current.current===active) return;
    current.current=active;
    setRevision(n=>n+1);
  },[active]);
  useEffect(()=>{
    host.current?.querySelector("[aria-current=true]")?.scrollIntoView({block:"nearest"});
  },[revision]);
  return <div ref={host}>
    <BranchedMenu items={[{value:"history",label:"Chats",children:rows.map(row=>({
      value:row.id,label:<span title={row.name} data-session={row.id}>{row.name}</span>
    }))}]} key={revision} defaultActive={active||"__home__"} defaultOpen={0}
      rowHeight={compact?27:31} width={280} indent={30} trunk={10} radius={8}
      fontSize={13} lineWidth={1.3} color="#efeff1" accentColor="#e5e5e8" lineColor="#363638"
      drawDuration={245} foldDuration={195} onSelect={id=>{current.current=id;select(id);}}/>
    {!rows.length && <div className="side-empty">{loading?"Loading chats…":"No chats yet"}</div>}
  </div>;
}

const root=createRoot(document.getElementById("projects"));
window.renderChats=props=>root.render(<Chats key={props.project} {...props}/>);

