// En iPhone, iPad y Mac se usa la tipografía del sistema; Inter cubre Android y Windows.
import "@fontsource-variable/inter/opsz.css";
import "./styles.css";
import { QueryClient, hashKey } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { ApiError, apiArea } from "./api.ts";
import { App } from "./App.tsx";
import { startNetworkWatch } from "./offline/network.ts";
import { keepOfflineQueries, persistOptions, persister } from "./offline/persist.ts";
import { registerServiceWorker } from "./push.ts";

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            // Cada área tiene su propio caché: al cambiar nunca se ven datos de la anterior.
            queryKeyHashFn: (key) => (key[0] === "me" ? hashKey(key) : hashKey([apiArea(), ...key])),
            staleTime: 15_000,
            refetchOnWindowFocus: true,
            // Un 4xx no se arregla reintentando; un corte de red, sí.
            retry: (failures, error) => failures < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
        },
        // Sin red, una acción del admin falla al momento con su mensaje en vez de quedarse esperando.
        // Lo que el supervisor captura sin red va por la cola (offline/sync.ts), no por aquí.
        mutations: { networkMode: "always" },
    },
});
keepOfflineQueries(queryClient);
startNetworkWatch();

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions(persister)}>
            <BrowserRouter>
                <App />
            </BrowserRouter>
        </PersistQueryClientProvider>
    </StrictMode>,
);

registerServiceWorker();
