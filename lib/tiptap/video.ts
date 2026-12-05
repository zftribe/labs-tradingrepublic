import { Node } from "@tiptap/core";
import type { DOMOutputSpec } from "@tiptap/pm/model";

// Shared by the editor and publish renderer. Captions are text, never HTML.
export const Video = Node.create({
  name: "video",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      src: { default: null, parseHTML: (el) => el.querySelector("video")?.getAttribute("src") },
      poster: { default: null, parseHTML: (el) => el.querySelector("video")?.getAttribute("poster") },
      caption: { default: "", parseHTML: (el) => el.querySelector("figcaption")?.textContent ?? "" },
    };
  },
  parseHTML() {
    return [{ tag: "figure[data-video]" }];
  },
  renderHTML({ node }) {
    const children: DOMOutputSpec[] = [
      ["video", {
        src: node.attrs.src,
        ...(node.attrs.poster ? { poster: node.attrs.poster } : {}),
        controls: "", playsinline: "", preload: "metadata",
      }],
    ];
    if (node.attrs.caption) children.push(["figcaption", {}, node.attrs.caption]);
    return ["figure", { "data-video": "", class: "post-video" }, ...children];
  },
});
