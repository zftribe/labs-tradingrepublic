import { Cormorant_Garamond, Manrope } from "next/font/google";
import { EditorialChrome } from "@/components/editorial-chrome";

const serif = Cormorant_Garamond({ subsets: ["latin"], weight: "500", variable: "--font-editorial-heading", display: "swap" });
const ui = Manrope({ subsets: ["latin"], variable: "--font-editorial-ui", display: "swap" });

export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <EditorialChrome fonts={`${serif.variable} ${ui.variable}`}>{children}</EditorialChrome>
  );
}
