import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// En desarrollo la API vive en el backend (puerto 3000); en producción el
// backend sirve esta misma app compilada, así que todo comparte origen.
export default defineConfig({
    plugins: [react()],
    server: {
        host: true,
        proxy: { "/api": { target: "http://localhost:3000", changeOrigin: false } },
    },
});
