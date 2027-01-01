"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import type { Profile } from "@/lib/database.types";
import s from "./stats/stats.module.css";

export function DashboardHeader({ profile, adminView }: { profile: Profile; adminView?: boolean }) {
  const path = usePathname();
  const tabs = adminView
    ? [["/admin", "Overview"], ["/admin/posts", "Posts"], ["/admin/authors", "Authors"]]
    : [["/dashboard", "My posts"]];
  return (
    <header className={s.top}>
      <div className={s.inner}>
        <Link href="/dashboard" className={s.logo}>
          <Image src="/tr-logo.png" alt="Trading Republic" width={28} height={28} />
          Labs
        </Link>
        {profile.role === "admin" ? (
          <div className={s.seg} role="group" aria-label="Workspace">
            <Link href="/admin" aria-current={adminView ? "page" : undefined}>Admin</Link>
            <Link href="/dashboard" aria-current={!adminView ? "page" : undefined}>Author</Link>
          </div>
        ) : <span className={s.tag}>Author</span>}
        <nav className={s.nav} aria-label="Dashboard">
          {tabs.map(([href, label]) => (
            <Link key={href} href={href} aria-current={path === href ||
              (href.endsWith("/posts") && path.startsWith(href + "/")) ||
              (href === "/dashboard" && path.startsWith("/dashboard/posts/")) ? "page" : undefined}>
              {label}
            </Link>
          ))}
        </nav>
        <div className={s.account}>
          <Link href="/dashboard/account" aria-current={path === "/dashboard/account" ? "page" : undefined}>
            {adminView ? "Account" : "My profile"}
          </Link>
          <Link href="/" target="_blank">View site</Link>
          <form action="/auth/signout" method="post">
            <button className={s.btn} type="submit">Sign out</button>
          </form>
        </div>
      </div>
    </header>
  );
}
