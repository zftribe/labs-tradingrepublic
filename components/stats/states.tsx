import type { ReactNode } from "react";
import styles from "./stats.module.css";

export function Empty({ children = "No data yet." }: { children?: ReactNode }) {
  return <p className={styles.mut} role="status">{children}</p>;
}

export function Failed({ href }: { href: string }) {
  return (
    <div className={styles.card} role="alert">
      <div className={styles.row}>
        <p>We couldn’t load these numbers.</p>
        {/* Request a fresh server render even when the current route is cached. */}
        <a className={styles.btn} href={href}>Try again</a>
      </div>
    </div>
  );
}
