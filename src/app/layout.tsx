import type { Metadata } from "next";
import { Instrument_Sans } from "next/font/google";
import { Toaster, ThemeSync } from "@/components/client";
import { DemoBar } from "@/components/DemoBar";
import { isMock } from "@/lib/data";
import "@/styles/icons.css";
import "@/styles/theme.css";
import "@/styles/styles.css";
import "@/styles/app.css";

// Self-hosted, with a size-matched fallback, so text does not jump when the font arrives.
const sans = Instrument_Sans({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = { title: "SMALearn", description: "SMATech's course portal" };

// Applies the theme before first paint, and records the device time zone (Intl, no permission) in a cookie
// so the server renders times in it. Automatic (follow the device) is the default,
// and the sign-in and invite pages always follow the device, since nobody is signed in yet.
const THEME = `try{var m=matchMedia("(prefers-color-scheme: dark)");var f=function(){var a=/^\\/(login|invite)(\\/|$)/.test(location.pathname);var p=a?"system":localStorage.getItem("smelearn-theme")||"system";var d=p==="dark"||(p==="system"&&m.matches);document.documentElement.dataset.theme=d?"dark":"light"};window.__smTheme=f;f();m.addEventListener("change",f)}catch(e){}try{var z=Intl.DateTimeFormat().resolvedOptions().timeZone,k="smelearn_tz="+encodeURIComponent(z);if(z&&(";"+document.cookie.replace(/ /g,"")+";").indexOf(";"+k+";")<0){document.cookie=k+";path=/;max-age=31536000;samesite=lax";window.__tzNew=1}}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="light" className={sans.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME }} />
      </head>
      <body>
        {children}
        <Toaster />
        <ThemeSync />
        {isMock() && <DemoBar />}
      </body>
    </html>
  );
}
