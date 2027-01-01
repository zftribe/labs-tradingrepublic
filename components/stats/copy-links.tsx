"use client";

import { useState } from "react";
import type { Source } from "@/lib/stats/types";
import s from "./stats.module.css";

const channels = [
  ["discord", "Discord"], ["facebook", "Facebook"], ["youtube", "YouTube"],
  ["x", "X"], ["threads", "Threads"],
] as const satisfies readonly [Source, string][];

export function CopyLinks({ slug }: { slug: string }) {
  const [message, setMessage] = useState("");
  const [manual, setManual] = useState("");

  async function copy([source, label]: (typeof channels)[number]) {
    const url = new URL(`/posts/${encodeURIComponent(slug)}`, process.env.NEXT_PUBLIC_SITE_URL || window.location.origin);
    url.searchParams.set("from", source);
    setManual("");
    try {
      await navigator.clipboard.writeText(url.href);
      setMessage(`Link for ${label} copied.`);
    } catch {
      setManual(url.href);
      setMessage(`Select and copy the link for ${label} below.`);
    }
  }

  return (
    <section className={s.card}>
      <div className={s.row}><h2>Share this post</h2></div>
      <div className={s.acts}>
        {channels.map(channel => (
          <button className={s.btn} type="button" key={channel[0]} onClick={() => copy(channel)}>
            Copy link for {channel[1]}
          </button>
        ))}
      </div>
      <p role="status" className={s.mut}>{message}</p>
      {manual && (
        <label className="mt-3 grid gap-2">
          Tagged link
          <input className="h-12 w-full rounded-lg border px-3" readOnly
            value={manual} onFocus={event => event.currentTarget.select()} />
        </label>
      )}
    </section>
  );
}
