"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import styles from "./editorial.module.css";

const links = [
  ["#market-updates", "Market updates"],
  ["#market-thoughts", "Market thoughts"],
  ["#learn", "Learn"],
  ["https://discord.gg/SXEEhgmeTn", "Discord"],
];

export function EditorialChrome({ children, fonts, research }: {
  children: React.ReactNode;
  fonts: string;
  research?: { signedIn: boolean };
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setOpen(false); button.current?.focus(); }
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);
  if (!research && pathname !== "/") {
    return <div className="flex min-h-screen flex-col"><SiteHeader /><div className="flex-1">{children}</div><SiteFooter /></div>;
  }
  return (
    <div className={`${styles.home} ${fonts}`}>
      <a className={styles.skip} href="#main">Skip to articles</a>
      <header className={styles.top}>
        <Link href="/" className={styles.brand}>TRADING REPUBLIC <b>LABS</b></Link>
        <div className={styles.tools}>
          <button ref={button} type="button" className={styles.menu} aria-expanded={open} aria-controls="editorial-navigation" onClick={() => setOpen(!open)}>{open ? "Close" : "Menu"}</button>
          <nav id="editorial-navigation" aria-label="Main navigation" className={`${styles.nav} ${open ? styles.open : ""}`}>
            {links.map(([href, label]) => <a key={href} href={research && href.startsWith("#") ? "/" + href : href} onClick={() => setOpen(false)}>{label}</a>)}
            {!research && <Link href="/research" prefetch={false} onClick={() => setOpen(false)}>ZFT Research</Link>}
          </nav>
          {research?.signedIn && <form method="post" action="/auth/signout"><button className={styles.signOut}>Sign out</button></form>}
        </div>
      </header>
      {children}
      <footer className={styles.footer}>
        <p>© {new Date().getFullYear()} Trading Republic. All rights reserved.</p>
        <nav aria-label="More links"><Link href="/search">Search</Link>{!research && <Link href="/login">Sign in</Link>}<a href="https://tradingrepublic.io">tradingrepublic.io</a></nav>
      </footer>
    </div>
  );
}
