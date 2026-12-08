/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--accent))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        muted: { DEFAULT: "hsl(var(--muted))", foreground: "hsl(var(--muted-foreground))" },
        card: { DEFAULT: "hsl(var(--card))", foreground: "hsl(var(--foreground))" },
        elevated: "hsl(var(--elevated))",
        accent: { DEFAULT: "hsl(var(--accent))", foreground: "hsl(var(--accent-foreground))" },
        sidebar: "hsl(var(--sidebar))",
        success: "hsl(var(--success))",
        warning: "hsl(var(--warning))",
        danger: "hsl(var(--danger))",
        info: "hsl(var(--info))",
      },
      fontFamily: {
        sans: ["Inter", "Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", "system-ui", "sans-serif"],
        display: ["Inter", "Segoe UI Variable Display", "Segoe UI Variable", "Segoe UI", "system-ui", "sans-serif"],
        mono: ["JetBrains Mono", "Cascadia Code", "Consolas", "monospace"],
      },
      borderRadius: { xl: "12px", lg: "9px", md: "7px", sm: "5px" },
      boxShadow: {
        card: "0 1px 2px hsl(var(--shadow) / 0.10), 0 0 0 1px hsl(var(--foreground) / 0.015) inset",
        raised: "0 1px 0 hsl(0 0% 100% / 0.08) inset, 0 1px 2px hsl(var(--shadow) / 0.25)",
        pop: "0 12px 40px -8px hsl(var(--shadow) / 0.45), 0 4px 12px -4px hsl(var(--shadow) / 0.25)",
        glow: "0 0 0 1px hsl(var(--accent) / 0.35), 0 8px 30px -10px hsl(var(--accent) / 0.55)",
      },
      keyframes: {
        "fade-in": { from: { opacity: "0", transform: "translateY(3px)" }, to: { opacity: "1", transform: "none" } },
        "zoom-in": { from: { opacity: "0", transform: "scale(0.97) translateY(4px)" }, to: { opacity: "1", transform: "none" } },
        "pulse-ring": { "0%": { boxShadow: "0 0 0 0 hsl(var(--success) / 0.55)" }, "70%": { boxShadow: "0 0 0 6px hsl(var(--success) / 0)" }, "100%": { boxShadow: "0 0 0 0 hsl(var(--success) / 0)" } },
      },
      animation: {
        "fade-in": "fade-in 160ms ease-out",
        "zoom-in": "zoom-in 160ms cubic-bezier(0.2, 0.9, 0.3, 1)",
        "pulse-ring": "pulse-ring 2s ease-out infinite",
      },
    },
  },
  plugins: [],
};
