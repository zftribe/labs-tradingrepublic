// Locked editorial mapping from HQ #245. Order is intentional, not date sorting.
export const shelves = [
  { id: "market-updates", name: "Market updates", kicker: "The latest", slugs: [
    "bleeding-buying-and-switching-to-long-term-mode",
    "did-we-just-bottom-update-election-week-btc-and-the-dow",
    "bitcoin-lost-its-october-floor-what-im-watching-now-update-black-swan-or-buying-opportunity",
    "what-happened-what-i-did-and-where-im-buying-next",
  ] },
  { id: "market-thoughts", name: "Market thoughts", kicker: "Perspective", slugs: [
    "why-i-increased-my-met-stake-to-30000",
    "getting-out-of-the-rat-race-fallout-76-edition",
  ] },
  { id: "learn", name: "Learn", kicker: "The long game", slugs: [
    "fees-are-a-silent-tax",
    "gridbots-101-turning-digital-assets-like-stocks-and-crypto-into-passive-cashflow",
    "how-to-spot-the-next-market-outlier",
    "there-is-no-such-thing-as-no-risk",
    "how-much-capital-do-you-need-to-be-a-part-time-investor-in-crypto-making-25k-50k-or-100k-a-month-in-passive-income",
    "choose-your-fighter-scalper-swing-trader-trend-follower-or-position-trader",
    "choosing-the-right-crypto-exchange-is-like-choosing-a-bank-that-pays-you-instead-of-charging-you",
  ] },
] as const;
export const featuredSlug = shelves[0].slugs[0];
export function readMinutes(html: string | null): number | null {
  const text = html?.replace(/<[^>]*>/g, " ").replace(/&[^;]+;/g, " ").trim();
  return text ? Math.max(1, Math.ceil(text.split(/\s+/).length / 200)) : null;
}
