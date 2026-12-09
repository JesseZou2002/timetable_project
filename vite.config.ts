import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  root: "web",
  plugins: [tailwindcss()],
  build: { outDir: "../web-dist", emptyOutDir: true },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3000",
        changeOrigin: true,
        // Keep the backend's same-origin check when using the local dev proxy.
        configure(proxy) {
          proxy.on("proxyReq", proxyRequest => {
            if (proxyRequest.getHeader("origin") === "http://127.0.0.1:5173") {
              proxyRequest.setHeader("origin", "http://127.0.0.1:3000");
            }
          });
        },
      },
    },
  },
});
