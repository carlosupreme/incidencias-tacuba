import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Navigate, Route, Routes } from "react-router";
import { ApiError, api, setApiArea } from "./api.ts";
import { AreaGate } from "./components/AreaGate.tsx";
import { Layout } from "./components/Layout.tsx";
import { Loading, Toasts } from "./components/ui.tsx";
import { UserContext } from "./hooks.ts";
import { Account } from "./pages/Account.tsx";
import { Appeals } from "./pages/Appeals.tsx";
import { Assistant } from "./pages/Assistant.tsx";
import { Config } from "./pages/Config.tsx";
import { Inbox } from "./pages/Inbox.tsx";
import { IncidentDetailPage } from "./pages/IncidentDetail.tsx";
import { Incidents } from "./pages/Incidents.tsx";
import { Login } from "./pages/Login.tsx";
import { NewIncident } from "./pages/NewIncident.tsx";
import { StatsPage } from "./pages/Stats.tsx";
import { Tasks } from "./pages/Tasks.tsx";
import { persister } from "./offline/persist.ts";
import { disablePush, pushState } from "./push.ts";
import type { User } from "./types.ts";

/**
 * Borra lo que se había cargado para el usuario anterior, sin tocar "me":
 * `client.clear()` también elimina esa consulta y la pantalla, que la está
 * observando, se queda esperando un dato que ya no le llega.
 */
export function dropUserData(client: QueryClient) {
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== "me" });
}

/**
 * Lo capturado sin red que no se ha enviado NO se borra: queda en el teléfono a
 * nombre de esa persona y se envía cuando vuelva a entrar. Lo que sí se borra es
 * la copia de tareas, incidencias y fotos, para que otra persona no la vea.
 */
export async function logout(client: QueryClient) {
    if ((await pushState().catch(() => "off")) === "on") await disablePush().catch(() => undefined);
    await api.post("/auth/logout").catch(() => undefined);
    setApiArea(null);
    dropUserData(client);
    client.setQueryData(["me"], null);
    await persister.removeClient();
    navigator.serviceWorker?.controller?.postMessage("borrar-datos");
}

export function App() {
    const client = useQueryClient();
    const me = useQuery({
        queryKey: ["me"],
        queryFn: () => api.get<User>("/auth/me").catch((error) => { if (error instanceof ApiError && error.status === 401) return null; throw error; }),
        // Se guarda en el teléfono para abrir sin red; con red se revisa de vez en cuando (áreas, rol).
        staleTime: 5 * 60_000,
    });

    // Si la sesión vence a media jornada, cualquier petición nos regresa a la entrada.
    useEffect(() => {
        const onExpired = () => client.setQueryData(["me"], null);
        window.addEventListener("sesion-cerrada", onExpired);
        return () => window.removeEventListener("sesion-cerrada", onExpired);
    }, [client]);

    if (me.isPending) return <Loading />;
    if (me.isError && me.data === undefined) {
        return (
            <div className="entrar">
                <form onSubmit={(event) => { event.preventDefault(); me.refetch(); }}>
                    <h1>Bitácora</h1>
                    <p>No hay conexión con el servidor. Revisa que estés conectado a la red de la planta.</p>
                    <button className="boton principal">Reintentar</button>
                </form>
            </div>
        );
    }

    const user = me.data;
    if (!user) return <><Login onLogin={(logged) => { dropUserData(client); client.setQueryData(["me"], logged); }} /><Toasts /></>;

    const admin = user.role === "admin";
    const home = admin ? "/bandeja" : "/tareas";
    return (
        <UserContext.Provider value={user}>
            <AreaGate user={user} onLogout={() => void logout(client)}>
                <Routes>
                    <Route element={<Layout />}>
                        {admin && <Route path="/bandeja" element={<Inbox />} />}
                        {admin && <Route path="/apelaciones" element={<Appeals />} />}
                        <Route path="/incidencias" element={<Incidents />} />
                        {admin && <Route path="/incidencias/nueva" element={<NewIncident />} />}
                        <Route path="/incidencias/:id" element={<IncidentDetailPage />} />
                        <Route path="/tareas" element={<Tasks />} />
                        <Route path="/asistente" element={<Assistant />} />
                        <Route path="/indicadores" element={<StatsPage />} />
                        {admin && <Route path="/config/:tab?" element={<Config />} />}
                        <Route path="/cuenta" element={<Account />} />
                        <Route path="*" element={<Navigate to={home} replace />} />
                    </Route>
                </Routes>
            </AreaGate>
            <Toasts />
        </UserContext.Provider>
    );
}
