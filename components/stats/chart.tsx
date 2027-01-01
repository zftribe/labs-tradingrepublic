"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import type { DayCount } from "@/lib/stats/types";
import { Empty } from "./states";
import s from "./stats.module.css";

const date = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", month: "short", day: "numeric" });
const label = (d: DayCount) => date.format(new Date(d.day));
const description = (d: DayCount) =>
  `${label(d)}: ${d.views.toLocaleString("en-US")} ${d.views === 1 ? "view" : "views"}${d.imported ? " · Imported" : ""}`;

// Keep the table available during SSR and enable bar focus only once React
// can handle keyboard input. No subscription is needed after hydration.
const subscribe = () => () => {};
const client = () => true;
const server = () => false;

export function DailyChart({ days, releases = [], countingSince }: {
  days: DayCount[]; releases?: string[]; countingSince: string | null;
}) {
  const bars = useRef<(HTMLButtonElement | null)[]>([]);
  const ready = useSyncExternalStore(subscribe, client, server);
  const [selected, select] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  if (!days.length) return <Empty />;
  const peaks = days.map((d, i) => ({ ...d, i })).filter(d => d.views > 0)
    .sort((a, b) => b.views - a.views).slice(0, 2);
  const max = peaks[0]?.views ?? 1;
  const start = days.some(d => d.imported) ? days.findIndex(d => d.day === countingSince) : -1;
  const active = days[hover ?? selected ?? -1];
  const axis = new Set([0, Math.floor(days.length / 2), days.length - 1]);

  return <>
    <div className={s.chart} role="group" aria-label="Daily views" onMouseLeave={() => setHover(null)}>
      {days.map((d, i) => {
        const height = 100 * d.views / max;
        const position = 100 * (i + 0.5) / days.length;
        const peak = peaks.some(p => p.i === i);
        const published = releases.filter(day => day === d.day).length;
        const annotate = peak && i === peaks[0].i && published > 0;
        const inset = annotate ? "4.5rem" : "2.5rem";
        const close = peak && i !== peaks[0].i && Math.abs(peaks[0].i - i) / days.length < 0.24;
        const numbered = peak && (!close || height < 78);
        return <button type="button" disabled={!ready} key={d.day} aria-label={description(d)}
          ref={node => { bars.current[i] = node; }}
          tabIndex={i === (selected ?? 0) ? 0 : -1}
          className={numbered ? s.peak : undefined}
          onMouseEnter={() => setHover(i)} onFocus={() => { setHover(null); select(i); }} onClick={() => select(i)}
          onKeyDownCapture={e => {
            const target = { ArrowLeft: i - 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowDown: i + 1,
              Home: 0, End: days.length - 1 }[e.key];
            if (typeof target !== "number") return;
            e.preventDefault();
            const index = Math.max(0, Math.min(days.length - 1, target));
            bars.current[index]?.focus({ preventScroll: true });
          }}>
          <b style={{ height: height + "%" }} />
          {numbered && <span aria-hidden="true"
            style={{ left: `clamp(${inset}, ${position}%, 100% - ${inset})`, bottom: height + "%" }}>
            {annotate && <>{published === 1 ? "One post goes live" : `${published} posts go live`}<br /></>}
            {d.views.toLocaleString("en-US")}
          </span>}
          {i === start && <i aria-hidden="true" style={{ left: 100 * i / days.length + "%" }} />}
        </button>;
      })}
    </div>
    <div className={s.axis}>{[...axis].map(i => <span key={i}>{label(days[i])}</span>)}</div>
    <p className={s.tip} role="status">{active ? description(active) : "Tap a bar to see its day."}</p>
    {start >= 0 && <small>Labs started counting on {label(days[start])}. Earlier views were imported.</small>}
    <details>
      <summary>Show as a table</summary>
      <div className={s.columns}>
        <table aria-label="Views per day">
          <thead><tr><th>Day</th><th>Views</th></tr></thead>
          <tbody>{days.map(d => <tr key={d.day}>
            <th scope="row">{label(d)}{d.imported && " · Imported"}</th>
            <td>{d.views.toLocaleString("en-US")}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>
  </>;
}
