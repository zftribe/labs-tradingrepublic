import {readFileSync, realpathSync, statSync} from "node:fs";
import {basename, resolve, sep} from "node:path";
import {pathToFileURL} from "node:url";

function inline(text) {
  const pattern = /\[([^\]]+)\]\((https:\/\/[^\s()]+)\)|\*\*([^*]+)\*\*|\x60([^\x60]+)\x60|\*([^*]+)\*|(https:\/\/[^\s<>()\]]+[a-zA-Z0-9/#=_%-])/g;
  const out=[];
  let n=0;
  for (const m of text.matchAll(pattern)) {
    if (m.index>n) out.push({text:text.slice(n,m.index)});
    out.push(m[1]?{text:m[1],style:"link",href:m[2]}:m[3]?{text:m[3],style:"bold"}:m[4]?{text:m[4],style:"code"}:m[5]?{text:m[5],style:"italic"}:{text:m[6],style:"link",href:m[6]});
    n=m.index+m[0].length;
  }
  if(n<text.length) out.push({text:text.slice(n)});
  if(out.length && !out.at(-1).text.trim() && out.length>1) out.pop();
  return out;
}
const unquote = (x) => x?.trim().replace(/^"(.*)"$/,'$1').replace(/^'(.*)'$/,'$1');
export function pack(dir) {
  const real = realpathSync(dir);
  const md = readFileSync(resolve(real,'post.md'),'utf8').replace(/\r\n/g,'\n');
  const front = md.match(/^\uFEFF?---\n([\s\S]*?)\n---\n([\s\S]+)$/);
  if (!front) throw new Error("post.md requires frontmatter");
  const field = (name) => unquote(front[1].match(new RegExp('^'+name+': *(.*)$','m'))?.[1]);
  const body = front[2], title=field("title"), excerpt=field("excerpt")??"", job=field("slug");
  const tags=(field("tags")??"[]").replace(/^\[|\]$/g,'').split(',').map(unquote).filter(Boolean);
  if (!title || !job) throw new Error("Title and slug are required");
  const assets=new Map(), blocks=[];
  let cover, paragraph=[], activeList, total=0;
  function flush() {
    if(paragraph.length) {blocks.push({type:"paragraph",inlines:inline(paragraph.join(" "))});paragraph=[];}
    if(activeList) {blocks.push(activeList);activeList=undefined;}
  }
  for(const source of body.split('\n')) {
    const s=source.trim(); if(!s){flush();continue;}
    const img=s.match(/^\[Image:\s*(out\/[a-z0-9][a-z0-9-]*\.(?:png|gif))\s*\|\s*(.+)\]$/);
    if(img){
      flush();
      const file=realpathSync(resolve(real,img[1])), out=resolve(real,"out")+sep, name=basename(img[1]);
      if(!file.startsWith(out) || !statSync(file).isFile()) throw new Error("Unsafe image path");
      if(!assets.has(name)) {
        if((total+=statSync(file).size)>2_850_000) throw new Error("Total media too large");
        assets.set(name,{name,data:readFileSync(file).toString("base64")});
      }
      if(!cover && /^01-cover\.png$/.test(name)) cover=name;
      else blocks.push({type:"image",name,alt:img[2]});
      continue;
    }
    const heading=s.match(/^(#{2,3}) (.+)$/);
    if(heading){flush();blocks.push({type:"heading",level:heading[1].length,inlines:inline(heading[2])});continue;}
    const item=s.match(/^([-*]|\d+\.) (.+)$/);
    if(item){
      if(paragraph.length) flush();
      const type=/\d/.test(item[1])?"orderedList":"bulletList";
      if(activeList?.type!==type){flush();activeList={type,items:[]};}
      activeList.items.push(inline(item[2]));continue;
    }
    if (/^(?:\[Image:|#|>|={3,}|-{3,}|<|\|)/.test(s)) {
      if(s==='---'){flush();continue;}
      throw new Error("Unsupported Markdown block; convert it to the supported article format");
    }
    if(activeList) flush();
    paragraph.push(s);
  }
  flush();
  if(!cover) throw new Error("Missing 01-cover.png");
  return {job,title,excerpt,tags,cover,blocks,assets:[...assets.values()]};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const [dir,mode]=process.argv.slice(2);
    if(!dir || !["--check","--submit"].includes(mode) || process.argv.length!==4) throw new Error("Usage: node scripts/tr-labs-import.mjs <article-folder> --check|--submit");
    const p=pack(dir), body=JSON.stringify(p);
    if(Buffer.byteLength(body)>4_000_000) throw new Error("Package exceeds request size");
    if(mode==="--check"){
      console.log(JSON.stringify({job:p.job,blocks:p.blocks.length,assets:p.assets.map(a=>a.name),bytes:Buffer.byteLength(body)}));
    } else {
      const endpoint=new URL(process.env.TR_LABS_DRAFT_IMPORT_URL??"");
      const loopback=endpoint.protocol==="http:"&&["localhost","127.0.0.1"].includes(endpoint.hostname);
      if((endpoint.protocol!=="https:"&&!loopback)||endpoint.pathname!=="/api/draft-import"||endpoint.search||endpoint.hash||endpoint.username||endpoint.password) throw new Error("Set an exact HTTPS draft-import endpoint");
      const token=process.env.TR_LABS_DRAFT_IMPORT_TOKEN;
      if(!token||!/^[0-9a-f]{64}$/.test(token)) throw new Error("No scoped draft token configured");
      const result=await fetch(endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(90_000),headers:{"content-type":"application/json",authorization:"Bearer "+token},body});
      if(!result.ok) throw new Error("Draft import failed (HTTP "+result.status+")");
      const receipt=await result.json();
      if(receipt.status!=="draft"||!/^\/dashboard\/posts\/[0-9a-f-]{36}\/edit$/.test(receipt.editorPath)) throw new Error("Invalid draft receipt");
      console.log(JSON.stringify({status:"draft",editor:new URL(receipt.editorPath,endpoint.origin).href,reused:!!receipt.reused}));
    }
  } catch(e){console.error(e.message);process.exitCode=1;}
}
