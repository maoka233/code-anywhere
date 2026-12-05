import React,{isValidElement,useEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Copy,Check,Maximize2} from 'lucide-react';
import {Modal} from './Modal.js';

function nodeText(node:ReactNode):string {
 if(typeof node==='string'||typeof node==='number')return String(node);
 if(Array.isArray(node))return node.map(nodeText).join('');
 return isValidElement<{children?:ReactNode}>(node)?nodeText(node.props.children):'';
}
const languages:Record<string,string>={ts:'TypeScript',tsx:'TSX',js:'JavaScript',jsx:'JSX',py:'Python',python:'Python',sh:'Shell',bash:'Bash',shell:'Shell',json:'JSON',html:'HTML',css:'CSS',sql:'SQL',rust:'Rust',rs:'Rust',go:'Go',md:'Markdown',yaml:'YAML',yml:'YAML',text:'Plain text',txt:'Plain text'};
/** Presentation only. Preserve exactly the code's text for copying; code is
 * never rendered as HTML or executed. Each overflow area scrolls independently. */
export function CodeBlock({children}:{children:ReactNode}){
 const [open,setOpen]=useState(false),[copyState,setCopyState]=useState<'idle'|'copied'|'failed'>('idle'),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const child=React.Children.toArray(children).find(c=>isValidElement(c));
 const className=isValidElement<{className?:string}>(child)?child.props.className||'':'';
 const language=/language-([^\s]+)/.exec(className)?.[1]||'text',label=languages[language.toLowerCase()]||language;
 const code=nodeText(children);
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 async function copy(){clearTimeout(timer.current);try{await navigator.clipboard.writeText(code);setCopyState('copied');}catch{setCopyState('failed');}timer.current=setTimeout(()=>setCopyState('idle'),2200);}
 const toolbar=<div className="code-toolbar"><span className="code-language">{label}</span><span className="code-copy-status" role="status">{copyState==='copied'?'已复制':copyState==='failed'?'复制失败，请选中文本复制':''}</span><button type="button" className="code-action" aria-label="复制代码" title="复制代码" onClick={()=>void copy()}>{copyState==='copied'?<Check size={17}/>:<Copy size={17}/>}</button>{!open&&<button type="button" className="code-action" aria-label="展开代码" title="展开代码" onClick={()=>setOpen(true)}><Maximize2 size={17}/></button>}</div>;
 return <><section className="code-block" aria-label={label+' 代码'}>{toolbar}<pre tabIndex={0} aria-label="代码内容"><code className={className}>{code}</code></pre></section>{open&&createPortal(<Modal title={'代码 · '+label} className="code-viewer" wide onClose={()=>setOpen(false)}><section className="code-block">{toolbar}<pre tabIndex={0} aria-label="完整代码内容"><code className={className}>{code}</code></pre></section></Modal>,document.body)}</>;
}
