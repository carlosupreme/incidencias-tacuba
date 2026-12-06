import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// En desarrollo la API vive en el backend (puerto 3000); en producción el
// backend sirve esta misma app compilada, así que todo comparte origen.
export default defineConfig({
    plugins: [
        react(),
        // Sólo compila src/sw.ts y le inyecta la lista de archivos de la app para guardarlos
        // al instalarse. El manifiesto y el registro los seguimos llevando a mano.
        VitePWA({
            strategies: "injectManifest",
            srcDir: "src",
            filename: "sw.ts",
            injectRegister: false,
            manifest: false,
            injectManifest: {
                globPatterns: ["**/*.{js,css,html,svg,png,woff2,webmanifest}"],
                // En español sólo se usan los alfabetos latinos de Inter.
                globIgnores: ["**/inter-cyrillic*", "**/inter-greek*", "**/inter-vietnamese*"],
                maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
            },
            devOptions: { enabled: true, type: "module" },
        }),
    ],
    server: {
        host: true,
        proxy: { "/api": { target: "http://localhost:3000", changeOrigin: false } },
    },
});
