import { createHash, timingSafeEqual } from "node:crypto";

export const MAX_BODY = 4_000_000;
export const BUCKET = "draft-import-media";
export const SHA = /^[0-9a-f]{64}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME = /^[a-z0-9][a-z0-9-]{0,79}\.(?:png|gif)$/;
const JOB = /^[a-z0-9][a-z0-9-]{2,79}$/;
const LIMIT = 2_850_000;

type RecordValue = Record<string, unknown>;
type Node = { type: string; text?: string; attrs?: Record<string, string | number>; marks?: Array<{ type: string; attrs?: { href: string } }>; content?: Node[] };
const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function authorized(secret: string | undefined, header: string | null) {
  if (!secret || !SHA.test(secret) || !header?.startsWith("Bearer ")) return false;
  const candidate = header.slice(7);
  return SHA.test(candidate) && timingSafeEqual(Buffer.from(secret, "hex"), Buffer.from(candidate, "hex"));
}

export function authorizedVerifier(verifier: string | undefined, header: string | null) {
  if (!verifier || !SHA.test(verifier) || !header?.startsWith("Bearer ")) return false;
  const candidate = header.slice(7);
  return SHA.test(candidate) && timingSafeEqual(Buffer.from(verifier, "hex"), Buffer.from(hash(candidate), "hex"));
}

function obj(value: unknown, allowed: string[]): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((key) => !allowed.includes(key))) throw new Error("Invalid package fields");
  return value as RecordValue;
}
function str(v: unknown, length: number, optional = false): string {
  if (typeof v !== "string" || v.length > length || (!optional && !v.trim())) throw new Error("Invalid package text");
  return v;
}
function list(v: unknown, length: number): unknown[] {
  if (!Array.isArray(v) || v.length > length) throw new Error("Invalid package list");
  return v;
}
function stableId(owner: string, job: string) {
  const seed = hash("trlabs-draft-v1:" + owner + ":" + job);
  return seed.slice(0,8)+"-"+seed.slice(8,12)+"-8"+seed.slice(13,16)+"-8"+seed.slice(17,20)+"-"+seed.slice(20,32);
}
function image(format: string, bytes: Buffer) {
  if (format === "gif" && bytes.length >= 14 && /^GIF8[79]a$/.test(bytes.toString("ascii",0,6)) &&
      bytes[bytes.length-1] === 0x3b && bytes.readUInt16LE(6) > 0 && bytes.readUInt16LE(8) > 0 &&
      bytes.readUInt16LE(6) <= 4096 && bytes.readUInt16LE(8) <= 4096) return "image/gif";
  if (format === "png" && bytes.length >= 45 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) &&
      bytes.toString("ascii",12,16) === "IHDR" && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0 &&
      bytes.readUInt32BE(16) <= 4096 && bytes.readUInt32BE(20) <= 4096 &&
      bytes.subarray(-8,-4).toString("ascii") === "IEND") return "image/png";
  throw new Error("Invalid image signature or dimensions");
}
function marks(value: unknown): Node[] {
  return list(value,100).map((raw) => {
    const v = obj(raw,["text","style","href"]);
    const text = str(v.text,5000,true); if (!text.length) throw new Error("Empty inline");
    if (v.style === undefined && v.href === undefined) return {type:"text",text};
    if ((v.style === "bold" || v.style === "italic" || v.style === "code") && v.href === undefined) return {type:"text",text,marks:[{type:v.style}]};
    if (v.style !== "link") throw new Error("Invalid mark");
    let url: URL;
    try { url = new URL(str(v.href,2048)); } catch { throw new Error("Invalid link"); }
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Only plain HTTPS links are accepted");
    return {type:"text",text,marks:[{type:"link",attrs:{href:url.href}}]};
  });
}
export function prepare(raw: unknown, owner: string, binding?: {job: string; id: string}) {
  if (!UUID.test(owner)) throw new Error("Invalid configured author");
  const p = obj(raw,["job","title","excerpt","tags","cover","blocks","assets"]);
  const job = str(p.job,80);
  if (!JOB.test(job)) throw new Error("Invalid job");
  const id = binding?.job === job ? binding.id : stableId(owner,job);
  if (!UUID.test(id)) throw new Error("Invalid configured draft");
  const title = str(p.title,180).trim(), excerpt = str(p.excerpt,600,true).trim();
  const tags = [...new Set(list(p.tags,8).map((x)=>str(x,60).trim()))];
  let total = 0;
  const assets = new Map<string,{key:string; digest:string; type:string; bytes:Buffer; url:string}>();
  for (const rawAsset of list(p.assets,12)) {
    const a = obj(rawAsset,["name","data"]);
    const name = str(a.name,84);
    if (!NAME.test(name) || assets.has(name)) throw new Error("Invalid or duplicate image name");
    const data = str(a.data,MAX_BODY);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error("Invalid image encoding");
    const bytes = Buffer.from(data,"base64");
    if (bytes.toString("base64") !== data || (total += bytes.length) > LIMIT) throw new Error("Image size limit exceeded");
    const type = image(name.split(".")[1],bytes);
    const digest = hash(bytes), key = id+"/"+digest;
    assets.set(name,{key,digest,type,bytes,url:"/api/draft-media/"+id+"/"+digest});
  }
  const used = new Set<string>();
  function img(name: string) {
    const a = assets.get(name);
    if (!a) throw new Error("Referenced image not provided");
    used.add(name);
    return a.url;
  }
  const coverName = str(p.cover,84);
  if (!coverName.endsWith(".png")) throw new Error("A PNG cover is required");
  const cover = img(coverName);
  const nodes: Node[] = list(p.blocks,250).map((rawBlock): Node => {
    const b = obj(rawBlock,["type","level","inlines","name","alt","items"]);
    if (b.type === "image") return {type:"image",attrs:{src:img(str(b.name,84)),alt:str(b.alt,500)}};
    if (b.type === "paragraph") return {type:"paragraph",content:marks(b.inlines)};
    if (b.type === "heading" && (b.level === 2 || b.level === 3)) return {type:"heading",attrs:{level:b.level},content:marks(b.inlines)};
    if (b.type === "bulletList" || b.type === "orderedList") return {type:b.type,content:list(b.items,50).map((i)=>({type:"listItem",content:[{type:"paragraph",content:marks(i)}]}))};
    throw new Error("Unsupported block");
  });
  if (!nodes.some(n=>n.type === "paragraph" && n.content?.length) || used.size !== assets.size) throw new Error("Empty article or unreferenced images");
  const doc: Node = {type:"doc",content:nodes};
  const digest = hash(JSON.stringify([title,excerpt,tags,cover,doc]));
  return {id, owner, job, title, excerpt, tags, cover, doc, digest, assets:[...assets.values()], bound:binding?.job === job};
}

export function referencesMedia(cover: unknown, doc: unknown, url: string): boolean {
  if (cover === url) return true;
  if (!doc || typeof doc !== "object" || !("content" in doc) || !Array.isArray(doc.content)) return false;
  return doc.content.some((node: unknown) => {
    if (!node || typeof node !== "object" || !("type" in node) || node.type !== "image" || !("attrs" in node)) return false;
    return !!node.attrs && typeof node.attrs === "object" && "src" in node.attrs && node.attrs.src === url;
  });
}

export async function readPackage(req: Request): Promise<unknown> {
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json" ||
      Number(req.headers.get("content-length") || 0) > MAX_BODY || !req.body) throw new Error("Invalid package size or type");
  const reader = req.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const {value,done} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY) { await reader.cancel(); throw new Error("Invalid package size"); }
    chunks.push(value);
  }
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
}
