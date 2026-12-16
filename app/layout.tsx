import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ThemeProvider } from "next-themes";
import "./globals.css";

const sans = Geist({ subsets: ["latin"], variable: "--font-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: "Contacts · Veloce",
  description: "Contact profiles built from emails, meetings and teammate notes.",
};

/**
 * After a new deploy, a tab opened on the old one may ask for script chunks that
 * no longer exist. Reload once to pick up the new build (guarded against loops).
 */
const STALE_DEPLOY_RECOVERY = `(function(){
  var KEY = "stale-reload-at";
  function stale(msg){ return /ChunkLoadError|Loading chunk|Loading CSS chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(msg || ""); }
  function recover(){
    var last = Number(sessionStorage.getItem(KEY) || 0);
    if (Date.now() - last < 30000) return;
    sessionStorage.setItem(KEY, String(Date.now()));
    location.reload();
  }
  addEventListener("error", function(e){
    var t = e.target;
    if (t && (t.tagName === "SCRIPT" || t.tagName === "LINK") && /\\/_next\\/static\\//.test(t.src || t.href || "")) return recover();
    if (stale(e.message)) recover();
  }, true);
  addEventListener("unhandledrejection", function(e){
    var r = e.reason; if (stale((r && (r.name + " " + r.message)) || String(r))) recover();
  });
})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${sans.variable} ${mono.variable}`}>
      <body>
        <script dangerouslySetInnerHTML={{ __html: STALE_DEPLOY_RECOVERY }} />
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
