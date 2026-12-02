import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Retail Match",
  description: "Find the same Amazon India product at other stores and compare observed prices.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
