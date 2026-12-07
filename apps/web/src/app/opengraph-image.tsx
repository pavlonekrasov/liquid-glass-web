import { ImageResponse } from "next/og";
import { PACKAGE_VERSION } from "@/lib/github";

export const alt = "liquid-glass-web — Liquid Glass material engine for the web";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 84px",
          backgroundColor: "#faf8f3",
          color: "#15181e",
          fontFamily: "Georgia, serif",
          position: "relative",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: 22,
            color: "#5f6877",
            fontFamily: "monospace",
            letterSpacing: "0.06em",
          }}
        >
          <span>LIQUID-GLASS-WEB</span>
          <span>v{PACKAGE_VERSION} · MATERIAL ENGINE</span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 920 }}>
          <div
            style={{
              fontSize: 82,
              lineHeight: 1.06,
              letterSpacing: "-0.025em",
              color: "#15181e",
            }}
          >
            Liquid Glass for the web.
          </div>
          <div
            style={{
              fontSize: 30,
              lineHeight: 1.45,
              color: "#3f4754",
              fontFamily: "sans-serif",
            }}
          >
            React primitives, controls, and an interactive Material Lab that bend light behind your
            UI across Chrome, Safari, iOS, and Firefox.
          </div>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            borderTop: "1px solid rgba(21, 24, 30, 0.14)",
            paddingTop: 28,
            fontSize: 22,
            color: "#5f6877",
            fontFamily: "sans-serif",
          }}
        >
          <span>liquidglass.pavlonekrasov.com</span>
          <span>Made by Pavlo Nekrasov</span>
        </div>
      </div>
    ),
    { ...size },
  );
}
