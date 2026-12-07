/** HTML real analizado con htmlparser2 y DOM simulado con selectores CSS reales. No comprueba diseño visual. */
import fs from "node:fs";
import { createRequire } from "node:module";
import { moduleLoader } from "./module-loader.js";
const require = createRequire(import.meta.url);
const { parseDocument } = require("htmlparser2");
const css = require("css-select");
const walk = (nodes, fn) => { for (const node of nodes) { if (fn(node)) return node; const result = walk(node.children, fn); if (result) return result; } return null; };
const adapter = {
    isTag: node => node.nodeType === 1,
    getChildren: node => node.children,
    getParent: node => node.parent,
    getSiblings: node => node.parent?.children || [node],
    getName: node => node.tag,
    getText: node => node.textContent,
    hasAttrib: (node, name) => name in node.attribs,
    getAttributeValue: (node, name) => node.attribs[name],
    removeSubsets: nodes => nodes.filter(node => { let parent = node.parent; while (parent) { if (nodes.includes(parent)) return false; parent = parent.parent; } return true; }),
    existsOne: (test, nodes) => Boolean(walk(nodes, node => node.nodeType === 1 && test(node))),
    findAll: (test, nodes) => { const result=[];walk(nodes,node=>{if(node.nodeType===1&&test(node))result.push(node);return false;});return result; },
    findOne: (test, nodes) => walk(nodes,node=>node.nodeType===1&&test(node)),
    equals: (a,b) => a === b,
};
class DomNode {
    constructor(tag, attributes = {}, text = "") {
        this.tag = tag; this.nodeType = tag === "#text" ? 3 : tag === "#document" ? 9 : 1;
        this.attribs = { ...attributes }; this.children = []; this.parent = null; this.listeners = {}; this.style = {}; this.data = text;
        this.validationMessage = "";
        this.dataset = new Proxy({}, { get: (_target,key) => this.attribs["data-"+String(key).replace(/[A-Z]/g,letter=>"-"+letter.toLowerCase())], set: (_target,key,value) => { this.attribs["data-"+String(key).replace(/[A-Z]/g,letter=>"-"+letter.toLowerCase())]=String(value);return true; } });
        const tokens = () => new Set((this.attribs.class || "").split(/\s+/).filter(Boolean));
        this.classList = {
            add: (...items) => { const values=tokens();items.forEach(item=>values.add(item));this.attribs.class=[...values].join(" "); },
            remove: (...items) => { const values=tokens();items.forEach(item=>values.delete(item));this.attribs.class=[...values].join(" "); },
            contains: item => tokens().has(item),
            toggle: (item,force) => { const values=tokens();const enabled=force??!values.has(item);enabled?values.add(item):values.delete(item);this.attribs.class=[...values].join(" ");return enabled; },
        };
    }
    get tagName(){return this.tag.toUpperCase();}
    get textContent(){return this.nodeType===3?this.data:this.children.map(child=>child.textContent).join("");}
    set textContent(value){if(this.nodeType===3)this.data=String(value??"");else this.replaceChildren(new DomNode("#text",{},String(value??"")));}
    get nodeValue(){return this.nodeType===3?this.data:null;}
    set nodeValue(value){this.data=String(value??"");}
    get parentElement(){return this.parent?.nodeType===1?this.parent:null;}
    get isConnected(){let item=this;while(item.parent)item=item.parent;return item.nodeType===9;}
    get firstElementChild(){return this.children.find(child=>child.nodeType===1)||null;}
    get childNodes(){return this.children;}
    get attributes(){return Object.entries(this.attribs).map(([name,value])=>({name,value}));}
    get value(){return this._value??this.attribs.value??(this.tag==="select"?this.querySelector("option")?.value||"":"");}
    set value(value){this._value=String(value??"");}
    get innerHTML(){return this.textContent;}
    set innerHTML(value){this.replaceChildren(...convert(parseDocument(String(value))).children);}
    querySelector(selector){return css.selectOne(selector,this.children,{adapter});}
    querySelectorAll(selector){return css.selectAll(selector,this.children,{adapter});}
    matches(selector){return css.is(this,selector,{adapter});}
    closest(selector){let item=this;while(item){if(item.nodeType===1&&item.matches(selector))return item;item=item.parent;}return null;}
    appendChild(child){if(typeof child==="string")child=new DomNode("#text",{},child);child.remove();child.parent=this;this.children.push(child);return child;}
    insertBefore(child,reference){
        if(reference===null)return this.appendChild(child);
        if(!this.children.includes(reference))throw new Error("Reference is not a child");
        if(child===reference)return child;
        child.remove();child.parent=this;this.children.splice(this.children.indexOf(reference),0,child);return child;
    }
    append(...items){items.forEach(item=>this.appendChild(item));}
    prepend(...items){for(let item of [...items].reverse()){if(typeof item==="string")item=new DomNode("#text",{},item);item.remove();item.parent=this;this.children.unshift(item);}}
    replaceChildren(...items){this.children.forEach(child=>child.parent=null);this.children=[];this.append(...items);}
    remove(){if(this.parent){this.parent.children=this.parent.children.filter(child=>child!==this);this.parent=null;}}
    setAttribute(name,value){this.attribs[name]=String(value);}
    getAttribute(name){return this.attribs[name]??null;}
    hasAttribute(name){return name in this.attribs;}
    removeAttribute(name){delete this.attribs[name];}
    addEventListener(type,listener,options){(this.listeners[type]||=[]).push({listener,once:options?.once});}
    removeEventListener(type,listener){this.listeners[type]=(this.listeners[type]||[]).filter(entry=>entry.listener!==listener);}
    async emit(type,init={}){const event={type,target:this,currentTarget:this,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){},...init};if(typeof this['on'+type]==="function")await this['on'+type](event);for(const entry of [...this.listeners[type]||[]]){await entry.listener(event);if(entry.once)this.removeEventListener(type,entry.listener);}return event;}
    async click(){if(this.disabled)return;const event=await this.emit("click");if(this.tag==="button"&&this.type!=="button"&&!event.defaultPrevented)await this.closest("form")?.emit("submit",{submitter:this});}
    focus(){}
    setCustomValidity(message) { this.validationMessage = String(message); }
    reportValidity() {
        if (this.tag === "form") {
            return this.querySelectorAll("input, select, textarea").every(input => input.reportValidity());
        }
        return this.disabled || this.validationMessage === "";
    }
    reset(){this.querySelectorAll("input").forEach(input=>input.value="");}
    showModal(){this.open=true;}close(){this.open=false;void this.emit("close");}
    createTHead(){let head=this.querySelector("thead");if(!head){head=new DomNode("thead");this.appendChild(head);}return head;}
    createTBody(){const body=new DomNode("tbody");this.appendChild(body);return body;}
    insertRow(){const row=new DomNode("tr");this.appendChild(row);return row;}
    insertCell(){const cell=new DomNode("td");this.appendChild(cell);return cell;}
    getContext(){return new Proxy({}, {get:(target,key)=>target[key]||(()=>{}),set:(target,key,value)=>{target[key]=value;return true;}});}
    getBoundingClientRect(){return {width:400,height:300,top:0,left:0};}
}
for(const key of ["id","name","type","title","href","download","pattern","placeholder"]){Object.defineProperty(DomNode.prototype,key,{get(){return this.attribs[key]||"";},set(value){this.attribs[key]=String(value);}});}
Object.defineProperty(DomNode.prototype,"className",{get(){return this.attribs.class||"";},set(value){this.attribs.class=String(value);}});
for(const key of ["disabled","hidden","checked","open","required"]){Object.defineProperty(DomNode.prototype,key,{get(){return key in this.attribs;},set(value){value?this.attribs[key]="":delete this.attribs[key];}});}
function convert(parsed){const node=new DomNode(parsed.type==="root"?"#document":parsed.type==="text"?"#text":parsed.name||"#comment",parsed.attribs||{},parsed.data||"");for(const child of parsed.children||[])node.appendChild(convert(child));return node;}

export async function openHtmlPage(frontend,name,{storage=new Map(),fixture,query=""}={}){
    const document=convert(parseDocument(fs.readFileSync(frontend+"/src/pages/"+name+".html","utf8")));
    document.documentElement=document.querySelector("html");document.body=document.querySelector("body");
    document.createElement=tag=>new DomNode(tag);document.createTextNode=text=>new DomNode("#text",{},String(text));document.createDocumentFragment=()=>new DomNode("#document");document.getElementById=id=>document.querySelector("#"+id);
    document.createElementNS=(_namespace, tag)=>document.createElement(tag);
    document.createTreeWalker=root=>{const nodes=[];walk(root.children,node=>{nodes.push(node);return false;});let i=0;return {nextNode:()=>nodes[i++]||null};};
    const sessionStorage={getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key)};
    const navigation=[],calls=[],listeners={},timers=new Set();const url=new URL("http://test.local/"+name+".html"+(query?"?"+query:""));
    const location={href:url.href,pathname:url.pathname,search:url.search,origin:url.origin,assign:value=>navigation.push(value),reload:()=>navigation.push("reload")};
    const timeout=(callback,delay=0)=>{if(delay>=1000)return 0;const id=setTimeout(callback,delay);timers.add(id);return id;};
    const window={location,localStorage:sessionStorage,sessionStorage,devicePixelRatio:1,innerWidth:1280,
        history:{replaceState(_state,_title,value){const next=new URL(value,url);location.search=next.search;location.href=next.href;}},
        addEventListener(type,fn){(listeners[type]||=[]).push(fn);},removeEventListener(type,fn){listeners[type]=(listeners[type]||[]).filter(item=>item!==fn);},dispatchEvent(event){for(const fn of listeners[event.type]||[])fn(event);},setTimeout:timeout,clearTimeout,matchMedia:()=>({matches:true}),confirm:()=>true,
    };
    class Event{constructor(type){this.type=type;}}
    const context={document,window,location,sessionStorage,URL,URLSearchParams,Date,Intl,JSON,Map,Set,Array,Object,Number,String,Boolean,Promise,RegExp,Error,TypeError,Math,console,AbortSignal,AbortController,Event,Blob,
        setTimeout:timeout,clearTimeout,requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{},NodeFilter:{SHOW_ELEMENT:1,SHOW_TEXT:4},MutationObserver:class{observe(){}disconnect(){}},
        Option:class extends DomNode{constructor(text,value){super("option",{value:String(value)});this.textContent=text;}},
        FormData:class{constructor(form){this.entries=form.querySelectorAll("input,select,textarea").filter(input=>input.name).map(input=>[input.name,input.value]);}[Symbol.iterator](){return this.entries[Symbol.iterator]();}},
        fetch:async(url,options={})=>{calls.push({url:String(url),options});return fixture(new URL(url),options);},
    };
    moduleLoader(context)(frontend+"/src/pages/"+name+".js");
    const flush=async()=>{for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));};await flush();
    return {document,window,storage,navigation,calls,flush,close(){window.dispatchEvent(new Event("perfectflow:logout"));for(const id of timers)clearTimeout(id);}};
}
