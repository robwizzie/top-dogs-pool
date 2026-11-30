import type { Metadata } from "next";
import { Lilita_One, Poppins } from "next/font/google";
import type { ReactNode } from "react";
import "./rack.css";
import { RACK_NAME, RACK_TAGLINE, RACK_THEME_STORAGE_KEY } from "@/lib/rack/config";

// The original's display face. Loaded only for this section, so the rest of
// the site doesn't pay for it.
const lilita = Lilita_One({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-rack-display",
  display: "swap",
});
const poppins = Poppins({
  weight: ["500", "600", "700"],
  subsets: ["latin"],
  variable: "--font-rack-heading",
  display: "swap",
});

const RACK_DESCRIPTION = `${RACK_NAME} — ${RACK_TAGLINE}. Score APA matches live from your phone, run a bracket, track practice, and put the scoreboard on the TV.`;

// og:image comes from ./opengraph-image.tsx — Rack Up's own card.
export const metadata: Metadata = {
  title: { default: RACK_NAME, template: `%s · ${RACK_NAME}` },
  description: RACK_DESCRIPTION,
  openGraph: {
    title: `${RACK_NAME} — live APA scoring`,
    description: RACK_DESCRIPTION,
    siteName: RACK_NAME,
    locale: "en_US",
    type: "website",
  },
  // Its own install: "Add to Home Screen" from Rack Up lands on /rack, with
  // the 8-ball badge, rather than on the team site.
  manifest: "/rack-manifest.webmanifest",
  appleWebApp: { capable: true, title: RACK_NAME, statusBarStyle: "black-translucent" },
  icons: { apple: "/rack/icon-192.png" },
  twitter: {
    card: "summary_large_image",
    title: `${RACK_NAME} — live APA scoring`,
    description: RACK_DESCRIPTION,
  },
};

/**
 * Sets the saved theme before first paint, so someone who chose light doesn't
 * get a flash of dark (or the reverse). It runs inline as the HTML streams,
 * which is why it sits immediately inside the element it targets rather than
 * in a component that would only run after hydration.
 */
const themeBootstrap = `
(function(){
  try {
    var t = localStorage.getItem(${JSON.stringify(RACK_THEME_STORAGE_KEY)});
    if (t === 'light' || t === 'dark') {
      document.currentScript.parentElement.setAttribute('data-rack-theme', t);
    }
  } catch (e) {}
})();
`;

export default function RackLayout({ children }: { children: ReactNode }) {
  return (
    <div
      data-rack
      // A column, so whatever is inside can push its footer to the bottom of a
      // short page. `.rack-canvas` supplies the full-viewport height — it is
      // loaded after Tailwind's utilities, so a class here would lose to it.
      className={`rack-canvas ${lilita.variable} ${poppins.variable} flex flex-col`}
    >
      <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      {children}
    </div>
  );
}
