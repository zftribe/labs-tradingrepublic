"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";

function send(payload: object) {
  return fetch("/api/view", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    referrerPolicy: "origin",
    body: JSON.stringify(payload),
    keepalive: true,
  });
}

export function ViewCounter() {
  const path = usePathname();
  const params = useSearchParams();
  const from = params.get("from");
  const search = path === "/search" ? params.get("q") : null;
  const landing = useRef<{ host: string; from: string | null } | null>(null);

  useEffect(() => {
    if (navigator.webdriver) return;
    // Capture on entry, even if navigation beats the first visibility timer.
    if (!landing.current) {
      let host = "";
      try {
        if (document.referrer) host = new URL(document.referrer).hostname;
      } catch { /* Treat an opaque referrer as hidden. */ }
      landing.current = host === location.hostname ? { host: "", from: null } : { host, from };
    }
    const source = landing.current;
    const post = path.startsWith("/posts/") || path.startsWith("/research/");
    let stopped = false;
    let sent = false;
    let code = "";
    let elapsed = false;
    let timer: number | undefined;
    let end: IntersectionObserver | undefined;
    let content: MutationObserver | undefined;
    const visible = () => document.visibilityState === "visible" &&
      !("prerendering" in document && document.prerendering);
    const articleEnd = () => Array.from(document.querySelectorAll("[data-article-end]"))
      .find((node) => node.getAttribute("data-article-end") === path.slice(path.lastIndexOf("/") + 1));

    function checkEnd() {
      if (!elapsed || !code || stopped || !visible()) return;
      const marker = articleEnd();
      if (!marker || typeof IntersectionObserver === "undefined") return;
      end = new IntersectionObserver(([entry]) => {
        if (entry?.isIntersecting && visible() && code && !stopped) {
          end?.disconnect();
          void send({ code }).catch(() => {});
          code = "";
        }
      });
      end.observe(marker);
    }

    async function count() {
      if (sent || stopped || !visible()) return;
      sent = true;
      const response = await send({ path, ...source });
      if (!post || response.status !== 200 || stopped) return;
      code = (await response.json()).code;
      if (!stopped) schedule();
    }

    function schedule() {
      window.clearTimeout(timer);
      end?.disconnect();
      if (!visible() || stopped) return;
      if (!sent) {
        timer = window.setTimeout(() => void count().catch(() => {}), 1000);
      } else if (code) {
        // A short article can fit in one screen. Require five more visible
        // seconds after acceptance and the actual end in view, even then.
        if (elapsed) checkEnd();
        else timer = window.setTimeout(() => {
          elapsed = true;
          checkEnd();
        }, 5100);
      }
    }

    function start() {
      // Wait for streamed post content, never time a loading or 404 screen.
      if (post && !articleEnd()) return;
      content?.disconnect();
      document.addEventListener("visibilitychange", schedule);
      document.addEventListener("prerenderingchange", schedule);
      schedule();
    }

    if (post) {
      content = new MutationObserver(start);
      content.observe(document.body, { childList: true, subtree: true });
    }
    start();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      content?.disconnect();
      end?.disconnect();
      document.removeEventListener("visibilitychange", schedule);
      document.removeEventListener("prerenderingchange", schedule);
    };
  }, [path, from, search]);

  return null;
}
